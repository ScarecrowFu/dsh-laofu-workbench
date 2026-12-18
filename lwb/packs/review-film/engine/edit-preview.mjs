/**
 * Local before/after preview for one sentence edit.
 *
 * The preview answers a narrow question: "if I change this sentence (and maybe
 * one shot's timing or number), what will the join sound and look like?" It
 * therefore renders only the chapter that changed and reuses every other
 * chapter master that still hashes to the same editorial fingerprint. Nothing
 * is written into the project: the compiled chapter, the fitted clips and the
 * mixed window audio all live in a temporary folder inside `outputDir`.
 *
 * The two clips carry picture (including the existing captions/animations) and
 * sound (voice, music and the chapter's registered effects). A text edit
 * without a new WAV uses a silence placeholder as long as the old sentence and
 * never plays the old words under the new text.
 *
 * Contract: `renderEditPreview({before, after, candidate, outputDir, voiceData,
 * signal, progress})` writes only `before.mp4` and `after.mp4` into a unique
 * `outputDir` and returns `{before: {start, duration}, after: {start, duration}}`
 * in seconds. The caller owns the directory name, run tracking and publishing.
 */

import { execFile } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import { lstat, mkdir, readFile, readdir, rename, rm, stat, writeFile } from 'node:fs/promises'
import { isAbsolute, relative, resolve, sep, join } from 'node:path'
import { promisify } from 'node:util'
import { autoMarksFor } from './automarks.mjs'
import { probeMedia, sha256File } from './assets.mjs'
import { computeFacts, fill } from './facts.mjs'
import { makeBgm, makeSfx, renderChapterMaster } from './render.mjs'
import {
  buildChapter, planChapter, readSavedChapter, reusableChapterTiming, runCommand,
} from './scene-compiler.mjs'
import { parseScript } from './script.mjs'
import { validateStoryboard } from './storyboard.mjs'
import {
  buildVoiceTimeline,
  chapterFrameBounds,
  encodeWav,
  parseWav,
  REQUIRED_RATE,
} from './timeline.mjs'

const execFileAsync = promisify(execFile)
const FPS = 30
const CONTEXT_SEC = 1.5
const NEXT_CHAPTER_SEC = 1.0
const MAX_VOICE_BYTES = 20 * 1024 * 1024
const PROXY_WIDTH = 1280
const PROXY_HEIGHT = 720
const BASE64 = /^[A-Za-z0-9+/]*={0,2}$/u

export class EditPreviewError extends Error {
  constructor(message, code = 'EDIT_PREVIEW') {
    super(message)
    this.name = 'EditPreviewError'
    this.code = code
  }
}

function ffmpeg() {
  return process.env.LWB_FFMPEG?.trim() || 'ffmpeg'
}

function ffprobe() {
  return process.env.LWB_FFPROBE?.trim() || 'ffprobe'
}

function round(value, digits = 3) {
  const factor = 10 ** digits
  return Math.round(value * factor) / factor
}

function isObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function inside(root, target) {
  const rel = relative(root, target)
  return rel === '' || (!rel.startsWith(`..${sep}`) && rel !== '..' && !isAbsolute(rel))
}

async function sha256(path) {
  return createHash('sha256').update(await readFile(path)).digest('hex')
}

function projectShape(project, label) {
  if (!isObject(project)) throw new EditPreviewError(`${label} 不是工程对象。`, 'EDIT_PREVIEW_INPUT')
  if (typeof project.dir !== 'string' || !project.dir.trim()) {
    throw new EditPreviewError(`${label} 缺少工程目录。`, 'EDIT_PREVIEW_INPUT')
  }
  return {
    dir: resolve(project.dir),
    episode: isObject(project.episode) ? project.episode : {},
    script: typeof project.script === 'string' ? project.script : '',
    facts: isObject(project.facts) ? project.facts : {},
    assets: isObject(project.assets) ? project.assets : {},
    storyboard: isObject(project.storyboard) ? project.storyboard : { shots: [] },
    lineIds: isObject(project.lineIds) ? project.lineIds : (isObject(project.episode?.lineIds) ? project.episode.lineIds : {}),
  }
}

/** Decode the optional single-sentence WAV and check the voice contract. */
export function decodeEditVoice(voiceData) {
  if (voiceData === undefined || voiceData === null || voiceData === '') return null
  if (typeof voiceData !== 'string') throw new EditPreviewError('voiceData 需要 base64 WAV 字符串。', 'EDIT_PREVIEW_VOICE')
  const payload = voiceData.replace(/^data:[^,]*,/u, '').replace(/\s+/gu, '')
  if (!payload || payload.length % 4 !== 0 || !BASE64.test(payload)) {
    throw new EditPreviewError('voiceData 不是有效的 base64。', 'EDIT_PREVIEW_VOICE')
  }
  if (payload.length > Math.ceil((MAX_VOICE_BYTES * 4) / 3) + 8) {
    throw new EditPreviewError('新配音超过 20 MiB。', 'EDIT_PREVIEW_VOICE')
  }
  const buffer = Buffer.from(payload, 'base64')
  if (buffer.length > MAX_VOICE_BYTES) throw new EditPreviewError('新配音超过 20 MiB。', 'EDIT_PREVIEW_VOICE')
  const wav = parseWav(buffer)
  if (wav.channels !== 1 || wav.bits !== 16 || wav.code !== 1) {
    throw new EditPreviewError('新配音需要 16bit 单声道 PCM WAV。', 'EDIT_PREVIEW_VOICE')
  }
  if (wav.rate !== REQUIRED_RATE) {
    throw new EditPreviewError(`新配音需要 24 kHz，当前 ${wav.rate} Hz。`, 'EDIT_PREVIEW_VOICE')
  }
  return { buffer, wav, duration: wav.frames / wav.rate }
}

