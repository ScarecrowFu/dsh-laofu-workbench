/**
 * Local audio, ffmpeg and WAV helpers for the spoken-video media host.
 *
 * These are the parts that never touch a project, a provider session or the
 * host's stores: turning audio into WAV chunks, running a local binary, waiting
 * for a child process, sampling frames, and reporting what failed. The media
 * host keeps the domain work (runs, tasks, provider calls); this module keeps
 * the parts that are testable without a workspace.
 *
 * @module spoken-video/media-audio
 */
import { createHash, randomUUID } from 'node:crypto'
import { mkdir, stat } from 'node:fs/promises'
import { execFile } from 'node:child_process'
import { join, relative, sep } from 'node:path'
import { promisify } from 'node:util'
import WebSocket from 'ws'
import { SpokenVideoMediaError } from './spoken-video-media.mjs'

const execFilePromise = promisify(execFile)
export async function execFileAsync(...args) {
  const result = execFilePromise(...args)
  // AbortError may reject before the child has exited. Keep the workspace
  // lease until close, so reset cannot race the child's final file writes.
  const closed = new Promise((resolvePromise) => result.child.once('close', resolvePromise))
  try { return await result } finally { await closed }
}

export const BAILIAN_ASR_SAMPLE_RATE = 16_000
export const BAILIAN_ASR_CHUNK_MS = 100
export const BAILIAN_ASR_CHUNK_BYTES = BAILIAN_ASR_SAMPLE_RATE * 2 * BAILIAN_ASR_CHUNK_MS / 1_000

export function delay(milliseconds) {
  return new Promise((resolvePromise) => setTimeout(resolvePromise, milliseconds))
}

export function wavSizeIsUnbounded(value) {
  // Some Bailian voice-clone WAVs retain a non-final size near the 2 GiB RIFF limit.
  return value === 0xffffffff || value >= 0x7fff0000
}

export function wavContainerError(bytes, options = {}) {
  const allowUnboundedSize = options.allowUnboundedSize === true
  if (!Buffer.isBuffer(bytes) || bytes.length < 44 || bytes.toString('ascii', 0, 4) !== 'RIFF' || bytes.toString('ascii', 8, 12) !== 'WAVE') {
    return '返回的不是有效 WAV 音频'
  }
  const riffSize = bytes.readUInt32LE(4)
  if (riffSize !== 0xffffffff && riffSize + 8 > bytes.length && !(allowUnboundedSize && wavSizeIsUnbounded(riffSize))) {
    return `RIFF 声明 ${riffSize + 8} 字节，实际仅下载 ${bytes.length} 字节`
  }
  let offset = 12
  let hasFormat = false
  let hasData = false
  while (offset + 8 <= bytes.length) {
    const name = bytes.toString('ascii', offset, offset + 4)
    const size = bytes.readUInt32LE(offset + 4)
    const content = offset + 8
    const end = content + size
    if (end > bytes.length) {
      if (allowUnboundedSize && name === 'data' && wavSizeIsUnbounded(size) && content < bytes.length) {
        hasData = true
        break
      }
      return `${name.trim() || '未知'} 块声明 ${size} 字节，但文件在第 ${bytes.length} 字节结束`
    }
    if (name === 'fmt ' && size >= 16) hasFormat = true
    if (name === 'data' && size > 0) hasData = true
    offset = end + (size % 2)
  }
  if (!hasFormat) return '缺少有效的 fmt 格式块'
  if (!hasData) return '缺少非空的 data 音频块'
  return null
}

export function repairUnboundedWavHeader(bytes) {
  const repaired = Buffer.from(bytes)
  const actualRiffSize = repaired.length - 8
  if (wavSizeIsUnbounded(repaired.readUInt32LE(4))) repaired.writeUInt32LE(actualRiffSize, 4)
  let offset = 12
  while (offset + 8 <= repaired.length) {
    const name = repaired.toString('ascii', offset, offset + 4)
    const size = repaired.readUInt32LE(offset + 4)
    const content = offset + 8
    const end = content + size
    if (end > repaired.length) {
      if (name === 'data' && wavSizeIsUnbounded(size) && content < repaired.length) {
        repaired.writeUInt32LE(repaired.length - content, offset + 4)
      }
      break
    }
    offset = end + (size % 2)
  }
  return repaired
}

export function ffmpegConcatEntry(file) {
  return `file '${file.replace(/'/gu, "'\\''")}'`
}

export function sendSocket(socket, data, options) {
  return new Promise((resolvePromise, reject) => {
    socket.send(data, options, (error) => error ? reject(error) : resolvePromise())
  })
}

