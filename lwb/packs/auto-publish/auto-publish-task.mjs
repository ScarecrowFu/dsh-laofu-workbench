/**
 * The task: one video going out once.
 *
 * This is the only record a user sees. It holds what they gave (video, copy,
 * covers) and what each platform will receive; the six drivers and the 体检
 * read a flattened `contract` view of it, so the rules live in exactly one
 * place and the user never has to look at a contract file.
 */
import { createHash } from 'node:crypto'
import { PLATFORM_ORDER, PLATFORMS, platformDefaults } from './auto-publish-constraints.mjs'

const TASK_NAME = /^[^\\/:*?"<>|]{1,120}$/u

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

function scheduleOf(value) {
  if (!value || typeof value !== 'object') return null
  const date = text(value.date, 10)
  const time = text(value.time, 5)
  if (!/^\d{4}-\d{2}-\d{2}$/u.test(date) || !/^\d{2}:\d{2}$/u.test(time)) return null
  return { at: `${date}T${time}`, date, time, timezone: text(value.timezone, 40) || 'Asia/Shanghai', utcOffset: text(value.utcOffset, 8) || '+08:00' }
}

/** The base a locked platform copy was agreed against. */
export function baseSnapshot(task) {
  return {
    copy: {
      title: text(task?.copy?.title, 300).trim(),
      description: text(task?.copy?.description, 20_000),
      tags: list(task?.copy?.tags),
      hashtags: list(task?.copy?.hashtags),
    },
    video: {
      path: text(task?.video?.path, 2000).trim(),
      bytes: Number.isFinite(task?.video?.bytes) ? Math.max(0, Math.trunc(task.video.bytes)) : 0,
      name: text(task?.video?.name, 200).trim(),
    },
  }
}

function sameSnapshot(left, right) {
  return JSON.stringify(left) === JSON.stringify(right)
}

function intakeOf(value, previous = null) {
  const source = value && typeof value === 'object' ? value : previous
  if (!source || typeof source !== 'object') return { unresolved: [], notes: [], negations: {} }
  const unresolved = (Array.isArray(source.unresolved) ? source.unresolved : [])
    .filter(item => item && typeof item.message === 'string' && item.message.trim())
    .map(item => ({
      code: text(item.code, 60).trim() || 'UNRESOLVED',
      message: text(item.message, 300).trim(),
      ...(Array.isArray(item.platforms) && item.platforms.length ? { platforms: item.platforms.filter(id => PLATFORMS[id]).slice(0, 6) } : {}),
    }))
    .slice(0, 12)
  const notes = (Array.isArray(source.notes) ? source.notes : [])
    .filter(note => typeof note === 'string' && note.trim()).map(note => text(note, 300).trim()).slice(0, 12)
  const negations = {}
  for (const key of ['goods', 'course', 'original']) {
    if (source.negations?.[key] === true) negations[key] = true
  }
  return { unresolved, notes, negations }
}

const ASSET_COVER_RATIOS = ['16:9', '4:3', '3:4', '9:16']
const DERIVED_COVER_RATIOS = ['4:3', '3:4']
const SHA256 = /^[a-f0-9]{64}$/u

/**
 * A handoff may carry the smallest destination snapshot the studio keeps:
 * creator id/name and the platform accounts that creator expects. It never
 * carries credentials, cookies or a verification record.
 *
 * The snapshot is frozen when the draft is created. `targetSelection` records
 * an explicit choice when the same platform has several expected accounts; it
 * is changed only through the dedicated store/gateway operation, never through
 * an ordinary form save.
 */
const TARGET_CHANNEL_MAX = 8
const TARGET_PLATFORM_MAX = 40
const TARGET_EXPECTED_MAX = 120
const TARGET_REF_MAX = 200
const TARGET_SUPPLEMENT_MAX = 6

function targetRefOf(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null
  const from = text(value.from, TARGET_PLATFORM_MAX).trim()
  const id = text(value.id, TARGET_REF_MAX).trim()
  if (!from || !id) return null
  const version = value.version
  if (!['string', 'number'].includes(typeof version) || String(version).length > TARGET_REF_MAX) return null
  return { from, id, version }
}

export function normalizeTarget(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null
  const creatorId = text(value.creator?.id, 60).trim()
  if (!creatorId) return null
  const seen = new Set()
  const channels = []
  for (const channel of Array.isArray(value.channels) ? value.channels : []) {
    const platform = text(channel?.platform, TARGET_PLATFORM_MAX).trim().toLowerCase()
    const expected = text(channel?.expected, TARGET_EXPECTED_MAX).trim()
    if (!platform || !expected || !PLATFORMS[platform]) continue
    const key = `${platform}\u0000${expected}`
    if (seen.has(key)) continue
    seen.add(key)
    channels.push({ platform, expected })
    if (channels.length >= TARGET_CHANNEL_MAX) break
  }
  const origin = targetRefOf(value.origin)
  const source = targetRefOf(value.source)
  return {
    schema: 1,
    creator: { id: creatorId, name: text(value.creator?.name, 60).trim() },
    channels,
    ...(origin ? { origin } : {}),
    ...(source ? { source } : {}),
  }
}

function targetSelectionOf(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return {}
  const out = {}
  for (const platform of PLATFORM_ORDER) {
    const expected = text(value[platform], TARGET_EXPECTED_MAX).trim()
    if (expected) out[platform] = expected
  }
  return out
}

/**
 * A per-draft supplement for a platform where the frozen creator snapshot has
 * no candidate account. It is deliberately not a channel: the creator target
 * stays exactly as it was frozen, and the supplement dies with this draft.
 */
export function normalizeTargetSupplements(value, target) {
  if (!target || !value || typeof value !== 'object' || Array.isArray(value)) return {}
  const out = {}
  for (const platform of PLATFORM_ORDER) {
    const entry = value[platform]
    if (!entry || typeof entry !== 'object') continue
    const expected = text(entry.expected, TARGET_EXPECTED_MAX).trim()
    if (!expected) continue
    out[platform] = { expected, at: text(entry.at, 40).trim() || null }
    if (Object.keys(out).length >= TARGET_SUPPLEMENT_MAX) break
  }
  return out
}

/**
 * Add one platform account to this draft only. Only a platform that has no
 * candidate in the frozen creator snapshot may be supplemented; an existing
 * candidate must go through the explicit selection path instead.
 */
export function withTargetSupplement(task, platform, expected) {
  if (!PLATFORMS[platform]) throw new Error('平台无效。')
  const target = normalizeTarget(task?.target)
  if (!target) throw new Error('这条草稿没有创作账号目标，不能补充本次目标。')
  const want = text(expected, TARGET_EXPECTED_MAX).trim()
  if (!want) throw new Error('请填写本次要发布到的平台账号名。')
  const candidates = target.channels.filter(channel => channel.platform === platform)
  if (candidates.length) throw new Error('这个平台已经有创作账号目标，无需补充；请直接选择已有账号。')
  return {
    ...task,
    target,
    targetSupplements: {
      ...normalizeTargetSupplements(task?.targetSupplements, target),
      [platform]: { expected: want, at: new Date().toISOString() },
    },
  }
}

/** Remove one draft-only supplement; the frozen creator target is untouched. */
export function withoutTargetSupplement(task, platform) {
  if (!PLATFORMS[platform]) throw new Error('平台无效。')
  const target = normalizeTarget(task?.target)
  if (!target) throw new Error('这条草稿没有创作账号目标，不能撤销补充。')
  const current = normalizeTargetSupplements(task?.targetSupplements, target)
  if (!current[platform]) throw new Error('这篇草稿没有为这个平台补充目标账号。')
  const next = { ...current }
  delete next[platform]
  return { ...task, target, targetSupplements: next }
}

/**
 * Record one explicit choice for a platform whose creator has several expected
 * accounts. The caller must already hold the task revision it read, and the
 * choice must be one of the frozen candidates; picking an account that is not
 * in the snapshot is a conflict, never an implicit re-target.
 */
export function withTargetSelection(task, platform, expected) {
  if (!PLATFORMS[platform]) throw new Error('平台无效。')
  const target = normalizeTarget(task?.target)
  if (!target) throw new Error('这条草稿没有创作账号目标，不能在这里选择平台账号。')
  const want = text(expected, TARGET_EXPECTED_MAX).trim()
  if (!want) throw new Error('请选择发布账号。')
  const candidates = target.channels.filter(channel => channel.platform === platform)
  if (!candidates.length) throw new Error('这条作品的创作账号没有登记该平台的预期账号。')
  const match = candidates.find(channel => channel.expected === want)
  if (!match) throw new Error('所选账号不在该作品创作账号的目标里，请重新选择。')
  return {
    ...task,
    target,
    targetSelection: { ...targetSelectionOf(task?.targetSelection), [platform]: match.expected },
  }
}

function shaOf(value) {
  const sha = text(value, 64).trim().toLowerCase()
  return SHA256.test(sha) ? sha : ''
}

function sourceAssetEntry(value, withName = false) {
  if (!value || typeof value !== 'object') return null
  const sourcePath = text(value.sourcePath, 2000).trim()
  const frozenPath = text(value.frozenPath, 2000).trim()
  if (!sourcePath || !frozenPath) return null
  const sha256 = shaOf(value.sha256)
  return {
    sourcePath,
    frozenPath,
    bytes: Number.isFinite(value.bytes) ? Math.max(0, Math.trunc(value.bytes)) : 0,
    ...(sha256 ? { sha256 } : {}),
    ...(withName ? { name: text(value.name, 200).trim() } : {}),
  }
}

/**
 * Provenance for frozen handoff copies. An entry is kept only while the task
 * still points at the frozen file; replacing a video or cover in the form
 * drops the stale claim instead of pretending the new file was frozen.
 */
function sourceAssetsOf(input, previous, task) {
  const raw = input === undefined ? previous : input
  if (!raw || typeof raw !== 'object') return null
  const video = sourceAssetEntry(raw.video, true)
  const covers = {}
  for (const ratio of ASSET_COVER_RATIOS) {
    const entry = sourceAssetEntry(raw.covers?.[ratio])
    if (!entry || task.covers[ratio] !== entry.frozenPath) continue
    covers[ratio] = entry
  }
  const keptVideo = video && task.video.path === video.frozenPath ? video : null
  if (!keptVideo && !Object.keys(covers).length) return null
  return {
    schema: 1,
    frozenAt: text(raw.frozenAt, 40).trim() || null,
    video: keptVideo,
    covers,
  }
}

function coversDerivedOf(input, previous, task) {
  const raw = input === undefined ? previous : input
  if (!raw || typeof raw !== 'object') return {}
  const out = {}
  for (const ratio of DERIVED_COVER_RATIOS) {
    const entry = raw[ratio]
    if (!entry || typeof entry !== 'object') continue
    const path = text(entry.path, 2000).trim()
    if (!path || task.covers[ratio] !== path) continue
    const sourceRatio = ASSET_COVER_RATIOS.includes(entry.sourceRatio) && entry.sourceRatio !== ratio ? entry.sourceRatio : ''
    const sha256 = shaOf(entry.sha256)
    const sourceSha256 = shaOf(entry.sourceSha256)
    if (!sourceRatio || !sha256 || !sourceSha256) continue
    out[ratio] = {
      path,
      sha256,
      bytes: Number.isFinite(entry.bytes) ? Math.max(0, Math.trunc(entry.bytes)) : 0,
      width: Number.isFinite(entry.width) ? Math.max(0, Math.trunc(entry.width)) : 0,
      height: Number.isFinite(entry.height) ? Math.max(0, Math.trunc(entry.height)) : 0,
      format: entry.format === 'png' ? 'png' : 'jpeg',
      sourceRatio,
      sourcePath: text(entry.sourcePath, 2000).trim(),
      sourceOriginalPath: text(entry.sourceOriginalPath, 2000).trim(),
      sourceSha256,
      derivedAt: text(entry.derivedAt, 40).trim(),
      method: text(entry.method, 80).trim() || 'sharp-cover-centre',
    }
  }
  return out
}

/**
 * Provenance for a task created by a studio handoff. The id is the receiver's
 * idempotency key: replaying the same handoff must return this task instead of
 * freezing the video again. Older records simply do not have the field.
 */
function sourceHandoffOf(input, previous) {
  const raw = input === undefined ? previous : input
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
  const handoffId = typeof raw.handoffId === 'string' ? raw.handoffId.trim().slice(0, 128) : ''
  if (!handoffId) return null
  const key = typeof raw.key === 'string' ? raw.key.slice(0, 4000) : ''
  return { handoffId, ...(key ? { key } : {}) }
}

/**
 * The bounded writing-preference snapshot a studio-origin handoff may carry.
 *
 * It is read-only advice for the publish page. The target pack must never use
 * it to set an account, a schedule, visibility, media, a locked platform copy
 * or a confirmation, and the adapt model must not receive it. Only the five
 * text fields are kept; unknown keys, platforms and sources are dropped rather
 * than displayed, so a hand-edited record cannot smuggle extra copy in.
 */
export const PREFERENCE_SNAPSHOT_FIELDS = Object.freeze([
  { key: 'audience', max: 300 },
  { key: 'style', max: 500 },
  { key: 'tone', max: 200 },
  { key: 'avoid', max: 300 },
  { key: 'notes', max: 500 },
])
const PREFERENCE_SNAPSHOT_FIELD_KEYS = new Map(PREFERENCE_SNAPSHOT_FIELDS.map(field => [field.key, field]))
const PREFERENCE_SNAPSHOT_SOURCES = new Set(['general', 'account', 'series', 'platform', 'instruction', 'confirmedDraft'])
const PREFERENCE_SNAPSHOT_PLATFORM_IDS = new Set(PLATFORM_ORDER)
const PREFERENCE_SNAPSHOT_MAX_PLATFORMS = 8
const PREFERENCE_SNAPSHOT_MAX_FIELDS = 12

export function normalizePreferencesSnapshot(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value) || value.schema !== 1) return null
  const platforms = {}
  for (const [rawPlatform, rawFields] of Object.entries(value.platforms && typeof value.platforms === 'object' ? value.platforms : {})) {
    const platform = text(rawPlatform, 40).trim().toLowerCase()
    if (!PREFERENCE_SNAPSHOT_PLATFORM_IDS.has(platform) || !Array.isArray(rawFields)) continue
    const fields = []
    const seen = new Set()
    for (const field of rawFields) {
      const rule = PREFERENCE_SNAPSHOT_FIELD_KEYS.get(text(field?.key, 40).trim())
      if (!rule || seen.has(rule.key)) continue
      const clean = typeof field?.value === 'string' ? field.value.trim().slice(0, rule.max) : ''
      if (!clean) continue
      seen.add(rule.key)
      const source = PREFERENCE_SNAPSHOT_SOURCES.has(field?.source) ? field.source : ''
      fields.push({ key: rule.key, value: clean, ...(source ? { source } : {}) })
      if (fields.length >= PREFERENCE_SNAPSHOT_MAX_FIELDS) break
    }
    if (fields.length) platforms[platform] = fields
    if (Object.keys(platforms).length >= PREFERENCE_SNAPSHOT_MAX_PLATFORMS) break
  }
  if (!Object.keys(platforms).length) return null

  const rawWork = value.work && typeof value.work === 'object' ? value.work : {}
  const workId = text(rawWork.id, 200).trim()
  const workVersion = rawWork.version
  const versionValid = Number.isFinite(workVersion) ||
    (typeof workVersion === 'string' && workVersion.length > 0 && workVersion.length <= 200)
  const rawAccount = value.account && typeof value.account === 'object' ? value.account : {}
  const accountId = text(rawAccount.id, 60).trim()
  return {
    schema: 1,
    capturedAt: text(value.capturedAt, 40),
    work: workId ? { from: 'studio', id: workId, ...(versionValid ? { version: workVersion } : {}) } : null,
    account: accountId ? { id: accountId, name: text(rawAccount.name, 60) } : null,
    series: text(value.series, 80).trim(),
    platforms,
  }
}

