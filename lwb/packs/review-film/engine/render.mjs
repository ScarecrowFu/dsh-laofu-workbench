/**
 * Render, mix, and verify a compiled episode.
 *
 * The audio path is the source engine's mix in JS: loop the music with a 4 s
 * cross-fade, duck to `low` while a sentence speaks, blend the registered sound
 * effects, then let ffmpeg's loudnorm/limiter finish. Picture is rendered one
 * chapter at a time and cached by scene id, exactly like the compiler cache.
 */

import { execFile, spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { copyFile, mkdir, readFile, readdir, rename, rm, stat, writeFile } from 'node:fs/promises'
import { basename, dirname, join, relative } from 'node:path'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { runCommand, hyperframes } from './scene-compiler.mjs'

const execFileAsync = promisify(execFile)
const PACK_ROOT = dirname(dirname(fileURLToPath(import.meta.url)))
const SR = 48_000
/** Preview renders and their frame ranges share the final film's 30 fps. */
export const PREVIEW_FPS = 30
/** A range must save at least half the chapter to be worth its own render. */
export const PREVIEW_RANGE_RATIO = 0.5

export class RenderError extends Error {
  constructor(message, code = 'RENDER') {
    super(message)
    this.name = 'RenderError'
    this.code = code
  }
}

function ffmpeg() { return process.env.LWB_FFMPEG?.trim() || 'ffmpeg' }
function ffprobe() { return process.env.LWB_FFPROBE?.trim() || 'ffprobe' }

async function sha256(path) {
  const buffer = await readFile(path)
  return createHash('sha256').update(buffer).digest('hex')
}

/** Run a command with binary stdout. */
async function stdioBuffer(command, args, { signal, maxBuffer = 256 * 1024 * 1024 } = {}) {
  const { stdout, stderr } = await execFileAsync(command, args, { encoding: 'buffer', signal, maxBuffer, windowsHide: true })
  return { stdout, stderr }
}

/** Run a command with a Buffer on stdin, returning its buffers. */
function stdioInput(command, args, input, { signal } = {}) {
  return new Promise((resolvePromise, reject) => {
    const child = spawn(command, args, { stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true })
    const out = []
    const err = []
    child.stdout.on('data', (chunk) => out.push(chunk))
    child.stderr.on('data', (chunk) => err.push(chunk))
    // ffmpeg may exit before consuming stdin (bad arguments, missing input);
    // the close handler reports why. Without this listener that becomes an
    // unhandled EPIPE that hides the real error.
    child.stdin.on('error', () => {})
    child.once('error', reject)
    child.once('close', (code) => {
      if (code === 0) resolvePromise({ stdout: Buffer.concat(out), stderr: Buffer.concat(err) })
      else reject(new RenderError(`${command} 失败：${Buffer.concat(err).toString().trim().split('\n').slice(-3).join(' ')}`, 'COMMAND'))
    })
    signal?.addEventListener('abort', () => child.kill('SIGTERM'), { once: true })
    if (input) child.stdin.end(input)
    else child.stdin.end()
  })
}

/** Decode an audio/video source into stereo 48 kHz float32 (interleaved). */
async function decodeAudio(path, { signal } = {}) {
  const { stdout } = await stdioBuffer(ffmpeg(), ['-v', 'error', '-i', path, '-ac', '2', '-ar', String(SR), '-f', 'f32le', '-'], { signal })
  return new Float32Array(stdout.buffer, stdout.byteOffset, stdout.byteLength / 4)
}

async function encodeAudio(samples, path) {
  const input = Buffer.from(samples.buffer, samples.byteOffset, samples.byteLength)
  await stdioInput(ffmpeg(), ['-v', 'error', '-y', '-f', 'f32le', '-ar', String(SR), '-ac', '2', '-i', '-', '-c:a', 'pcm_s16le', path], input)
}

function hann(length) {
  const window = new Float32Array(length)
  for (let i = 0; i < length; i += 1) window[i] = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / Math.max(1, length - 1))
  return window
}

