/**
 * Manually attach one of this episode's own videos to a question/model run.
 *
 * The studio handoff only registers the videos the source explicitly selected.
 * When a run still says "待补画面", the creator can pick one of the videos that
 * already belongs to this episode and mark it as a manual reference. This is
 * deliberately a separate, additive record:
 *
 * - the path comes from this episode's own `assets.json`, never from the browser;
 * - the file must live under `media/`, be a regular file (no absolute paths,
 *   `..` segments or symlinks) and really probe as a video;
 * - the bytes and SHA-256 are measured here, and a recorded origin hash must
 *   match, so a swapped asset is refused;
 * - the fact is written with `manual: true`, and only such items can be removed;
 * - unlink never touches the asset file or an automatic evidence entry.
 */

import { lstat, realpath } from 'node:fs/promises'
import { extname, isAbsolute, join, posix, relative } from 'node:path'
import { probeMedia, sha256File } from './assets.mjs'

const VIDEO_EXT = new Set(['.mp4', '.mov', '.m4v', '.webm', '.mkv'])
const HASH = /^[a-f0-9]{64}$/iu
const ID_LIMIT = 128

export class FootageLinkError extends Error {
  constructor(message, code = 'FOOTAGE_LINK') {
    super(message)
    this.name = 'FootageLinkError'
    this.code = code
  }
}

function isObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function identifier(value, label) {
  const raw = typeof value === 'string' ? value.trim() : ''
  if (!raw) return ''
  if (raw.length > ID_LIMIT) throw new FootageLinkError(`${label}过长。`, 'LINK_SELECTION')
  return raw
}

function sameId(left, right) {
  if (left === undefined || left === null || right === undefined || right === null) return false
  return String(left) === String(right)
}

function hasId(value) {
  return (typeof value === 'string' && value.trim().length > 0)
    || (typeof value === 'number' && Number.isFinite(value))
}

/**
 * An episode-owned media path. Only forward-slash `media/<name>` is accepted;
 * absolute roots, drive letters, backslashes and traversal are refused before
 * anything is looked up on disk.
 */
export function relativeMediaFile(value) {
  const raw = typeof value === 'string' ? value.trim() : ''
  if (!raw) throw new FootageLinkError('这条素材没有登记文件路径。', 'LINK_PATH')
  if (raw.includes('\0') || raw.includes('\\')) {
    throw new FootageLinkError('素材路径格式无效。', 'LINK_PATH')
  }
  if (raw.startsWith('/') || /^[A-Za-z]:/u.test(raw)) {
    throw new FootageLinkError('素材路径必须是本期项目内的相对路径。', 'LINK_PATH')
  }
  const normalized = posix.normalize(raw)
  if (normalized !== raw) throw new FootageLinkError('素材路径没有规范化。', 'LINK_PATH')
  const parts = normalized.split('/')
  if (parts.length < 2 || parts[0] !== 'media') {
    throw new FootageLinkError('只能关联本期 media/ 目录里的素材。', 'LINK_PATH')
  }
  if (parts.some((part) => !part || part === '.' || part === '..')) {
    throw new FootageLinkError('素材路径不能越出 media/ 目录。', 'LINK_PATH')
  }
  return normalized
}

/** Validate the small, browser-supplied selection shape; ids are opaque. */
export function normalizeFootageSelection(value) {
  if (!isObject(value)) throw new FootageLinkError('没有选择要关联的题目、模型与视频。', 'LINK_SELECTION')
  const taskId = identifier(value.taskId, '题目编号')
  const runId = identifier(value.runId, '模型轮次编号')
  const alias = identifier(value.alias, '素材别名')
  if (!taskId || !runId || !alias) {
    throw new FootageLinkError('请选择题目、模型轮次和本期视频。', 'LINK_SELECTION')
  }
  return { taskId, runId, alias }
}

function multiEvidence(facts) {
  const evidence = isObject(facts) && isObject(facts.evidence) ? facts.evidence : null
  if (!evidence || !Array.isArray(evidence.experiments) || evidence.experiments.length === 0) {
    throw new FootageLinkError('只有多题合并的制片项目才能手动关联画面。', 'LINK_NOT_MULTI')
  }
  if (!Array.isArray(evidence.media)) {
    throw new FootageLinkError('这批证据没有视频关联清单，不能伪造手动关联。', 'LINK_MEDIA_MISSING')
  }
  return evidence
}

function questionAndRun(evidence, taskId, runId) {
  let question = null
  for (const candidate of evidence.experiments) {
    if (!isObject(candidate) || !sameId(candidate.id, taskId)) continue
    question = candidate
    const runs = Array.isArray(candidate.runs) ? candidate.runs : []
    const run = runs.find((item) => isObject(item) && sameId(item.id, runId))
    if (run) return { question, run }
  }
  if (question) throw new FootageLinkError('这道题没有所选的模型轮次。', 'LINK_RUN')
  throw new FootageLinkError('所选题目不属于本期多题证据。', 'LINK_TASK')
}

function assetFor(assets, alias) {
  if (!isObject(assets) || !Object.hasOwn(assets, alias)) {
    throw new FootageLinkError('所选视频不是本期项目里已登记的素材。', 'LINK_ALIAS')
  }
  const asset = assets[alias]
  if (!isObject(asset)) throw new FootageLinkError('这条素材登记无效。', 'LINK_ALIAS')
  return asset
}