/** A blank task: nothing filled, every platform on, nothing scheduled. */
export function blankTask(now = new Date()) {
  const at = now.toISOString()
  return {
    schemaVersion: 1,
    id: '',
    revision: 1,
    createdAt: at,
    updatedAt: at,
    instruction: '',
    intake: { unresolved: [], notes: [], negations: {} },
    target: null,
    targetSelection: {},
    targetSupplements: {},
    preferences: null,
    video: { path: '', bytes: 0, name: '' },
    copy: { title: '', description: '', tags: [], hashtags: [] },
    covers: { '16:9': '', '4:3': '', '3:4': '' },
    sourceAssets: null,
    coversDerived: {},
    platforms: Object.fromEntries(PLATFORM_ORDER.map((platform) => [platform, { enabled: true, ...platformDefaults(platform) }])),
    adapt: { at: null, source: null, notes: {} },
    publish: { confirmEachTime: true },
  }
}

/** Coerce an edited task into the stored shape. Unknown keys are dropped on purpose. */
export function normalizeTask(input, previous = null) {
  const base = previous || blankTask()
  if (!input || typeof input !== 'object') throw new Error('任务内容无效。')
  const target = previous ? normalizeTarget(previous.target) : normalizeTarget(input.target)
  const task = {
    schemaVersion: 1,
    id: base.id,
    instruction: text(input.instruction ?? base.instruction, 500),
    revision: base.revision,
    createdAt: base.createdAt,
    updatedAt: base.updatedAt,
    // A destination is frozen when the draft is created. Later ordinary saves
    // carry the stored snapshot forward verbatim: neither the creator, the
    // candidate accounts, the frozen source version, an explicit selection nor
    // a draft-only supplement may be rewritten through the normal task form.
    target,
    targetSelection: previous ? targetSelectionOf(previous.targetSelection) : {},
    targetSupplements: previous ? normalizeTargetSupplements(previous.targetSupplements, target) : {},
    // The handoff freezes this snapshot once. Ordinary saves, account
    // selection, supplements, reuse and adaptation carry the stored copy
    // forward verbatim; a page or source pack cannot rewrite it. Only a
    // creation that also records a studio handoff may introduce one, so an
    // empty task, a folder import or an ordinary save cannot add it later.
    preferences: previous
      ? normalizePreferencesSnapshot(previous.preferences)
      : (input.sourceHandoff ? normalizePreferencesSnapshot(input.preferences) : null),
    intake: intakeOf(input.intake, previous?.intake || base.intake),
    video: {
      path: text(input.video?.path ?? base.video.path, 2000).trim(),
      bytes: Number.isFinite(input.video?.bytes) ? Math.max(0, Math.trunc(input.video.bytes)) : base.video.bytes,
      name: text(input.video?.name ?? base.video.name, 200).trim(),
    },
    copy: {
      title: text(input.copy?.title ?? base.copy.title, 300).trim(),
      description: text(input.copy?.description ?? base.copy.description, 20_000),
      tags: list(input.copy?.tags ?? base.copy.tags),
      hashtags: list(input.copy?.hashtags ?? base.copy.hashtags),
    },
    covers: { '16:9': '', '4:3': '', '3:4': '' },
    platforms: {},
    adapt: {
      at: input.adapt?.at === null ? null : typeof input.adapt?.at === 'string' ? input.adapt.at : previous?.adapt.at ?? null,
      source: input.adapt?.source === 'model' || input.adapt?.source === 'rules' ? input.adapt.source : (previous ? previous.adapt.source : null),
      notes: input.adapt?.notes ?? previous?.adapt?.notes ?? {},
    },
    publish: { confirmEachTime: input.publish?.confirmEachTime !== false },
  }
  for (const ratio of ['16:9', '4:3', '3:4', '9:16']) {
    const file = text(input.covers?.[ratio] ?? base.covers[ratio], 2000).trim()
    if (file) task.covers[ratio] = file
  }
  task.sourceAssets = sourceAssetsOf(input.sourceAssets, previous?.sourceAssets ?? null, task)
  task.coversDerived = coversDerivedOf(input.coversDerived, previous?.coversDerived ?? null, task)
  const sourceHandoff = sourceHandoffOf(input.sourceHandoff, previous?.sourceHandoff ?? null)
  if (sourceHandoff) task.sourceHandoff = sourceHandoff

  for (const platform of PLATFORM_ORDER) {
    const rule = PLATFORMS[platform]
    const incoming = input.platforms?.[platform] || {}
    const previousOne = base.platforms?.[platform] || {}
    const entry = {
      enabled: incoming.enabled === undefined ? (previousOne.enabled !== false) : Boolean(incoming.enabled),
      schedule: scheduleOf(Object.hasOwn(incoming, 'schedule') ? incoming.schedule : previousOne.schedule),
      scheduleUnresolved: false,
    }
    if (!entry.schedule && (incoming.scheduleUnresolved ?? previousOne.scheduleUnresolved)) entry.scheduleUnresolved = true
    // Per-platform copy overrides. An empty string means "use the task's copy",
    // which is what the drivers already do when the field is absent.
    entry.title = text(incoming.title ?? previousOne.title, 300).trim()
    entry.description = text(incoming.description ?? previousOne.description, 20_000).trim()
    entry.hashtags = list(incoming.hashtags ?? previousOne.hashtags)
    entry.tags = list(incoming.tags ?? previousOne.tags, 20)
    for (const key of Object.keys(rule.defaults)) {
      const fallback = rule.defaults[key]
      const value = incoming[key] ?? previousOne[key]
      entry[key] = typeof fallback === 'boolean' ? (value === undefined ? fallback : Boolean(value)) : text(value ?? fallback, 300)
    }
    entry.locked = Boolean(incoming.locked ?? previousOne.locked)
    // A lock remembers the base it was agreed against. Editing one locked
    // field is not an acknowledgement of every other difference: the snapshot
    // stays put so `lockedConflicts` remains visible until the creator
    // explicitly verifies the difference at confirmation or unlocks and
    // re-adapts. A first lock still records the current base.
    if (entry.locked) {
      const inherited = previousOne.lockBase && typeof previousOne.lockBase === 'object' ? previousOne.lockBase : null
      entry.lockBase = !previousOne.locked || !inherited ? baseSnapshot(task) : inherited
    } else {
      entry.lockBase = null
    }
    const baseChanged = Boolean(previous) && (!sameSnapshot(baseSnapshot(previous), baseSnapshot(task)))
    if (baseChanged) {
      task.adapt = { at: null, source: null, notes: {} }
      if (!entry.locked) {
        Object.assign(entry, { title: '', description: '', tags: [], hashtags: [] })
        if (platform === 'wechat') entry.shortTitle = ''
      }
    }
    task.platforms[platform] = entry
  }
  return task
}