/**
 * Loop the music to the timeline length, duck it under speech, fade it.
 * Returns the stereo sample array written to `film/assets/music.wav`.
 */
export async function makeBgm({ work, total, lines, signal, options = {} }) {
  const gapDb = options.gapDb ?? -27
  const duckDb = options.duckDb ?? -8
  const fadeIn = options.fadeIn ?? 0.25
  const fadeOut = options.fadeOut ?? 2.5
  const musicPath = options.musicPath ?? join(PACK_ROOT, 'resources', 'music.mp3')
  const n = Math.floor(total * SR)
  const x = await decodeAudio(musicPath, { signal })
  const frames = x.length / 2
  const xf = Math.round(4 * SR)
  let out = new Float32Array(x)
  const sourceFrames = frames
  const blend = new Float32Array(xf)
  for (let i = 0; i < xf; i += 1) blend[i] = i / Math.max(1, xf - 1)
  while (out.length / 2 < n + xf) {
    const current = out.length / 2
    const tail = out.subarray((current - xf) * 2)
    const next = new Float32Array(out.length + (sourceFrames - xf) * 2)
    next.set(out, 0)
    for (let i = 0; i < xf; i += 1) {
      for (let c = 0; c < 2; c += 1) {
        const idx = (current - xf + i) * 2 + c
        next[idx] = tail[i * 2 + c] * (1 - blend[i]) + x[i * 2 + c] * blend[i]
      }
    }
    next.set(x.subarray(xf * 2), current * 2)
    out = next
  }
  out = out.subarray(0, n * 2)

  let sum = 0
  for (let i = 0; i < out.length; i += 1) sum += out[i] * out[i]
  const rms = Math.sqrt(sum / Math.max(1, out.length)) + 1e-9
  const gain = 10 ** (gapDb / 20) / rms
  for (let i = 0; i < out.length; i += 1) out[i] *= gain

  // Envelope: 1 → low while any sentence speaks, smoothed at 200 Hz then interpolated.
  const envelope = new Float32Array(n).fill(1)
  const low = 10 ** (duckDb / 20)
  for (const line of lines) {
    const a = Math.max(0, Math.floor((line.start - 0.12) * SR))
    const b = Math.min(n, Math.floor((line.start + line.dur + 0.08) * SR))
    for (let i = a; i < b; i += 1) envelope[i] = low
  }
  const step = SR / 200
  const downLength = Math.ceil(n / step)
  const down = new Float32Array(downLength)
  for (let i = 0; i < downLength; i += 1) down[i] = envelope[Math.min(n - 1, Math.round(i * step))]
  const kernelLength = Math.min(90, downLength)
  const kernel = hann(kernelLength)
  let kernelSum = 0
  for (let i = 0; i < kernelLength; i += 1) kernelSum += kernel[i]
  const smoothed = new Float32Array(downLength)
  for (let i = 0; i < downLength; i += 1) {
    let acc = 0
    const from = i - Math.floor(kernelLength / 2)
    for (let k = 0; k < kernelLength; k += 1) {
      const j = from + k
      if (j >= 0 && j < downLength) acc += down[j] * kernel[k]
    }
    smoothed[i] = acc / kernelSum
  }
  for (let i = 0; i < n; i += 1) {
    const position = i / step
    const lower = Math.floor(position)
    const upper = Math.min(downLength - 1, lower + 1)
    const t = position - lower
    const value = smoothed[lower] * (1 - t) + smoothed[upper] * t
    out[i * 2] *= value
    out[i * 2 + 1] *= value
  }

  const fadeInSamples = Math.min(n, Math.round(fadeIn * SR))
  const fadeOutSamples = Math.min(n, Math.round(fadeOut * SR))
  for (let i = 0; i < fadeInSamples; i += 1) {
    const k = i / Math.max(1, fadeInSamples - 1)
    out[i * 2] *= k
    out[i * 2 + 1] *= k
  }
  for (let i = 0; i < fadeOutSamples; i += 1) {
    const k = 1 - i / Math.max(1, fadeOutSamples - 1)
    const idx = (n - fadeOutSamples + i) * 2
    out[idx] *= k
    out[idx + 1] *= k
  }

  const dest = join(work, 'film', 'assets', 'music.wav')
  await encodeAudio(out, dest)
  return dest
}

