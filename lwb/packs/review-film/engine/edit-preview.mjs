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
 * Contract: `renderEditPreview({before, after, candidate, outputDir, cacheDir,
 * voiceData, signal, progress})` writes only `before.mp4` and `after.mp4` into
 * a unique `outputDir` and returns `{before: {start, duration}, after:
 * {start, duration}}` in seconds. The caller owns the directory name, run
 * tracking and publishing. `cacheDir` is optional: when given, the untouched
 * before clip may be reused from a previous preview of the same inputs.
 *
 * The result also carries a non-enumerable content proof for exactly the two
 * rendered windows: the asset aliases and the original/neighbour sentence ids
 * whose bytes the clips show, with their sha256. It is intentionally absent
 * from `Object.keys`/JSON so the public shape and stored preview stay the
 * same. The store records it on preview completion and re-checks those files
 * before adoption; a preview without it cannot be adopted.
 */

import { execFile } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import { lstat, mkdir, readFile, readdir, rename, rm, stat, writeFile } from 'node:fs/promises'
import { basename, isAbsolute, relative, resolve, sep, join } from 'node:path'
import { promisify } from 'node:util'
import { autoMarksFor } from './automarks.mjs'
import { probeMedia, sha256File } from './assets.mjs'
import { computeFacts, fill } from './facts.mjs'
import { attachPreviewProof } from './preview-proof.mjs'
import { withBeforeClip } from './preview-cache.mjs'
import { makeBgm, makeSfx, previewRangeFor, renderChapterMaster, validateChapterFrameRange } from './render.mjs'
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
  let wav
  try {
    wav = parseWav(buffer)
  } catch (error) {
    throw new EditPreviewError(`新配音文件已损坏：${error?.message ?? '不是有效的 WAV'}。`, 'EDIT_PREVIEW_VOICE')
  }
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
 * Chapters a preview window actually looks at: every chapter that intersects
 * the window, plus the chapters an edit marked as changed.
 */
export function previewChapterIndexes(bounds, window, affected = new Set()) {
  const indexes = new Set(affected)
  const startFrame = Number(window?.startFrame)
  const endFrame = Number(window?.endFrame)
  for (const bound of bounds ?? []) {
    if (bound.endFrame <= startFrame || bound.startFrame >= endFrame) continue
    const index = Number(bound.sec) - 1
    if (Number.isInteger(index) && index >= 0) indexes.add(index)
  }
  return indexes
}

function addShotSources(aliases, shot) {
  for (const source of shot?.sources ?? []) {
    if (typeof source === 'string') aliases.add(source)
    else if (isObject(source) && typeof source.id === 'string') aliases.add(source.id)
  }
}

/** Asset aliases named by shots whose line belongs to one of `chapters`. */
function aliasesForChapters(shots, rows, chapters) {
  const chapterByLine = new Map((rows ?? []).map((row) => [row.stableId, row.chapterIndex]))
  const aliases = new Set()
  for (const shot of shots ?? []) {
    if (!chapters.has(chapterByLine.get(shot?.line))) continue
    addShotSources(aliases, shot)
  }
  return aliases
}

/**
 * The assets feeding the chapters that either preview side will render or
 * reuse. Probing only these keeps a short preview from analyzing the whole
 * episode, and naming them lets `loadAssetInfo` byte-verify the digests whose
 * mtime-based cache entry could otherwise decide that an old master is still
 * valid picture.
 */
export function previewAssetScope({
  beforeShots, afterShots, beforeRows, afterRows, beforeBounds, beforeWindow,
  afterBounds, afterWindow, affected,
}) {
  const chapters = new Set(affected ?? [])
  for (const index of previewChapterIndexes(beforeBounds, beforeWindow)) chapters.add(index)
  for (const index of previewChapterIndexes(afterBounds, afterWindow)) chapters.add(index)
  const aliases = new Set()
  for (const [shots, rows] of [[beforeShots, beforeRows], [afterShots, afterRows]]) {
    for (const alias of aliasesForChapters(shots, rows, chapters)) aliases.add(alias)
  }
  return { chapters, aliases }
}

