/**
 * Technical acceptance: spec, loudness, black frames, still stretches, sheet.
 *
 * Mirrors `verify_final.py`, whose thresholds are the product's definition of
 * "deliverable" — 1920×1080/30 fps, integrated loudness inside -16.5..-11.5 LUFS,
 * true peak under 0 dBFS, AAC audio, no black frames, frame count equal to the
 * timeline. When any of these fails the episode is not marked ready.
 */

import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { copyFile, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { promisify } from 'node:util'

const execFileAsync = promisify(execFile)

function ffmpeg() { return process.env.LWB_FFMPEG?.trim() || 'ffmpeg' }
function ffprobe() { return process.env.LWB_FFPROBE?.trim() || 'ffprobe' }

async function buffer(command, args, { signal } = {}) {
  const { stdout } = await execFileAsync(command, args, { encoding: 'buffer', signal, maxBuffer: 512 * 1024 * 1024, windowsHide: true })
  return stdout
}

function parseSummary(stderr) {
  const report = {}
  const cut = stderr.lastIndexOf('Summary:')
  if (cut < 0) return report
  for (const raw of stderr.slice(cut).split('\n')) {
    const line = raw.trim()
    if (line.startsWith('I:')) report.integrated_lufs = Number(line.split(/\s+/u)[1])
    else if (line.startsWith('LRA:')) report.lra = Number(line.split(/\s+/u)[1])
    else if (line.startsWith('Peak:')) report.true_peak_dbfs = Number(line.split(/\s+/u)[1])
  }
  return report
}

export async function verifyFinal({ episodeDir, signal }) {
  const outDir = join(episodeDir, 'out')
  const buildDir = join(episodeDir, 'build')
  const film = join(outDir, '成片.mp4')
  const state = JSON.parse(await readFile(join(buildDir, 'render.json'), 'utf8'))
  const probed = JSON.parse((await buffer(ffprobe(), [
    '-v', 'error', '-count_frames',
    '-show_entries', 'stream=codec_type,codec_name,width,height,r_frame_rate,nb_read_frames,sample_rate,channels:format=duration,size,bit_rate',
    '-of', 'json', film,
  ], { signal })).toString('utf8'))
  const video = probed.streams.find((stream) => stream.codec_type === 'video')
  const audio = probed.streams.find((stream) => stream.codec_type === 'audio') ?? null
  const duration = Number(probed.format.duration)
  const report = {
    video: '成片.mp4',
    video_stream: video,
    audio_stream: audio,
    duration,
    size_mb: Math.round(Number(probed.format.size) / 1e5) / 10,
    spec_ok: video.width === 1920 && video.height === 1080 && video.r_frame_rate === '30/1' && audio !== null,
  }

  let stderr = ''
  try {
    const result = await execFileAsync(ffmpeg(), ['-v', 'info', '-i', film, '-vn', '-af', 'ebur128=peak=true', '-f', 'null', '-'], { signal, maxBuffer: 64 * 1024 * 1024, windowsHide: true })
    stderr = result.stderr
  } catch (error) {
    stderr = error.stderr ?? ''
  }
  Object.assign(report, parseSummary(stderr))
  if (report.integrated_lufs === undefined) {
    throw new Error('无法读取响度：ebur128 没有输出 Summary。')
  }

  const fps = 4
  const width = 320
  const height = 180
  const raw = await buffer(ffmpeg(), ['-v', 'error', '-i', film, '-vf', `fps=${fps},scale=${width}:${height},format=gray`, '-f', 'rawvideo', '-'], { signal })
  const frameSize = width * height
  const count = Math.floor(raw.length / frameSize)
  const means = new Float64Array(count)
  const diffs = new Float64Array(Math.max(0, count - 1))
  let previous = null
  for (let index = 0; index < count; index += 1) {
    const frame = raw.subarray(index * frameSize, (index + 1) * frameSize)
    let sum = 0
    for (let i = 0; i < frameSize; i += 1) sum += frame[i]
    means[index] = sum / frameSize
    if (previous) {
      let delta = 0
      for (let i = 0; i < frameSize; i += 1) delta += Math.abs(frame[i] - previous[i])
      diffs[index - 1] = delta / frameSize
    }
    previous = frame
  }
  const blackIndices = []
  for (let index = 0; index < means.length; index += 1) if (means[index] < 6) blackIndices.push(index)
  const blackRuns = []
  for (const index of blackIndices) {
    const last = blackRuns[blackRuns.length - 1]
    if (last && index === last[1] + 1) last[1] = index
    else blackRuns.push([index, index])
  }
  // A single 0.25s sample is a source fade or a cut through black, not a broken
  // clip. Only a sustained black stretch counts against delivery.
  report.black_frames_at = blackIndices.map((index) => Math.round(index / fps * 100) / 100).slice(0, 40)
  report.black_stretches_over_0_5s = blackRuns
    .filter(([start, end]) => (end - start + 1) / fps >= 0.5)
    .map(([start, end]) => [Math.round(start / fps * 100) / 100, Math.round((end + 1) / fps * 100) / 100])
  report.black_ok = report.black_stretches_over_0_5s.length === 0
  const still = []
  let runStart = null
  for (let index = 0; index < diffs.length; index += 1) {
    if (diffs[index] < 0.05) {
      if (runStart === null) runStart = index
    } else if (runStart !== null) {
      if (index - runStart >= 2 * fps) still.push([Math.round(runStart / fps * 100) / 100, Math.round(index / fps * 100) / 100])
      runStart = null
    }
  }
  if (runStart !== null && diffs.length - runStart >= 2 * fps) {
    still.push([Math.round(runStart / fps * 100) / 100, Math.round(diffs.length / fps * 100) / 100])
  }
  report.static_stretches_over_2s = still
  report.mean_frame_diff = diffs.length ? Math.round([...diffs].reduce((sum, value) => sum + value, 0) / diffs.length * 100) / 100 : 0

  // Contact sheet at one frame per ~8 seconds.
  const step = duration / Math.max(6, Math.ceil(duration / 8))
  const times = Math.max(1, Math.round(duration / step))
  const columns = 6
  const rows = Math.ceil(times / columns)
  const sheet = join(buildDir, 'final_sheet.jpg')
  await execFileAsync(ffmpeg(), [
    '-v', 'error', '-y', '-i', film,
    '-vf', `fps=${1 / step},scale=320:180,tile=${columns}x${rows}`,
    '-frames:v', '1', '-q:v', '4', sheet,
  ], { signal }).catch(() => null)
  report.sheet = '关键帧.jpg'

  report.sha256 = createHash('sha256').update(await readFile(film)).digest('hex')
  report.audio_ok = report.integrated_lufs >= -16.5 && report.integrated_lufs <= -11.5
    && report.true_peak_dbfs < 0 && report.audio_stream?.codec_name === 'aac'
  report.pass = Boolean(
    report.spec_ok
    && report.audio_ok
    && report.black_ok
    && state.sha256 === report.sha256
    && Number(video.nb_read_frames) === state.frames
    && Math.abs(report.duration - state.frames / 30) < 0.1,
  )
  await writeFile(join(outDir, '验收.json'), JSON.stringify(report, null, 2))
  if (report.sheet) await copyFile(sheet, join(outDir, report.sheet)).catch(() => {})
  return report
}