export async function sendRealtimePcm(socket, stream, failure) {
  let pending = Buffer.alloc(0)
  let nextSendAt = Date.now()
  const send = async (chunk) => {
    const wait = nextSendAt - Date.now()
    if (wait > 0) await Promise.race([delay(wait), failure])
    await Promise.race([
      sendSocket(socket, JSON.stringify({ type: 'input_audio_buffer.append', event_id: randomUUID(), audio: chunk.toString('base64') })),
      failure,
    ])
    nextSendAt = Math.max(nextSendAt + BAILIAN_ASR_CHUNK_MS, Date.now())
  }
  for await (const chunk of stream) {
    pending = pending.length ? Buffer.concat([pending, chunk]) : Buffer.from(chunk)
    while (pending.length >= BAILIAN_ASR_CHUNK_BYTES) {
      await send(pending.subarray(0, BAILIAN_ASR_CHUNK_BYTES))
      pending = pending.subarray(BAILIAN_ASR_CHUNK_BYTES)
    }
  }
  if (pending.length) await send(pending)
}

export function closeSocket(socket) {
  if (socket.readyState === WebSocket.CLOSED) return Promise.resolve()
  return new Promise((resolvePromise) => {
    let settled = false
    const done = () => {
      if (settled) return
      settled = true
      clearTimeout(timeout)
      resolvePromise()
    }
    const timeout = setTimeout(() => {
      socket.terminate()
      done()
    }, 2_000)
    socket.once('close', done)
    socket.close()
  })
}

export function waitForChild(child, label) {
  return new Promise((resolvePromise, reject) => {
    let stderr = ''
    let failure
    child.stderr?.on('data', (chunk) => { stderr = `${stderr}${chunk}`.slice(-2000) })
    child.once('error', (error) => { failure = commandError(error, label) })
    child.once('close', (code) => {
      if (failure) reject(failure)
      else if (code === 0) resolvePromise()
      else reject(new SpokenVideoMediaError('SPOKEN_VIDEO_MEDIA_COMMAND_FAILED', `${label}失败：${stderr.trim() || `退出码 ${code}`}`))
    })
  })
}

export function commandError(error, label) {
  const detail = typeof error?.stderr === 'string' ? error.stderr.trim().slice(-900) : error?.message || String(error)
  return new SpokenVideoMediaError('SPOKEN_VIDEO_MEDIA_COMMAND_FAILED', `${label}失败：${detail}`)
}