/**
 * Decide what the edited sentence should sound like.
 *
 * - no text change and no new WAV: keep the original recording (shot-only edit)
 * - new WAV: use it, never the old word timings
 * - text changed without a WAV: silence for the old sentence's duration
 */
export function selectEditedVoice({ textChanged, voiceData, originalDuration }) {
  const decoded = decodeEditVoice(voiceData)
  if (decoded) return { mode: 'replacement', buffer: decoded.buffer, duration: decoded.duration, ignoreWords: true }
  if (!textChanged) return { mode: 'original', buffer: null, duration: null, ignoreWords: false }
  const seconds = Math.max(0.05, Number(originalDuration) || 0)
  const frames = Math.max(1, Math.round(seconds * REQUIRED_RATE))
  return { mode: 'silence', buffer: encodeWav(new Int16Array(frames), REQUIRED_RATE), duration: frames / REQUIRED_RATE, ignoreWords: true }
}

function findCandidateLine(rows, candidate, label) {
  const byId = typeof candidate?.lineId === 'string'
    ? rows.find((row) => row.stableId === candidate.lineId)
    : null
  if (byId) return byId
  const index = Number(candidate?.lineIndex)
  if (Number.isInteger(index)) {
    const byIndex = rows.find((row) => row.index === index)
    if (byIndex) return byIndex
  }
  throw new EditPreviewError(`${label}找不到要改的句子。`, 'EDIT_PREVIEW_LINE')
}

function parseSide(project, label, { validateShots = true } = {}) {
  let facts
  try {
    facts = computeFacts(project.facts)
  } catch (error) {
    throw new EditPreviewError(`${label}事实表有错误：${error.message}`, 'EDIT_PREVIEW_FACTS')
  }
  let parsed
  try {
    parsed = parseScript(project.script, {
      facts,
      pronounce: project.episode.pronounce ?? {},
      knownIds: project.lineIds,
    })
  } catch (error) {
    throw new EditPreviewError(`${label}稿件有错误：${error.message}`, 'EDIT_PREVIEW_SCRIPT')
  }
  let shots
  try {
    shots = fill(project.storyboard, facts).shots ?? []
  } catch (error) {
    throw new EditPreviewError(`${label}分镜有错误：${error.message}`, 'EDIT_PREVIEW_STORYBOARD')
  }
  if (!validateShots) return { facts, rows: parsed.rows, chapters: parsed.chapters, shots }
  const validation = validateStoryboard({ shots }, { rows: parsed.rows, assets: project.assets })
  const errors = validation.diagnostics.filter((item) => item.level === 'error')
  if (errors.length) throw new EditPreviewError(`${label}分镜有错误：${errors.map((item) => item.message).join('；')}`, 'EDIT_PREVIEW_INVALID')
  return { facts, rows: parsed.rows, chapters: parsed.chapters, shots }
}

/** When a text edit changes the stable id, the stored shots still name the old id. */
function remapEditedShotLines(storyboard, beforeLine, afterLine) {
  if (!beforeLine || !afterLine || beforeLine.stableId === afterLine.stableId) return storyboard
  if (!Array.isArray(storyboard?.shots)) return storyboard
  const shots = storyboard.shots.map((shot) => (
    isObject(shot) && shot.line === beforeLine.stableId
      ? { ...shot, line: afterLine.stableId }
      : shot
  ))
  return { ...storyboard, shots }
}

function chapterRowsForCompile(timeline, chapterIndex, startSeconds) {
  const sec = chapterIndex + 1
  return timeline.lines
    .filter((line) => line.sec === sec)
    .map((line) => ({
      ...line,
      start: round(line.start - startSeconds, 3),
      words: (line.words ?? []).map((word) => ({ w: word.w, t: round(word.t - startSeconds, 3) })),
    }))
}

function chapterShotsFor(storyboardShots, rows) {
  const ids = new Set(rows.map((row) => row.stable_id))
  return storyboardShots.filter((shot) => ids.has(shot.line))
}

function lastLineOfChapter(rows, chapterIndex) {
  const inChapter = rows.filter((row) => row.chapterIndex === chapterIndex)
  return inChapter[inChapter.length - 1] ?? null
}

