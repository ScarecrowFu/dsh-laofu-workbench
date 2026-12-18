import { createHash, randomUUID } from 'node:crypto'
import { copyFile, mkdir, readFile, readdir, rename, rm, stat } from 'node:fs/promises'
import { join, relative, resolve, sep } from 'node:path'
import { SerialQueue, writeAtomic, writeJsonAtomic } from '../../pack-sdk/store.mjs'
import { materializeEdit } from './engine/edit.mjs'
import { computeFacts } from './engine/facts.mjs'
import { digestFile, normalizePreviewProof } from './engine/preview-proof.mjs'
import { parseScript } from './engine/script.mjs'

const EPISODE_ID = /^[a-f0-9-]{36}$/iu
const EDIT_ID = /^[a-f0-9-]{36}$/iu
const NUMBER = /^EP\d{1,3}$/u
const SCRIPT_LIMIT = 2 * 1024 * 1024
/**
 * The one on-disk JSON budget for facts and assets. Exported so an intake can
 * check the exact bytes it is about to write before it creates an episode or
 * consumes a single media stream; the writer still enforces it on its own.
 */
export const JSON_LIMIT = 1024 * 1024

/** A store rejection the gateway can show verbatim. */
export class ReviewFilmStoreError extends Error {
  constructor(message, code = 'REVIEW_FILM_STORE') {
    super(message)
    this.name = 'ReviewFilmStoreError'
    this.code = code
  }
}

/** The record changed since the page read it; the page must reload before saving. */
export class RevisionConflictError extends ReviewFilmStoreError {
  constructor() {
    super('这一期已在别处修改，请刷新后再保存。', 'REVISION_CONFLICT')
    this.name = 'RevisionConflictError'
  }
}

function now() {
  return new Date().toISOString()
}

function object(value, label) {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    throw new ReviewFilmStoreError(`${label}必须是对象。`, 'INVALID_INPUT')
  }
  return value
}

function readJsonOrNull(path) {
  return readFile(path, 'utf8').then(
    (text) => JSON.parse(text),
    (error) => {
      if (error?.code === 'ENOENT') return null
      throw error
    },
  )
}

function isObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

/** Tolerantly read optional edit state: a corrupt file is "not usable", not a crash. */
async function readOptionalJson(path) {
  try {
    return { ok: true, value: await readJsonOrNull(path) }
  } catch {
    return { ok: false, value: null }
  }
}

function editFile(dir, ...parts) {
  return join(dir, 'edit', ...parts)
}

function editStateFile(dir) {
  return editFile(dir, 'current.json')
}

function candidateContentFile(dir, candidateId) {
  return editFile(dir, 'candidates', `${candidateId}.json`)
}

function candidateVoiceFile(dir, candidateId) {
  return editFile(dir, 'voice', `${candidateId}.wav`)
}

function undoPointerFile(dir) {
  return editFile(dir, 'undo.json')
}

function journalFile(dir) {
  return editFile(dir, 'journal.json')
}

function previewSidecarFile(dir) {
  return editFile(dir, 'preview.json')
}

function noticeFile(dir) {
  return editFile(dir, 'notice.json')
}

function undoDirFor(dir, undoId) {
  return EDIT_ID.test(String(undoId ?? '')) ? editFile(dir, 'undo', String(undoId)) : null
}

/** A stable sentence id is a file basename, never a path. */
function validLineId(value) {
  return typeof value === 'string'
    && value.length > 0
    && value.length <= 200
    && value !== '.'
    && value !== '..'
    && !/[\\/\0]/u.test(value)
}

/** Resolve a stored relative path and refuse anything outside `root`. */
function insidePath(root, relative) {
  if (typeof relative !== 'string' || !relative || relative.includes('\0')) return null
  const base = resolve(root)
  const target = resolve(root, relative)
  return target === base || target.startsWith(`${base}${sep}`) ? target : null
}

/** A direct child directory, addressed by one UUID segment only. */
function directChild(root, name) {
  if (!EDIT_ID.test(String(name ?? ''))) return null
  return join(root, String(name))
}

function sha256(bytes) {
  return createHash('sha256').update(bytes).digest('hex')
}

/** Key-sorted JSON so a rewrite that only reorders keys is not a content change. */
function stableJson(value) {
  const sort = (item) => {
    if (Array.isArray(item)) return item.map(sort)
    if (isObject(item)) {
      return Object.fromEntries(Object.keys(item).sort().map((key) => [key, sort(item[key])]))
    }
    return item
  }
  return JSON.stringify(sort(value))
}

function backupStamp() {
  return new Date().toISOString().replace(/[:.]/gu, '-')
}

/** The current voice and word timings of one sentence, used to detect unversioned changes. */
async function readSourceFingerprint(dir, lineId) {
  if (!validLineId(lineId)) {
    throw new ReviewFilmStoreError('句子编号无效。', 'INVALID_INPUT')
  }
  const voicePath = join(dir, 'voice', `${lineId}.wav`)
  let voice
  try {
    const [bytes, info] = await Promise.all([readFile(voicePath), stat(voicePath)])
    voice = { present: true, sha256: sha256(bytes), bytes: info.size }
  } catch (error) {
    if (error?.code !== 'ENOENT') throw error
    voice = { present: false, sha256: null, bytes: 0 }
  }
  const words = await readWords(dir)
  const entry = Object.prototype.hasOwnProperty.call(words, lineId) ? words[lineId] : undefined
  const hasWords = entry !== undefined
  return {
    voice,
    words: {
      present: hasWords,
      sha256: hasWords ? sha256(Buffer.from(stableJson(entry), 'utf8')) : null,
    },
  }
}

function sameFingerprint(left, right) {
  return stableJson(left) === stableJson(right)
}

function requireRevision(value) {
  const revision = Number(value)
  if (value === undefined || value === null || value === ''
    || !Number.isInteger(revision) || revision < 0) {
    throw new ReviewFilmStoreError('缺少有效的当前版本号，请刷新后重试。', 'EDIT_REVISION_REQUIRED')
  }
  return revision
}

async function readWords(dir) {
  const { ok, value } = await readOptionalJson(join(dir, 'voice', 'words.json'))
  if (!ok || (value !== null && !isObject(value))) {
    // Rewriting from an empty object would silently drop every other
    // sentence's timings. Refuse instead of guessing.
    throw new ReviewFilmStoreError('配音词时间文件已损坏，请先修复 voice/words.json 再改稿。', 'EDIT_SOURCE_CORRUPT')
  }
  return value ?? {}
}

async function writeWords(dir, words) {
  const path = join(dir, 'voice', 'words.json')
  if (Object.keys(words).length === 0) {
    await rm(path, { force: true })
    return
  }
  await mkdir(join(dir, 'voice'), { recursive: true, mode: 0o700 })
  await writeJsonAtomic(path, words)
}

/**
 * Snapshot the files an undo would have to restore. The backup is written
 * before the commit journal, so a crash can never leave a journal that points
 * at an incomplete backup.
 */
async function backupEditState({
  dir, undoDir, project, record, undoId, candidateId, targetRevision, lineId, after,
}) {
  await mkdir(undoDir, { recursive: true, mode: 0o700 })
  await writeJsonAtomic(join(undoDir, 'episode.json'), record)
  await writeAtomic(join(undoDir, 'script.md'), project.script ?? '', { encoding: 'utf8' })
  await writeJsonAtomic(join(undoDir, 'storyboard.json'), project.storyboard ?? { shots: [] })
  let hadVoice = false
  try {
    const info = await stat(join(dir, 'voice', `${lineId}.wav`))
    if (info.isFile()) hadVoice = true
  } catch { /* no old voice */ }
  const words = await readWords(dir)
  if (hadVoice) {
    await copyFile(join(dir, 'voice', `${lineId}.wav`), join(undoDir, 'voice.wav'))
  }
  const wordsEntry = Object.prototype.hasOwnProperty.call(words, lineId)
    ? { present: true, value: words[lineId] }
    : { present: false }
  const meta = {
    id: undoId,
    revision: targetRevision,
    lineId,
    baseRevision: record.revision,
    candidateId,
    createdAt: now(),
    voice: { hadVoice, words: wordsEntry },
    // The state apply promises to leave behind. Undo may only run while this is
    // still exactly what is on disk, so a later manual upload/delete/TTS job is
    // never overwritten.
    after: after ?? null,
  }
  await writeJsonAtomic(join(undoDir, 'meta.json'), meta)
  return meta
}

/**
 * Restore script, storyboard, episode fields, voice and word timings from an
 * undo backup. `revision` is explicit: a failed apply restores the old number,
 * while a completed undo moves forward by one.
 */
async function restoreEditState({ dir, undoDir, revision }) {
  let meta
  try {
    meta = await readJsonOrNull(join(undoDir, 'meta.json'))
    if (!isObject(meta) || !validLineId(meta.lineId)) {
      throw new ReviewFilmStoreError('撤回记录已损坏，已保留备份，请人工检查。', 'EDIT_UNDO_CORRUPT')
    }
    // Read and verify the whole backup before touching the live episode. A
    // crash can then only happen between complete files, never after the voice
    // was deleted but before its backup was restored.
    const script = await readFile(join(undoDir, 'script.md'), 'utf8')
    const storyboard = await readFile(join(undoDir, 'storyboard.json'), 'utf8')
    const record = JSON.parse(await readFile(join(undoDir, 'episode.json'), 'utf8'))
    if (!isObject(record)) throw new ReviewFilmStoreError('撤回记录已损坏，已保留备份，请人工检查。', 'EDIT_UNDO_CORRUPT')
    if (meta.voice?.hadVoice) {
      const backup = await stat(join(undoDir, 'voice.wav')).catch(() => null)
      if (!backup?.isFile()) {
        throw new ReviewFilmStoreError('撤回记录缺少原配音备份，已保留备份，请人工检查。', 'EDIT_UNDO_CORRUPT')
      }
    }
    await writeAtomic(join(dir, 'script.md'), script, { encoding: 'utf8' })
    await writeAtomic(join(dir, 'storyboard.json'), storyboard)
    await rm(join(dir, 'voice', 'build'), { recursive: true, force: true })
    await rm(join(dir, 'voice', `${meta.lineId}.wav`), { force: true })
    if (meta.voice?.hadVoice) {
      await mkdir(join(dir, 'voice'), { recursive: true, mode: 0o700 })
      await copyFile(join(undoDir, 'voice.wav'), join(dir, 'voice', `${meta.lineId}.wav`))
    }
    const words = await readWords(dir)
    if (meta.voice?.words?.present) words[meta.lineId] = meta.voice.words.value
    else delete words[meta.lineId]
    await writeWords(dir, words)
    record.revision = Number(revision)
    record.updatedAt = now()
    await writeJsonAtomic(join(dir, 'episode.json'), record)
    return record
  } catch (error) {
    if (error instanceof ReviewFilmStoreError) throw error
    if (error?.code === 'ENOENT') {
      throw new ReviewFilmStoreError('撤回记录不完整，已保留备份，请人工检查。', 'EDIT_UNDO_CORRUPT')
    }
    throw new ReviewFilmStoreError(`撤回失败，原记录不完整：${error?.message ?? error}`, 'EDIT_UNDO_CORRUPT')
  }
}