/** Blend the registered sound effects (already scaled by the template volumes). */
export async function makeSfx({ work, total, cues, signal }) {
  const config = JSON.parse(await readFile(join(PACK_ROOT, 'templates', 'default.json'), 'utf8'))
  const cfg = config.sfx
  const keep = []
  for (const [time, sound] of [...cues].sort((a, b) => a[0] - b[0])) {
    if (keep.length && time - keep[keep.length - 1][0] < cfg.minGap) {
      const previous = keep[keep.length - 1][1]
      if (cfg.priority.indexOf(sound) < cfg.priority.indexOf(previous)) keep[keep.length - 1] = [time, sound]
    } else {
      keep.push([time, sound])
    }
  }
  const out = new Float32Array(Math.round(total * SR))
  const cache = new Map()
  for (const [time, sound] of keep) {
    let samples = cache.get(sound)
    if (!samples) {
      const { stdout } = await stdioBuffer(ffmpeg(), [
        '-v', 'error', '-i', join(PACK_ROOT, 'resources', 'sfx', `${sound}.wav`),
        '-ac', '1', '-ar', String(SR), '-f', 'f32le', '-',
      ], { signal })
      const raw = new Float32Array(stdout.buffer, stdout.byteOffset, stdout.byteLength / 4)
      const scale = (cfg.volume[sound] ?? 0) * cfg.master
      samples = raw.map((value) => value * scale)
      cache.set(sound, samples)
    }
    const at = Math.round(time * SR)
    for (let i = 0; i < samples.length && at + i < out.length; i += 1) out[at + i] += samples[i]
  }
  const dest = join(work, 'sfx.wav')
  // mono output, mirror to both channels at encode time via a stereo f32 buffer
  const stereo = new Float32Array(out.length * 2)
  for (let i = 0; i < out.length; i += 1) {
    stereo[i * 2] = out[i]
    stereo[i * 2 + 1] = out[i]
  }
  await encodeAudio(stereo, dest)
  return { dest, kept: keep.length, total: cues.length }
}

/**
 * Find a history folder that already holds exactly these deliverables.
 *
 * A failed render leaves `out/` untouched, so the next attempt sees the same
 * accepted cut. Copying it again would grow `out/历史` with identical versions;
 * reuse an intact archive instead. A damaged archive is never trusted.
 */
async function findArchivedCopy(historyDir, existing) {
  const wanted = existing
    .map((item) => `${item.name}:${item.sha256}`)
    .sort()
    .join('\n')
  let entries
  try {
    entries = await readdir(historyDir, { withFileTypes: true })
  } catch {
    return null
  }
  for (const entry of entries) {
    if (!entry.isDirectory()) continue
    const dir = join(historyDir, entry.name)
    let manifest
    try {
      manifest = JSON.parse(await readFile(join(dir, 'manifest.json'), 'utf8'))
    } catch {
      continue
    }
    if (!Array.isArray(manifest?.files)) continue
    const saved = manifest.files
      .filter((item) => item && typeof item.name === 'string' && typeof item.sha256 === 'string')
      .map((item) => `${item.name}:${item.sha256}`)
      .sort()
      .join('\n')
    if (saved !== wanted) continue
    let intact = true
    for (const item of existing) {
      const path = join(dir, item.name)
      const info = await stat(path).catch(() => null)
      if (!info?.isFile() || info.size !== item.bytes || await sha256(path) !== item.sha256) {
        intact = false
        break
      }
    }
    if (intact) return dir
  }
  return null
}

/**
 * Keep the previous deliverable before a re-render replaces it.
 *
 * The old film, its acceptance report and the review proxy are copied into
 * `out/历史/<timestamp>/`. Every source file is hashed before the copy and the
 * copied bytes are checked against that digest; a size-only check would let a
 * truncated or swapped film pass. Publishing packages live elsewhere and are
 * never touched. If the copy fails the render must not start: silently losing
 * the last accepted cut is worse than a failed run.
 *
 * If the exact same deliverables are already archived intact, that folder is
 * returned without copying them again. Older history folders are never
 * overwritten or removed.
 */