/** Stable comparison so key insertion order does not fake a shot change. */
function sameJson(left, right) {
  const sort = (value) => {
    if (Array.isArray(value)) return value.map(sort)
    if (isObject(value)) {
      return Object.fromEntries(Object.keys(value).sort().map((key) => [key, sort(value[key])]))
    }
    return value
  }
  return JSON.stringify(sort(left)) === JSON.stringify(sort(right))
}

function anchorWindow({ timeline, bounds, line, rows, chapterIndex }) {
  const first = timeline.lines.find((item) => item.stable_id === line.stableId) ?? timeline.lines.find((item) => item.sec === chapterIndex + 1)
  if (!first) throw new EditPreviewError('新时间轴里找不到这一句。', 'EDIT_PREVIEW_TIMELINE')
  const last = lastLineOfChapter(rows, chapterIndex)
  const isLast = last ? last.stableId === line.stableId : false
  const start = Math.max(0, first.start - CONTEXT_SEC)
  let end = first.start + first.dur + CONTEXT_SEC
  if (isLast) {
    const next = bounds.find((item) => item.sec === chapterIndex + 2)
    if (next) end = Math.max(end, next.start + NEXT_CHAPTER_SEC)
    else end = Math.max(end, timeline.total)
  }
  end = Math.min(timeline.total, end)
  let startFrame = Math.max(0, Math.floor(start * FPS))
  let endFrame = Math.min(Math.round(timeline.total * FPS), Math.ceil(end * FPS))
  if (endFrame - startFrame < 2) {
    endFrame = Math.min(Math.round(timeline.total * FPS), startFrame + 2)
    if (endFrame - startFrame < 2) startFrame = Math.max(0, endFrame - 2)
  }
  if (endFrame <= startFrame) throw new EditPreviewError('选区太短，无法生成预览。', 'EDIT_PREVIEW_WINDOW')
  return {
    startFrame,
    endFrame,
    start: round(startFrame / FPS, 3),
    duration: round((endFrame - startFrame) / FPS, 3),
  }
}

/**
 * Asset probe without `analyzeEpisodeAssets`: that helper refreshes the
 * project's `build/media.json` and thumbnails, which a preview must not do.
 */
async function loadAssetInfo(project, referenced, signal) {
  let cached = {}
  try {
    cached = JSON.parse(await readFile(join(project.dir, 'build', 'media.json'), 'utf8'))
    if (!isObject(cached)) cached = {}
  } catch { /* probe below */ }
  const info = {}
  for (const alias of referenced) {
    const item = project.assets[alias]
    if (!isObject(item) || typeof item.file !== 'string') {
      throw new EditPreviewError(`素材「${alias}」没有登记文件。`, 'EDIT_PREVIEW_ASSET')
    }
    const file = resolve(project.dir, item.file)
    const fileStat = await stat(file).catch(() => null)
    if (!inside(project.dir, file) || !fileStat?.isFile()) {
      throw new EditPreviewError(`素材「${alias}」不存在或路径越界。`, 'EDIT_PREVIEW_ASSET')
    }
    const previous = cached[alias]
    // Match the analyzer's reuse rule: file name + size + mtime. A stale
    // contact sheet would put the wrong digest into the chapter fingerprint.
    const cacheValid = previous
      && previous.file === item.file
      && previous.sha256
      && Number(previous.size) === fileStat.size
      && Number(previous.mtimeMs) === fileStat.mtimeMs
    let record = cacheValid ? previous : null
    if (!record) {
      signal?.throwIfAborted?.()
      try {
        const sha = await sha256File(file)
        const probed = await probeMedia(file, { signal })
        const autoMarks = probed.kind === 'video' ? await autoMarksFor(file, probed, { signal, max: 40 }).catch(() => ({})) : {}
        record = { ...item, ...probed, sha256: sha, marks: item.marks ?? {}, autoMarks }
      } catch (error) {
        throw new EditPreviewError(`素材「${alias}」无法分析：${error.message}`, 'EDIT_PREVIEW_ASSET')
      }
    }
    info[alias] = { ...record, marks: item.marks ?? record.marks ?? {}, autoMarks: record.autoMarks ?? {} }
  }
  return info
}

async function readMaster(project, chapterName) {
  const work = join(project.dir, 'build', chapterName)
  const path = join(work, 'master.mp4')
  const info = await stat(path).catch(() => null)
  if (!info?.isFile()) return null
  let state = null
  try { state = JSON.parse(await readFile(join(work, 'master.json'), 'utf8')) } catch { /* no state */ }
  if (!state?.id || !state?.sha256) return null
  let frames = Number(state.frames)
  if (!Number.isFinite(frames) || frames <= 0) {
    try {
      const { stdout } = await execFileAsync(ffprobe(), [
        '-v', 'error', '-select_streams', 'v:0', '-count_frames',
        '-show_entries', 'stream=nb_read_frames', '-of', 'default=nokey=1:noprint_wrappers=1', path,
      ], { encoding: 'utf8', windowsHide: true })
      frames = Number(String(stdout).trim())
    } catch { return null }
  }
  if (!Number.isFinite(frames) || frames <= 0) return null
  if (await sha256(path) !== state.sha256) return null
  return { path, id: state.id, sha256: state.sha256, frames, work }
}

