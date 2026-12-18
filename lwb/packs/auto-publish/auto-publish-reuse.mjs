/**
 * Cross-version reuse of a locked platform copy.
 *
 * A new accepted-film version creates a new publish draft. The previous draft
 * may hold platform-specific wording the creator already agreed to. This
 * module only *describes* those locked words and a separate, explicit operation
 * copies them. It never carries account choices, supplements, platform toggles,
 * schedules, visibility, media, covers, credentials or authorization.
 *
 * Association is deliberately strict: the two drafts must share the frozen
 * source pack + item id (different versions), the same creator id, and both
 * must still carry the stable source reference. A matching title is never
 * enough, and an unknown/missing identity is refused instead of guessed.
 */
import { PLATFORM_ORDER, PLATFORMS } from './auto-publish-constraints.mjs'
import { baseSnapshot } from './auto-publish-task.mjs'

const REF_MAX = 200
const TEXT_MAX = 20_000

function text(value, max = 4000) {
  return String(value == null ? '' : value).slice(0, max)
}

function list(value, maxItems = 60, maxLength = 60) {
  if (!Array.isArray(value)) return []
  const out = []
  for (const item of value) {
    const clean = text(item, maxLength).trim()
    if (clean && !out.includes(clean)) out.push(clean)
    if (out.length >= maxItems) break
  }
  return out
}

function refOf(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null
  const from = text(value.from, REF_MAX).trim()
  const id = text(value.id, REF_MAX).trim()
  if (!from || !id) return null
  const version = value.version
  if (typeof version === 'number' ? !Number.isFinite(version) : typeof version !== 'string' || !version.trim()) return null
  if (String(version).length > REF_MAX) return null
  return { from, id, version: typeof version === 'string' ? version.trim() : version }
}

function creatorIdOf(task) {
  return text(task?.target?.creator?.id, 60).trim()
}

function sameVersion(left, right) {
  return String(left) === String(right)
}

/**
 * Official review-film (`item.revision`) and spoken-video (`item.revision`)
 * versions are integers, so their order is the version number. A string is
 * accepted only when it is a plain integer; version names such as `r7` have no
 * reliable order of their own.
 */
function versionNumber(value) {
  if (typeof value === 'number') return Number.isSafeInteger(value) ? value : null
  if (typeof value !== 'string') return null
  const raw = value.trim()
  if (!/^\d+$/u.test(raw)) return null
  const number = Number(raw)
  return Number.isSafeInteger(number) ? number : null
}

function createdAtMs(task) {
  const raw = text(task?.createdAt, 80).trim()
  if (!raw) return null
  const ms = Date.parse(raw)
  return Number.isFinite(ms) ? ms : null
}

/**
 * “旧稿” means an earlier cut when the order can be proven.
 *
 * Numeric versions are compared by value (v2 is older than v10). Anything
 * else has no reliable order, so only a strictly earlier creation time may
 * mark it as old; missing, equal or unparseable times refuse the association
 * instead of guessing a direction.
 */
function isOlder(candidateTask, currentTask) {
  const candidate = versionNumber(candidateTask?.target?.source?.version)
  const current = versionNumber(currentTask?.target?.source?.version)
  if (candidate !== null && current !== null) return candidate < current
  const candidateAt = createdAtMs(candidateTask)
  const currentAt = createdAtMs(currentTask)
  return candidateAt !== null && currentAt !== null && candidateAt < currentAt
}

function sameWork(currentTask, currentSource, currentOrigin, candidateTask, candidateSource, candidateOrigin) {
  if (currentSource.from !== candidateSource.from || currentSource.id !== candidateSource.id) return false
  // A cut version is exactly what this feature crosses; the same version is a
  // replay/rephrase draft, not a previous cut, and must not be offered here.
  if (sameVersion(currentSource.version, candidateSource.version)) return false
  if (!isOlder(candidateTask, currentTask)) return false
  if (currentOrigin && candidateOrigin) {
    if (currentOrigin.from !== candidateOrigin.from || currentOrigin.id !== candidateOrigin.id) return false
  }
  return true
}

/** The fields this feature is allowed to carry away from a locked entry. */
function lockedFieldsOf(entry, platform) {
  const fields = {}
  const title = text(entry?.title, 300).trim()
  const description = text(entry?.description, TEXT_MAX)
  const tags = list(entry?.tags)
  const hashtags = list(entry?.hashtags)
  if (title) fields.title = title
  if (description.trim()) fields.description = description
  if (tags.length) fields.tags = tags
  if (hashtags.length) fields.hashtags = hashtags
  if (PLATFORMS[platform]?.shortTitle) {
    const shortTitle = text(entry?.shortTitle, 300).trim()
    if (shortTitle) fields.shortTitle = shortTitle
  }
  return fields
}

function currentValueOf(field, entry, base) {
  if (field === 'title') return text(entry?.title, 300).trim() || base.copy.title
  if (field === 'description') return text(entry?.description, TEXT_MAX) || base.copy.description
  if (field === 'tags') return entry?.tags?.length ? list(entry.tags) : base.copy.tags
  if (field === 'hashtags') return entry?.hashtags?.length ? list(entry.hashtags) : base.copy.hashtags
  if (field === 'shortTitle') return text(entry?.shortTitle, 300).trim()
  return ''
}

const FIELD_LABEL = {
  title: '标题', description: '正文', tags: '标签', hashtags: '话题', shortTitle: '短标题',
}
const FIELD_ORDER = ['title', 'description', 'tags', 'hashtags', 'shortTitle']

