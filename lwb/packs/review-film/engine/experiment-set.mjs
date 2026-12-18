/**
 * Intake for "several finished experiments + their recorded runs → one film".
 *
 * The studio host hands us plain experiment exports plus a small set of
 * explicitly selected media streams. The streams exist only inside the
 * receiving call: we copy each one into this episode's own `media/` directory,
 * verify the declared byte count, SHA-256 and that ffprobe really sees a video,
 * and only then write `assets.json` / `facts.json`. A missing, truncated,
 * swapped or non-video stream therefore fails the whole intake before any
 * evidence is recorded, and replaying the same handoff resumes from the files
 * that are already there instead of creating a second episode.
 *
 * Absolute paths never cross this boundary: the incoming `path` must be a
 * relative path, and the episode only stores paths relative to its own folder.
 */

import { createHash, randomUUID } from 'node:crypto'
import { createWriteStream } from 'node:fs'
import { lstat, mkdir, rename, rm } from 'node:fs/promises'
import { basename, dirname, extname, join, posix } from 'node:path'
import { Transform } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import { JSON_LIMIT } from '../store.mjs'
import { aliasForPath, probeMedia, sha256File } from './assets.mjs'

const MAX_ITEMS = 20
const MAX_MEDIA = 200
const VIDEO_EXT = new Set(['.mp4', '.mov', '.m4v', '.webm', '.mkv'])
const HASH = /^[a-f0-9]{64}$/iu

export class ExperimentSetError extends Error {
  constructor(message, code = 'EXPERIMENT_SET') {
    super(message)
    this.name = 'ExperimentSetError'
    this.code = code
  }
}

function isObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function text(value, limit) {
  return typeof value === 'string' ? value.trim().slice(0, limit) : ''
}

/**
 * A source path that is relative and already normalised. Backslashes, drive
 * letters, absolute roots and `..` segments are refused, so a caller cannot
 * point the intake at a directory outside the source workspace.
 */
export function relativeMediaPath(value) {
  const raw = text(value, 1024)
  if (!raw) throw new ExperimentSetError('录屏路径为空。', 'MEDIA_PATH')
  if (raw.includes('\0')) throw new ExperimentSetError('录屏路径无效。', 'MEDIA_PATH')
  const slashed = raw.replaceAll('\\', '/')
  if (slashed.startsWith('/') || /^[A-Za-z]:/u.test(slashed)) {
    throw new ExperimentSetError('录屏路径不能是绝对路径。', 'MEDIA_PATH')
  }
  const normal = posix.normalize(slashed)
  if (normal === '.' || normal.startsWith('../') || normal === '..' || normal.includes('/../')) {
    throw new ExperimentSetError('录屏路径不能越出所在任务目录。', 'MEDIA_PATH')
  }
  return normal
}

function modelLabel(run, index) {
  const model = run?.model
  if (typeof model === 'string' && model.trim()) return model.trim().slice(0, 60)
  if (isObject(model)) {
    for (const key of ['displayName', 'model', 'id', 'name']) {
      const value = text(model[key], 60)
      if (value) return value
    }
  }
  return `模型${index + 1}`
}

/** Sum of the four token buckets, or `null` when any bucket is unknown. */
function tokenSum(value) {
  const tokens = value?.tokens
  if (!isObject(tokens)) return null
  const counts = [tokens.uncachedInput, tokens.output, tokens.cacheRead, tokens.cacheWrite]
  if (!counts.every(Number.isSafeInteger) || counts.some((count) => count < 0)) return null
  return counts.reduce((total, count) => total + count, 0)
}

/**
 * First-round and cumulative token keys, kept apart and per question/model.
 * A run whose usage is unavailable gets no key at all: an omitted number is
 * honest, while a zero would read as a real measurement.
 */
export function experimentUsageValues(experiments) {
  const values = {}
  experiments.forEach((experiment, questionIndex) => {
    const runs = Array.isArray(experiment?.runs) ? experiment.runs : []
    const used = new Map()
    runs.forEach((run, runIndex) => {
      const base = `第${questionIndex + 1}题·${modelLabel(run, runIndex)}`
      const count = (used.get(base) ?? 0) + 1
      used.set(base, count)
      // Two runs of the same model on one question must not overwrite each
      // other; the second one names its run order instead.
      const key = count === 1 ? base : `${base}·第${runIndex + 1}次`
      const first = tokenSum(run?.first)
      if (first !== null) values[`${key}·首轮用量`] = first
      const cumulative = tokenSum(run?.cumulative)
      if (cumulative !== null) values[`${key}·累计用量`] = cumulative
    })
  })
  return values
}