export async function archivePreviousDeliverables({ episodeDir, now = new Date() } = {}) {
  const outDir = join(episodeDir, 'out')
  const names = ['成片.mp4', '验收.json', '审片版.mp4', '关键帧.jpg']
  const existing = []
  for (const name of names) {
    const path = join(outDir, name)
    const info = await stat(path).catch(() => null)
    if (info?.isFile()) {
      existing.push({ name, path, bytes: info.size, sha256: await sha256(path) })
    }
  }
  if (existing.length === 0) return null
  const historyDir = join(outDir, '历史')
  const archived = await findArchivedCopy(historyDir, existing)
  if (archived) return archived
  const stamp = now.toISOString().replace(/[:.]/gu, '-')
  let archiveDir = join(historyDir, stamp)
  for (let attempt = 2; await stat(archiveDir).then(() => true, () => false); attempt += 1) {
    archiveDir = join(historyDir, `${stamp}-${attempt}`)
  }
  await mkdir(archiveDir, { recursive: true, mode: 0o700 })
  const manifest = { archivedAt: now.toISOString(), files: [] }
  for (const item of existing) {
    const dest = join(archiveDir, item.name)
    await copyFile(item.path, dest)
    const copied = await stat(dest)
    const copiedSha = await sha256(dest)
    if (copied.size !== item.bytes || copiedSha !== item.sha256) {
      throw new RenderError(`保留旧${item.name}失败：副本与原文摘要不一致。`, 'ARCHIVE')
    }
    manifest.files.push({ name: item.name, bytes: copied.size, sha256: copiedSha })
  }
  await writeFile(join(archiveDir, 'manifest.json'), JSON.stringify(manifest, null, 2))
  return archiveDir
}

/**
 * Exact video frame count.
 *
 * Counting packets only demuxes the file: it reads the actual packet index
 * instead of trusting a declared `nb_frames` header field that a damaged or
 * truncated file might still carry. On the H.264/MP4 files this engine writes
 * and reads, one video packet is one frame. A file without a usable packet
 * count falls back to decoding every frame with `-count_frames` (seconds on a
 * chapter master, so the fallback is deliberately rare). Anything missing,
 * non-numeric or zero is refused instead of being accepted as a count.
 */
export async function probeFrameCount(path, { signal } = {}) {
  const run = async (args) => {
    const { stdout } = await execFileAsync(ffprobe(), args, { encoding: 'utf8', signal, windowsHide: true })
    return String(stdout).trim()
  }
  try {
    const packets = await run([
      '-v', 'error', '-select_streams', 'v:0', '-count_packets',
      '-show_entries', 'stream=nb_read_packets', '-of', 'default=nokey=1:noprint_wrappers=1', path,
    ])
    if (/^\d+$/u.test(packets) && Number(packets) > 0) return Number(packets)
    const frames = await run([
      '-v', 'error', '-select_streams', 'v:0', '-count_frames',
      '-show_entries', 'stream=nb_read_frames', '-of', 'default=nokey=1:noprint_wrappers=1', path,
    ])
    if (!/^\d+$/u.test(frames) || Number(frames) <= 0) throw new Error('没有读到帧数')
    return Number(frames)
  } catch (error) {
    throw new RenderError(`读取 ${basename(path)} 帧数失败：${String(error?.message ?? error).slice(0, 200)}`, 'PROBE')
  }
}

/**
 * Fit a validated chapter master to a new frame count.
 *
 * A sentence-length change that is not a whole number of frames can move the
 * next chapter by one frame. Re-running HyperFrames for that chapter would
 * throw away a master whose editorial content is identical, so clone the last
 * frame or trim the tail instead. Only a one-frame difference is a boundary
 * rounding artefact; anything larger means the master no longer matches the
 * scene and must be re-rendered rather than padded into sync.
 *
 * The fit is cached by source hash + size and never rewrites the original
 * master. A cached derivative is re-hashed before reuse: a damaged or replaced
 * file is regenerated instead of feeding a broken clip into the final film.
 */