/**
 * The inputs one preview side's window really touches: the chapters its window
 * intersects (both sides of a boundary stay included), the assets their shots
 * name, and the voices audible between the window's two frames.
 *
 * A cross-sentence shot is kept through its own `line`'s chapter; a shot in a
 * chapter the window never renders is left out. The clip cache still hashes
 * the whole timeline, storyboard and bounds, so this only limits which media
 * files are read, not which editorial changes invalidate the clip.
 */
export function previewClipScope({ shots, rows, lines, bounds, window }) {
  const chapters = previewChapterIndexes(bounds, window)
  const start = Number(window?.startFrame) / FPS
  const end = Number(window?.endFrame) / FPS
  const voices = new Set()
  for (const line of lines ?? []) {
    if (line?.start >= end || line.start + line.dur <= start) continue
    if (typeof line.stable_id === 'string' && line.stable_id) voices.add(line.stable_id)
  }
  return { chapters, aliases: aliasesForChapters(shots, rows, chapters), voices }
}

/**
 * Asset probe without `analyzeEpisodeAssets`: that helper refreshes the
 * project's `build/media.json` and thumbnails, which a preview must not do.
 *
 * `strictAliases` marks the assets whose bytes decide which chapter masters a
 * preview may reuse. For those, the media.json shortcut (name + size + mtime)
 * is not trusted: the file is hashed again, and a changed digest forces a
 * fresh probe. A same-size rewrite with a restored mtime therefore cannot let
 * a stale digest claim an old master still matches today's picture.
 *
 * Exported for tests.
 */