function recordedHash(asset) {
  const origin = isObject(asset.origin) ? asset.origin : null
  const value = typeof origin?.sha256 === 'string' ? origin.sha256.trim().toLowerCase() : ''
  if (!value) return ''
  if (!HASH.test(value)) throw new FootageLinkError('素材登记的摘要无效，请重新登记。', 'LINK_HASH')
  return value
}

/**
 * Resolve the asset inside this episode's `media/` directory and prove it is a
 * readable video. The returned path is relative to the episode, exactly as it
 * must be stored in `evidence.media`.
 */
async function verifyVideo(episodeDir, asset, signal) {
  const file = relativeMediaFile(asset.file)
  const mediaDir = join(episodeDir, 'media')
  const mediaInfo = await lstat(mediaDir).catch(() => null)
  if (!mediaInfo || !mediaInfo.isDirectory() || mediaInfo.isSymbolicLink()) {
    throw new FootageLinkError('本期 media/ 目录不存在或不是普通目录。', 'LINK_PATH')
  }
  const mediaRoot = await realpath(mediaDir)
  const candidate = join(episodeDir, ...file.split('/'))
  const info = await lstat(candidate).catch(() => null)
  if (!info || !info.isFile() || info.isSymbolicLink()) {
    throw new FootageLinkError('这条素材不是本期 media/ 里的普通文件。', 'LINK_PATH')
  }
  const real = await realpath(candidate)
  const inside = relative(mediaRoot, real)
  if (!inside || isAbsolute(inside) || inside.split(/[\\/]/u).includes('..')) {
    throw new FootageLinkError('素材软链指向了 media/ 之外。', 'LINK_PATH')
  }
  if (!VIDEO_EXT.has(extname(real).toLowerCase())) {
    throw new FootageLinkError('只能关联视频素材。', 'LINK_NOT_VIDEO')
  }

  const declared = recordedHash(asset)
  const sha256 = await sha256File(real)
  if (declared && declared !== sha256) {
    throw new FootageLinkError('素材内容与登记摘要不一致，请重新分析后再关联。', 'LINK_HASH')
  }
  let probed
  try {
    probed = await probeMedia(real, { signal })
  } catch {
    throw new FootageLinkError('这个素材不是可读取的视频。', 'LINK_NOT_VIDEO')
  }
  if (probed.kind !== 'video') throw new FootageLinkError('只能关联视频素材。', 'LINK_NOT_VIDEO')
  return { path: file, bytes: info.size, sha256 }
}

function manualItem(evidence, taskId, runId, alias) {
  return evidence.media.find((item) => isObject(item)
    && sameId(item.taskId, taskId)
    && sameId(item.runId, runId)
    && (typeof item.alias === 'string' ? item.alias.trim() : '') === alias)
}

/**
 * Add one `manual: true` media entry for an existing question/run. An automatic
 * entry for the same triple is never duplicated or overwritten.
 */
export async function linkManualFootage({ episodeDir, facts, assets, selection, signal }) {
  const chosen = normalizeFootageSelection(selection)
  const evidence = multiEvidence(facts)
  const { question, run } = questionAndRun(evidence, chosen.taskId, chosen.runId)
  if (!hasId(question.id) || !hasId(run.id)) {
    throw new FootageLinkError('题目或模型轮次缺少有效编号，不能关联。', 'LINK_RUN')
  }
  const asset = assetFor(assets, chosen.alias)

  const existing = manualItem(evidence, chosen.taskId, chosen.runId, chosen.alias)
  if (existing) {
    if (existing.manual !== true) {
      throw new FootageLinkError('这条视频已经作为自动证据关联，无需重复手动关联。', 'LINK_DUPLICATE')
    }
    return { changed: false, facts, media: evidence.media, item: existing }
  }

  const video = await verifyVideo(episodeDir, asset, signal)
  const item = {
    taskId: String(question.id),
    runId: String(run.id),
    path: video.path,
    bytes: video.bytes,
    sha256: video.sha256,
    alias: chosen.alias,
    manual: true,
  }
  const media = [...evidence.media, item]
  return {
    changed: true,
    facts: { ...facts, evidence: { ...evidence, media } },
    media,
    item,
  }
}

/**
 * Remove one manual reference. Automatic entries are refused, and no asset
 * file is deleted: the video still belongs to this episode.
 */
export function unlinkManualFootage({ facts, selection }) {
  const chosen = normalizeFootageSelection(selection)
  const evidence = multiEvidence(facts)
  const item = manualItem(evidence, chosen.taskId, chosen.runId, chosen.alias)
  if (!item) {
    throw new FootageLinkError('没有找到这条手动关联，刷新后再试。', 'LINK_MISSING')
  }
  if (item.manual !== true) {
    throw new FootageLinkError('自动证据不能在这里撤销；只能撤销手动关联。', 'LINK_AUTOMATIC')
  }
  const media = evidence.media.filter((candidate) => candidate !== item)
  return {
    changed: true,
    facts: { ...facts, evidence: { ...evidence, media } },
    media,
    item,
  }
}

export { VIDEO_EXT }