function outputDirectory(outputDir, projectDirs) {
  if (typeof outputDir !== 'string' || !outputDir.trim() || !isAbsolute(outputDir)) {
    throw new EditPreviewError('outputDir 需要绝对路径。', 'EDIT_PREVIEW_PATH')
  }
  const dir = resolve(outputDir)
  if (dir === resolve('/') || dir === resolve(process.env.HOME ?? '/') || dir.length < 4) {
    throw new EditPreviewError('outputDir 不能是根目录或用户目录。', 'EDIT_PREVIEW_PATH')
  }
  for (const root of projectDirs) {
    if (inside(root, dir)) {
      throw new EditPreviewError('outputDir 不能位于本期工程目录内。', 'EDIT_PREVIEW_PATH')
    }
  }
  return dir
}

async function prepareOutputDirectory(dir) {
  const info = await lstat(dir).catch(() => null)
  if (info?.isSymbolicLink()) throw new EditPreviewError('outputDir 不能是符号链接。', 'EDIT_PREVIEW_PATH')
  if (info && !info.isDirectory()) throw new EditPreviewError('outputDir 不是目录。', 'EDIT_PREVIEW_PATH')
  if (info) {
    const entries = await readdir(dir)
    if (entries.length > 0) throw new EditPreviewError('outputDir 必须是新目录或空目录。', 'EDIT_PREVIEW_PATH')
  } else {
    await mkdir(dir, { recursive: true, mode: 0o700 })
  }
}

/**
 * Reuse a rendered chapter only when the current editorial content still hashes
 * to the picture that was rendered. Exported for tests: the choice between a
 * fresh picture, the master's saved relative timing and a simplified fixture's
 * recomputed mapping is the behavior this function exists to prove.
 */
export async function ensureChapterMaster({
  side, chapterIndex, project, timeline, bounds, storyboardShots, assetInfo,
  affected, reuseSource, freshMasters, workRoot, signal, progress,
}) {
  const bound = bounds.find((item) => item.sec === chapterIndex + 1)
  if (!bound) throw new EditPreviewError(`${side} 第 ${chapterIndex + 1} 章不存在。`, 'EDIT_PREVIEW_CHAPTER')
  const compileRows = chapterRowsForCompile(timeline, chapterIndex, bound.start)
  const compileShots = chapterShotsFor(storyboardShots, compileRows)
  // A fresh master from this run's other side is just as good as one on disk:
  // the before side may have rendered it because the project had no cache yet.
  // It stays inside this preview's temporary tree and is never trusted later.
  // Prefer it, and use only the rows and frame count it was compiled from.
  const fresh = freshMasters?.get(chapterIndex + 1) ?? null
  let saved = null
  if (fresh) {
    saved = { path: fresh.path, id: fresh.id, frames: fresh.frames, rows: fresh.rows }
  } else {
    const master = await readMaster(project, bound.name)
    if (master) {
      // The master's own saved timeline is the only rows that produced this
      // picture. Recomputing them from the current frame-aligned boundary can
      // move an untouched chapter by a few milliseconds, which lands in the
      // fingerprint even though the content is identical.
      const disk = await readSavedChapter(project.dir, chapterIndex + 1)
      if (disk && Math.round(Number(disk.frames)) === Math.round(Number(master.frames))) {
        saved = { path: master.path, id: master.id, frames: disk.frames, rows: disk.rows }
      } else if (reuseSource?.rows) {
        // Simplified fixtures may not have a finished build tree. Fall back to
        // the mapping this run computed; the full fingerprint still decides.
        saved = { path: master.path, id: master.id, frames: master.frames, rows: reuseSource.rows }
      }
    }
  }

  if (!affected && saved) {
    // Only the chapter's frame-aligned start may have moved. Validate the
    // current mapping against the saved one first, then require the full
    // fingerprint to match the already-rendered master.
    const standIn = reusableChapterTiming({
      current: { rows: compileRows, frames: bound.frames },
      saved: { rows: saved.rows, frames: saved.frames },
    })
    if (standIn) {
      const probe = await planChapter({
        episodeDir: project.dir,
        index: chapterIndex + 1,
        rows: standIn.rows,
        frames: standIn.frames,
        shots: compileShots,
        accent: project.episode.accent,
        cuts: project.episode.cuts ?? {},
        assetInfo,
      })
      if (probe.version === saved.id) {
        progress?.({ phase: 'chapter', side, chapter: bound.name, action: 'reuse' })
        // The probe's cues describe the same content that produced this
        // picture; a chapter proved unchanged never reads a saved sounds.json.
        return {
          master: saved.path,
          frames: saved.frames,
          sounds: probe.sounds,
          reused: true,
          id: saved.id,
        }
      }
    }
  }

  signal?.throwIfAborted?.()
  progress?.({ phase: 'chapter', side, chapter: bound.name, action: 'compile' })
  const buildRoot = join(workRoot, side)
  const built = await buildChapter({
    episodeDir: project.dir,
    index: chapterIndex + 1,
    rows: compileRows,
    frames: bound.frames,
    shots: compileShots,
    accent: project.episode.accent,
    cuts: project.episode.cuts ?? {},
    assetInfo,
    signal,
    buildRoot,
  })
  const work = join(buildRoot, bound.name)
  const rendered = await renderChapterMaster({ work, frames: bound.frames, signal, onProgress: (update) => progress?.({ ...update, side }) })
  await writeFile(join(work, 'master.json'), JSON.stringify({ id: built.id, sha256: rendered.sha256, frames: bound.frames }, null, 2))
  // Offer this picture to the other side of the same preview. Its rows are the
  // ones it was compiled from, so the saved-mapping check still applies.
  freshMasters?.set(chapterIndex + 1, { path: rendered.master, id: built.id, frames: bound.frames, rows: compileRows })
  return { master: rendered.master, frames: bound.frames, sounds: built.sounds, reused: false, id: built.id }
}