/** Validate the artifact once; every later step works from this plain shape. */
export function normalizeExperimentSet(material) {
  if (!isObject(material) || material.type !== 'experiment-set') {
    throw new ExperimentSetError('这不是多题测评交接。', 'SET_TYPE')
  }
  const experiments = material.experiments
  if (!Array.isArray(experiments) || experiments.length < 1 || experiments.length > MAX_ITEMS) {
    throw new ExperimentSetError(`一期最多合并 ${MAX_ITEMS} 道测评，且至少一道。`, 'SET_EXPERIMENTS')
  }
  const seen = new Set()
  for (const experiment of experiments) {
    if (!isObject(experiment)) throw new ExperimentSetError('测评结果无效。', 'SET_EXPERIMENTS')
    const id = text(experiment.id, 128)
    if (!id) throw new ExperimentSetError('测评结果缺少编号。', 'SET_EXPERIMENTS')
    if (seen.has(id)) throw new ExperimentSetError('同一道测评不能重复合并。', 'SET_EXPERIMENTS')
    seen.add(id)
    if (!Array.isArray(experiment.runs)) {
      throw new ExperimentSetError('测评结果缺少运行记录。', 'SET_EXPERIMENTS')
    }
  }

  const rawMedia = material.media ?? []
  if (!Array.isArray(rawMedia) || rawMedia.length > MAX_MEDIA) {
    throw new ExperimentSetError('录屏清单无效。', 'SET_MEDIA')
  }
  // The host may forward the page's original selection as `items`. A recording
  // is accepted when it is either a run artifact or one of those explicit
  // selections; both name the same task/run/path triple.
  const explicitlySelected = new Set()
  if (Array.isArray(material.items)) {
    for (const item of material.items) {
      if (!isObject(item) || !Array.isArray(item.media)) continue
      for (const chosen of item.media) {
        if (!isObject(chosen)) continue
        const taskId = text(item.id, 128)
        const runId = text(chosen.runId, 128)
        if (!taskId || !runId || typeof chosen.path !== 'string') continue
        try {
          explicitlySelected.add(`${taskId}\0${runId}\0${relativeMediaPath(chosen.path)}`)
        } catch { /* the host validated its own selection; ignore unusable rows */ }
      }
    }
  }
  const mediaSeen = new Set()
  const media = rawMedia.map((entry) => {
    if (!isObject(entry)) throw new ExperimentSetError('录屏条目无效。', 'SET_MEDIA')
    const taskId = text(entry.taskId, 128)
    const runId = text(entry.runId, 128)
    const path = relativeMediaPath(entry.path)
    if (!taskId || !runId) throw new ExperimentSetError('录屏条目缺少任务或运行编号。', 'SET_MEDIA')
    const experiment = experiments.find((candidate) => String(candidate.id) === taskId)
    if (!experiment) throw new ExperimentSetError('录屏不属于本次合并的题目。', 'SET_MEDIA')
    const run = experiment.runs.find((candidate) => isObject(candidate) && String(candidate.id) === runId)
    if (!run) throw new ExperimentSetError('录屏不属于本题的已结束轮次。', 'SET_MEDIA')
    const artifacts = Array.isArray(run.artifacts) ? run.artifacts.filter((item) => typeof item === 'string') : []
    const key = `${taskId}\0${runId}\0${path}`
    if (!artifacts.includes(path) && !explicitlySelected.has(key)) {
      throw new ExperimentSetError('录屏不是本轮已登记的视频产物，未导入任何素材。', 'SET_MEDIA')
    }
    if (!Number.isSafeInteger(entry.bytes) || entry.bytes < 0) {
      throw new ExperimentSetError('录屏大小无效。', 'SET_MEDIA')
    }
    const sha256 = typeof entry.sha256 === 'string' ? entry.sha256.trim().toLowerCase() : ''
    if (!HASH.test(sha256)) throw new ExperimentSetError('录屏摘要无效。', 'SET_MEDIA')
    if (typeof entry.open !== 'function') throw new ExperimentSetError('录屏内容不可读取。', 'SET_MEDIA')
    if (mediaSeen.has(key)) throw new ExperimentSetError('同一条录屏被重复合并。', 'SET_MEDIA')
    mediaSeen.add(key)
    return {
      taskId, runId, path, bytes: entry.bytes, sha256,
      open: entry.open,
    }
  })

  const title = text(material.title, 120) || '合并测评'
  return { title, experiments, media }
}