function episodeNumber(index) {
  const used = index
    .map((entry) => /^EP(\d{1,3})$/u.exec(String(entry.number ?? '')))
    .filter(Boolean)
    .map((match) => Number(match[1]))
  return `EP${used.length ? Math.max(...used) + 1 : 1}`
}

function publicEpisode(record) {
  const { lineIds, ...rest } = record
  return { ...rest, lineCount: Object.keys(lineIds ?? {}).length }
}

function initialSummary() {
  return { stage: 'script', chapters: 0, lines: 0, shots: 0, issues: 0, ready: false }
}

/** The studio handoff that created this episode, kept for idempotent replay. */
function sourceHandoff(value) {
  if (value === undefined || value === null) return null
  const input = object(value, '交接来源')
  const handoffId = typeof input.handoffId === 'string' ? input.handoffId.trim().slice(0, 128) : ''
  if (!handoffId) throw new ReviewFilmStoreError('交接标识无效。', 'INVALID_INPUT')
  const key = typeof input.key === 'string' ? input.key.slice(0, 4000) : ''
  return { handoffId, ...(key ? { key } : {}) }
}

/** Tolerant read used while adopting episode directories: bad metadata must not hide an episode. */
function storedSourceHandoff(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null
  const handoffId = typeof value.handoffId === 'string' ? value.handoffId.trim().slice(0, 128) : ''
  if (!handoffId) return null
  const key = typeof value.key === 'string' ? value.key.slice(0, 4000) : ''
  return { handoffId, ...(key ? { key } : {}) }
}

/** Durable state for one review-film series: an episode index plus one directory per episode. */
export default class ReviewFilmStore {
  constructor(workspacePath) {
    this.workspacePath = workspacePath
    this.root = join(workspacePath, 'data')
    this.episodesRoot = join(this.root, 'episodes')
    this.indexPath = join(this.root, 'episodes.json')
    this.writes = new SerialQueue()
    this.index = []
  }

  async init() {
    await mkdir(this.episodesRoot, { recursive: true, mode: 0o700 })
    this.index = await readJsonOrNull(this.indexPath) ?? []
    if (!Array.isArray(this.index)) throw new ReviewFilmStoreError('剧集索引损坏，请从备份恢复。', 'INDEX_INVALID')
    await this.reconcile()
    await this.recoverEdits()
    return this
  }

  /** Adopt episode directories the index does not know about (manual restore or copy). */
  async reconcile() {
    const ids = new Set(this.index.map((entry) => entry.id))
    let changed = false
    for (const entry of await readdir(this.episodesRoot, { withFileTypes: true })) {
      if (!entry.isDirectory() || !EPISODE_ID.test(entry.name) || ids.has(entry.name)) continue
      const record = await readJsonOrNull(join(this.episodesRoot, entry.name, 'episode.json'))
      if (!record) continue
      const handoff = storedSourceHandoff(record.sourceHandoff)
      this.index.push({
        id: record.id,
        number: record.number,
        title: record.title,
        createdAt: record.createdAt,
        updatedAt: record.updatedAt,
        revision: record.revision ?? 0,
        // `record.summary` is the publish blurb, not the computed stage summary.
        // The index owns the latter; a restored episode starts as a draft.
        summary: initialSummary(),
        ...(handoff ? { sourceHandoff: handoff } : {}),
      })
      changed = true
    }
    if (changed) await this.#writeIndex()
  }

  /** Reject a context that belongs to another pack or workspace. */
  assertWorkspace(context) {
    if (!context || typeof context.workspacePath !== 'string' || resolve(context.workspacePath) !== resolve(this.workspacePath)) {
      throw new ReviewFilmStoreError('这个请求不属于当前能力包工作区。', 'WORKSPACE_MISMATCH')
    }
  }

  list() {
    return [...this.index].sort((left, right) => {
      const a = Number(/^EP(\d+)$/u.exec(String(left.number))?.[1] ?? 0)
      const b = Number(/^EP(\d+)$/u.exec(String(right.number))?.[1] ?? 0)
      return b - a || String(right.updatedAt).localeCompare(String(left.updatedAt))
    })
  }

  entries() {
    return this.list().map((entry) => ({ ...entry, summary: entry.summary ?? initialSummary() }))
  }

  async create(title, options = {}) {
    const text = String(title ?? '').trim()
    const handoff = sourceHandoff(options?.sourceHandoff)
    return this.writes.run('review-film:store', async () => {
      const number = episodeNumber(this.index)
      const id = randomUUID()
      const stamp = now()
      const record = {
        id,
        version: 1,
        number,
        title: text ? text.slice(0, 120) : '未命名视频',
        subtitle: '',
        summary: '',
        accent: '#5B7CFA',
        coverAt: 3,
        tail: 1,
        voiceMode: 'local',
        pronounce: {},
        cuts: {},
        lineIds: {},
        revision: 0,
        createdAt: stamp,
        updatedAt: stamp,
        ...(handoff ? { sourceHandoff: handoff } : {}),
      }
      const dir = join(this.episodesRoot, id)
      await mkdir(dir, { recursive: true, mode: 0o700 })
      await writeJsonAtomic(join(dir, 'episode.json'), record)
      await writeAtomic(join(dir, 'script.md'), '### 开场\n\n', { encoding: 'utf8' })
      await writeJsonAtomic(join(dir, 'facts.json'), { values: {}, prices: [0, 0, 0], runs: {}, expect: {} })
      await writeJsonAtomic(join(dir, 'assets.json'), {})
      await writeJsonAtomic(join(dir, 'storyboard.json'), { shots: [] })
      this.index.push({
        id,
        number,
        title: record.title,
        createdAt: stamp,
        updatedAt: stamp,
        revision: 0,
        summary: initialSummary(),
        ...(handoff ? { sourceHandoff: handoff } : {}),
      })
      await this.#writeIndex()
      return publicEpisode(record)
    })
  }

  async readProject(id) {
    const dir = this.#directory(id)
    const record = await readJsonOrNull(join(dir, 'episode.json'))
    if (!record) throw new ReviewFilmStoreError('这一期不存在或已被移除。', 'EPISODE_NOT_FOUND')
    const [script, facts, assets, storyboard] = await Promise.all([
      readFile(join(dir, 'script.md'), 'utf8').catch((error) => {
        if (error?.code === 'ENOENT') return ''
        throw error
      }),
      readJsonOrNull(join(dir, 'facts.json')),
      readJsonOrNull(join(dir, 'assets.json')),
      readJsonOrNull(join(dir, 'storyboard.json')),
    ])
    return { dir, episode: record, script, facts, assets, storyboard }
  }

  async getEpisode(id) {
    const { episode, script, facts, assets, storyboard } = await this.readProject(id)
    return {
      episode: publicEpisode(episode),
      script,
      facts: `${JSON.stringify(facts ?? {}, null, 2)}\n`,
      assets: `${JSON.stringify(assets ?? {}, null, 2)}\n`,
      storyboard: `${JSON.stringify(storyboard ?? { shots: [] }, null, 2)}\n`,
    }
  }