async function extractSegment({ source, localStartFrame, frames, dest, signal }) {
  const pad = Math.max(0.2, frames / FPS + 0.2)
  await runCommand(ffmpeg(), [
    '-nostdin', '-v', 'error', '-y', '-i', source,
    '-vf', [
      `tpad=stop_mode=clone:stop_duration=${pad.toFixed(3)}`,
      `trim=start_frame=${localStartFrame}:end_frame=${localStartFrame + frames}`,
      'setpts=PTS-STARTPTS',
      `scale=${PROXY_WIDTH}:${PROXY_HEIGHT}:force_original_aspect_ratio=decrease`,
      `pad=${PROXY_WIDTH}:${PROXY_HEIGHT}:(ow-iw)/2:(oh-ih)/2:color=0x0e0e0c`,
      'fps=30',
      'setsar=1',
    ].join(','),
    '-frames:v', String(frames),
    '-an',
    '-c:v', 'libx264', '-crf', '20', '-preset', 'veryfast', '-pix_fmt', 'yuv420p',
    dest,
  ], { signal })
}

async function readVoiceBuffer(project, line, override) {
  if (override?.buffer) return override.buffer
  const path = join(project.dir, 'voice', `${line.stable_id}.wav`)
  try {
    return await readFile(path)
  } catch {
    throw new EditPreviewError(`缺少配音 voice/${line.stable_id}.wav，无法生成预览。`, 'EDIT_PREVIEW_VOICE')
  }
}

function pcmSamples(buffer) {
  const wav = parseWav(buffer)
  return {
    wav,
    samples: new Int16Array(buffer.buffer, buffer.byteOffset + wav.data.offset, wav.frames),
  }
}

function buildWindowVoice({ lines, windowStart, windowEnd, readBuffer }) {
  const frames = Math.max(1, Math.round((windowEnd - windowStart) * REQUIRED_RATE))
  const out = new Int32Array(frames)
  for (const line of lines) {
    const start = Number(line.start)
    const dur = Number(line.dur)
    if (!Number.isFinite(start) || !Number.isFinite(dur)) continue
    if (start >= windowEnd || start + dur <= windowStart) continue
    const buffer = readBuffer(line)
    if (!buffer) continue
    const { samples } = pcmSamples(buffer)
    const dest = Math.round((start - windowStart) * REQUIRED_RATE)
    for (let i = 0; i < samples.length; i += 1) {
      const at = dest + i
      if (at < 0) continue
      if (at >= frames) break
      out[at] += samples[i]
    }
  }
  const pcm = new Int16Array(frames)
  for (let i = 0; i < frames; i += 1) {
    pcm[i] = Math.max(-32768, Math.min(32767, out[i]))
  }
  return encodeWav(pcm, REQUIRED_RATE)
}

/**
 * Absolute sound cues for the chapters actually rendered into this window.
 *
 * `renderSide` only builds a master for bounds that intersect the preview
 * window, so a long episode leaves the other chapters out of `chapterMasters`.
 * Iterating the rendered masters (and skipping absent bounds) keeps a cue free
 * of any dependency on chapters the preview never touched.
 */
export function chapterWindowCues(bounds, chapterMasters) {
  const cues = []
  for (const bound of bounds) {
    const chapter = chapterMasters.get(bound.sec)
    if (!chapter) continue
    for (const [time, sound] of chapter.sounds ?? []) cues.push([bound.start + time, sound])
  }
  return cues
}

function windowCues(cues, windowStart, windowEnd) {
  return cues
    .filter(([time, sound]) => typeof sound === 'string' && Number(time) >= windowStart - 1e-6 && Number(time) < windowEnd)
    .map(([time, sound]) => [round(Number(time) - windowStart, 3), sound])
    .sort((left, right) => left[0] - right[0])
}

function concatLine(path) {
  const normalized = String(path).split('\\').join('/')
  return `file '${normalized.replace(/'/gu, "'\\''")}'`
}