/** Stable fallback handoff for direct callers that do not pass the host id. */
export function experimentSetKey(set) {
  const hash = createHash('sha256')
  hash.update(set.title, 'utf8')
  for (const experiment of set.experiments) {
    hash.update(`\0${experiment.id}\0${experiment.version ?? ''}`, 'utf8')
  }
  for (const entry of set.media) {
    hash.update(`\0${entry.taskId}\0${entry.runId}\0${entry.path}\0${entry.bytes}\0${entry.sha256}`, 'utf8')
  }
  return `experiment-set-${hash.digest('hex').slice(0, 32)}`
}

/** A deterministic, relative destination inside this episode's media folder. */
function destinationFor(entry) {
  const raw = basename(entry.path)
  const extension = extname(raw).toLowerCase()
  if (!VIDEO_EXT.has(extension)) {
    throw new ExperimentSetError('只接收已有引擎支持的视频格式（mp4 / mov / m4v / webm / mkv）。', 'MEDIA_TYPE')
  }
  const rawStem = raw.slice(0, raw.length - extension.length)
  const stem = rawStem.replace(/[^\w.-]+/gu, '_').replace(/^[._-]+/u, '').slice(-64) || 'video'
  const fingerprint = createHash('sha256')
    .update(`${entry.taskId}\0${entry.runId}\0${entry.path}`, 'utf8')
    .digest('hex')
    .slice(0, 12)
  return `media/exp-${fingerprint}-${stem}${extension}`
}

class Measure extends Transform {
  constructor() {
    super()
    this.bytes = 0
    this.hash = createHash('sha256')
  }

  _transform(chunk, _encoding, callback) {
    this.bytes += chunk.length
    this.hash.update(chunk)
    callback(null, chunk)
  }
}

async function copyVerified(entry, destination) {
  let source
  try {
    source = entry.open()
  } catch {
    throw new ExperimentSetError('录屏文件打不开，未导入任何素材。', 'MEDIA_OPEN')
  }
  if (!source || typeof source.pipe !== 'function' || typeof source.on !== 'function') {
    throw new ExperimentSetError('录屏内容不可读取。', 'MEDIA_OPEN')
  }
  const measure = new Measure()
  const sink = createWriteStream(destination, { mode: 0o600, flags: 'wx' })
  try {
    await pipeline(source, measure, sink)
  } catch {
    throw new ExperimentSetError('录屏复制中断，未导入任何素材。', 'MEDIA_COPY')
  }
  const actualBytes = measure.bytes
  const actualSha = measure.hash.digest('hex')
  if (actualBytes !== entry.bytes) {
    throw new ExperimentSetError(`录屏大小与记录不一致（记录 ${entry.bytes}，实际 ${actualBytes}），未导入任何素材。`, 'MEDIA_SIZE')
  }
  if (actualSha !== entry.sha256) {
    throw new ExperimentSetError('录屏摘要与记录不一致，未导入任何素材。', 'MEDIA_HASH')
  }
  try {
    const info = await probeMedia(destination)
    if (info.kind !== 'video') throw new Error('not video')
  } catch {
    throw new ExperimentSetError('录屏不是可读取的视频，未导入任何素材。', 'MEDIA_INVALID')
  }
}

/** Copy everything into a private staging folder before touching the episode. */
async function stageAll(baseDir, media) {
  const staging = join(baseDir, `.intake-${randomUUID()}`)
  await mkdir(staging, { recursive: true, mode: 0o700 })
  const staged = []
  try {
    for (const [index, entry] of media.entries()) {
      const file = join(staging, String(index))
      const relative = destinationFor(entry)
      await copyVerified(entry, file)
      staged.push({ ...entry, file, relative })
    }
    return { staging, staged }
  } catch (error) {
    await rm(staging, { recursive: true, force: true }).catch(() => {})
    throw error
  }
}