export async function loadAssetInfo(project, referenced, signal, strictAliases = null) {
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
    if (record && strictAliases?.has(alias)) {
      signal?.throwIfAborted?.()
      const digest = await sha256File(file).catch(() => null)
      if (!digest) throw new EditPreviewError(`素材「${alias}」无法读取。`, 'EDIT_PREVIEW_ASSET')
      if (digest !== record.sha256) record = null
    }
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
  affected, reuseSource, freshMasters, workRoot, signal, progress, segment,
}) {
  const bound = bounds.find((item) => item.sec === chapterIndex + 1)
  if (!bound) throw new EditPreviewError(`${side} 第 ${chapterIndex + 1} 章不存在。`, 'EDIT_PREVIEW_CHAPTER')
  // Only the window that intersects this chapter may be rendered. The range is
  // chapter-local and half-open, so a bad window fails here instead of being
  // padded by ffmpeg or cut from a master that does not cover it.
  const requested = segment
    ? validateChapterFrameRange({
      startFrame: Math.round(Number(segment.startFrame)),
      endFrame: Math.round(Number(segment.endFrame)),
    }, bound.frames)
    : null
  const compileRows = chapterRowsForCompile(timeline, chapterIndex, bound.start)
  const compileShots = chapterShotsFor(storyboardShots, compileRows)
  // A fresh master from this run's other side is just as good as one on disk:
  // the before side may have rendered it because the project had no cache yet.
  // It stays inside this preview's temporary tree and is never trusted later.
  // Prefer it, and use only the rows and frame count it was compiled from.
  let fresh = freshMasters?.get(chapterIndex + 1) ?? null
  // A partial fresh render is trusted across the two preview sides only while
  // its bytes still match what this call rendered. Full masters keep the old
  // in-memory trust; hashing every reused chapter would slow long previews.
  if (fresh?.range
    && (fresh.range.startFrame !== 0 || fresh.range.endFrame !== fresh.frames)) {
    const intact = await sha256(fresh.path).then((digest) => digest === fresh.sha256, () => false)
    if (!intact) fresh = null
  }
  let saved = null
  if (fresh) {
    saved = {
      path: fresh.path, id: fresh.id, frames: fresh.frames, rows: fresh.rows, range: previewSourceRange(fresh),
    }
  } else {
    const master = await readMaster(project, bound.name)
    if (master) {
      // The master's own saved timeline is the only rows that produced this
      // picture. Recomputing them from the current frame-aligned boundary can
      // move an untouched chapter by a few milliseconds, which lands in the
      // fingerprint even though the content is identical.
      const disk = await readSavedChapter(project.dir, chapterIndex + 1)
      const fullRange = { startFrame: 0, endFrame: Math.round(Number(master.frames)) }
      if (disk && Math.round(Number(disk.frames)) === Math.round(Number(master.frames))) {
        saved = {
          path: master.path, id: master.id, frames: disk.frames, rows: disk.rows, range: fullRange,
        }
      } else if (reuseSource?.rows) {
        // Simplified fixtures may not have a finished build tree. Fall back to
        // the mapping this run computed; the full fingerprint still decides.
        saved = {
          path: master.path, id: master.id, frames: master.frames, rows: reuseSource.rows, range: fullRange,
        }
      }
    }
  }

  if (!affected && saved) {
    // A frame-range render covers only part of the chapter. Reuse it for the
    // other preview side only when it covers that side's requested window;
    // otherwise compile or render the missing frames instead of pretending
    // the partial file is a full master.
    const coverage = saved.range
    const covers = !requested
      || (coverage.startFrame <= requested.startFrame && coverage.endFrame >= requested.endFrame)
    // Only the chapter's frame-aligned start may have moved. Validate the
    // current mapping against the saved one first, then require the full
    // fingerprint to match the already-rendered master.
    const standIn = covers ? reusableChapterTiming({
      current: { rows: compileRows, frames: bound.frames },
      saved: { rows: saved.rows, frames: saved.frames },
    }) : null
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
          range: coverage,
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
  // A cold preview may only need a few seconds of a long chapter. When no
  // reusable full master exists and the window is clearly smaller than the
  // chapter, render just that half-open frame range. The chapter itself was
  // still compiled whole above, so captions, animation, cross-sentence shots
  // and cues keep their normal timeline.
  let rangeRequest = requested
  if (requested && fresh && fresh.id === built.id) {
    const freshRange = previewSourceRange(fresh)
    const startFrame = Math.min(requested.startFrame, freshRange.startFrame)
    const endFrame = Math.max(requested.endFrame, freshRange.endFrame)
    rangeRequest = { startFrame, endFrame, frames: endFrame - startFrame }
  }
  const range = rangeRequest
    ? previewRangeFor({
      chapterFrames: bound.frames,
      chapterStartFrame: 0,
      windowStartFrame: rangeRequest.startFrame,
      windowEndFrame: rangeRequest.endFrame,
    })
    : null
  if (range) {
    // Frame counts only: temporary paths stay out of progress so callers never
    // mistake a partial preview for a project master.
    progress?.({
      phase: 'chapter', side, chapter: bound.name, action: 'range',
      startFrame: range.startFrame, endFrame: range.endFrame, frames: range.frames, chapterFrames: bound.frames,
    })
  }
  const rendered = await renderChapterMaster({
    work,
    frames: bound.frames,
    signal,
    range,
    onProgress: (update) => {
      if (update?.phase === 'render') {
        progress?.({ phase: 'render', side, chapter: bound.name, ...(update.range ? { range: update.range } : {}) })
        return
      }
      progress?.({ ...update, side })
    },
  })
  const coverage = range
    ? { startFrame: range.startFrame, endFrame: range.endFrame }
    : { startFrame: 0, endFrame: bound.frames }
  if (!range) {
    // Only a full chapter master gets master.json. A range render stays a
    // temporary preview clip and can never enter the episode cache.
    await writeFile(join(work, 'master.json'), JSON.stringify({ id: built.id, sha256: rendered.sha256, frames: bound.frames }, null, 2))
  }
  // Offer this picture to the other side of the same preview. Its rows are the
  // ones it was compiled from, so the saved-mapping check still applies. The
  // range records how much of the chapter the clip really covers.
  freshMasters?.set(chapterIndex + 1, {
    path: rendered.master,
    id: built.id,
    frames: bound.frames,
    rows: compileRows,
    range: coverage,
    sha256: rendered.sha256,
  })
  return {
    master: rendered.master, frames: bound.frames, sounds: built.sounds, reused: false, id: built.id, range: coverage,
  }
}

/**
 * The chapter-local frames a preview picture actually covers.
 *
 * A full chapter master covers `0–frames`. A frame-range render covers only
 * its half-open range and must never be mistaken for the whole chapter; that
 * is what keeps a short temporary clip out of later reuse and the final cut.
 */
export function previewSourceRange(source) {
  const frames = Math.round(Number(source?.frames))
  if (!(frames > 0)) {
    throw new EditPreviewError(`预览片段帧数无效：${source?.frames}。`, 'EDIT_PREVIEW_RANGE')
  }
  if (source?.range === undefined || source?.range === null) {
    return { startFrame: 0, endFrame: frames }
  }
  const startFrame = Math.round(Number(source.range.startFrame))
  const endFrame = Math.round(Number(source.range.endFrame))
  if (!Number.isInteger(startFrame) || !Number.isInteger(endFrame)
    || startFrame < 0 || endFrame <= startFrame || endFrame > frames) {
    throw new EditPreviewError(
      `预览片段范围 ${source.range.startFrame}–${source.range.endFrame} 无效：章 ${frames} 帧。`,
      'EDIT_PREVIEW_RANGE',
    )
  }
  return { startFrame, endFrame }
}

/** Map a chapter-local preview window onto the frames a source really has. */
export function locatePreviewSegment({ source, segmentStartFrame, segmentEndFrame }) {
  const coverage = previewSourceRange(source)
  const startFrame = Math.round(Number(segmentStartFrame))
  const endFrame = Math.round(Number(segmentEndFrame))
  if (!Number.isFinite(startFrame) || !Number.isFinite(endFrame) || endFrame <= startFrame) {
    throw new EditPreviewError(`预览截取范围 ${segmentStartFrame}–${segmentEndFrame} 无效。`, 'EDIT_PREVIEW_RANGE')
  }
  if (startFrame < coverage.startFrame || endFrame > coverage.endFrame) {
    throw new EditPreviewError(
      `预览片段只覆盖 ${coverage.startFrame}–${coverage.endFrame} 帧，无法截取 ${startFrame}–${endFrame} 帧。`,
      'EDIT_PREVIEW_RANGE',
    )
  }
  return { localStartFrame: startFrame - coverage.startFrame, frames: endFrame - startFrame }
}

async function extractSegment({ source, localStartFrame, frames, dest, signal }) {
  const pad = Math.max(0.2, frames / FPS + 0.2)
  try {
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
  } catch (error) {
    if (signal?.aborted) throw error
    throw new EditPreviewError(
      `截取 ${basename(source)} 的 ${localStartFrame}–${localStartFrame + frames} 帧失败：${String(error?.message ?? error).slice(0, 300)}`,
      'EDIT_PREVIEW_SEGMENT',
    )
  }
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

/**
 * The content evidence for one rendered preview.
 *
 * Only the assets and voices inside the two windows this preview actually
 * rendered are included. Asset digests come from `assetInfo`, which
 * `loadAssetInfo` has just byte-verified for every alias in the render scope,
 * so a large video is never hashed twice. Voice digests come from the exact
 * buffers `renderSide` read; a sentence whose audio was replaced in this
 * preview (the candidate WAV or the silence placeholder) is not a project file
 * and is bound by the candidate record instead. A window served from the
 * before-clip cache is proven by the digests the cache key already computed
 * before copying the clip, handed back with the hit; only a window without
 * that evidence falls back to hashing its audible sentences.
 *
 * Exported for tests: this is the boundary between "read the material the
 * preview showed" and "trust a whole-episode scan".
 */
export async function buildPreviewProof({
  episodeDir, assetInfo, beforeScope, afterScope, voiceOverrides = {}, voiceEvidence = new Map(), signal,
}) {
  const aliases = new Set([...(beforeScope?.aliases ?? []), ...(afterScope?.aliases ?? [])])
  const assets = []
  for (const alias of [...aliases].sort()) {
    const digest = assetInfo?.[alias]?.sha256
    if (typeof digest !== 'string' || !/^[0-9a-f]{64}$/u.test(digest)) {
      throw new EditPreviewError(
        `素材「${alias}」缺少已复核的内容摘要，无法生成带校验的预览。`,
        'EDIT_PREVIEW_ASSET',
      )
    }
    assets.push({ alias, sha256: digest })
  }
  const ids = new Set(beforeScope?.voices ?? [])
  for (const id of afterScope?.voices ?? []) {
    if (!voiceOverrides?.[id]) ids.add(id)
  }
  const voices = []
  for (const id of [...ids].sort()) {
    signal?.throwIfAborted?.()
    const digest = voiceEvidence?.get?.(id)
      ?? await sha256File(join(episodeDir, 'voice', `${id}.wav`)).catch(() => null)
    if (typeof digest !== 'string' || !/^[0-9a-f]{64}$/u.test(digest)) {
      throw new EditPreviewError(`预览涉及的原句或邻句配音无法读取，请重新预览。`, 'EDIT_PREVIEW_VOICE')
    }
    voices.push({ id, sha256: digest })
  }
  return { version: 1, source: 'renderer', assets, voices }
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

/**
 * Record the sha256 of an original recording this side really played.
 *
 * Both sides of one preview must see the same bytes for the same sentence. A
 * cache hit seeds this map from the digests the cache key was built from; a
 * render seeds it from the buffer it read. If the second side sees a
 * different digest, the two clips no longer show the same recording, so the
 * preview is refused instead of letting whichever side read first win.
 *
 * A candidate replacement (`voiceOverrides`) never reaches this function: it
 * is not a project file and is bound by the candidate WAV instead.
 *
 * Exported for tests.
 */
export function recordVoiceEvidence(evidence, id, buffer) {
  const digest = createHash('sha256').update(buffer).digest('hex')
  const known = evidence.get(id)
  if (known === undefined) {
    evidence.set(id, digest)
    return digest
  }
  if (known !== digest) {
    throw new EditPreviewError('原录音在本次预览前后不一致，请重新预览。', 'EDIT_PREVIEW_VOICE')
  }
  return known
}

async function renderSide({
  side, project, timeline, bounds, storyboardShots, assetInfo, window, affected,
  reuseSource, freshMasters, voiceOverrides = {}, voiceEvidence, workRoot, outputDir, signal, progress,
}) {
  const windowStart = window.startFrame / FPS
  const windowEnd = window.endFrame / FPS
  const duration = windowEnd - windowStart
  // Read every voice the window needs before rendering any picture: a missing
  // or unreadable take must fail fast, not after a long chapter render.
  const voiceBuffers = new Map()
  for (const line of timeline.lines) {
    if (line.start >= windowEnd || line.start + line.dur <= windowStart) continue
    signal?.throwIfAborted?.()
    const override = voiceOverrides[line.stable_id]
    const buffer = await readVoiceBuffer(project.project, line, override)
    voiceBuffers.set(line.stable_id, buffer)
    // Evidence only for files this side really played. A replacement WAV or a
    // silence placeholder never exists in the project, so it must not be
    // recorded as if the old file had been heard. For an original recording,
    // a digest that disagrees with the other side means the preview mixed two
    // different files and must be refused.
    if (!override?.buffer && voiceEvidence) {
      recordVoiceEvidence(voiceEvidence, line.stable_id, buffer)
    }
  }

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
        segment: {
          startFrame: start - bound.startFrame,
          endFrame: end - bound.startFrame,
        },
      }))
    }
    const chapter = chapterMasters.get(bound.sec)
    const localStart = start - bound.startFrame
    const localEnd = end - bound.startFrame
    const frames = localEnd - localStart
    // The source may be a full master or a same-run frame-range render. Map the
    // window onto exactly the frames it owns and refuse to pad past them.
    const location = locatePreviewSegment({
      source: chapter,
      segmentStartFrame: localStart,
      segmentEndFrame: localEnd,
    })
    const dest = join(workRoot, side, `segment-${bound.name}-${localStart}-${frames}.mp4`)
    await mkdir(join(workRoot, side), { recursive: true })
    await extractSegment({ source: chapter.master, localStartFrame: location.localStartFrame, frames: location.frames, dest, signal })
    segments.push({ path: dest, chapter, bound, localStart, frames })
  }
  if (!segments.length) throw new EditPreviewError(`${side} 预览没有可用画面。`, 'EDIT_PREVIEW_WINDOW')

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
 * @param {string} [input.cacheDir] - optional per-episode reuse folder for the before clip.
 * @param {string|null} [input.voiceData] - base64 24 kHz mono PCM16 WAV.
 * @returns {Promise<{before: {start:number,duration:number}, after:{start:number,duration:number}}>}
 *   The returned object also has a non-enumerable `proof` for the store.
 */
