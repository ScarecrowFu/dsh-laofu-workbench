// Long-lived studio preferences, layered by how specific they are.
//
// The order is the product rule, highest first:
//   本次指令 > 已确认平台稿 > 系列设置 > 平台设置 > 通用偏好
//
// The legacy `profile` (name/audience/style) is the core of the general layer,
// so existing studio/index.json files keep working without a migration. Only
// values the user explicitly saved here take part in the merge: history
// observations (briefs, links, source rows) are deliberately not an input.
import { digestOf } from './studio-canonical.mjs'

export const PREFERENCE_FIELDS = Object.freeze([
  { key: 'audience', label: '目标观众', max: 300 },
  { key: 'style', label: '写作风格', max: 500 },
  { key: 'tone', label: '语气', max: 200 },
  { key: 'platforms', label: '常用平台', kind: 'platforms' },
  { key: 'avoid', label: '避免', max: 300 },
  { key: 'notes', label: '补充说明', max: 500 },
])

export const PREFERENCE_FIELD_KEYS = Object.freeze(PREFERENCE_FIELDS.map(field => field.key))

export const PREFERENCE_PLATFORMS = Object.freeze([
  { id: 'douyin', label: '抖音' },
  { id: 'bilibili', label: '哔哩哔哩' },
  { id: 'xiaohongshu', label: '小红书' },
  { id: 'kuaishou', label: '快手' },
  { id: 'wechat', label: '视频号' },
  { id: 'youtube', label: 'YouTube' },
])

export const PREFERENCE_LAYERS = Object.freeze([
  { id: 'instruction', label: '本次指令' },
  { id: 'confirmedDraft', label: '已确认平台稿' },
  { id: 'series', label: '系列设置' },
  { id: 'platform', label: '平台设置' },
  { id: 'general', label: '通用偏好' },
])

const PLATFORM_LABELS = new Map(PREFERENCE_PLATFORMS.map(item => [item.id, item.label]))
const MAX_LAYER_FIELDS = 12
const MAX_SNAPSHOT_PLATFORMS = 8

function text(value, max = 200) {
  return typeof value === 'string' ? value.trim().slice(0, max) : ''
}

export function platformLabel(id) {
  return PLATFORM_LABELS.get(id) || text(id, 40)
}

function cleanPlatformList(value) {
  const ids = Array.isArray(value) ? value : typeof value === 'string' ? value.split(/[,，\s]+/u) : []
  const cleaned = [...new Set(ids.map(item => text(item, 40)).filter(Boolean))].slice(0, 8)
  return cleaned
}

/**
 * Keep only fields a person can mean in a preference layer. Extra fields are
 * allowed only for a confirmed platform draft (title/description/tags...):
 * those are copy, not preference vocabulary, and an arbitrary layer must not
 * smuggle new merged keys into the planner payload.
 */
export function sanitizePreferenceValues(raw, { allowExtra = false } = {}) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {}
  const out = {}
  for (const field of PREFERENCE_FIELDS) {
    if (field.key === 'platforms') {
      const cleaned = cleanPlatformList(raw.platforms)
      if (cleaned.length) out.platforms = cleaned
    } else if (typeof raw[field.key] === 'string') {
      const value = text(raw[field.key], field.max)
      if (value) out[field.key] = value
    }
  }
  if (allowExtra) {
    for (const [key, value] of Object.entries(raw)) {
      if (PREFERENCE_FIELD_KEYS.includes(key) || key.startsWith('_')) continue
      if (typeof value === 'string') {
        const cleaned = text(value, 2000)
        if (cleaned) out[key] = cleaned
      } else if (Array.isArray(value)) {
        const list = value.map(item => text(item, 200)).filter(Boolean).slice(0, 20)
        if (list.length) out[key] = list
      }
    }
  }
  return out
}

/** Stable shape for the persisted state. Old files simply have empty layers. */
export function normalizePreferences(raw) {
  const source = raw && typeof raw === 'object' ? raw : {}
  const platforms = {}
  for (const [key, value] of Object.entries(source.platforms || {})) {
    const id = text(key, 40)
    if (!id) continue
    const values = sanitizePreferenceValues(value)
    if (Object.keys(values).length) platforms[id] = values
  }
  const series = {}
  for (const [key, value] of Object.entries(source.series || {})) {
    const name = text(key, 80)
    if (!name) continue
    const values = sanitizePreferenceValues(value)
    if (Object.keys(values).length) series[name] = values
  }
  return {
    general: sanitizePreferenceValues(source.general),
    platforms,
    series,
    updatedAt: typeof source.updatedAt === 'string' ? source.updatedAt : '',
  }
}

/** The context of one planning call. All fields except the prompt are optional. */
export function normalizePreferenceContext(input) {
  const raw = input && typeof input === 'object' ? input : {}
  const draft = raw.confirmedDraft
  return {
    series: text(raw.series, 80),
    platform: text(raw.platform, 40),
    once: sanitizePreferenceValues(raw.once),
    confirmedDraft: draft && typeof draft === 'object' && !Array.isArray(draft)
      ? sanitizePreferenceValues(draft, { allowExtra: true })
      : {},
  }
}

/**
 * The general layer keeps the legacy profile fields authoritative: editing
 * 创作偏好 (profile) must still change the bottom layer, exactly as before.
 */
export function generalLayerValues(state) {
  const prefs = normalizePreferences(state?.preferences)
  const profile = state?.profile && typeof state.profile === 'object' ? state.profile : {}
  const values = { ...prefs.general }
  if (typeof profile.audience === 'string' && profile.audience.trim()) values.audience = profile.audience.trim().slice(0, 300)
  if (typeof profile.style === 'string' && profile.style.trim()) values.style = profile.style.trim().slice(0, 500)
  return values
}