export async function fitMasterFrames({
  master, work, sourceFrames, targetFrames, sourceSha, signal,
}) {
  if (sourceFrames === targetFrames) return { path: master, fitted: false, cached: false }
  if (Math.abs(targetFrames - sourceFrames) > 1) {
    throw new RenderError(
      `补齐 ${basename(master)} 只允许 1 帧偏差，当前 ${sourceFrames} → ${targetFrames} 帧。`,
      'FIT_RANGE',
    )
  }
  const key = `${targetFrames}f-${String(sourceSha).slice(0, 12)}`
  const dest = join(work, `master-${key}.mp4`)
  const metaPath = join(work, `master-${key}.json`)
  let meta = null
  try { meta = JSON.parse(await readFile(metaPath, 'utf8')) } catch { /* not fitted yet */ }
  const present = await stat(dest).then((info) => info.isFile() && info.size > 0, () => false)
  const cacheHit = present
    && meta?.sourceSha === sourceSha
    && meta?.sourceFrames === sourceFrames
    && meta?.targetFrames === targetFrames
    && typeof meta?.sha256 === 'string'
  if (cacheHit && await sha256(dest) === meta.sha256) {
    return { path: dest, fitted: true, cached: true }
  }
  await mkdir(work, { recursive: true })
  const pad = Math.max(1, (targetFrames - sourceFrames) / 30 + 0.5)
  await runCommand(ffmpeg(), [
    '-nostdin', '-v', 'error', '-y', '-i', master, '-an',
    '-vf', `tpad=stop_mode=clone:stop_duration=${pad.toFixed(3)},trim=end_frame=${targetFrames},setpts=PTS-STARTPTS`,
    '-frames:v', String(targetFrames), '-r', '30',
    '-c:v', 'libx264', '-crf', '22', '-pix_fmt', 'yuv420p', '-preset', 'veryfast',
    dest,
  ], { signal })
  const frames = await probeFrameCount(dest, { signal })
  if (frames !== targetFrames) {
    await rm(dest, { force: true })
    throw new RenderError(`补齐 ${basename(master)} 到 ${targetFrames} 帧失败：得到 ${frames} 帧。`, 'FIT')
  }
  const digest = await sha256(dest)
  await writeFile(metaPath, JSON.stringify({ sourceSha, sourceFrames, targetFrames, frames, sha256: digest }, null, 2))
  return { path: dest, fitted: true, cached: false }
}

/**
 * Validate a chapter-local frame range. Ranges are half-open `[start, end)`,
 * so the output frame count is exactly `end - start`. Preview rendering fails
 * loudly on a bad or out-of-bounds range instead of letting ffmpeg pad it.
 */
export function validateChapterFrameRange(range, chapterFrames) {
  if (range === undefined || range === null) return null
  const total = Math.round(Number(chapterFrames))
  const startFrame = Number(range.startFrame)
  const endFrame = Number(range.endFrame)
  if (!(total > 0)) throw new RenderError(`章节帧数无效：${chapterFrames}。`, 'RENDER_RANGE')
  if (!Number.isInteger(startFrame) || !Number.isInteger(endFrame)) {
    throw new RenderError(`预览帧范围需要整数帧，当前 ${range.startFrame}–${range.endFrame}。`, 'RENDER_RANGE')
  }
  if (startFrame < 0 || endFrame <= startFrame) {
    throw new RenderError(`预览帧范围无效：${startFrame}–${endFrame}，起点必须非负且终点大于起点。`, 'RENDER_RANGE')
  }
  if (endFrame > total) {
    throw new RenderError(`预览帧范围 ${startFrame}–${endFrame} 越界：本章只有 ${total} 帧。`, 'RENDER_RANGE')
  }
  return { startFrame, endFrame, frames: endFrame - startFrame }
}

