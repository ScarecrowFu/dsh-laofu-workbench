import { randomUUID } from 'node:crypto'
import { mkdir, readFile, readdir, rm } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { SerialQueue, writeAtomic, writeJsonAtomic } from '../../pack-sdk/store.mjs'

const EPISODE_ID = /^[a-f0-9-]{36}$/iu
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