async function encodePreviewClip({ segments, voicePath, musicPath, sfxPath, duration, dest, signal }) {
  const listPath = `${dest}.txt`
  await writeFile(listPath, segments.map(concatLine).join('\n') + '\n')
  const filter = [
    '[1:a]aresample=48000,pan=stereo|c0=c0|c1=c0[va]',
    `[2:a][3:a][va]amix=inputs=3:weights=0.9 0.9 0.8:normalize=0,alimiter=limit=0.71:attack=5:release=50:level=false:latency=true,apad,atrim=duration=${duration.toFixed(3)}[a]`,
  ].join(';')
  await runCommand(ffmpeg(), [
    '-nostdin', '-v', 'error', '-y',
    '-f', 'concat', '-safe', '0', '-i', listPath,
    '-i', voicePath,
    '-i', musicPath,
    '-i', sfxPath,
    '-filter_complex', filter,
    '-map', '0:v:0', '-map', '[a]',
    '-c:v', 'copy', '-c:a', 'aac', '-ar', '48000', '-ac', '2', '-b:a', '96k',
    '-movflags', '+faststart', dest,
  ], { signal, timeout: 300_000 })
  await rm(listPath, { force: true })
}

async function renderSide({
  side, project, timeline, bounds, storyboardShots, assetInfo, window, affected,
  reuseSource, freshMasters, voiceOverrides = {}, workRoot, outputDir, signal, progress,
}) {
  const chapterMasters = new Map()
  const segments = []
  for (const bound of bounds) {
    const start = Math.max(window.startFrame, bound.startFrame)
    const end = Math.min(window.endFrame, bound.endFrame)
    if (end <= start) continue
    if (!chapterMasters.has(bound.sec)) {
      const chapterIndex = bound.sec - 1
      chapterMasters.set(bound.sec, await ensureChapterMaster({
        side,
        chapterIndex,
        project: project.project,
        timeline,
        bounds,
        storyboardShots,
        assetInfo,
        affected: affected.has(chapterIndex),
        reuseSource: reuseSource?.(chapterIndex) ?? null,
        freshMasters,
        workRoot,
        signal,
        progress,
      }))
    }
    const chapter = chapterMasters.get(bound.sec)
    const localStart = start - bound.startFrame
    const frames = end - start
    const dest = join(workRoot, side, `segment-${bound.name}-${localStart}-${frames}.mp4`)
    await mkdir(join(workRoot, side), { recursive: true })
    await extractSegment({ source: chapter.master, localStartFrame: localStart, frames, dest, signal })
    segments.push({ path: dest, chapter, bound, localStart, frames })
  }
  if (!segments.length) throw new EditPreviewError(`${side} 预览没有可用画面。`, 'EDIT_PREVIEW_WINDOW')

  const windowStart = window.startFrame / FPS
  const windowEnd = window.endFrame / FPS
  const duration = windowEnd - windowStart
  const voiceBuffers = new Map()
  for (const line of timeline.lines) {
    if (line.start >= windowEnd || line.start + line.dur <= windowStart) continue
    signal?.throwIfAborted?.()
    voiceBuffers.set(line.stable_id, await readVoiceBuffer(project.project, line, voiceOverrides[line.stable_id]))
  }
  const voicePath = join(workRoot, side, 'voice.wav')
  await mkdir(join(workRoot, side), { recursive: true })
  await writeFile(voicePath, buildWindowVoice({
    lines: timeline.lines,
    windowStart,
    windowEnd,
    readBuffer: (line) => voiceBuffers.get(line.stable_id) ?? null,
  }))

  const audioWork = join(workRoot, side, 'audio')
  await mkdir(join(audioWork, 'film', 'assets'), { recursive: true })
  const musicLines = timeline.lines.map((line) => ({ start: line.start - windowStart, dur: line.dur }))
  await makeBgm({ work: audioWork, total: duration, lines: musicLines, signal })
  const absoluteCues = project.cuesFor ? project.cuesFor(chapterMasters) : (project.cues ?? [])
  const cues = windowCues(absoluteCues, windowStart, windowEnd)
  await makeSfx({ work: audioWork, total: duration, cues, signal })

  const temporary = join(workRoot, side, 'clip.mp4')
  await encodePreviewClip({
    segments: segments.map((segment) => segment.path),
    voicePath,
    musicPath: join(audioWork, 'film', 'assets', 'music.wav'),
    sfxPath: join(audioWork, 'sfx.wav'),
    duration,
    dest: temporary,
    signal,
  })
  signal?.throwIfAborted?.()
  const finalPath = join(outputDir, `${side}.mp4`)
  await rename(temporary, finalPath)
  return {
    ...window,
    path: finalPath,
    reused: segments.filter((segment) => segment.chapter.reused).map((segment) => segment.bound.name),
    compiled: segments.filter((segment) => !segment.chapter.reused).map((segment) => segment.bound.name),
  }
}

/**
 * @param {object} input
 * @param {object} input.before - `store.readProject` shape for the current project.
 * @param {object} input.after - same shape with the staged script/storyboard.
 * @param {object} input.candidate - staged edit (lineId, chapterIndex, lineIndex, shotIndex, ...).
 * @param {string} input.outputDir - fresh, unique directory; only two mp4s are written.
 * @param {string|null} [input.voiceData] - base64 24 kHz mono PCM16 WAV.
 * @returns {Promise<{before: {start:number,duration:number}, after:{start:number,duration:number}}>}
 */