/** Move verified files into the final names, reusing a byte-identical earlier copy. */
async function placeAll(episodeDir, staging, staged) {
  for (const item of staged) {
    const destination = join(episodeDir, item.relative)
    // `lstat`: a symlink left at the destination must not be mistaken for the
    // file this intake wrote, even when its target happens to match the hash.
    const existing = await lstat(destination).catch(() => null)
    if (existing) {
      if (existing.isSymbolicLink() || !existing.isFile() || existing.size !== item.bytes || await sha256File(destination) !== item.sha256) {
        throw new ExperimentSetError('本期已有同名录屏但内容不同，未覆盖现有素材。', 'MEDIA_CONFLICT')
      }
      await rm(item.file, { force: true })
      continue
    }
    await mkdir(dirname(destination), { recursive: true, mode: 0o700 })
    try {
      await rename(item.file, destination)
    } catch {
      throw new ExperimentSetError('录屏移入素材目录失败，可重试本次交接恢复。', 'MEDIA_PLACE')
    }
  }
  await rm(staging, { recursive: true, force: true }).catch(() => {})
}

function experimentFor(set, taskId) {
  return set.experiments.find((experiment) => String(experiment.id) === taskId)
}

function assetTitle(set, entry) {
  const experiment = experimentFor(set, entry.taskId)
  const run = experiment?.runs?.find((candidate) => String(candidate.id) === entry.runId)
  const label = [experiment?.title, run ? modelLabel(run, 0) : ''].filter(Boolean).join(' · ')
  return text(label, 120) || '已关联视频'
}

function mergeAssets(set, project, staged) {
  const assets = { ...(project.assets ?? {}) }
  const media = []
  let changed = false
  for (const entry of staged) {
    const existingAlias = Object.keys(assets).find((alias) => assets[alias]?.file === entry.relative)
    const alias = existingAlias ?? aliasForPath(entry.relative, new Set(Object.keys(assets)))
    const previous = assets[alias] ?? {}
    const next = {
      file: entry.relative,
      title: text(previous.title, 120) || assetTitle(set, entry),
      marks: previous.marks ?? {},
      origin: {
        kind: 'experiment-video',
        taskId: entry.taskId,
        runId: entry.runId,
        path: entry.path,
        bytes: entry.bytes,
        sha256: entry.sha256,
      },
    }
    if (JSON.stringify(previous) !== JSON.stringify(next)) {
      assets[alias] = next
      changed = true
    }
    media.push({
      taskId: entry.taskId,
      runId: entry.runId,
      path: entry.path,
      bytes: entry.bytes,
      sha256: entry.sha256,
      alias,
    })
  }
  return { assets, media, changed }
}

function evidenceComplete(facts) {
  return isObject(facts?.evidence)
    && Array.isArray(facts.evidence.experiments)
    && Array.isArray(facts.evidence.media)
}

function mergeFacts(project, set, media) {
  const current = isObject(project.facts) ? project.facts : {}
  const values = isObject(current.values) ? { ...current.values } : {}
  // Never replace a number the creator already corrected; only fill gaps.
  for (const [key, value] of Object.entries(experimentUsageValues(set.experiments))) {
    if (!(key in values)) values[key] = value
  }
  return {
    ...current,
    values,
    prices: Array.isArray(current.prices) && current.prices.length === 3 ? current.prices : [0, 0, 0],
    runs: isObject(current.runs) ? current.runs : {},
    expect: isObject(current.expect) ? current.expect : {},
    evidence: { experiments: set.experiments, media },
  }
}

/** The shapes a brand-new episode starts with; only used for the size estimate. */
const EMPTY_PROJECT = { assets: {}, facts: {} }

/** What this intake will merge, computed from the same rows the writer uses. */
function plannedStaged(set) {
  return set.media.map((entry) => ({ ...entry, relative: destinationFor(entry) }))
}

/** The exact byte count `ReviewFilmStore` checks before writing facts or assets. */
function jsonBytes(value) {
  return Buffer.byteLength(JSON.stringify(value, null, 2), 'utf8')
}

function assertJsonFits(label, value) {
  const bytes = jsonBytes(value)
  if (bytes <= JSON_LIMIT) return
  const size = (bytes / 1024 / 1024).toFixed(1)
  const limit = (JSON_LIMIT / 1024 / 1024).toFixed(JSON_LIMIT % (1024 * 1024) ? 1 : 0)
  throw new ExperimentSetError(
    `合并后的${label}约 ${size} MiB，超过单期 ${limit} MiB 的保存上限；请减少题目或缩短回答后重新选择。本次未创建工程，也未导入任何素材。`,
    'SET_TOO_LARGE',
  )
}