function layerFor(state, context) {
  const prefs = normalizePreferences(state?.preferences)
  return [
    { id: 'instruction', label: '本次指令', values: context.once },
    { id: 'confirmedDraft', label: '已确认平台稿', values: context.confirmedDraft },
    { id: 'series', label: '系列设置', values: prefs.series[context.series] || {} },
    { id: 'platform', label: '平台设置', values: prefs.platforms[context.platform] || {} },
    { id: 'general', label: '通用偏好', values: generalLayerValues(state) },
  ]
}

/**
 * Merge the five layers, keeping the source of every effective field.
 *
 * `state.briefs`, `state.links` and source rows are intentionally never read
 * here: an observation from history is not a rule. A rule exists only because
 * the user saved it in a layer (or because an explicit one-off/draft was passed
 * for this call itself).
 */
export function resolveStudioPreferences(state, input = {}) {
  const context = normalizePreferenceContext(input)
  const layers = layerFor(state, context)
  const values = {}
  const sources = {}
  for (const layer of layers) {
    for (const [key, value] of Object.entries(layer.values)) {
      if (Object.hasOwn(values, key)) continue
      values[key] = value
      sources[key] = { layer: layer.id, label: layer.label }
    }
  }
  const used = layers
    .filter(layer => Object.keys(layer.values).length)
    .map(layer => ({ id: layer.id, label: layer.label, fields: Object.keys(layer.values) }))
  return {
    values,
    sources,
    used,
    context: { series: context.series, platform: context.platform },
    digest: digestOf({ values, sources }),
  }
}

/** What the preference panel renders. It shows saved layers, not a merge. */
export function preferenceOverview(state) {
  const prefs = normalizePreferences(state?.preferences)
  return {
    fields: PREFERENCE_FIELDS,
    layerOrder: PREFERENCE_LAYERS,
    platforms: PREFERENCE_PLATFORMS,
    general: generalLayerValues(state),
    platformLayers: Object.entries(prefs.platforms).map(([key, values]) => ({ key, label: platformLabel(key), values })),
    seriesLayers: Object.entries(prefs.series).map(([key, values]) => ({ key, label: key, values })),
    updatedAt: prefs.updatedAt,
    note: '优先级：本次指令 > 已确认平台稿 > 系列设置 > 平台设置 > 通用偏好。只有在这里明确保存的偏好会长期生效；历史观察和链接不会自动成为规则。',
  }
}

/** Limit a value map's field count for callers that build one by hand. */
export function boundedFields(values) {
  return Object.fromEntries(Object.entries(values).slice(0, MAX_LAYER_FIELDS))
}

/**
 * The text preference fields a publish handoff may carry. `platforms` is a
 * saved list, not text advice for one platform, so it stays out of the
 * snapshot. Anything a layer can hold beyond this list is deliberately absent.
 */
export const PREFERENCE_SNAPSHOT_FIELDS = Object.freeze(
  PREFERENCE_FIELDS.filter(field => field.kind !== 'platforms'),
)

const SNAPSHOT_PLATFORM_IDS = new Set(PREFERENCE_PLATFORMS.map(item => item.id))
const ACCOUNT_FIELDS = new Set(['audience', 'style'])

/**
 * Freeze the writing preferences that apply to one work, per platform, with
 * the source of every field.
 *
 * This is advice the publish page may show beside the platform draft. It is
 * deliberately not an authorization: the target pack never applies it to an
 * account, a schedule, visibility, media, a locked platform copy or a
 * confirmation, and the adapt model never reads it. Only bounded text from the
 * saved layers is copied; history observations are still not rules, and an
 * empty series stays empty instead of being guessed from a title.
 *
 * The account layer is the work's own creator (never the active account). Its
 * audience/style fill a field only when the more specific layers did not, which
 * is exactly how the studio's handoff profile treats the account.
 */
export function studioPreferenceSnapshot(state, input = {}) {
  const platforms = [...new Set((Array.isArray(input.platforms) ? input.platforms : [])
    .map(id => text(id, 40).toLowerCase()).filter(id => SNAPSHOT_PLATFORM_IDS.has(id)))]
    .slice(0, MAX_SNAPSHOT_PLATFORMS)
  const series = text(input.series, 80)
  const account = input.account && typeof input.account === 'object' ? input.account : null
  const snapshot = {}
  for (const platform of platforms) {
    const resolved = resolveStudioPreferences(state, { platform, series })
    const fields = []
    for (const field of PREFERENCE_SNAPSHOT_FIELDS) {
      let value = resolved.values[field.key]
      let source = resolved.sources[field.key]?.layer || ''
      if (ACCOUNT_FIELDS.has(field.key) && account && typeof account[field.key] === 'string' &&
        account[field.key].trim() && (!source || source === 'general')) {
        value = account[field.key]
        source = 'account'
      }
      if (typeof value !== 'string' || !value.trim()) continue
      fields.push({ key: field.key, value: text(value, field.max), source: source || 'general' })
      if (fields.length >= MAX_LAYER_FIELDS) break
    }
    if (fields.length) snapshot[platform] = fields
  }
  if (!Object.keys(snapshot).length) return null

  const workId = text(input.work?.id, 200)
  const workVersion = input.work?.version
  const versionValid = Number.isFinite(workVersion) ||
    (typeof workVersion === 'string' && workVersion.length > 0 && workVersion.length <= 200)
  return {
    schema: 1,
    capturedAt: text(input.capturedAt, 40),
    work: workId ? { from: 'studio', id: workId, ...(versionValid ? { version: workVersion } : {}) } : null,
    account: account && text(account.id, 60)
      ? { id: text(account.id, 60), name: text(account.name, 60) }
      : null,
    series,
    platforms: snapshot,
  }
}