export function ffmpegSubtitleFilter(file) {
  const escaped = file.replace(/\\/gu, '\\\\').replace(/:/gu, '\\:').replace(/'/gu, "\\'")
  return `subtitles=filename='${escaped}':force_style='FontSize=24,PrimaryColour=&H00FFFFFF,OutlineColour=&H00131F32,BorderStyle=1,Outline=3,Shadow=0,Alignment=2,MarginV=180'`
}

export function portableRelative(root, file) {
  return relative(root, file).split(sep).join('/')
}

export function reviewTimestamps(durationSeconds) {
  const duration = Math.max(0.2, Number(durationSeconds) || 0.2)
  const end = Math.max(0.05, duration - Math.min(0.12, duration * 0.05))
  const factors = duration < 2 ? [0.08, 0.32, 0.58, 0.86] : [0.03, 0.2, 0.4, 0.6, 0.8, 0.97]
  return [...new Set(factors.map((factor) => Math.min(end, Math.max(0, duration * factor)).toFixed(3)))].map(Number)
}

/** Extract one frame per timestamp. Shared by review frames and per-beat checks. */
export async function extractFramesAt(videoPath, outputDir, timestamps, signal, prefix = 'frame') {
  await mkdir(outputDir, { recursive: true, mode: 0o700 })
  const frameFiles = timestamps.map((_, index) => join(outputDir, `${prefix}-${String(index + 1).padStart(2, '0')}.png`))
  const results = await Promise.allSettled(frameFiles.map(async (file, index) => {
    try {
      await execFileAsync('ffmpeg', ['-v', 'error', '-y', '-ss', String(timestamps[index]), '-i', videoPath, '-frames:v', '1', file], { signal, maxBuffer: 1024 * 1024 * 4 })
      const info = await stat(file)
      if (!info.isFile() || info.size < 256) throw new Error('抽帧文件为空')
    } catch (error) {
      throw commandError(error, `成片抽帧（${timestamps[index]} 秒）`)
    }
  }))
  const failure = results.find((result) => result.status === 'rejected')
  if (failure) throw failure.reason
  return { timestamps, frameFiles }
}

export async function extractVideoReviewFrames(videoPath, outputDir, durationSeconds, signal) {
  return extractFramesAt(videoPath, outputDir, reviewTimestamps(durationSeconds), signal)
}

export async function normalizedMainFrame(file, orientation, signal) {
  const crop = orientation === 'landscape' ? 'crop=iw:ih*0.80:0:0' : 'crop=iw*0.88:ih*0.70:0:0'
  try {
    const { stdout } = await execFileAsync('ffmpeg', ['-v', 'error', '-i', file, '-vf', `${crop},scale=96:96,format=gray`, '-f', 'rawvideo', '-pix_fmt', 'gray', 'pipe:1'], { signal, encoding: 'buffer', maxBuffer: 1024 * 1024 })
    return Buffer.from(stdout)
  } catch (error) {
    throw commandError(error, '主画面变化检测')
  }
}

export function frameDifference(left, right) {
  const length = Math.min(left.length, right.length)
  if (!length) return 0
  let difference = 0
  for (let index = 0; index < length; index += 1) difference += Math.abs(left[index] - right[index])
  return difference / length
}

/** Middle of each beat, in seconds — the point where that beat's idea should be on screen. */
export function beatTimestamps(beats) {
  return (Array.isArray(beats) ? beats : [])
    .filter((beat) => Number.isFinite(beat?.startMs) && Number.isFinite(beat?.endMs))
    .map((beat) => Number((((beat.startMs + beat.endMs) / 2) / 1000).toFixed(3)))
}

/**
 * Beat-to-beat stillness.
 *
 * The global variation check only samples a handful of frames; this one asks the
 * question the audience actually feels: does the main picture change when the
 * narration moves to a new idea? Two beats in a row that look the same are the
 * "slide with new words" failure mode.
 */
export async function measureBeatVariation(frameFiles, orientation, durationSeconds, signal) {
  const files = Array.isArray(frameFiles) ? frameFiles : []
  if (files.length < 2) {
    return { assessed: false, beatCount: files.length, staticTransitions: 0, longestStaticRun: 0, allowedStaticTransitions: 0, pairDifferences: [], passed: true }
  }
  const frames = await Promise.all(files.map((file) => normalizedMainFrame(file, orientation, signal)))
  const pairDifferences = frames.slice(1).map((frame, index) => Number(frameDifference(frames[index], frame).toFixed(3)))
  const staticFlags = pairDifferences.map((value) => value < 1.5)
  let run = 0
  let longestStaticRun = 0
  for (const isStatic of staticFlags) {
    run = isStatic ? run + 1 : 0
    longestStaticRun = Math.max(longestStaticRun, run)
  }
  const staticTransitions = staticFlags.filter(Boolean).length
  const allowedStaticTransitions = Math.max(1, Math.floor(pairDifferences.length * 0.35))
  const assessed = Number(durationSeconds) >= 4 && files.length >= 3
  const passed = !assessed || (staticTransitions <= allowedStaticTransitions && longestStaticRun < 2)
  return {
    assessed,
    passed,
    beatCount: files.length,
    staticTransitions,
    allowedStaticTransitions,
    longestStaticRun,
    pairDifferences,
    ...(assessed ? {} : { note: '成片短于 4 秒或不足 3 拍，仅记录数据，不启用阈值。' }),
  }
}

export async function measureVisualVariation(frameFiles, orientation, durationSeconds, signal) {
  const frames = await Promise.all(frameFiles.map((file) => normalizedMainFrame(file, orientation, signal)))
  const pairDifferences = frames.slice(1).map((frame, index) => Number(frameDifference(frames[index], frame).toFixed(3)))
  const hashes = new Set(frames.map((frame) => createHash('sha256').update(frame).digest('hex')))
  const meaningfulPairs = pairDifferences.filter((value) => value >= 1.5).length
  const averagePairDifference = pairDifferences.length ? pairDifferences.reduce((sum, value) => sum + value, 0) / pairDifferences.length : 0
  const assessed = Number(durationSeconds) >= 4
  const passed = !assessed || (hashes.size >= Math.min(3, frames.length) && (meaningfulPairs >= 2 || averagePairDifference >= 4))
  return {
    assessed,
    passed,
    sampledFrameCount: frames.length,
    distinctMainFrames: hashes.size,
    meaningfulPairs,
    averagePairDifference: Number(averagePairDifference.toFixed(3)),
    pairDifferences,
    crop: orientation === 'landscape' ? 'top 80%' : 'left 88%, top 70%',
    ...(assessed ? {} : { note: '成片短于 4 秒，仅记录变化数据，不启用变化阈值。' }),
  }
}