/**
 * Locked copies whose base copy or video changed after the lock was agreed.
 *
 * These are not errors by themselves: a person may deliberately keep a
 * platform-specific version. They must be visible before submission and
 * acknowledged explicitly, because a stale price is exactly the kind of bug
 * that gets published when nobody recomputes the diff.
 */
export function lockedConflicts(task) {
  const now = baseSnapshot(task)
  const out = []
  for (const platform of PLATFORM_ORDER) {
    const entry = task.platforms?.[platform]
    if (!entry?.locked || !entry.lockBase) continue
    const before = entry.lockBase
    const changed = []
    if ((before.copy?.title || '') !== now.copy.title) changed.push({ field: 'title', label: '标题', before: before.copy?.title || '', after: now.copy.title })
    if ((before.copy?.description || '') !== now.copy.description) changed.push({ field: 'description', label: '正文', before: before.copy?.description || '', after: now.copy.description })
    if (JSON.stringify(before.copy?.tags || []) !== JSON.stringify(now.copy.tags)) changed.push({ field: 'tags', label: '标签', before: (before.copy?.tags || []).join(', '), after: now.copy.tags.join(', ') })
    if (JSON.stringify(before.copy?.hashtags || []) !== JSON.stringify(now.copy.hashtags)) changed.push({ field: 'hashtags', label: '话题', before: (before.copy?.hashtags || []).join(' '), after: now.copy.hashtags.join(' ') })
    if (JSON.stringify(before.video || {}) !== JSON.stringify(now.video)) changed.push({ field: 'video', label: '视频', before: before.video?.name || before.video?.path || '', after: now.video.name || now.video.path || '' })
    if (!changed.length) continue
    out.push({
      platform, changed,
      summary: `${PLATFORMS[platform].name} 的锁定专稿仍按旧基础生成：${changed.map(item => item.label).join('、')}已变化。`,
      snapshot: { before, after: now },
      digest: createHash('sha256').update(JSON.stringify({ platform, before, now })).digest('hex'),
    })
  }
  return out
}