function changesOf(fields, entry, base) {
  return FIELD_ORDER.filter(field => field in fields).map(field => {
    const before = currentValueOf(field, entry, base)
    const after = fields[field]
    return {
      field, label: FIELD_LABEL[field], before, after,
      changed: JSON.stringify(before) !== JSON.stringify(after),
    }
  })
}

/**
 * The base a reused lock was originally agreed against. Keeping it (instead
 * of rebasing to the new draft) is what makes the old-baseline difference stay
 * visible until the creator explicitly verifies it or unlocks and re-adapts.
 */
function baselineOf(sourceTask, entry) {
  const stored = entry?.lockBase
  if (stored && typeof stored === 'object' && stored.copy && typeof stored.copy === 'object') {
    return {
      copy: {
        title: text(stored.copy.title, 300).trim(),
        description: text(stored.copy.description, TEXT_MAX),
        tags: list(stored.copy.tags),
        hashtags: list(stored.copy.hashtags),
      },
      video: {
        path: text(stored.video?.path, 2000).trim(),
        bytes: Number.isFinite(stored.video?.bytes) ? Math.max(0, Math.trunc(stored.video.bytes)) : 0,
        name: text(stored.video?.name, 200).trim(),
      },
    }
  }
  // Older drafts may predate lockBase. Their current base is the only
  // truthful snapshot available; it still marks a difference against the new
  // version rather than pretending the wording was agreed on the new base.
  return baseSnapshot(sourceTask)
}

/**
 * One candidate old draft, or null when the association cannot be proven.
 * Only locked platforms with at least one non-empty carryable field appear.
 */
export function describeReuseCandidate(task, sourceTask) {
  if (!task || !sourceTask || task.id === sourceTask.id) return null
  const creatorId = creatorIdOf(task)
  if (!creatorId || creatorId !== creatorIdOf(sourceTask)) return null
  const currentSource = refOf(task.target?.source)
  const candidateSource = refOf(sourceTask.target?.source)
  if (!currentSource || !candidateSource) return null
  const currentOrigin = refOf(task.target?.origin)
  const candidateOrigin = refOf(sourceTask.target?.origin)
  if (!sameWork(task, currentSource, currentOrigin, sourceTask, candidateSource, candidateOrigin)) return null

  const base = baseSnapshot(task)
  const platforms = []
  for (const platform of PLATFORM_ORDER) {
    const entry = sourceTask.platforms?.[platform]
    if (entry?.locked !== true) continue
    const locked = lockedFieldsOf(entry, platform)
    if (!Object.keys(locked).length) continue
    const current = task.platforms?.[platform] || {}
    const alreadyLocked = current.locked === true
    const disabled = current.enabled === false
    platforms.push({
      platform,
      label: PLATFORMS[platform].name,
      sourceVersion: candidateSource.version,
      locked,
      current: {
        title: text(current.title, 300).trim(),
        description: text(current.description, TEXT_MAX),
        tags: list(current.tags),
        hashtags: list(current.hashtags),
        ...(PLATFORMS[platform].shortTitle ? { shortTitle: text(current.shortTitle, 300).trim() } : {}),
      },
      changes: changesOf(locked, current, base),
      available: !alreadyLocked && !disabled,
      reason: alreadyLocked
        ? '这篇草稿的这个平台已经手动改过并锁定，不会覆盖；请先解锁再决定是否沿用旧稿。'
        : disabled
          ? '这个平台在这篇草稿里还没有勾选发布，不能沿用旧稿文字。'
          : null,
    })
  }
  if (!platforms.length) return null
  return {
    sourceTaskId: sourceTask.id,
    sourceRevision: sourceTask.revision,
    updatedAt: sourceTask.updatedAt || null,
    source: { from: candidateSource.from, id: candidateSource.id, version: candidateSource.version },
    ...(candidateOrigin ? { origin: { from: candidateOrigin.from, id: candidateOrigin.id, version: candidateOrigin.version } } : {}),
    creator: { id: creatorId, name: text(sourceTask.target?.creator?.name, 60).trim() },
    platforms,
  }
}

/** Read-only proposals for the draft page. Never touches disk or any platform. */
export function reuseCandidates(task, tasks) {
  const out = []
  for (const sourceTask of Array.isArray(tasks) ? tasks : []) {
    const candidate = describeReuseCandidate(task, sourceTask)
    if (candidate) out.push(candidate)
  }
  out.sort((left, right) => {
    const version = String(right.source.version).localeCompare(String(left.source.version), undefined, { numeric: true })
    if (version) return version
    return String(right.updatedAt || '').localeCompare(String(left.updatedAt || ''))
  })
  return out
}

/**
 * Apply one explicit per-platform choice. Pure: the store owns revision checks
 * and writes. Only text/tags/short title plus the old baseline move.
 */
export function applyReuseCopy(task, sourceTask, platform) {
  if (!PLATFORMS[platform]) throw new Error('平台无效。')
  const candidate = describeReuseCandidate(task, sourceTask)
  if (!candidate) throw new Error('找不到同一来源、同一作品、同一创作账号的旧版草稿，不能沿用。')
  const proposed = candidate.platforms.find(item => item.platform === platform)
  if (!proposed) throw new Error('这份旧稿没有锁定这个平台的文字，不能沿用。')
  if (proposed.reason) throw new Error(proposed.reason)

  const entry = sourceTask.platforms[platform]
  const current = task.platforms?.[platform] || {}
  const next = { ...current }
  for (const [field, value] of Object.entries(proposed.locked)) {
    next[field] = Array.isArray(value) ? [...value] : value
  }
  // The lock is the point of the copy; it is never an account/toggle change.
  next.locked = true
  return {
    task: { ...task, platforms: { ...task.platforms, [platform]: next } },
    platform,
    lockBase: baselineOf(sourceTask, entry),
  }
}