/**
 * Refuse an intake whose files could not be saved, before an episode exists or
 * a stream is opened. Answers are never trimmed to fit: silently shortening a
 * model reply would change what the review film claims was said.
 */
function assertIntakeFits(project, set) {
  const { assets, media, changed } = mergeAssets(set, project, plannedStaged(set))
  if (changed) assertJsonFits('素材表', assets)
  assertJsonFits('事实表', mergeFacts(project, set, media))
}

/**
 * Receive one experiment-set handoff: create (or resume) one episode, copy and
 * verify its selected recordings, then record assets and facts together.
 * Returns the same `{ id, title, menu }` shape as the single-experiment action.
 */
export async function applyExperimentSet(store, material, handoff) {
  const set = normalizeExperimentSet(material)
  const handoffId = text(handoff?.handoffId, 128)
  const sourceHandoff = handoffId
    ? { handoffId, ...(typeof handoff?.key === 'string' && handoff.key ? { key: handoff.key.slice(0, 4000) } : {}) }
    : { handoffId: experimentSetKey(set) }

  const found = await findEpisode(store, sourceHandoff.handoffId)
  if (found) {
    // A completed intake is replayed without rewriting anything: in particular
    // it must not touch a manuscript the creator has edited since.
    if (evidenceComplete(found.project.facts)) return result(found.entry)
    assertIntakeFits(found.project, set)
    return finishInto(store, found.entry, found.project, set, stagingBase(store))
  }

  // The facts file carries every answer, so twenty long replies can exceed the
  // store's 1 MiB budget only at the last write. Estimate the exact final bytes
  // first: a too-large set must fail with nothing created and no stream opened.
  assertIntakeFits(EMPTY_PROJECT, set)

  const base = stagingBase(store)
  if (!base) {
    // A store without a workspace root can still receive, but it has to create
    // the episode first; the verified files are then staged beside its media.
    const item = await store.create(set.title, { sourceHandoff })
    return finishInto(store, item, await store.readProject(item.id), set, null)
  }

  // Copy and verify every stream before an episode exists. A missing or bad
  // file therefore leaves no empty project behind for the creator to clean up.
  const stagedAll = await stageAll(base, set.media)
  try {
    const raced = await findEpisode(store, sourceHandoff.handoffId)
    const entry = raced?.entry ?? await store.create(set.title, { sourceHandoff })
    const project = raced?.project ?? await store.readProject(entry.id)
    if (evidenceComplete(project.facts)) return result(entry)
    return await placeAndRecord(store, entry, project, set, stagedAll)
  } finally {
    await rm(stagedAll.staging, { recursive: true, force: true }).catch(() => {})
  }
}

async function findEpisode(store, handoffId) {
  const entry = store.entries().find((item) => item.sourceHandoff?.handoffId === handoffId)
  return entry ? { entry, project: await store.readProject(entry.id) } : null
}

/** Private staging beside the pack workspace, or null for an injected test store. */
function stagingBase(store) {
  if (typeof store.root === 'string' && store.root) return join(store.root, '.intake')
  if (typeof store.workspacePath === 'string' && store.workspacePath) return join(store.workspacePath, 'tmp', 'intake')
  return null
}

async function finishInto(store, entry, project, set, base) {
  const stagedAll = await stageAll(base ?? join(project.dir, 'media'), set.media)
  try {
    return await placeAndRecord(store, entry, project, set, stagedAll)
  } finally {
    await rm(stagedAll.staging, { recursive: true, force: true }).catch(() => {})
  }
}

async function placeAndRecord(store, entry, project, set, stagedAll) {
  await placeAll(project.dir, stagedAll.staging, stagedAll.staged)
  const { assets, media, changed } = mergeAssets(set, project, stagedAll.staged)
  if (changed) {
    await store.saveAssets(entry.id, JSON.stringify(assets, null, 2), project.episode.revision)
    project = await store.readProject(entry.id)
  }
  const facts = mergeFacts(project, set, media)
  await store.saveFacts(entry.id, JSON.stringify(facts, null, 2), project.episode.revision)
  return result(store.entries().find((item) => item.id === entry.id) ?? entry)
}

function result(entry) {
  return { id: entry.id, title: entry.title, menu: 'studio' }
}

export { MAX_ITEMS, VIDEO_EXT }