export async function renderEditPreview({
  before, after, candidate, outputDir, cacheDir, voiceData, signal, progress,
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

    // Probe and byte-verify only the assets feeding the chapters this preview
    // touches. Everything else in the episode stays out of the preview's cost,
    // and the strict digests keep a stale media.json entry from declaring an
    // old chapter master reusable after a same-size rewrite.
    const scope = previewAssetScope({
      beforeShots,
      afterShots,
      beforeRows: beforeParsed.rows,
      afterRows: afterParsed.rows,
      beforeBounds,
      beforeWindow,
      afterBounds,
      afterWindow,
      affected: chapterAffected,
    })
    const assetInfo = await loadAssetInfo(left, scope.aliases, signal, scope.aliases)

    // The before clip only renders the chapters its window intersects, so its
    // cache key may read just those chapters' assets and the voices audible in
    // that window. `scope.aliases` was byte-verified by `loadAssetInfo` above;
    // passing those digests by absolute path avoids hashing the same files a
    // second time inside the same preview. The clip cache still hashes the
    // complete timeline, storyboard and bounds.
    const beforeClipScope = previewClipScope({
      shots: beforeShots,
      rows: beforeParsed.rows,
      lines: beforeTimeline.lines,
      bounds: beforeBounds,
      window: beforeWindow,
    })
    const verifiedDigests = new Map()
    for (const alias of scope.aliases) {
      const item = left.assets[alias]
      const digest = assetInfo[alias]?.sha256
      if (isObject(item) && typeof item.file === 'string' && typeof digest === 'string') {
        verifiedDigests.set(resolve(left.dir, item.file), digest)
      }
    }

    // Chapters rendered for one side can serve the other side of the same
    // preview when their picture fingerprint matches. Scoped to this call:
    // nothing here is trusted across previews.
    const freshMasters = new Map()
    // Digest of each original voice buffer actually played, keyed by stable
    // id. It feeds the preview proof so a neighbour WAV change cannot be
    // adopted as if the preview still represented it.
    const voiceEvidence = new Map()

    // The untouched before clip may come from an earlier preview of the same
    // revision. A hit skips `renderSide`, so `freshMasters` stays empty; the
    // after side then falls back to the masters on disk (or compiles the
    // chapter) exactly as it would on a cold preview. The hit also hands back
    // the voice digests its key was built from, so the proof binds those bytes
    // instead of re-reading the files after the copy. Without `cacheDir`,
    // `withBeforeClip` calls `render()` directly and nothing changes.
    const beforeSide = await withBeforeClip({
      cacheDir,
      project: left,
      timeline: beforeTimeline,
      bounds: beforeBounds,
      window: beforeWindow,
      storyboardShots: beforeShots,
      assetInfo,
      scope: beforeClipScope,
      verifiedDigests,
      voiceEvidence,
      outputDir: dir,
      signal,
      progress,
      render: () => renderSide({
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
        voiceEvidence,
        workRoot,
        outputDir: dir,
        signal,
        progress,
      }),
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
      voiceEvidence,
      workRoot,
      outputDir: dir,
      signal,
      progress,
    })
    // Both clips are fully written at this point; a failure above removed
    // them in the catch so the caller never sees half a pair. The proof names
    // only what the two windows rendered: the assets their chapters use and
    // the original/neighbour voices audible between each window's frames.
    const afterClipScope = previewClipScope({
      shots: afterShots,
      rows: afterParsed.rows,
      lines: afterPlaced.lines,
      bounds: afterBounds,
      window: afterWindow,
    })
    const result = {
      before: { start: beforeSide.start, duration: beforeSide.duration },
      after: { start: afterSide.start, duration: afterSide.duration },
    }
    attachPreviewProof(result, await buildPreviewProof({
      episodeDir: left.dir,
      assetInfo,
      beforeScope: beforeClipScope,
      afterScope: afterClipScope,
      voiceOverrides,
      voiceEvidence,
      signal,
    }))
    return result
  } catch (error) {
    await rm(join(dir, 'before.mp4'), { force: true }).catch(() => {})
    await rm(join(dir, 'after.mp4'), { force: true }).catch(() => {})
    throw error
  } finally {
    await rm(workRoot, { recursive: true, force: true }).catch(() => {})
  }
}

export default renderEditPreview