export async function renderEditPreview({
  before, after, candidate, outputDir, voiceData, signal, progress,
}) {
  if (!isObject(candidate)) throw new EditPreviewError('candidate 必须存在。', 'EDIT_PREVIEW_INPUT')
  const left = projectShape(before, 'before')
  const right = projectShape(after, 'after')
  if (left.dir !== right.dir) throw new EditPreviewError('before 和 after 必须指向同一个原工程目录。', 'EDIT_PREVIEW_INPUT')

  const beforeParsed = parseSide(left, '原稿')
  let afterProject = right
  // Parse the rows first: a text edit can change the derived stable id before
  // the stored storyboard is updated, and validating that intermediate state
  // would report a phantom missing shot.
  let afterParsed = parseSide(afterProject, '改后稿', { validateShots: false })
  const beforeLine = findCandidateLine(beforeParsed.rows, candidate, '原稿')
  let afterLine = findCandidateLine(afterParsed.rows, candidate, '改后稿')
  if (beforeLine.chapterIndex !== Number(candidate.chapterIndex)) {
    throw new EditPreviewError('candidate.chapterIndex 与原稿句子不一致。', 'EDIT_PREVIEW_LINE')
  }
  const remapped = remapEditedShotLines(afterProject.storyboard, beforeLine, afterLine)
  if (remapped !== afterProject.storyboard) {
    afterProject = { ...afterProject, storyboard: remapped }
  }
  // Validate exactly the staged project that the preview will render.
  afterParsed = parseSide(afterProject, '改后稿')
  afterLine = findCandidateLine(afterParsed.rows, candidate, '改后稿')

  const chapterIndex = Number(beforeLine.chapterIndex)
  const textChanged = beforeLine.text !== afterLine.text
  const beforeShots = beforeParsed.shots
  const afterShots = afterParsed.shots

  // Every chapter whose text or shots changed must be compiled. Decide this
  // before placing the timeline so an affected chapter uses its new absolute
  // audio times while untouched chapters keep their original relative timing.
  const chapterAffected = new Set([chapterIndex])
  for (let index = 0; index < Math.max(beforeShots.length, afterShots.length); index += 1) {
    if (sameJson(beforeShots[index], afterShots[index])) continue
    const shot = afterShots[index] ?? beforeShots[index]
    const row = afterParsed.rows.find((item) => item.stableId === shot?.line)
      ?? beforeParsed.rows.find((item) => item.stableId === shot?.line)
    if (row) chapterAffected.add(row.chapterIndex)
  }
  const shotIndex = Number(candidate.shotIndex)
  if (Number.isInteger(shotIndex) && afterShots[shotIndex - 1]) {
    const shot = afterShots[shotIndex - 1]
    const row = afterParsed.rows.find((item) => item.stableId === shot.line)
    if (row) chapterAffected.add(row.chapterIndex)
  }

  const dir = outputDirectory(outputDir, [left.dir, right.dir])
  await prepareOutputDirectory(dir)
  const workRoot = join(dir, `.work-${randomUUID()}`)
  // No recursive creation and no reuse: the random name must not already exist,
  // so a planted symlink cannot redirect the temporary writes.
  await mkdir(workRoot, { mode: 0o700 })

  try {
    progress?.({ phase: 'plan', chapter: chapterIndex + 1 })
    signal?.throwIfAborted?.()

    // Rebuild the current side from its voice files instead of trusting a
    // saved timeline: a script or WAV change after the last render must not
    // let a stale chapter fingerprint pass as a cache hit.
    const beforeTimeline = await buildVoiceTimeline({
      episodeDir: left.dir,
      rows: beforeParsed.rows,
      episode: left.episode,
      signal,
      buildDir: join(workRoot, 'before-voice'),
      copyLines: false,
      writeFullTrack: false,
    })
    const beforeBounds = chapterFrameBounds(beforeTimeline.lines, beforeTimeline.total)
    const beforeChapter = beforeBounds.find((item) => item.sec === chapterIndex + 1)
    if (!beforeChapter) throw new EditPreviewError('原稿章节边界缺失。', 'EDIT_PREVIEW_CHAPTER')
    const beforeTimelineLine = beforeTimeline.lines.find((line) => line.stable_id === beforeLine.stableId)
    if (!beforeTimelineLine) throw new EditPreviewError('原稿配音时间轴里找不到这一句。', 'EDIT_PREVIEW_TIMELINE')

    const selected = selectEditedVoice({
      textChanged,
      voiceData,
      originalDuration: beforeTimelineLine.dur,
    })
    const voiceOverrides = selected.mode === 'original'
      ? {}
      : { [afterLine.stableId]: { buffer: selected.buffer, ignoreWords: true } }
    const afterTimeline = await buildVoiceTimeline({
      episodeDir: left.dir,
      rows: afterParsed.rows,
      episode: right.episode,
      signal,
      buildDir: join(workRoot, 'after-voice'),
      voiceOverrides,
      copyLines: false,
      writeFullTrack: false,
    })
    const afterBounds = chapterFrameBounds(afterTimeline.lines, afterTimeline.total)
    const afterChapter = afterBounds.find((item) => item.sec === chapterIndex + 1)
    if (!afterChapter) throw new EditPreviewError('改后稿章节边界缺失。', 'EDIT_PREVIEW_CHAPTER')

    // Unchanged chapters are placed at the new frame-aligned boundary with
    // their original chapter-relative timing. That keeps the reused master in
    // exact sync while the gap before the chapter absorbs the boundary shift.
    const placedAfterLines = []
    for (const line of afterTimeline.lines) {
      const sec = line.sec
      const secIndex = sec - 1
      const originalBound = beforeBounds.find((item) => item.sec === sec)
      const afterBound = afterBounds.find((item) => item.sec === sec)
      if (!afterBound) continue
      if (chapterAffected.has(secIndex) || !originalBound) {
        placedAfterLines.push(line)
        continue
      }
      const originalLine = beforeTimeline.lines.find((item) => item.stable_id === line.stable_id)
      if (!originalLine) {
        // A stable id change in an otherwise untouched chapter is not a safe
        // reuse: compile that chapter from the after timeline instead.
        chapterAffected.add(secIndex)
        placedAfterLines.push(line)
        continue
      }
      const start = round(afterBound.start + (originalLine.start - originalBound.start), 6)
      const shift = start - line.start
      placedAfterLines.push({
        ...line,
        start,
        words: (line.words ?? []).map((word) => ({ w: word.w, t: round(word.t + shift, 3) })),
        file: originalLine.file,
      })
    }
    const afterPlaced = { ...afterTimeline, lines: placedAfterLines }

    const beforeWindow = anchorWindow({
      timeline: beforeTimeline,
      bounds: beforeBounds,
      line: beforeLine,
      rows: beforeParsed.rows,
      chapterIndex,
    })
    const afterWindow = anchorWindow({
      timeline: afterPlaced,
      bounds: afterBounds,
      line: afterLine,
      rows: afterParsed.rows,
      chapterIndex,
    })

    const referenced = new Set()
    for (const shot of [...beforeShots, ...afterShots]) {
      for (const source of shot?.sources ?? []) {
        if (typeof source === 'string') referenced.add(source)
        else if (source && typeof source.id === 'string') referenced.add(source.id)
      }
    }
    const assetInfo = await loadAssetInfo(left, referenced, signal)

    // Chapters rendered for one side can serve the other side of the same
    // preview when their picture fingerprint matches. Scoped to this call:
    // nothing here is trusted across previews.
    const freshMasters = new Map()

    const beforeSide = await renderSide({
      side: 'before',
      project: {
        project: left,
        // Every chapter master carries its own cue list: a compiled chapter
        // contributes the fresh one, a reused chapter the probe that proved it.
        cuesFor: (chapterMasters) => chapterWindowCues(beforeBounds, chapterMasters),
      },
      timeline: beforeTimeline,
      bounds: beforeBounds,
      storyboardShots: beforeShots,
      assetInfo,
      window: beforeWindow,
      affected: new Set(),
      reuseSource: (index) => {
        const bound = beforeBounds.find((item) => item.sec === index + 1)
        return bound ? { rows: chapterRowsForCompile(beforeTimeline, index, bound.start), frames: bound.frames } : null
      },
      freshMasters,
      workRoot,
      outputDir: dir,
      signal,
      progress,
    })

    // The after side compiles the edited chapter and reuses the rest only when
    // the original master's fingerprint still matches the staged content.
    const afterSide = await renderSide({
      side: 'after',
      project: { project: left, cuesFor: (chapterMasters) => chapterWindowCues(afterBounds, chapterMasters) },
      timeline: afterPlaced,
      bounds: afterBounds,
      storyboardShots: afterShots,
      assetInfo,
      window: afterWindow,
      affected: chapterAffected,
      voiceOverrides,
      reuseSource: (index) => {
        const originalBound = beforeBounds.find((item) => item.sec === index + 1)
        if (!originalBound) return null
        return {
          rows: chapterRowsForCompile(beforeTimeline, index, originalBound.start),
          frames: originalBound.frames,
        }
      },
      freshMasters,
      workRoot,
      outputDir: dir,
      signal,
      progress,
    })
    // Both clips are fully written at this point; a failure above removed
    // them in the catch so the caller never sees half a pair.
    return {
      before: { start: beforeSide.start, duration: beforeSide.duration },
      after: { start: afterSide.start, duration: afterSide.duration },
    }
  } catch (error) {
    await rm(join(dir, 'before.mp4'), { force: true }).catch(() => {})
    await rm(join(dir, 'after.mp4'), { force: true }).catch(() => {})
    throw error
  } finally {
    await rm(workRoot, { recursive: true, force: true }).catch(() => {})
  }
}

export default renderEditPreview