/**
 * The flat shape the rules and the six drivers read.
 *
 * Same fields `publish.json` always had: title / description / tags / hashtags /
 * covers / video / platforms.<p>. Keeping this seam means the 40 field rules and
 * the driver inputs did not have to change when the user-facing model did.
 */
export function contractOf(task) {
  return {
    // The engine keys runs on the task and needs the revision it started from,
    // so the contract carries both; everything else is the flat publish shape.
    id: task.id,
    revision: task.revision,
    episode: task.video?.name || '',
    videoBytes: task.video?.bytes,
    video: task.video?.path || '',
    title: task.copy?.title || '',
    description: task.copy?.description || '',
    tags: task.copy?.tags || [],
    hashtags: task.copy?.hashtags || [],
    covers: task.covers || {},
    platforms: task.platforms || {},
  }
}

/** What the file path is allowed to look like before we touch disk with it. */
export function assertVideoPath(value) {
  const path = text(value, 2000).trim()
  if (!path) throw new Error('还没有选视频文件。')
  if (/^https?:/iu.test(path)) throw new Error('请填本机文件的路径，不是网址。')
  const name = path.split('/').pop() || ''
  if (!TASK_NAME.test(name)) throw new Error('这个路径看起来不是一个视频文件。')
  return { path, name }
}

/** A one-line summary for the task list: what is left and what is wrong. */
export function taskSummary(task, issues) {
  const enabled = PLATFORM_ORDER.filter((platform) => task.platforms?.[platform]?.enabled !== false)
  const blockers = (issues || []).filter((issue) => issue.severity === 'blocker' && (!issue.platform || enabled.includes(issue.platform)))
  return { enabled: enabled.length, blockers: blockers.length }
}