/**
 * Decide whether a preview window is worth rendering as a range.
 *
 * `chapterStartFrame` and the window are absolute timeline frames. The result
 * is chapter-local so it can be passed to HyperFrames for that chapter's film.
 * Returns null when the window covers more than half the chapter: a full
 * master then costs little more and can be reused by the other preview side.
 */
export function previewRangeFor({
  chapterFrames, chapterStartFrame = 0, windowStartFrame, windowEndFrame,
}) {
  const total = Math.round(Number(chapterFrames))
  const chapterStart = Math.round(Number(chapterStartFrame))
  const windowStart = Number(windowStartFrame)
  const windowEnd = Number(windowEndFrame)
  if (!(total > 0) || !Number.isFinite(chapterStart) || chapterStart < 0) {
    throw new RenderError('章节帧范围无效，无法规划预览窗口。', 'RENDER_RANGE')
  }
  if (!Number.isFinite(windowStart) || !Number.isFinite(windowEnd)) {
    throw new RenderError(`预览窗口 ${windowStartFrame}–${windowEndFrame} 不是有效帧范围。`, 'RENDER_RANGE')
  }
  const start = Math.max(Math.round(windowStart), chapterStart)
  const end = Math.min(Math.round(windowEnd), chapterStart + total)
  if (!(end > start)) {
    throw new RenderError(
      `预览窗口 ${windowStartFrame}–${windowEndFrame} 与章节 ${chapterStart}–${chapterStart + total} 没有交集。`,
      'RENDER_RANGE',
    )
  }
  const frames = end - start
  if (frames > total * PREVIEW_RANGE_RATIO) return null
  return {
    startFrame: start - chapterStart,
    endFrame: end - chapterStart,
    frames,
  }
}

/**
 * HyperFrames render arguments. A range is expressed in seconds and is
 * half-open; the CLI converts each end with `Math.round(seconds * fps)`.
 */
export function chapterRenderArgs({ output, range } = {}) {
  const args = [
    'render', '.', '-o', output, '-q', 'high', '--fps', String(PREVIEW_FPS), '--video-frame-format', 'png',
  ]
  if (range) {
    args.push('--start', String(range.startFrame / PREVIEW_FPS), '--end', String(range.endFrame / PREVIEW_FPS))
  }
  return args
}

/**
 * Normalize HyperFrames output for a chapter master.
 *
 * A full chapter keeps the historical tail clone, which absorbs the final
 * frame-timing gap. A range never pads: its raw picture is checked for missing
 * frames first, and a short raw is an error rather than a cloned tail.
 */
export function chapterMasterFilter(range) {
  return range
    ? 'fps=30'
    : 'fps=30,tpad=stop_mode=clone:stop_duration=0.15'
}

/**
 * Require a range's raw output to contain every requested frame.
 *
 * The final master is checked again after normalization, but by then a short
 * raw could already have been padded with repeated frames. This check runs on
 * the raw file so missing picture fails loudly. Extra raw frames are left to
 * the `-frames:v` trim that keeps the requested half-open window.
 */
export function verifyRangeRawFrames({ range, rawFrames, expected }) {
  const actual = Math.round(Number(rawFrames))
  if (!(actual >= expected)) {
    throw new RenderError(
      `帧范围 ${range?.startFrame}–${range?.endFrame} 的原始输出只有 ${rawFrames} 帧，少于 ${expected} 帧；已丢弃该片段。`,
      'RENDER_RANGE_FRAMES',
    )
  }
  return actual
}