  saveScript(id, text, expectedRevision) {
    return this.#mutate(id, expectedRevision, async (dir, record) => {
      const value = String(text ?? '')
      if (Buffer.byteLength(value, 'utf8') > SCRIPT_LIMIT) {
        throw new ReviewFilmStoreError('口播稿超过 2 MiB，请拆分或精简。', 'INVALID_INPUT')
      }
      await writeAtomic(join(dir, 'script.md'), value.endsWith('\n') || value === '' ? value : `${value}\n`, { encoding: 'utf8' })
      return record
    })
  }

  saveFacts(id, source, expectedRevision) {
    return this.#saveJson(id, 'facts.json', source, expectedRevision, '事实表')
  }

  /** Merge per-sentence number provenance; `null` removes an override. */
  async updateNumbers(id, entries, expectedRevision) {
    return this.#mutate(id, expectedRevision, async (dir, record) => {
      const input = object(entries, '数字来源')
      if (Object.keys(input).length > 500) throw new ReviewFilmStoreError('一次最多更新 500 条数字来源。', 'INVALID_INPUT')
      const numbers = { ...(record.numbers ?? {}) }
      for (const [stableId, value] of Object.entries(input)) {
        if (!/^[\w-]{1,64}$/u.test(stableId)) throw new ReviewFilmStoreError('句子编号无效。', 'INVALID_INPUT')
        if (value === null) {
          delete numbers[stableId]
          continue
        }
        const item = object(value, '数字条目')
        const kind = item.kind === 'descriptive' ? 'descriptive' : 'stat'
        const source = typeof item.source === 'string' ? item.source.trim().slice(0, 500) : ''
        numbers[stableId] = { kind, ...(source ? { source } : {}) }
      }
      return { ...record, numbers }
    })
  }

  saveAssets(id, source, expectedRevision) {
    return this.#saveJson(id, 'assets.json', source, expectedRevision, '素材表')
  }

  saveStoryboard(id, source, expectedRevision) {
    return this.#saveJson(id, 'storyboard.json', source, expectedRevision, '分镜')
  }

  saveMeta(id, patch, expectedRevision) {
    return this.#mutate(id, expectedRevision, async (dir, record) => {
      const input = object(patch, '修改内容')
      const next = { ...record }
      if (input.title !== undefined) {
        const title = String(input.title).trim()
        if (!title || title.length > 120) throw new ReviewFilmStoreError('标题需要 1–120 个字符。', 'INVALID_INPUT')
        next.title = title
      }
      if (input.shotDensity !== undefined) next.shotDensity = input.shotDensity === 'detailed' ? 'detailed' : 'standard'
      if (input.subtitle !== undefined) next.subtitle = String(input.subtitle).slice(0, 200)
      if (input.summary !== undefined) next.summary = String(input.summary).slice(0, 2000)
      if (input.accent !== undefined) {
        const accent = String(input.accent).trim()
        if (!/^#[a-fA-F0-9]{6}$/u.test(accent)) throw new ReviewFilmStoreError('主题色需要 #RRGGBB。', 'INVALID_INPUT')
        next.accent = accent
      }
      if (input.coverAt !== undefined) {
        const coverAt = Number(input.coverAt)
        if (!Number.isFinite(coverAt) || coverAt < 0 || coverAt > 86_400) throw new ReviewFilmStoreError('封面选帧超出范围。', 'INVALID_INPUT')
        next.coverAt = coverAt
      }
      if (input.tail !== undefined) {
        const tail = Number(input.tail)
        if (!Number.isFinite(tail) || tail < 0 || tail > 10) throw new ReviewFilmStoreError('片尾留白需要 0–10 秒。', 'INVALID_INPUT')
        next.tail = tail
      }
      if (input.voiceMode !== undefined) {
        if (!['local', 'tts'].includes(input.voiceMode)) throw new ReviewFilmStoreError('配音来源无效。', 'INVALID_INPUT')
        next.voiceMode = input.voiceMode
      }
      if (input.pronounce !== undefined) next.pronounce = object(input.pronounce, '朗读替换')
      if (input.cuts !== undefined) next.cuts = object(input.cuts, '字幕断句')
      return next
    })
  }

  /** Persist the derived sentence-id mapping without bumping the edit revision. */
  async updateLineIds(id, lineIds) {
    return this.writes.run('review-film:store', async () => {
      const dir = this.#directory(id)
      const record = await readJsonOrNull(join(dir, 'episode.json'))
      if (!record) return null
      // Replace, not merge: the mapping belongs to the current script. A key
      // that no longer exists must not resurrect an old custom id if the line
      // comes back later. This matches the source engine's `line_ids.json`.
      record.lineIds = { ...(lineIds ?? {}) }
      await writeJsonAtomic(join(dir, 'episode.json'), record)
      return null
    })
  }

  async updateSummary(id, summary) {
    return this.writes.run('review-film:store', async () => {
      const entry = this.index.find((item) => item.id === id)
      if (!entry) return null
      entry.summary = { ...initialSummary(), ...summary }
      entry.updatedAt = now()
      await this.#writeIndex()
      return entry.summary
    })
  }

  /** Record the last successful cut so the episode list can say "已出片". */
  /** A storyboard draft awaiting review; kept apart from the approved file. */
  async saveProposal(id, proposal) {
    return this.writes.run('review-film:store', async () => {
      const dir = this.#directory(id)
      await writeJsonAtomic(join(dir, 'storyboard.proposal.json'), proposal)
      return proposal
    })
  }

  async readProposal(id) {
    return readJsonOrNull(join(this.#directory(id), 'storyboard.proposal.json'))
  }

  /**
   * Approve one chapter. The approved storyboard is only written once every
   * chapter is approved: a half-approved film would fail validation and look
   * like corruption to the rest of the pipeline.
   */
  async approveProposalChapter(id, chapterIndex, expectedRevision) {
    let outcome = null
    const episode = await this.#mutate(id, expectedRevision, async (dir, record) => {
      const proposal = await readJsonOrNull(join(dir, 'storyboard.proposal.json'))
      if (!proposal) throw new ReviewFilmStoreError('还没有分镜提案，请先生成提案。', 'PROPOSAL_MISSING')
      const chapter = Number(chapterIndex)
      if (!Number.isInteger(chapter) || !proposal.chapters.some((item) => item.index === chapter)) {
        throw new ReviewFilmStoreError('没有这一章。', 'PROPOSAL_CHAPTER')
      }
      proposal.approvedChapters = [...new Set([...(proposal.approvedChapters ?? []), chapter])].sort((left, right) => left - right)
      if (proposal.approvedChapters.length === proposal.chapters.length) {
        await writeJsonAtomic(join(dir, 'storyboard.json'), { shots: proposal.shots })
        proposal.status = 'approved'
      }
      await writeJsonAtomic(join(dir, 'storyboard.proposal.json'), proposal)
      outcome = proposal
      return record
    })
    return { episode, proposal: outcome }
  }

  async approveAllProposal(id, expectedRevision) {
    let outcome = null
    const episode = await this.#mutate(id, expectedRevision, async (dir, record) => {
      const proposal = await readJsonOrNull(join(dir, 'storyboard.proposal.json'))
      if (!proposal) throw new ReviewFilmStoreError('还没有分镜提案，请先生成提案。', 'PROPOSAL_MISSING')
      proposal.approvedChapters = proposal.chapters.map((item) => item.index)
      proposal.status = 'approved'
      await writeJsonAtomic(join(dir, 'storyboard.json'), { shots: proposal.shots })
      await writeJsonAtomic(join(dir, 'storyboard.proposal.json'), proposal)
      outcome = proposal
      return record
    })
    return { episode, proposal: outcome }
  }

  async discardProposal(id) {
    return this.writes.run('review-film:store', async () => {
      await rm(join(this.#directory(id), 'storyboard.proposal.json'), { force: true })
      return null
    })
  }

  /**
   * Save a model suggestion in its own file, apart from both the confirmed
   * storyboard and the deterministic draft proposal. This never bumps the
   * episode revision: producing a suggestion is not an edit to the episode.
   */
  async saveSuggestion(id, suggestion, expectedRevision) {
    return this.writes.run('review-film:store', async () => {
      const dir = this.#directory(id)
      const record = await readJsonOrNull(join(dir, 'episode.json'))
      if (!record) throw new ReviewFilmStoreError('这一期不存在或已被移除。', 'EPISODE_NOT_FOUND')
      if (expectedRevision !== undefined && expectedRevision !== null && Number(expectedRevision) !== Number(record.revision)) {
        throw new ReviewFilmStoreError('稿件或素材已更新，这份 AI 建议已过期，请重新生成。', 'SUGGESTION_STALE')
      }
      const value = object(suggestion, 'AI 语义选镜建议')
      if (Buffer.byteLength(JSON.stringify(value), 'utf8') > JSON_LIMIT) {
        throw new ReviewFilmStoreError('AI 语义选镜建议超过 1 MiB，无法保存。', 'INVALID_INPUT')
      }
      await writeJsonAtomic(join(dir, 'storyboard.suggestion.json'), value)
      return value
    })
  }

  async readSuggestion(id) {
    return readJsonOrNull(join(this.#directory(id), 'storyboard.suggestion.json'))
  }

  /**
   * Adopt a stored suggestion. This is the only code path that turns a
   * suggestion into the confirmed storyboard and it is reached only through
   * an explicit user request. The same revision guard used by edits applies;
   * the suggestion must still belong to the current episode revision.
   */
  async applySuggestion(id, expectedRevision) {
    let outcome = null
    const episode = await this.#mutate(id, expectedRevision, async (dir, record) => {
      const suggestion = await readJsonOrNull(join(dir, 'storyboard.suggestion.json'))
      if (!suggestion) throw new ReviewFilmStoreError('还没有可采用的 AI 语义选镜建议，请先生成。', 'SUGGESTION_MISSING')
      if (suggestion.status !== 'suggested') {
        throw new ReviewFilmStoreError('这份 AI 建议已经采用或已失效，不能重复采用；可以重新生成。', 'SUGGESTION_APPLIED')
      }
      if (Number(suggestion.baseRevision) !== Number(record.revision)) {
        throw new ReviewFilmStoreError('稿件或素材已更新，这份 AI 建议已过期，请重新生成。', 'SUGGESTION_STALE')
      }
      if (!Array.isArray(suggestion.shots) || suggestion.shots.length === 0) {
        throw new ReviewFilmStoreError('这份 AI 建议没有可采用的镜头，请重新生成。', 'SUGGESTION_INVALID')
      }
      await writeJsonAtomic(join(dir, 'storyboard.json'), {
        source: 'model',
        adoptedAt: now(),
        shots: suggestion.shots,
      })
      const applied = {
        ...suggestion,
        status: 'applied',
        appliedAt: now(),
        appliedRevision: Number(record.revision ?? 0) + 1,
      }
      await writeJsonAtomic(join(dir, 'storyboard.suggestion.json'), applied)
      // Adopting a suggestion supersedes the deterministic draft proposal so
      // a later "approve all" cannot silently overwrite the user's choice.
      await rm(join(dir, 'storyboard.proposal.json'), { force: true })
      outcome = applied
      return record
    })
    return { episode, suggestion: outcome }
  }

  async discardSuggestion(id) {
    return this.writes.run('review-film:store', async () => {
      await rm(join(this.#directory(id), 'storyboard.suggestion.json'), { force: true })
      return null
    })
  }

  async updateDelivery(id, delivery) {
    return this.writes.run('review-film:store', async () => {
      const entry = this.index.find((item) => item.id === id)
      if (!entry) return null
      entry.delivery = delivery
      entry.updatedAt = now()
      await this.#writeIndex()
      return entry.delivery
    })
  }

  // ---------------------------------------------------------------------------
  // Non-destructive edit candidates.
  //
  // A candidate only describes what would change; it never touches the script,
  // storyboard or voice. Apply is the one commit point: it writes the journaled
  // undo backup first, then script/storyboard/voice, then episode.json last with
  // a single revision bump. Undo restores that backup and also bumps once.
  // ---------------------------------------------------------------------------

  async readEditState(id) {
    const dir = this.#directory(id)
    const record = await readJsonOrNull(join(dir, 'episode.json'))
    if (!record) throw new ReviewFilmStoreError('这一期不存在或已被移除。', 'EPISODE_NOT_FOUND')
    const { candidate } = await this.#readCandidateState(dir)
    let undo = null
    let undoDamage = null
    const { ok, value: pointer } = await readOptionalJson(undoPointerFile(dir))
    if (ok && isObject(pointer) && EDIT_ID.test(String(pointer.id ?? ''))
      && Number(pointer.revision) === Number(record.revision)) {
      const undoDir = undoDirFor(dir, pointer.id)
      const info = undoDir ? await stat(undoDir).catch(() => null) : null
      if (info?.isDirectory()) {
        const meta = await readOptionalJson(join(undoDir, 'meta.json'))
        if (meta.ok && isObject(meta.value) && validLineId(meta.value.lineId)) {
          undo = { id: pointer.id, revision: pointer.revision, lineId: pointer.lineId }
        } else {
          undoDamage = {
            code: 'EDIT_UNDO_CORRUPT',
            message: '上一次采纳的撤回备份不完整。备份已保留（edit/undo），请人工检查后再改稿。',
          }
        }
      }
    }
    const notice = await readOptionalJson(noticeFile(dir))
    const warning = notice.ok && isObject(notice.value) && typeof notice.value.message === 'string'
      ? {
        code: notice.value.code ?? 'EDIT_RECOVERY',
        message: notice.value.message,
        ...(typeof notice.value.backup === 'string' ? { backup: notice.value.backup } : {}),
      }
      : undoDamage
    return { candidate, undo, ...(warning ? { warning } : {}) }
  }

  async readCandidate(id) {
    return this.#readCandidate(this.#directory(id))
  }

  /** Read-only preflight for preview: refuse to render a candidate whose base voice changed. */
  async assertEditBaseline(id, candidateId) {
    const dir = this.#directory(id)
    const state = await this.#readCandidateState(dir)
    if (!state.candidate || (candidateId !== undefined && candidateId !== null
      && state.candidate.id !== String(candidateId))) {
      throw new ReviewFilmStoreError('没有这份改动候选，请刷新后重新修改。', 'EDIT_CANDIDATE')
    }
    await this.#assertSourceUnchanged(dir, state.pointer)
    return state.candidate
  }

  /**
   * Snapshot the voice/word baseline before building a candidate. The gateway
   * passes it back to `stageEditCandidate`, which compares inside the write
   * queue: an upload or delete that lands while the page was building the
   * candidate rejects the stage instead of being treated as the new baseline.
   */
  async readEditSource(id, lineId) {
    return readSourceFingerprint(this.#directory(id), lineId)
  }

  /**
   * A fresh, episode-scoped directory outside the project directory.
   *
   * The preview renderer refuses to write inside the episode (a preview must
   * not touch the project), so rendered clips live under `data/edit-previews`.
   * State and cleanup remain scoped to this episode id.
   */
  editPreviewDir(id, runId) {
    if (!EPISODE_ID.test(String(id ?? ''))) throw new ReviewFilmStoreError('剧集标识无效。', 'INVALID_ID')
    if (!EDIT_ID.test(String(runId ?? ''))) throw new ReviewFilmStoreError('预览标识无效。', 'INVALID_ID')
    return join(this.root, 'edit-previews', id, runId)
  }

  /**
   * One isolated, cleanable cache per episode for the renderer's reusable
   * before clip. It lives outside both the project and the per-run preview
   * directory: staging a replacement candidate keeps it, while discard, undo,
   * apply and stale-candidate recovery remove it with the candidate artifacts.
   */
  editPreviewCacheDir(id) {
    if (!EPISODE_ID.test(String(id ?? ''))) throw new ReviewFilmStoreError('剧集标识无效。', 'INVALID_ID')
    return join(this.root, 'edit-preview-cache', id)
  }

  #previewRoot(id) {
    return join(this.root, 'edit-previews', id)
  }

  /** The optional replacement WAV that belongs to the current candidate. */
  async readCandidateVoice(id, candidateId = null) {
    const dir = this.#directory(id)
    const expected = candidateId === null || candidateId === undefined ? null : String(candidateId)
    if (expected !== null && !EDIT_ID.test(expected)) {
      throw new ReviewFilmStoreError('改动标识无效。', 'INVALID_ID')
    }
    const state = await this.#readCandidateState(dir)
    if (!state.candidate) {
      if (expected !== null) throw new ReviewFilmStoreError('没有这份改动候选，请刷新后重新修改。', 'EDIT_CANDIDATE')
      return null
    }
    if (expected !== null && state.candidate.id !== expected) {
      throw new ReviewFilmStoreError('这份改动候选已更新，请刷新后重试。', 'EDIT_CANDIDATE_STALE')
    }
    return this.#voiceBytesFor(dir, state)
  }

  /**
   * Persist one candidate behind an atomic pointer.
   *
   * The candidate body and its WAV are written under ids first; `current.json`
   * is the single commit point naming both. An interrupted write therefore
   * leaves the previous candidate whole, never a new script pointing at an old
   * recording. `previousCandidateId` is a compare-and-swap: omitted means
   * "create only", `null` means "there must be no candidate", an id means
   * "replace exactly that candidate".
   */
  stageEditCandidate(id, expectedRevision, candidate, voiceBytes, options = {}) {
    return this.writes.run('review-film:store', async () => {
      const dir = this.#directory(id)
      const record = await readJsonOrNull(join(dir, 'episode.json'))
      if (!record) throw new ReviewFilmStoreError('这一期不存在或已被移除。', 'EPISODE_NOT_FOUND')
      const revision = requireRevision(expectedRevision)
      if (revision !== Number(record.revision)) throw new RevisionConflictError()
      if (!isObject(candidate) || !EDIT_ID.test(String(candidate.id ?? ''))
        || !validLineId(candidate.lineId)
        || Number(candidate.baseRevision) !== Number(record.revision)) {
        throw new ReviewFilmStoreError('稿件或素材已更新，这份改动已过期，请刷新后重新修改。', 'EDIT_STALE')
      }
      if (!isObject(candidate.before) || !isObject(candidate.after)) {
        throw new ReviewFilmStoreError('改动候选已损坏，请重新修改。', 'EDIT_CANDIDATE')
      }

      let state = await this.#readCandidateState(dir)
      if (state.candidate && Number(state.candidate.baseRevision) !== Number(record.revision)) {
        await this.#removeCandidateArtifacts(id, dir)
        state = { pointer: null, candidate: null }
      }
      const previousCandidateId = options?.previousCandidateId
      if (previousCandidateId === undefined || previousCandidateId === null) {
        if (state.candidate) {
          throw new ReviewFilmStoreError(
            '已有一份未采纳的改动。替换前请带上 previousCandidateId，避免覆盖不是自己的改动。',
            'EDIT_CANDIDATE_CONFLICT',
          )
        }
      } else {
        if (!EDIT_ID.test(String(previousCandidateId))) {
          throw new ReviewFilmStoreError('改动标识无效。', 'INVALID_ID')
        }
        if (!state.candidate || state.candidate.id !== String(previousCandidateId)) {
          throw new ReviewFilmStoreError('这份改动候选已更新，请刷新后重试。', 'EDIT_CANDIDATE_STALE')
        }
      }

      // Fingerprint what apply is allowed to replace: a later manual voice
      // upload/delete or a TTS run does not bump the revision, so the content
      // itself has to be the guard. When the caller snapshotted the baseline
      // before building, require it to still match (upload/edit mutual exclusion).
      const source = await readSourceFingerprint(dir, candidate.lineId)
      if (options?.expectedSource && !sameFingerprint(source, options.expectedSource)) {
        throw new ReviewFilmStoreError(
          '这句的配音或词时间在改稿期间被更新，请刷新后重新修改，避免覆盖新声音。',
          'EDIT_SOURCE_CHANGED',
        )
      }
      const next = { ...candidate, preview: null }
      let voice = null
      await mkdir(editFile(dir, 'candidates'), { recursive: true, mode: 0o700 })
      if (voiceBytes && voiceBytes.length > 0) {
        const bytes = Buffer.from(voiceBytes)
        voice = { sha256: sha256(bytes), bytes: bytes.length }
        await mkdir(editFile(dir, 'voice'), { recursive: true, mode: 0o700 })
        await writeAtomic(candidateVoiceFile(dir, candidate.id), bytes)
      }
      await writeJsonAtomic(candidateContentFile(dir, candidate.id), next)
      await writeJsonAtomic(editStateFile(dir), {
        candidateId: candidate.id,
        baseRevision: Number(record.revision),
        lineId: candidate.lineId,
        voice,
        source,
        stagedAt: now(),
      })
      await this.#pruneCandidateFiles(dir, candidate.id)
      await rm(previewSidecarFile(dir), { force: true })
      await rm(this.#previewRoot(id), { recursive: true, force: true })
      return next
    })
  }

  /**
   * Record a completed preview for the candidate that is still current.
   * A preview that finished after a newer candidate replaced it is discarded,
   * not written into the new candidate. The actual clip digests are bound to
   * the sidecar so apply can prove it commits what the user watched.
   *
   * `options.proof` names only the asset aliases and sentence voices the two
   * rendered windows used, with the digests the renderer observed. It is
   * resolved and re-checked here without trusting any path; a caller without
   * evidence (an injected test renderer or an older renderer) gets a real but
   * candidate-scoped proof instead of an unverifiable preview. `options.signal`
   * makes a cancelled run leave no attached preview behind.
   */
  recordEditPreview(id, candidateId, baseRevision, preview, clipDir, options = {}) {
    return this.writes.run('review-film:store', async () => {
      const signal = options?.signal
      signal?.throwIfAborted?.()
      const dir = this.#directory(id)
      const record = await readJsonOrNull(join(dir, 'episode.json'))
      if (!record) throw new ReviewFilmStoreError('这一期不存在或已被移除。', 'EPISODE_NOT_FOUND')
      const revision = requireRevision(baseRevision)
      if (Number(record.revision) !== revision) {
        throw new ReviewFilmStoreError('预览期间这一期已更新，这份预览已过期。', 'EDIT_PREVIEW_STALE')
      }
      const state = await this.#readCandidateState(dir)
      if (!state.candidate || state.candidate.id !== candidateId) {
        throw new ReviewFilmStoreError('预览期间改动候选已更新，这份预览已过期。', 'EDIT_PREVIEW_STALE')
      }
      // A voice upload/delete/TTS run while the preview rendered makes the
      // baseline in the clip stale; refuse to attach it to the candidate.
      await this.#assertSourceUnchanged(dir, state.pointer)
      const root = this.#previewRoot(id)
      const clipPath = insidePath(root, clipDir)
      if (!clipPath) {
        throw new ReviewFilmStoreError('预览输出目录无效。', 'EDIT_PREVIEW_PATH')
      }
      const clipDirRel = relative(root, clipPath)
      if (!directChild(root, clipDirRel)) {
        throw new ReviewFilmStoreError('预览输出目录无效。', 'EDIT_PREVIEW_PATH')
      }
      const files = {}
      for (const side of ['before', 'after']) {
        const file = join(clipPath, `${side}.mp4`)
        const info = await stat(file).catch(() => null)
        if (!info?.isFile()) {
          throw new ReviewFilmStoreError('预览片段还没有生成，请重新预览。', 'EDIT_PREVIEW_MISSING')
        }
        files[side] = { sha256: sha256(await readFile(file)), bytes: info.size }
      }
      signal?.throwIfAborted?.()
      const project = await this.readProject(id)
      const proof = await this.#previewProof({
        dir, project, candidate: state.candidate, provided: options?.proof, signal,
      })
      const { value: previous } = await readOptionalJson(previewSidecarFile(dir))
      if (isObject(previous) && typeof previous.dir === 'string' && previous.dir !== clipDirRel) {
        const oldPath = directChild(root, previous.dir)
        if (oldPath) await rm(oldPath, { recursive: true, force: true })
      }
      signal?.throwIfAborted?.()
      state.candidate.preview = preview
      await writeJsonAtomic(candidateContentFile(dir, candidateId), state.candidate)
      await writeJsonAtomic(previewSidecarFile(dir), {
        candidateId,
        baseRevision: revision,
        dir: clipDirRel,
        preview,
        files,
        proof,
        savedAt: now(),
      })
      if (signal?.aborted) {
        // The renderer had finished but the creator cancelled while the preview
        // was being attached. Undo this write inside the same queue so a
        // cancelled run can never be shown or adopted.
        state.candidate.preview = null
        await writeJsonAtomic(candidateContentFile(dir, candidateId), state.candidate).catch(() => {})
        await rm(previewSidecarFile(dir), { force: true }).catch(() => {})
        await rm(clipPath, { recursive: true, force: true }).catch(() => {})
        signal.throwIfAborted()
      }
      return state.candidate
    })
  }

  /**
   * Remove the preview this candidate currently points at, if any.
   *
   * Used when a run is cancelled between the renderer returning and the run
   * being marked finished. It never touches the candidate body or its WAV.
   */
  detachEditPreview(id, candidateId) {
    return this.writes.run('review-film:store', async () => {
      const dir = this.#directory(id)
      const state = await this.#readCandidateState(dir)
      if (!state.candidate || state.candidate.id !== candidateId) return
      if (!isObject(state.candidate.preview)) return
      state.candidate.preview = null
      await writeJsonAtomic(candidateContentFile(dir, candidateId), state.candidate)
      await rm(previewSidecarFile(dir), { force: true })
      await rm(this.#previewRoot(id), { recursive: true, force: true })
    })
  }

  /** Read one rendered preview side as base64; only the current candidate's clips are served. */
  async readEditClip(id, candidateId, side, limit) {
    const dir = this.#directory(id)
    if (!EDIT_ID.test(String(candidateId ?? ''))) {
      throw new ReviewFilmStoreError('改动标识无效。', 'INVALID_ID')
    }
    if (!['before', 'after'].includes(side)) throw new ReviewFilmStoreError('预览片段无效。', 'EDIT_PREVIEW_SIDE')
    const state = await this.#readCandidateState(dir)
    if (!state.candidate || state.candidate.id !== candidateId || !isObject(state.candidate.preview)) {
      throw new ReviewFilmStoreError('这份预览已失效，请重新预览。', 'EDIT_PREVIEW_STALE')
    }
    const { ok, value: sidecar } = await readOptionalJson(previewSidecarFile(dir))
    if (!ok || !isObject(sidecar) || sidecar.candidateId !== candidateId) {
      throw new ReviewFilmStoreError('这份预览已失效，请重新预览。', 'EDIT_PREVIEW_STALE')
    }
    const clipDir = directChild(this.#previewRoot(id), sidecar.dir)
    if (!clipDir) throw new ReviewFilmStoreError('预览输出目录无效。', 'EDIT_PREVIEW_PATH')
    const file = join(clipDir, `${side}.mp4`)
    const info = await stat(file).catch(() => null)
    if (!info?.isFile()) throw new ReviewFilmStoreError('预览片段还没有生成，请重新预览。', 'EDIT_PREVIEW_MISSING')
    if (Number(limit) > 0 && info.size > Number(limit)) {
      throw new ReviewFilmStoreError('预览片段过大，无法在页面内播放。', 'EDIT_PREVIEW_TOO_LARGE')
    }
    return { mediaType: 'video/mp4', bytes: info.size, data: (await readFile(file)).toString('base64') }
  }

  /**
   * Commit one candidate.
   *
   * The backup is complete before the journal exists. A crash before the final
   * episode write rolls back on the next start; a crash after it finishes the
   * cleanup. In-process failures roll back immediately, so callers never see a
   * half-written script. Both the voice/words snapshot and the preview clip
   * digests are re-checked here, not when the candidate was staged.
   */
  applyEdit(id, expectedRevision, candidateId) {
    return this.writes.run('review-film:store', async () => {
      const dir = this.#directory(id)
      const record = await readJsonOrNull(join(dir, 'episode.json'))
      if (!record) throw new ReviewFilmStoreError('这一期不存在或已被移除。', 'EPISODE_NOT_FOUND')
      const revision = requireRevision(expectedRevision)
      if (revision !== Number(record.revision)) throw new RevisionConflictError()
      if (!EDIT_ID.test(String(candidateId ?? ''))) {
        throw new ReviewFilmStoreError('改动标识无效。', 'INVALID_ID')
      }
      const state = await this.#readCandidateState(dir)
      if (!state.candidate || state.candidate.id !== candidateId) {
        throw new ReviewFilmStoreError('没有这份改动候选，请刷新后重新修改。', 'EDIT_CANDIDATE')
      }
      const candidate = state.candidate
      if (!isObject(candidate.preview)) {
        throw new ReviewFilmStoreError('这份改动还没有可播放的预览，请先预览再采纳。', 'EDIT_PREVIEW_REQUIRED')
      }
      const project = await this.readProject(id)
      await this.#assertPreviewIntact(id, dir, candidate)
      // The edited sentence's own voice/words keep their existing precedence:
      // a later upload there is reported as a source change, not as stale
      // preview material.
      await this.#assertSourceUnchanged(dir, state.pointer)
      await this.#assertPreviewEvidence(dir, project, candidate)

      let voiceBytes
      try {
        voiceBytes = await this.#voiceBytesFor(dir, state)
      } catch (error) {
        if (error?.code === 'EDIT_VOICE_MISSING') {
          throw new ReviewFilmStoreError('这份改动的新配音缺失，请重新上传后再采纳。', 'EDIT_VOICE_MISSING')
        }
        throw error
      }
      if (candidate.impact?.voice === 'replaced' && !voiceBytes) {
        throw new ReviewFilmStoreError('这份改动的新配音缺失，请重新上传后再采纳。', 'EDIT_VOICE_MISSING')
      }
      let prepared
      try {
        prepared = materializeEdit({ project, candidate, voiceBytes })
      } catch (error) {
        if (error?.name === 'EditError') {
          throw new ReviewFilmStoreError(error.message, error.code ?? 'EDIT')
        }
        throw error
      }

      const targetRevision = Number(record.revision ?? 0) + 1
      if (!prepared.textChanged && !prepared.shotChanged && !voiceBytes) {
        throw new ReviewFilmStoreError('这处候选没有实际变化，无需采纳。', 'EDIT_EMPTY')
      }
      const source = state.pointer.source
      const after = {
        voice: voiceBytes
          ? { present: true, sha256: sha256(voiceBytes), bytes: voiceBytes.length }
          : (prepared.textChanged ? { present: false, sha256: null, bytes: 0 } : source.voice),
        words: (prepared.textChanged || voiceBytes)
          ? { present: false, sha256: null }
          : source.words,
      }
      const undoId = randomUUID()
      const undoDir = undoDirFor(dir, undoId)
      await backupEditState({
        dir,
        undoDir,
        project,
        record,
        undoId,
        candidateId,
        targetRevision,
        lineId: candidate.lineId,
        after,
      })
      await writeJsonAtomic(journalFile(dir), {
        mode: 'apply',
        targetRevision,
        undoId,
        candidateId,
        startedAt: now(),
      })

      try {
        if (prepared.textChanged) {
          await writeAtomic(join(dir, 'script.md'), prepared.script, { encoding: 'utf8' })
        }
        if (prepared.shotChanged) {
          await writeJsonAtomic(join(dir, 'storyboard.json'), prepared.storyboard)
        }
        if (prepared.textChanged || voiceBytes) {
          await rm(join(dir, 'voice', 'build'), { recursive: true, force: true })
          const words = await readWords(dir)
          delete words[candidate.lineId]
          await writeWords(dir, words)
          await rm(join(dir, 'voice', `${candidate.lineId}.wav`), { force: true })
          if (voiceBytes) {
            await mkdir(join(dir, 'voice'), { recursive: true, mode: 0o700 })
            await writeAtomic(join(dir, 'voice', `${candidate.lineId}.wav`), voiceBytes)
          }
        }

        const next = { ...record }
        if (prepared.textChanged) {
          next.lineIds = prepared.lineIds
          next.numbers = prepared.numbers
        }
        next.revision = targetRevision
        next.updatedAt = now()
        await writeJsonAtomic(join(dir, 'episode.json'), next)
        this.#syncIndexEntry(next)
        await this.#writeIndex()

        const undo = { id: undoId, revision: targetRevision, lineId: candidate.lineId }
        await writeJsonAtomic(undoPointerFile(dir), undo)
        await rm(journalFile(dir), { force: true })
        await this.#removeCandidateArtifacts(id, dir)
        return { episode: publicEpisode(next), candidate: null, undo, impact: candidate.impact ?? null }
      } catch (error) {
        let restored = false
        try {
          await restoreEditState({ dir, undoDir, revision: record.revision })
          restored = true
        } catch { /* leave the journal and backup for startup recovery */ }
        if (restored) {
          this.#syncIndexEntry(record)
          await this.#writeIndex().catch(() => {})
          await rm(journalFile(dir), { force: true }).catch(() => {})
          await rm(undoPointerFile(dir), { force: true }).catch(() => {})
          await rm(undoDir, { recursive: true, force: true }).catch(() => {})
        }
        throw error
      }
    })
  }

  /** Throw away a candidate without touching the episode or its revision. */
  discardEdit(id, expectedRevision, candidateId) {
    return this.writes.run('review-film:store', async () => {
      const dir = this.#directory(id)
      const record = await readJsonOrNull(join(dir, 'episode.json'))
      if (!record) throw new ReviewFilmStoreError('这一期不存在或已被移除。', 'EPISODE_NOT_FOUND')
      const revision = requireRevision(expectedRevision)
      if (revision !== Number(record.revision)) throw new RevisionConflictError()
      const state = await this.#readCandidateState(dir)
      if (!state.candidate || state.candidate.id !== candidateId) {
        throw new ReviewFilmStoreError('没有这份改动候选，请刷新后重试。', 'EDIT_CANDIDATE')
      }
      await this.#removeCandidateArtifacts(id, dir)
      const current = await this.readEditState(id)
      return { episode: publicEpisode(record), candidate: null, undo: current.undo }
    })
  }

  /**
   * Restore the one-step backup. Any revision bump after apply makes the undo
   * invalid; the journal lets an interrupted undo finish on the next start.
   * The current voice/word state must still be exactly what apply left behind:
   * a later manual upload, delete or TTS run is never overwritten.
   */
  undoEdit(id, expectedRevision, undoId) {
    return this.writes.run('review-film:store', async () => {
      const dir = this.#directory(id)
      const record = await readJsonOrNull(join(dir, 'episode.json'))
      if (!record) throw new ReviewFilmStoreError('这一期不存在或已被移除。', 'EPISODE_NOT_FOUND')
      const revision = requireRevision(expectedRevision)
      if (revision !== Number(record.revision)) throw new RevisionConflictError()
      if (!EDIT_ID.test(String(undoId ?? ''))) {
        throw new ReviewFilmStoreError('撤回标识无效。', 'EDIT_UNDO')
      }
      const { ok, value: pointer } = await readOptionalJson(undoPointerFile(dir))
      if (!ok || !isObject(pointer) || pointer.id !== undoId) {
        throw new ReviewFilmStoreError('没有可撤回的改动，请刷新后重试。', 'EDIT_UNDO')
      }
      if (Number(pointer.revision) !== Number(record.revision)) {
        throw new ReviewFilmStoreError('这一期在采纳后又有修改，不能撤回上一次改动。', 'EDIT_UNDO_STALE')
      }
      const undoDir = undoDirFor(dir, undoId)
      const meta = undoDir ? await readJsonOrNull(join(undoDir, 'meta.json')).catch(() => null) : null
      if (!isObject(meta) || !validLineId(meta.lineId)) {
        throw new ReviewFilmStoreError('撤回记录已损坏，已保留备份，请人工检查。', 'EDIT_UNDO_CORRUPT')
      }
      if (!isObject(meta.after)) {
        throw new ReviewFilmStoreError('撤回记录缺少采纳后的声音状态，已保留备份，请人工检查。', 'EDIT_UNDO_CORRUPT')
      }
      const current = await readSourceFingerprint(dir, meta.lineId)
      if (!sameFingerprint(current, meta.after)) {
        throw new ReviewFilmStoreError(
          '这句的配音或词时间在采纳后又有更新。撤回会覆盖新声音，已停止；请先确认现有配音。',
          'EDIT_UNDO_STALE',
        )
      }

      const targetRevision = Number(record.revision) + 1
      await writeJsonAtomic(journalFile(dir), { mode: 'undo', targetRevision, undoId, startedAt: now() })
      const restored = await restoreEditState({ dir, undoDir, revision: targetRevision })
      this.#syncIndexEntry(restored)
      await this.#writeIndex()
      // Retire the journal before its backup: a crash in between leaves an
      // unreferenced (but preserved) undo directory, never a journal whose
      // backup was already deleted.
      await rm(journalFile(dir), { force: true })
      await rm(undoPointerFile(dir), { force: true })
      await rm(undoDir, { recursive: true, force: true })
      await this.#removeCandidateArtifacts(id, dir)
      return { episode: publicEpisode(restored), candidate: null, undo: null }
    })
  }

  /**
   * Save a single-sentence voice upload. Refused while a staged edit exists so
   * the two paths cannot overwrite each other in the same revision.
   */
  saveVoice(id, stableId, bytes) {
    return this.writes.run('review-film:store', async () => {
      const dir = this.#directory(id)
      const record = await readJsonOrNull(join(dir, 'episode.json'))
      if (!record) throw new ReviewFilmStoreError('这一期不存在或已被移除。', 'EPISODE_NOT_FOUND')
      if (!validLineId(stableId)) throw new ReviewFilmStoreError('句子编号无效。', 'INVALID_INPUT')
      const { candidate } = await this.#readCandidateState(dir)
      if (candidate) {
        throw new ReviewFilmStoreError('这笔改动还没采纳或放弃，暂时不能替换配音。', 'EDIT_VOICE_LOCKED')
      }
      const value = Buffer.from(bytes ?? [])
      if (value.length === 0) throw new ReviewFilmStoreError('配音文件为空。', 'INVALID_INPUT')
      await mkdir(join(dir, 'voice'), { recursive: true, mode: 0o700 })
      await writeAtomic(join(dir, 'voice', `${stableId}.wav`), value)
      return null
    })
  }

  /** Remove one sentence's voice file under the same edit lock as upload. */
  removeVoice(id, stableId) {
    return this.writes.run('review-film:store', async () => {
      const dir = this.#directory(id)
      const record = await readJsonOrNull(join(dir, 'episode.json'))
      if (!record) throw new ReviewFilmStoreError('这一期不存在或已被移除。', 'EPISODE_NOT_FOUND')
      if (!validLineId(stableId)) throw new ReviewFilmStoreError('句子编号无效。', 'INVALID_INPUT')
      const { candidate } = await this.#readCandidateState(dir)
      if (candidate) {
        throw new ReviewFilmStoreError('这笔改动还没采纳或放弃，暂时不能删除配音。', 'EDIT_VOICE_LOCKED')
      }
      await rm(join(dir, 'voice', `${stableId}.wav`), { force: true })
      return null
    })
  }

  /**
   * Finish or roll back edits interrupted by a host restart.
   *
   * `apply` journals are committed iff episode.json already has the target
   * revision; otherwise the complete backup is restored. `undo` journals are
   * always completed, because the user asked for the old state and the backup
   * is self-contained. A journal that cannot be read or completed is moved
   * aside (never deleted) and surfaced through `editState.warning`.
   */
  async recoverEdits() {
    for (const entry of this.index) {
      const id = entry.id
      if (!EPISODE_ID.test(String(id ?? ''))) continue
      try {
        await this.#recoverEpisode(id)
      } catch {
        // One damaged episode must not stop the store from serving the others.
      }
    }
  }

  async #readCandidateState(dir) {
    const { ok, value: pointer } = await readOptionalJson(editStateFile(dir))
    if (!ok || !isObject(pointer) || !EDIT_ID.test(String(pointer.candidateId ?? ''))) {
      return { pointer: null, candidate: null }
    }
    const candidateId = String(pointer.candidateId)
    const candidate = await readOptionalJson(candidateContentFile(dir, candidateId))
    if (!candidate.ok || !isObject(candidate.value)
      || candidate.value.id !== candidateId
      || !validLineId(candidate.value.lineId)
      || !isObject(candidate.value.before) || !isObject(candidate.value.after)) {
      return { pointer, candidate: null }
    }
    return { pointer, candidate: candidate.value }
  }

  async #readCandidate(dir) {
    return (await this.#readCandidateState(dir)).candidate
  }

  /** The candidate WAV, proven byte-for-byte against the atomic pointer. */
  async #voiceBytesFor(dir, state) {
    const voice = state.pointer?.voice
    if (voice === null || voice === undefined) return null
    if (!isObject(voice) || typeof voice.sha256 !== 'string' || !Number.isInteger(Number(voice.bytes))) {
      throw new ReviewFilmStoreError('候选配音记录已损坏，请重新上传。', 'EDIT_VOICE_CORRUPT')
    }
    const path = candidateVoiceFile(dir, state.candidate.id)
    const bytes = await readFile(path).catch(() => null)
    if (!bytes) {
      throw new ReviewFilmStoreError('这份改动的新配音缺失，请重新上传后再采纳。', 'EDIT_VOICE_MISSING')
    }
    if (bytes.length !== Number(voice.bytes) || sha256(bytes) !== voice.sha256) {
      throw new ReviewFilmStoreError('候选配音与记录不一致，请重新上传。', 'EDIT_VOICE_CORRUPT')
    }
    return bytes
  }

  /** The staged base must still be current, even though voice writes skip revisions. */
  async #assertSourceUnchanged(dir, pointer) {
    if (!isObject(pointer) || !isObject(pointer.source)) {
      throw new ReviewFilmStoreError('这份改动的基线缺失，请重新暂存。', 'EDIT_SOURCE_CHANGED')
    }
    const current = await readSourceFingerprint(dir, pointer.lineId)
    if (!sameFingerprint(current, pointer.source)) {
      throw new ReviewFilmStoreError(
        '这句的配音或词时间在暂存后有更新。为避免覆盖新声音，请刷新后重新改稿。',
        'EDIT_SOURCE_CHANGED',
      )
    }
  }

  /**
   * Resolve the renderer's evidence against the current project.
   *
   * The record carries aliases and stable ids, never paths: the store decides
   * which files they mean, so a caller cannot point a proof at another file.
   * A supplied proof must name files that still exist; a renderer without
   * evidence gets a candidate-scoped proof computed from real bytes here.
   */
  async #previewProof({ dir, project, candidate, provided, signal }) {
    if (provided === undefined || provided === null) {
      return this.#candidatePreviewProof({ dir, project, candidate, signal })
    }
    let proof
    try {
      proof = normalizePreviewProof(provided)
    } catch {
      throw new ReviewFilmStoreError('预览引擎返回的内容校验记录无效，请重新预览。', 'EDIT_PREVIEW_PROOF')
    }
    if (!proof) {
      throw new ReviewFilmStoreError('预览引擎没有提供内容校验记录，请重新预览。', 'EDIT_PREVIEW_PROOF')
    }
    for (const asset of proof.assets) {
      signal?.throwIfAborted?.()
      const item = project.assets?.[asset.alias]
      const file = isObject(item) && typeof item.file === 'string' ? insidePath(dir, item.file) : null
      const info = file ? await stat(file).catch(() => null) : null
      if (!info?.isFile()) {
        throw new ReviewFilmStoreError('预览涉及的素材在记录前缺失，请重新预览。', 'EDIT_PREVIEW_STALE')
      }
    }
    for (const voice of proof.voices) {
      signal?.throwIfAborted?.()
      if (!validLineId(voice.id)) {
        throw new ReviewFilmStoreError('预览的内容校验记录无效，请重新预览。', 'EDIT_PREVIEW_PROOF')
      }
      const info = await stat(join(dir, 'voice', `${voice.id}.wav`)).catch(() => null)
      if (!info?.isFile()) {
        throw new ReviewFilmStoreError('预览涉及的原句或邻句配音在记录前缺失，请重新预览。', 'EDIT_PREVIEW_STALE')
      }
    }
    return proof
  }

  /**
   * A real, bounded proof for a renderer that reported no evidence.
   *
   * Only the edited chapter and its neighbours are considered, and only files
   * that exist are hashed. This keeps an injected test renderer or an older
   * renderer adoptable without pretending to have checked the whole episode.
   */
  async #candidatePreviewProof({ dir, project, candidate, signal }) {
    let rows = []
    try {
      rows = parseScript(project.script ?? '', {
        facts: computeFacts(project.facts ?? {}),
        pronounce: project.episode?.pronounce ?? {},
        knownIds: project.episode?.lineIds ?? {},
      }).rows
    } catch {
      rows = []
    }
    const chapter = Number(candidate?.chapterIndex)
    const scopedRows = Number.isInteger(chapter)
      ? rows.filter((row) => Math.abs(row.chapterIndex - chapter) <= 1)
      : rows.filter((row) => row.stableId === candidate?.lineId)
    const ids = new Set([candidate?.lineId, ...scopedRows.map((row) => row.stableId)])
    const voices = []
    for (const id of ids) {
      if (!validLineId(id)) continue
      signal?.throwIfAborted?.()
      const digest = await digestFile(join(dir, 'voice', `${id}.wav`), signal)
      if (digest) voices.push({ id, sha256: digest })
    }
    const lines = new Set(ids)
    const assets = []
    const seen = new Set()
    for (const shot of project.storyboard?.shots ?? []) {
      if (!lines.has(shot?.line)) continue
      for (const source of shot.sources ?? []) {
        const alias = typeof source === 'string' ? source : source?.id
        if (typeof alias !== 'string' || seen.has(alias)) continue
        const item = project.assets?.[alias]
        const file = isObject(item) && typeof item.file === 'string' ? insidePath(dir, item.file) : null
        if (!file) continue
        signal?.throwIfAborted?.()
        const digest = await digestFile(file, signal)
        if (!digest) continue
        seen.add(alias)
        assets.push({ alias, sha256: digest })
      }
    }
    return normalizePreviewProof({
      version: 1, source: 'candidate', assets, voices,
    })
  }

  /**
   * Re-check the content the preview showed, inside the write queue.
   *
   * Every asset alias and sentence id is resolved through the current project
   * and hashed again: a same-size rewrite with a restored mtime, a removed
   * file or a changed neighbour WAV all refuse adoption before anything is
   * written. The error names the re-preview action, never a file path.
   */
  async #assertPreviewEvidence(dir, project, candidate) {
    const { ok, value: sidecar } = await readOptionalJson(previewSidecarFile(dir))
    if (!ok || !isObject(sidecar) || sidecar.candidateId !== candidate.id) {
      throw new ReviewFilmStoreError('这份预览已失效，请重新预览。', 'EDIT_PREVIEW_STALE')
    }
    let proof = null
    try {
      proof = normalizePreviewProof(sidecar.proof)
    } catch {
      proof = null
    }
    if (!proof) {
      throw new ReviewFilmStoreError(
        '这份预览缺少内容校验记录，请重新预览后再采纳。',
        'EDIT_PREVIEW_UNVERIFIED',
      )
    }
    for (const asset of proof.assets) {
      const item = project.assets?.[asset.alias]
      const file = isObject(item) && typeof item.file === 'string' ? insidePath(dir, item.file) : null
      const digest = file ? await digestFile(file) : null
      if (digest !== asset.sha256) {
        throw new ReviewFilmStoreError(
          `预览涉及的素材「${asset.alias}」在预览后发生变化或缺失，请重新预览后再采纳。`,
          'EDIT_PREVIEW_STALE',
        )
      }
    }
    for (const voice of proof.voices) {
      const digest = validLineId(voice.id)
        ? await digestFile(join(dir, 'voice', `${voice.id}.wav`))
        : null
      if (digest !== voice.sha256) {
        throw new ReviewFilmStoreError(
          '预览涉及的原句或邻句配音在预览后发生变化或缺失，请重新预览后再采纳。',
          'EDIT_PREVIEW_STALE',
        )
      }
    }
  }

  /** Apply commits only the exact clips the user previewed. */
  async #assertPreviewIntact(id, dir, candidate) {
    const { ok, value: sidecar } = await readOptionalJson(previewSidecarFile(dir))
    if (!ok || !isObject(sidecar) || sidecar.candidateId !== candidate.id) {
      throw new ReviewFilmStoreError('这份预览已失效，请重新预览。', 'EDIT_PREVIEW_STALE')
    }
    if (stableJson(sidecar.preview) !== stableJson(candidate.preview)) {
      throw new ReviewFilmStoreError('这份预览与候选不一致，请重新预览。', 'EDIT_PREVIEW_STALE')
    }
    const clipDir = directChild(this.#previewRoot(id), sidecar.dir)
    if (!clipDir || !isObject(sidecar.files)) {
      throw new ReviewFilmStoreError('预览输出目录无效，请重新预览。', 'EDIT_PREVIEW_PATH')
    }
    for (const side of ['before', 'after']) {
      const expected = sidecar.files[side]
      const file = join(clipDir, `${side}.mp4`)
      const info = await stat(file).catch(() => null)
      if (!isObject(expected) || typeof expected.sha256 !== 'string' || !info?.isFile()) {
        throw new ReviewFilmStoreError('预览片段已失效，请重新预览。', 'EDIT_PREVIEW_STALE')
      }
      if (info.size !== Number(expected.bytes) || sha256(await readFile(file)) !== expected.sha256) {
        throw new ReviewFilmStoreError('预览片段在采纳前发生变化，请重新预览。', 'EDIT_PREVIEW_STALE')
      }
    }
  }

  /** Remove only uuid-named candidate bodies and WAVs, never arbitrary entries. */
  async #pruneCandidateFiles(dir, keepId) {
    for (const [sub, suffix] of [['candidates', '.json'], ['voice', '.wav']]) {
      const root = editFile(dir, sub)
      const entries = await readdir(root, { withFileTypes: true }).catch(() => [])
      for (const entry of entries) {
        if (!entry.isFile() || !entry.name.endsWith(suffix)) continue
        const id = entry.name.slice(0, -suffix.length)
        if (!EDIT_ID.test(id) || id === keepId) continue
        await rm(join(root, entry.name), { force: true })
      }
    }
  }

  async #removeCandidateArtifacts(id, dir) {
    await rm(editStateFile(dir), { force: true })
    await rm(previewSidecarFile(dir), { force: true })
    await rm(this.#previewRoot(id), { recursive: true, force: true })
    await rm(this.editPreviewCacheDir(id), { recursive: true, force: true })
    await this.#pruneCandidateFiles(dir, null)
  }

  async #writeNotice(dir, notice) {
    await mkdir(editFile(dir), { recursive: true, mode: 0o700 })
    await writeJsonAtomic(noticeFile(dir), { ...notice, at: now() })
  }

  /** Keep an unreadable/unfinishable journal next to the episode for inspection. */
  async #preserveJournal(dir, journalPath, message) {
    const name = `journal.corrupt-${backupStamp()}-${randomUUID().slice(0, 8)}.json`
    const backup = await rename(journalPath, editFile(dir, name)).then(() => name, () => null)
    await this.#writeNotice(dir, {
      code: 'EDIT_RECOVERY',
      message: backup
        ? `${message} 原记录已保留为 edit/${backup}，请检查后再继续改稿。`
        : `${message} 原记录未能移动，请检查 edit/journal.json。`,
      ...(backup ? { backup } : {}),
    }).catch(() => {})
  }

  #syncIndexEntry(record) {
    const entry = this.index.find((item) => item.id === record.id)
    if (!entry) return
    entry.title = record.title
    entry.revision = record.revision
    entry.updatedAt = record.updatedAt
  }

  async #recoverEpisode(id) {
    const dir = this.#directory(id)
    const record = await readJsonOrNull(join(dir, 'episode.json'))
    if (!record) return
    const journalPath = journalFile(dir)
    const { ok, value: journal } = await readOptionalJson(journalPath)
    if (!ok) {
      await this.#preserveJournal(dir, journalPath, '发现无法读取的中断记录，本次没有自动改动稿件或配音。')
      return
    }
    if (journal !== null) {
      const targetRevision = Number(journal?.targetRevision)
      const undoId = EDIT_ID.test(String(journal?.undoId ?? '')) ? String(journal.undoId) : null
      const undoDir = undoId ? undoDirFor(dir, undoId) : null
      if (!isObject(journal)
        || !['apply', 'undo'].includes(journal.mode)
        || !Number.isInteger(targetRevision) || targetRevision < 0
        || !undoId || !undoDir) {
        await this.#preserveJournal(dir, journalPath, '中断记录不完整，本次没有自动改动稿件或配音。')
        return
      }
      const meta = await readOptionalJson(join(undoDir, 'meta.json'))
      if (!meta.ok || !isObject(meta.value) || meta.value.id !== undoId || !validLineId(meta.value.lineId)) {
        await this.#preserveJournal(dir, journalPath, '中断记录的备份不完整，本次没有自动改动稿件或配音。')
        return
      }
      try {
        if (journal.mode === 'apply') {
          if (Number(record.revision) >= targetRevision) {
            await this.#finishCommittedApply(id, dir, undoDir, journal, record)
          } else {
            await restoreEditState({ dir, undoDir, revision: record.revision })
            await rm(journalPath, { force: true })
            await rm(undoPointerFile(dir), { force: true })
            await rm(undoDir, { recursive: true, force: true })
            const restored = await readJsonOrNull(join(dir, 'episode.json'))
            if (restored) this.#syncIndexEntry(restored)
            await this.#writeIndex()
          }
        } else {
          const target = Math.max(Number(record.revision), targetRevision)
          if (Number(record.revision) > targetRevision) {
            // Something newer than the interrupted undo already landed. Do not
            // roll it back; keep the request and its backup for inspection.
            await this.#preserveJournal(dir, journalPath, '中断的撤回被更新的改动取代，本次没有自动回退。')
            return
          }
          const restored = await restoreEditState({ dir, undoDir, revision: target })
          await rm(journalPath, { force: true })
          await rm(undoPointerFile(dir), { force: true })
          await rm(undoDir, { recursive: true, force: true })
          this.#syncIndexEntry(restored)
          await this.#writeIndex()
        }
      } catch (error) {
        if (error?.code === 'EDIT_UNDO_CORRUPT' || error?.code === 'EDIT_SOURCE_CORRUPT' || error?.code === 'ENOENT') {
          await this.#preserveJournal(dir, journalPath, error.message)
        } else {
          await this.#writeNotice(dir, {
            code: 'EDIT_RECOVERY_PENDING',
            message: `中断的改动暂未恢复：${error?.message ?? error}。下次启动会继续尝试。`,
          }).catch(() => {})
        }
        return
      }
    }
    await this.#cleanupEditArtifacts(id, dir, record)
  }

  async #finishCommittedApply(id, dir, undoDir, journal, record) {
    const meta = await readJsonOrNull(join(undoDir, 'meta.json')).catch(() => null)
    const targetRevision = Number(journal.targetRevision)
    // A newer episode (revision above the journal target) already superseded
    // this apply; never lower it or point undo at an older step.
    if (Number(record.revision) === targetRevision
      && isObject(meta) && EDIT_ID.test(String(meta.id ?? '')) && validLineId(meta.lineId)) {
      await writeJsonAtomic(undoPointerFile(dir), {
        id: meta.id,
        revision: targetRevision,
        lineId: meta.lineId,
      })
    } else if (Number(record.revision) === targetRevision) {
      // Keep the backup where the undo pruner cannot reach it.
      const name = `undo.corrupt-${backupStamp()}-${randomUUID().slice(0, 8)}`
      const backup = await rename(undoDir, editFile(dir, name)).then(() => name, () => null)
      await this.#writeNotice(dir, {
        code: 'EDIT_UNDO_CORRUPT',
        message: backup
          ? `改动已采纳，但撤回备份不完整。备份已保留为 edit/${backup}，请人工检查。`
          : '改动已采纳，但撤回备份不完整，请人工检查 edit/undo。',
        ...(backup ? { backup } : {}),
      }).catch(() => {})
    }
    await rm(journalFile(dir), { force: true })
    await this.#removeCandidateArtifacts(id, dir)
    if (Number(record.revision) < targetRevision) {
      record.revision = targetRevision
      await writeJsonAtomic(join(dir, 'episode.json'), record)
      this.#syncIndexEntry(record)
      await this.#writeIndex()
    }
  }

  /** Remove stale candidates, orphan undo dirs and previews that no longer match. */
  async #cleanupEditArtifacts(id, dir, record) {
    const state = await this.#readCandidateState(dir)
    if (!state.candidate) {
      await this.#removeCandidateArtifacts(id, dir)
    } else if (Number(state.candidate.baseRevision) !== Number(record.revision)) {
      await this.#removeCandidateArtifacts(id, dir)
    } else {
      const candidate = state.candidate
      const { ok, value: sidecar } = await readOptionalJson(previewSidecarFile(dir))
      if (!isObject(candidate.preview)) {
        await rm(previewSidecarFile(dir), { force: true })
        await rm(this.#previewRoot(id), { recursive: true, force: true })
      } else if (!ok || !isObject(sidecar)
        || sidecar.candidateId !== candidate.id
        || !directChild(this.#previewRoot(id), sidecar.dir)
        || stableJson(sidecar.preview) !== stableJson(candidate.preview)) {
        candidate.preview = null
        await writeJsonAtomic(candidateContentFile(dir, candidate.id), candidate).catch(() => {})
        await rm(previewSidecarFile(dir), { force: true })
        await rm(this.#previewRoot(id), { recursive: true, force: true })
      }
      await this.#pruneCandidateFiles(dir, candidate.id)
    }

    const { ok: pointerOk, value: pointer } = await readOptionalJson(undoPointerFile(dir))
    let keep = null
    let prune = false
    if (!pointerOk) {
      const name = `undo.corrupt-${backupStamp()}-${randomUUID().slice(0, 8)}.json`
      const backup = await rename(undoPointerFile(dir), editFile(dir, name)).then(() => name, () => null)
      await this.#writeNotice(dir, {
        code: 'EDIT_UNDO_CORRUPT',
        message: backup
          ? `撤回指针已损坏，备份目录保持原样。指针已挪到 edit/${backup}，请人工检查。`
          : '撤回指针已损坏，备份目录保持原样，请人工检查 edit/undo。',
        ...(backup ? { backup } : {}),
      }).catch(() => {})
    } else if (isObject(pointer) && EDIT_ID.test(String(pointer.id ?? ''))) {
      const undoDir = undoDirFor(dir, pointer.id)
      const info = undoDir ? await stat(undoDir).catch(() => null) : null
      if (info?.isDirectory() && Number(pointer.revision) === Number(record.revision)) {
        keep = String(pointer.id)
        prune = true
      } else {
        await rm(undoPointerFile(dir), { force: true })
      }
    } else if (pointer !== null) {
      await rm(undoPointerFile(dir), { force: true })
    }
    if (prune) {
      const undoRoot = editFile(dir, 'undo')
      const entries = await readdir(undoRoot, { withFileTypes: true }).catch(() => [])
      for (const entry of entries) {
        if (!entry.isDirectory() || entry.name === keep) continue
        if (!EDIT_ID.test(entry.name)) continue
        await rm(join(undoRoot, entry.name), { recursive: true, force: true })
      }
    }
  }

  async library() {
    const catalog = await readJsonOrNull(join(this.root, 'library', 'catalog.json'))
    if (!catalog || typeof catalog !== 'object') {
      return { count: 0, items: [], empty: true, libraryPath: join(this.root, 'library') }
    }
    const items = Object.entries(catalog).map(([id, row]) => ({
      id,
      title: row?.title ?? id,
      kind: row?.kind ?? 'unknown',
      duration: row?.duration ?? null,
      width: row?.width ?? null,
      height: row?.height ?? null,
      marks: row?.marks ?? {},
      origin: row?.origin ?? null,
    }))
    return { count: items.length, items: items.slice(0, 60), empty: false, libraryPath: join(this.root, 'library') }
  }

  async #saveJson(id, name, source, expectedRevision, label) {
    return this.#mutate(id, expectedRevision, async (dir, record) => {
      const text = typeof source === 'string' ? source : `${JSON.stringify(source ?? {}, null, 2)}\n`
      if (Buffer.byteLength(text, 'utf8') > JSON_LIMIT) {
        throw new ReviewFilmStoreError(`${label}超过 1 MiB，请拆分。`, 'INVALID_INPUT')
      }
      let value
      try {
        value = JSON.parse(text)
      } catch (error) {
        throw new ReviewFilmStoreError(`${label}不是有效 JSON：${error.message}`, 'INVALID_JSON')
      }
      object(value, label)
      await writeJsonAtomic(join(dir, name), value)
      return record
    })
  }

  async #mutate(id, expectedRevision, change) {
    return this.writes.run('review-film:store', async () => {
      const dir = this.#directory(id)
      const record = await readJsonOrNull(join(dir, 'episode.json'))
      if (!record) throw new ReviewFilmStoreError('这一期不存在或已被移除。', 'EPISODE_NOT_FOUND')
      if (expectedRevision !== undefined && expectedRevision !== null && Number(expectedRevision) !== Number(record.revision)) {
        throw new RevisionConflictError()
      }
      const next = await change(dir, record)
      next.revision = Number(record.revision ?? 0) + 1
      next.updatedAt = now()
      await writeJsonAtomic(join(dir, 'episode.json'), next)
      const entry = this.index.find((item) => item.id === id)
      if (entry) {
        entry.title = next.title
        entry.revision = next.revision
        entry.updatedAt = next.updatedAt
        await this.#writeIndex()
      }
      return publicEpisode(next)
    })
  }

  #directory(id) {
    if (!EPISODE_ID.test(String(id ?? ''))) {
      throw new ReviewFilmStoreError('剧集标识无效。', 'INVALID_ID')
    }
    return join(this.episodesRoot, id)
  }

  /** Absolute directory of one episode; only the host half ever sees this. */
  episodeDir(id) {
    return this.#directory(id)
  }

  async #writeIndex() {
    await writeJsonAtomic(this.indexPath, this.index)
  }
}

export { NUMBER, EPISODE_ID }