/** Render and normalize one compiled chapter film into `master.mp4`. */
export async function renderChapterMaster({ work, frames, signal, onProgress, range }) {
  const film = join(work, 'film')
  const exact = validateChapterFrameRange(range, frames)
  // A range render gets its own name: it must never look like the chapter's
  // `master.mp4` and must never be written into the episode cache.
  const suffix = exact ? `-${exact.startFrame}-${exact.endFrame}` : ''
  const raw = join(work, `raw${suffix}.mp4`)
  const master = join(work, `master${suffix}.mp4`)
  const compiled = await stat(film).catch(() => null)
  if (!compiled?.isDirectory()) {
    throw new RenderError(`缺少已编译章节目录：${film}`, 'RENDER_INPUT')
  }
  onProgress?.(exact ? { phase: 'render', work, range: exact } : { phase: 'render', work })
  try {
    await hyperframes(chapterRenderArgs({ output: raw, range: exact }), {
      cwd: film, signal, timeout: 1_800_000,
    })
  } catch (error) {
    if (!exact) throw error
    throw new RenderError(
      `第 ${exact.startFrame}–${exact.endFrame} 帧预览渲染失败：${String(error?.message ?? error).slice(0, 300)}`,
      'RENDER_RANGE',
    )
  }
  const expected = exact ? exact.frames : frames
  if (exact) {
    // Prove the range's raw picture is complete before any normalization. If
    // HyperFrames produced fewer frames, padding would clone the tail and the
    // final count would look correct while the requested window is missing.
    verifyRangeRawFrames({ range: exact, rawFrames: await probeFrameCount(raw, { signal }), expected })
  }
  await runCommand(ffmpeg(), [
    '-nostdin', '-v', 'error', '-y', '-i', raw, '-an',
    '-vf', chapterMasterFilter(exact),
    '-frames:v', String(expected),
    '-c:v', 'libx264', '-crf', '22', '-pix_fmt', 'yuv420p', '-preset', 'medium',
    master,
  ], { signal })
  await rm(raw, { force: true })
  if (exact) {
    const actual = await probeFrameCount(master, { signal })
    if (actual !== expected) {
      await rm(master, { force: true })
      throw new RenderError(
        `帧范围 ${exact.startFrame}–${exact.endFrame} 应输出 ${expected} 帧，实际 ${actual} 帧；已丢弃该片段。`,
        'RENDER_RANGE_FRAMES',
      )
    }
  }
  return { master, sha256: await sha256(master), frames: expected, range: exact }
}

/**
 * Render all scenes, mix the soundtrack and write `out/成片.mp4`.
 * Returns `{scenes, frames, sha256, audio, archivedTo}`.
 */
export async function renderEpisode({ episodeDir, signal, onProgress, archive = true }) {
  const archivedTo = archive ? await archivePreviousDeliverables({ episodeDir }) : null
  if (archivedTo) onProgress?.({ phase: 'archive', path: relative(episodeDir, archivedTo) })
  const buildDir = join(episodeDir, 'build')
  const scenes = JSON.parse(await readFile(join(buildDir, 'scenes.json'), 'utf8'))
  const timeline = JSON.parse(await readFile(join(episodeDir, 'voice', 'build', 'timeline.json'), 'utf8'))
  const outDir = join(episodeDir, 'out')
  await mkdir(outDir, { recursive: true })
  const listing = []
  for (const scene of scenes) {
    signal?.throwIfAborted?.()
    const work = join(buildDir, scene.name)
    const master = join(work, 'master.mp4')
    let state = null
    try { state = JSON.parse(await readFile(join(work, 'master.json'), 'utf8')) } catch { /* no state */ }
    let reuse = Boolean(state && state.id === scene.id && await stat(master).then(() => true, () => false))
    if (reuse) reuse = await sha256(master) === state.sha256
    let usedMaster = master
    if (reuse) {
      // A reused master must also have the frame count the new scene needs.
      // `master.json` written before this check existed may not record it, so
      // probe once instead of assuming the old count is still right.
      const recordedFrames = state.frames === undefined || state.frames === null ? NaN : Number(state.frames)
      const sourceFrames = Number.isFinite(recordedFrames) && recordedFrames > 0
        ? recordedFrames
        : await probeFrameCount(master, { signal })
      if (Math.abs(sourceFrames - scene.frames) > 1) {
        // The chapter's own content no longer matches the scene at this length.
        // Padding several frames would put picture and sound out of sync, so
        // fall through to a fresh render instead of fitting.
        reuse = false
      } else if (sourceFrames !== scene.frames) {
        onProgress?.({ phase: 'fit', chapter: scene.name, from: sourceFrames, to: scene.frames })
        const fitted = await fitMasterFrames({
          master, work, sourceFrames, targetFrames: scene.frames, sourceSha: state.sha256, signal,
        })
        usedMaster = fitted.path
      } else {
        onProgress?.({ phase: 'reuse', chapter: scene.name })
      }
    }
    if (!reuse) {
      onProgress?.({ phase: 'render', chapter: scene.name })
      await mkdir(work, { recursive: true })
      const rendered = await renderChapterMaster({ work, frames: scene.frames, signal })
      state = { id: scene.id, sha256: rendered.sha256, frames: scene.frames }
      await writeFile(join(work, 'master.json'), JSON.stringify(state, null, 2))
    }
    // ffmpeg's concat demuxer wants forward slashes on every platform.
    listing.push(`file '${relative(buildDir, usedMaster).split('\\').join('/')}'`)
  }
  await writeFile(join(buildDir, 'concat.txt'), listing.join('\n') + '\n')

  const cues = JSON.parse(await readFile(join(buildDir, 'sounds.json'), 'utf8'))
  onProgress?.({ phase: 'mix' })
  // The mix phase owns a small film folder of its own: music and effects are
  // generated against the whole-episode timeline, not any chapter's copy.
  await mkdir(join(buildDir, 'film', 'assets'), { recursive: true })
  await mkdir(join(buildDir, 'voice', 'build'), { recursive: true })
  await writeFile(join(buildDir, 'voice', 'build', 'timeline.json'), JSON.stringify(timeline))
  await makeBgm({ work: buildDir, total: timeline.total, lines: timeline.lines, signal })
  await makeSfx({ work: buildDir, total: timeline.total, cues, signal })

  const duration = scenes.reduce((sum, scene) => sum + scene.frames, 0) / 30
  const filter = `[1:a][2:a][3:a]amix=inputs=3:weights=0.9 0.9 0.8:normalize=0,loudnorm=I=-14:TP=-2:LRA=11,alimiter=limit=0.71:attack=5:release=50:level=false:latency=true,aresample=48000,apad,atrim=duration=${duration}[a]`
  const temporary = join(buildDir, 'final.mp4')
  await runCommand(ffmpeg(), [
    '-nostdin', '-v', 'error', '-y',
    '-f', 'concat', '-safe', '1', '-i', join(buildDir, 'concat.txt'),
    '-i', join(episodeDir, 'voice', 'build', 'voice_full.wav'),
    '-i', join(buildDir, 'film', 'assets', 'music.wav'),
    '-i', join(buildDir, 'sfx.wav'),
    '-filter_complex', filter,
    '-map', '0:v:0', '-map', '[a]',
    '-c:v', 'copy', '-c:a', 'aac', '-ar', '48000', '-ac', '2', '-b:a', '192k',
    '-movflags', '+faststart', temporary,
  ], { signal, timeout: 900_000 })
  await rename(temporary, join(outDir, '成片.mp4'))
  const result = {
    frames: Math.round(duration * 30),
    sha256: await sha256(join(outDir, '成片.mp4')),
    scenes,
    archivedTo: archivedTo ? relative(episodeDir, archivedTo) : null,
  }
  await writeFile(join(buildDir, 'render.json'), JSON.stringify(result, null, 2))
  return result
}


/** A browser-sized proxy: the master can be far beyond the 80 MiB preview limit. */
export async function makePreview({ episodeDir, signal, onProgress }) {
  const source = join(episodeDir, 'out', '成片.mp4')
  const dest = join(episodeDir, 'out', '审片版.mp4')
  onProgress?.({ phase: 'preview', label: '生成审片版' })
  await runCommand(ffmpeg(), [
    '-nostdin', '-v', 'error', '-y', '-i', source,
    '-vf', 'scale=720:-2',
    '-c:v', 'libx264', '-crf', '30', '-preset', 'veryfast',
    '-c:a', 'aac', '-b:a', '96k', '-movflags', '+faststart',
    dest,
  ], { signal, timeout: 1_800_000 })
  return dest
}
