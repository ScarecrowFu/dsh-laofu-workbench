/**
 * Publish receipts: turn a driver's DONE payload into a sourced conclusion.
 *
 * Three rules decide everything here:
 *   - the local target time, a driver exit code and a `DONE` line are not
 *     platform evidence;
 *   - the main work and the optional additions (goods / course / collection /
 *     original) are reported separately — a missing extra never downgrades
 *     the main work;
 *   - evidence read by the driver and evidence confirmed by a person are kept
 *     apart (`source` / `sourceLabel`), and a higher receipt can never be
 *     overwritten by a lower one.
 *
 * No I/O, no external dependencies: the gateway, the run loop and the UI all
 * read this module.
 */
import { PLATFORMS, TZ_OFFSETS } from './auto-publish-constraints.mjs'

export const RECEIPT_STATUSES = Object.freeze(['rehearsed', 'unverified', 'submitted', 'reviewing', 'scheduled', 'succeeded', 'failed'])
export const RECEIPT_STATES = Object.freeze(['rehearsed', 'unverified', 'submitted', 'reviewing', 'scheduled', 'published', 'rejected', 'not_found'])
export const RECEIPT_TONES = Object.freeze(['ok', 'live', 'warm', 'bad', 'muted'])
export const MANUAL_RECEIPT_STATES = Object.freeze(['published', 'reviewing', 'scheduled', 'submitted', 'not_found'])

const STATE_STATUS = Object.freeze({
  rehearsed: 'rehearsed',
  unverified: 'unverified',
  submitted: 'submitted',
  reviewing: 'reviewing',
  scheduled: 'scheduled',
  published: 'succeeded',
  rejected: 'failed',
  not_found: 'failed',
})

const STATE_TONE = Object.freeze({
  rehearsed: 'muted',
  unverified: 'warm',
  submitted: 'live',
  reviewing: 'live',
  scheduled: 'ok',
  published: 'ok',
  rejected: 'bad',
  not_found: 'bad',
})

const MANUAL_SOURCE_LABEL = '人工核实'
const DRIVER_SOURCE_LABEL = '平台驱动回执'
const DEFAULT_OFFSET_MINUTES = 480 // Asia/Shanghai; the six consoles are CN platforms.

/* ------------------------------------------------------------------ basics */

function isObj(value) { return value !== null && typeof value === 'object' && !Array.isArray(value) }
function str(value) { return typeof value === 'string' && value.trim() ? value.trim() : null }
function bool(value) { return typeof value === 'boolean' ? value : null }
function norm(value) { return String(value ?? '').replace(/\s+/gu, ' ').trim() }
function clip(value, max = 300) {
  const text = norm(value)
  return text.length > max ? text.slice(0, max) + '…' : text
}
function firstBool(...values) {
  for (const value of values) { const found = bool(value); if (found !== null) return found }
  return null
}
function firstText(...values) {
  for (const value of values) { const found = str(value); if (found) return found }
  return null
}
function toMs(now) {
  if (now instanceof Date) { const ms = now.getTime(); if (Number.isFinite(ms)) return ms }
  if (typeof now === 'number' && Number.isFinite(now)) return now
  if (typeof now === 'string') { const ms = Date.parse(now); if (Number.isFinite(ms)) return ms }
  return Date.now()
}
function iso(ms) { return new Date(ms).toISOString() }
function isKnownPlatform(platform) { return typeof platform === 'string' && Object.hasOwn(PLATFORMS, platform) }
function platformLabel(platform) { return isKnownPlatform(platform) ? PLATFORMS[platform].name : '平台' }

/** `{name}` / `{title}` / string → a usable name for an addition. */
function nameOf(value) {
  if (typeof value === 'string') return value.trim() || null
  if (isObj(value)) return firstText(value.name, value.title, value.course, value.label, value.value)
  return null
}
function namesMatch(a, b) {
  const left = norm(a).replace(/\s+/gu, '')
  const right = norm(b).replace(/\s+/gu, '')
  if (!left || !right) return false
  return left.includes(right) || right.includes(left)
}

/* ------------------------------------------------------------------- time */

function signedOffset(value) {
  const text = str(value)
  if (!text) return null
  const m = text.match(/^([+-])(\d{2}):?(\d{2})$/u)
  if (!m) return null
  return (m[1] === '-' ? -1 : 1) * (Number(m[2]) * 60 + Number(m[3]))
}

/** Accepts 'Asia/Shanghai', 'UTC', '(UTC+08:00) Beijing, …' and '+08:00'. */
function zoneOffset(value) {
  const text = str(value)
  if (!text) return null
  if (Object.hasOwn(TZ_OFFSETS, text)) return TZ_OFFSETS[text]
  const utc = text.match(/UTC\s*([+-])\s*(\d{1,2})(?::?(\d{2}))?/iu)
  if (utc) return (utc[1] === '-' ? -1 : 1) * (Number(utc[2]) * 60 + Number(utc[3] || 0))
  if (/^(?:Asia\/(?:Shanghai|Chongqing|Harbin|Hong_Kong|Taipei|Macau|Singapore))$/u.test(text)) return 480
  return null
}

function resolveOffset(...bags) {
  for (const bag of bags) {
    if (!isObj(bag)) continue
    const schedule = isObj(bag.schedule) ? bag.schedule : null
    for (const value of [schedule?.utcOffset, schedule?.timezone, bag.utcOffset, bag.timezone]) {
      const offset = signedOffset(value) ?? zoneOffset(value)
      if (offset !== null) return offset
    }
  }
  return DEFAULT_OFFSET_MINUTES
}

const DATE_TIME_RE = /(\d{4})\s*[-/年]\s*(\d{1,2})\s*[-/月]\s*(\d{1,2})\s*日?[T\s]*(\d{1,2})\s*[:：]\s*(\d{2})(?:\s*[:：]\s*(\d{2}))?(?:\.\d{1,3})?(?:\s*(Z|[+-]\d{2}:?\d{2}))?/u
const YEARLESS_TIME_RE = /(\d{1,2})\s*月\s*(\d{1,2})\s*日\s*(\d{1,2})\s*[:：]\s*(\d{2})/u
const HYPHEN_TIME_RE = /(?<!\d)(\d{1,2})\s*[-/]\s*(\d{1,2})\s+(\d{1,2})\s*[:：]\s*(\d{2})/u
const DATE_ONLY_RE = /(\d{4})\s*[-/年]\s*(\d{1,2})\s*[-/月]\s*(\d{1,2})\s*日?/u

function zoneMinutes(zone) {
  const text = str(zone)
  if (!text) return null
  if (/^z$/iu.test(text)) return 0
  return signedOffset(text) ?? zoneOffset(text)
}

function buildEpoch(year, month, day, hour, minute, second, zone, fallbackOffset) {
  const y = Number(year); const mo = Number(month); const d = Number(day)
  const h = Number(hour); const mi = Number(minute); const s = Number(second)
  if (![y, mo, d, h, mi, s].every(Number.isFinite)) return null
  if (mo < 1 || mo > 12 || d < 1 || d > 31 || h < 0 || h > 23 || mi < 0 || mi > 59 || s < 0 || s > 59) return null
  const check = new Date(Date.UTC(y, mo - 1, d))
  if (check.getUTCFullYear() !== y || check.getUTCMonth() !== mo - 1 || check.getUTCDate() !== d) return null
  const offset = zone ? zoneMinutes(zone) : fallbackOffset
  if (offset === null || offset === undefined) return null
  return Date.UTC(y, mo - 1, d, h, mi, s) - offset * 60000
}

/** Parse a local/absolute time into an epoch. Date-only values end at 23:59:59. */
function parseWhen(value, offsetMinutes = DEFAULT_OFFSET_MINUTES) {
  if (value == null) return null
  if (value instanceof Date) { const ms = value.getTime(); return Number.isFinite(ms) ? { epoch: ms, hasTime: true } : null }
  if (typeof value === 'number') return Number.isFinite(value) ? { epoch: value, hasTime: true } : null
  const text = typeof value === 'string' ? value.trim() : ''
  if (!text) return null
  let m = text.match(DATE_TIME_RE)
  if (m) {
    const epoch = buildEpoch(m[1], m[2], m[3], m[4], m[5], m[6] || 0, m[7], offsetMinutes)
    if (epoch !== null) return { epoch, hasTime: true }
  }
  m = text.match(DATE_ONLY_RE)
  if (m) {
    const epoch = buildEpoch(m[1], m[2], m[3], 23, 59, 59, null, offsetMinutes)
    if (epoch !== null) return { epoch, hasTime: false }
  }
  const parsed = Date.parse(text)
  if (Number.isFinite(parsed)) return { epoch: parsed, hasTime: /\d{1,2}:\d{2}/u.test(text) }
  return null
}

/**
 * A concrete schedule read from the platform. Year-less "M月D日 HH:MM" labels
 * are accepted for display (epoch stays null); date-only readings count too.
 */
function specificSchedule(value, offsetMinutes = DEFAULT_OFFSET_MINUTES) {
  if (value == null) return null
  if (value instanceof Date || typeof value === 'number') {
    const parsed = parseWhen(value, offsetMinutes)
    return parsed ? { text: String(value), epoch: parsed.epoch, hasTime: true } : null
  }
  const text = typeof value === 'string' ? value.trim() : ''
  if (!text) return null
  let m = text.match(DATE_TIME_RE)
  if (m) {
    const epoch = buildEpoch(m[1], m[2], m[3], m[4], m[5], m[6] || 0, m[7], offsetMinutes)
    if (epoch !== null) return { text: m[0].trim(), epoch, hasTime: true }
  }
  m = text.match(YEARLESS_TIME_RE)
  if (m) return { text: m[0].trim(), epoch: null, hasTime: true }
  m = text.match(HYPHEN_TIME_RE)
  if (m) return { text: m[0].trim(), epoch: null, hasTime: true }
  m = text.match(DATE_ONLY_RE)
  if (m) {
    const epoch = buildEpoch(m[1], m[2], m[3], 23, 59, 59, null, offsetMinutes)
    if (epoch !== null) return { text: m[0].trim(), epoch, hasTime: false }
  }
  return null
}

function scheduleText(value) {
  const direct = str(value)
  if (direct) return direct
  if (!isObj(value)) return null
  const at = str(value.at)
  if (at) return at
  const scheduledFor = str(value.scheduledFor)
  if (scheduledFor) return scheduledFor
  const date = str(value.date)
  const time = str(value.time)
  if (date && time) return `${date} ${time}`
  if (date) return date
  return null
}

function displayTime(value) { return String(value).replace('T', ' ').replace(/([+-]\d{2}:?\d{2}|Z)$/u, '') }

/* ------------------------------------------------------- schedule evidence */

/**
 * New driver fields that say, on the platform's authority, when it will
 * publish. The plain `scheduled` flag / `scheduledFor` from the plan are NOT
 * accepted here — the run loop copies the local target into them.
 */
function platformScheduleEvidence(result) {
  if (!isObj(result)) return null
  const candidates = []
  const push = (value, field) => { const text = str(value); if (text) candidates.push({ text, field }) }
  push(result.platformScheduledFor, 'platformScheduledFor')
  push(result.scheduledLabel, 'scheduledLabel')
  if (result.scheduleSource === 'platform') push(result.scheduledFor, 'scheduleSource.scheduledFor')
  if (result.scheduleVerified === true) {
    push(result.scheduledFor, 'scheduleVerified.scheduledFor')
    push(result.scheduledLabel, 'scheduleVerified.scheduledLabel')
  }
  const platformSchedule = result.platformSchedule
  if (typeof platformSchedule === 'string') push(platformSchedule, 'platformSchedule')
  else if (isObj(platformSchedule)) {
    push(platformSchedule.scheduledFor ?? platformSchedule.at ?? platformSchedule.time ?? platformSchedule.label ?? platformSchedule.text, 'platformSchedule')
    if (str(platformSchedule.date) && str(platformSchedule.time)) push(`${platformSchedule.date} ${platformSchedule.time}`, 'platformSchedule')
  }
  if (!candidates.length) return null
  let fallback = null
  for (const item of candidates) {
    const specific = specificSchedule(item.text)
    if (specific) return { label: item.text, field: item.field, time: specific.text, hasTime: specific.hasTime }
    if (!fallback) fallback = { label: item.text, field: item.field, time: null, hasTime: false }
  }
  return fallback
}

/* --------------------------------------------------------------- receipt */

function labelsAndTone({ state, source = 'driver', targetPassed = false, scheduleDue = false, visibility = null }) {
  const manual = source === 'manual'
  let label = '结果待核实'
  let tone = STATE_TONE[state] || 'muted'
  switch (state) {
    case 'rehearsed':
      label = '预演完成，未提交'; tone = 'muted'; break
    case 'unverified':
      label = targetPassed ? '已过目标时间，仍待核实（请勿重发）' : '结果待核实（请勿重发）'; tone = 'warm'; break
    case 'submitted':
      label = targetPassed ? '已过目标时间，作品仍未公开'
        : visibility === 'private' ? '已提交（私享），未公开'
          : visibility === 'unlisted' ? '已提交（不公开列出），未公开'
            : '已提交，未公开'
      tone = targetPassed ? 'warm' : 'live'
      break
    case 'reviewing':
      label = targetPassed ? '目标时间已到，平台仍在审核' : '平台审核中'; tone = 'live'; break
    case 'scheduled':
      label = scheduleDue ? '已到平台排期时间，请复查是否已公开' : '平台已确认排期'
      tone = scheduleDue ? 'warm' : 'ok'
      break
    case 'published':
      label = manual ? '人工核实：已公开' : '已发布'; tone = 'ok'; break
    case 'rejected':
      label = '平台未通过审核'; tone = 'bad'; break
    case 'not_found':
      label = manual ? '人工已确认：平台未找到该作品' : '平台未找到该作品'; tone = 'bad'; break
    default: break
  }
  return { label, tone }
}

function needsVerificationOf(state, receipt) {
  if (state === 'unverified' || state === 'submitted') return true
  if (state === 'scheduled') return !str(receipt?.scheduledFor)
  return false
}

function targetPassedUnverifiedOf(state, targetPassed) {
  return Boolean(targetPassed && (state === 'unverified' || state === 'submitted'))
}

function makeReceipt({
  state, label, evidence, source = 'driver', observedAt, workId = null, url = null, visibility = null,
  scheduledFor = null, targetScheduledFor = null, statusText = null, note = null, extras = [], manageUrl = null,
  sourceLabel = null,
}) {
  return {
    state,
    label,
    evidence,
    source,
    sourceLabel: sourceLabel || (source === 'manual' ? MANUAL_SOURCE_LABEL : DRIVER_SOURCE_LABEL),
    observedAt,
    workId: workId ?? null,
    url: url ?? null,
    visibility: visibility ?? null,
    scheduledFor: scheduledFor ?? null,
    targetScheduledFor: targetScheduledFor ?? null,
    statusText: statusText ?? null,
    note: note ?? null,
    manageUrl: manageUrl ?? null,
    extras,
  }
}

function candidate(state, patch = {}) {
  return {
    state,
    evidence: patch.evidence || (state === 'unverified' ? 'none' : 'platform'),
    workId: patch.workId ?? null,
    url: patch.url ?? null,
    visibility: patch.visibility ?? null,
    scheduledFor: patch.scheduledFor ?? null,
    statusText: patch.statusText ?? null,
    note: patch.note ?? null,
    manageUrl: patch.manageUrl ?? null,
  }
}

/* ------------------------------------------------------- status text rules */

const REJECTED_RE = /未通过|不通过|审核失败|违规|已驳回|已拒绝|被驳回|已下架|封禁/u
const REVIEWING_RE = /审核中|待审核|正在审核|复核中/u
const SCHEDULED_RE = /定时|已排期|已安排|待发布|预约发布|排期中|已排定/u
const PRIVATE_RE = /仅自己可见|仅自己|私密|好友可见|不公开|私享|未公开/u
const PUBLISHED_RE = /已发布|已公开|已发表|发布成功|审核通过|已通过|(?<![不未])公开/u

function isRejectedText(text) { return REJECTED_RE.test(norm(text)) }
function isReviewingText(text) { return REVIEWING_RE.test(norm(text)) }
function isScheduledText(text) { return SCHEDULED_RE.test(norm(text)) }
function isPrivateText(text) { return PRIVATE_RE.test(norm(text)) }
function isPublishedText(text) { return PUBLISHED_RE.test(norm(text)) }

/**
 * One card/status text → one outcome. A bare "定时" status maps through
 * `bareScheduled` (platforms differ: B站/快手/抖音 show a scheduled state;
 * 小红书/视频号 without a concrete time stay "submitted").
 */
function outcomeFromText(text, { offset, bareScheduled = 'submitted', textSchedule = true } = {}) {
  const value = norm(text)
  if (!value) return null
  if (isRejectedText(value)) return { state: 'rejected' }
  if (textSchedule && isScheduledText(value)) {
    const specific = specificSchedule(value, offset)
    if (specific && specific.hasTime) return { state: 'scheduled', scheduledFor: specific.text }
  }
  if (isReviewingText(value)) return { state: 'reviewing' }
  if (isPrivateText(value)) return { state: 'submitted', visibility: 'private' }
  if (isPublishedText(value)) return { state: 'published', visibility: 'public' }
  if (isScheduledText(value)) return { state: bareScheduled === 'scheduled' ? 'scheduled' : 'submitted', pending: true }
  return null
}

/* ---------------------------------------------------------------- extras */

function extraEntry(key, label, requested, state, detail, canSupplement) {
  return { key, label, requested: Boolean(requested), state: state || 'not_requested', detail, canSupplement: Boolean(canSupplement) }
}

function planHas(plan, ...keys) { return isObj(plan) && keys.some((key) => Object.hasOwn(plan, key)) }

/**
 * Main work and additions never share a verdict. `planned` is the approved
 * platform config (goods / season / collection / album / linkCourse /
 * declareOriginal). When a requested addition has no verification field we
 * say unknown — never ok.
 */
function buildExtras({ platform, plan = null, result = {}, rehearsing = false, pending = false }) {
  if (!isKnownPlatform(platform)) return []
  const res = isObj(result) ? result : {}
  const p = isObj(plan) ? plan : null
  const out = []

  const add = (key, label, requested, state, detail) => {
    if (!requested) { out.push(extraEntry(key, label, false, 'not_requested', `本次未要求${label}。`, false)); return }
    if (rehearsing) { out.push(extraEntry(key, label, true, 'unknown', `预演没有提交，未核实${label}。`, false)); return }
    if (pending) { out.push(extraEntry(key, label, true, 'unknown', `还没有提交，未核实${label}。`, false)); return }
    out.push(extraEntry(key, label, true, state, detail, state !== 'ok'))
  }

  if (platform === 'bilibili') {
    /* ---- goods ---- */
    const plannedGoods = nameOf(p?.goods)
    const goodsName = nameOf(res.goods) || nameOf(res.goods?.requested)
    const goodsRequested = planHas(p, 'goods')
      ? Boolean(plannedGoods)
      : Boolean(goodsName || isObj(res.goods) || bool(res.goodsAttached) !== null || bool(res.goodsApplied) !== null)
    let goodsState = 'unknown'
    let goodsDetail = ''
    if (goodsRequested) {
      const applied = firstBool(res.goodsApplied, res.goodsAttached)
      const failedDetail = str(res.goodsVerifyCard) || str(res.goods?.error)
      if (applied === true) {
        goodsState = 'ok'
        goodsDetail = `平台回读：商品「${goodsName || plannedGoods || '已挂载'}」已挂载。`
      } else if (applied === false) {
        goodsState = 'missing'
        goodsDetail = `平台回读显示商品没有挂上${failedDetail ? `（${clip(failedDetail, 120)}）` : ''}。请到 B 站稿件页补挂商品，不要重投整条作品。`
      } else if (str(res.goods?.error)) {
        goodsState = 'missing'
        goodsDetail = `商品挂载失败：${clip(res.goods.error, 120)}。请到 B 站稿件页补挂商品，不要重投整条作品。`
      } else {
        goodsDetail = `结果里没有商品落库核验字段；请到 B 站稿件页确认${goodsName || plannedGoods ? `商品「${goodsName || plannedGoods}」` : '商品'}是否挂上，如缺失请补挂，不要重投整条作品。`
      }
    }
    add('goods', 'B站商品', goodsRequested, goodsState, goodsDetail)

    /* ---- season (B站合集) ---- */
    const plannedSeason = nameOf(p?.season)
    const seasonName = nameOf(res.season)
    const seasonRequested = planHas(p, 'season')
      ? Boolean(plannedSeason)
      : Boolean(seasonName || firstBool(res.collectionApplied, res.seasonApplied, res.seasonAttached) !== null)
    let seasonState = 'unknown'
    let seasonDetail = ''
    if (seasonRequested) {
      const applied = firstBool(res.collectionApplied, res.seasonApplied, res.seasonAttached, res.seasonVerified)
      const label = seasonName || plannedSeason
      if (applied === true) {
        seasonState = 'ok'
        seasonDetail = `平台回读显示已加入合集${label ? `「${label}」` : ''}。`
      } else if (applied === false) {
        seasonState = 'missing'
        seasonDetail = `平台回读显示合集${label ? `「${label}」` : ''}没有加上。请到 B 站稿件页补加合集，不要重投整条作品。`
      } else {
        seasonDetail = `结果里没有合集落库核验字段${seasonName ? `（只回显了请求的合集「${seasonName}」）` : ''}；请到 B 站稿件页确认是否已加入合集，如缺失请补挂，不要重投整条作品。`
      }
    }
    add('collection', 'B站合集', seasonRequested, seasonState, seasonDetail)
    return out
  }

  if (platform === 'wechat') {
    /* ---- course ---- */
    const plannedCourse = firstText(nameOf(p?.linkCourse), nameOf(p?.link), nameOf(p?.course))
    const payloadCourse = nameOf(res.linkInPayload)
    const linkEcho = nameOf(res.link)
    const courseRequested = planHas(p, 'linkCourse', 'link', 'course')
      ? Boolean(plannedCourse)
      : Boolean(payloadCourse || linkEcho || bool(res.linkInPayloadOk) !== null)
    let courseState = 'unknown'
    let courseDetail = ''
    if (courseRequested) {
      const applied = firstBool(res.linkInPayloadOk, res.courseApplied, res.linkApplied)
      if (applied === true) {
        courseState = 'ok'
        courseDetail = `提交请求体已核对：课程「${payloadCourse || linkEcho || plannedCourse || '已选课程'}」已随请求发出。`
      } else if (applied === false) {
        courseState = 'missing'
        courseDetail = `提交请求体里没有挂上课程「${plannedCourse || payloadCourse || linkEcho || '已选课程'}」${payloadCourse || linkEcho ? `（提交体里是「${payloadCourse || linkEcho}」）` : ''}。请到视频号后台补挂课程，不要重投整条作品。`
      } else {
        courseDetail = `没有读到提交请求体（linkInPayloadOk 未定义），无法确认课程是否生效${linkEcho ? `；页面曾回读到链接「${linkEcho}」` : ''}。请到视频号后台核对，如缺失请补挂课程，不要重投整条作品。`
      }
    }
    add('course', '视频号课程', courseRequested, courseState, courseDetail)

    /* ---- album (视频号合集) ---- */
    const plannedAlbum = nameOf(p?.album)
    const albumEcho = nameOf(res.album)
    const albumRequested = planHas(p, 'album')
      ? Boolean(plannedAlbum)
      : Boolean(albumEcho || bool(res.albumApplied) !== null)
    let albumState = 'unknown'
    let albumDetail = ''
    if (albumRequested) {
      const applied = firstBool(res.albumApplied, res.albumAttached)
      if (applied === true) {
        albumState = 'ok'
        albumDetail = `平台回读显示已加入合集「${albumEcho || plannedAlbum || '已选合集'}」。`
      } else if (applied === false) {
        albumState = 'missing'
        albumDetail = `平台回读显示合集没有加上${plannedAlbum ? `（期望「${plannedAlbum}」）` : ''}。请到视频号后台补加合集，不要重投整条作品。`
      } else if (res.album === null || res.album === false || (typeof res.album === 'string' && !res.album.trim())) {
        albumState = 'missing'
        albumDetail = `结果里没有合集回读${plannedAlbum ? `（期望「${plannedAlbum}」）` : ''}。请到视频号后台补加合集，不要重投整条作品。`
      } else if (albumEcho) {
        if (plannedAlbum && !namesMatch(albumEcho, plannedAlbum)) {
          albumState = 'missing'
          albumDetail = `平台回读的合集是「${albumEcho}」，与要求的「${plannedAlbum}」不一致。请到视频号后台核对并补挂，不要重投整条作品。`
        } else {
          albumState = 'ok'
          albumDetail = `提交前页面回读：合集「${albumEcho}」已选。`
        }
      } else {
        albumDetail = '结果里没有合集回读字段；请到视频号后台确认是否已加入合集，如缺失请补挂，不要重投整条作品。'
      }
    }
    add('collection', '视频号合集', albumRequested, albumState, albumDetail)

    /* ---- original ---- */
    const originalRequested = planHas(p, 'declareOriginal', 'original')
      ? Boolean(p?.declareOriginal === true || p?.original === true)
      : Boolean(res.declaredOriginal === true || res.original === true)
    let originalState = 'unknown'
    let originalDetail = ''
    if (originalRequested) {
      const declared = bool(res.declaredOriginal)
      if (declared === true) {
        originalState = 'ok'
        originalDetail = '提交结果确认已按要求声明原创。'
      } else if (declared === false) {
        originalState = 'missing'
        originalDetail = '提交结果没有声明原创。请到视频号后台核实并补充声明，不要重投整条作品。'
      } else {
        originalDetail = '结果里没有原创声明的核验字段；请到视频号后台确认，如缺失请补充声明，不要重投整条作品。'
      }
    }
    add('original', '视频号原创声明', originalRequested, originalState, originalDetail)
    return out
  }

  if (platform === 'xiaohongshu' || platform === 'douyin' || platform === 'kuaishou') {
    const name = platformLabel(platform)
    const plannedCollection = nameOf(p?.collection)
    const collectionEcho = nameOf(res.collection)
    const collectionRequested = planHas(p, 'collection')
      ? Boolean(plannedCollection)
      : Boolean(collectionEcho || firstBool(res.collectionApplied, res.collectionAttached, res.collectionOk) !== null)
    let collectionState = 'unknown'
    let collectionDetail = ''
    if (collectionRequested) {
      const applied = firstBool(res.collectionApplied, res.collectionAttached, res.collectionOk)
      const label = collectionEcho || plannedCollection
      if (applied === true) {
        collectionState = 'ok'
        collectionDetail = `平台回读显示已加入合集${label ? `「${label}」` : ''}。`
      } else if (applied === false || res.collection === null || res.collection === false || (typeof res.collection === 'string' && !res.collection.trim())) {
        collectionState = 'missing'
        collectionDetail = `平台回读显示合集${label ? `「${label}」` : ''}没有加上。请到${name}后台补加合集，不要重投整条作品。`
      } else if (platform === 'kuaishou' && collectionEcho) {
        // 快手 DONE 的 collection 是选完之后的页面回读值；抖音/小红书只是请求回显。
        collectionState = 'ok'
        collectionDetail = `提交前页面回读：合集「${collectionEcho}」已选。`
      } else {
        collectionDetail = `结果只回显了合集${collectionEcho ? `「${collectionEcho}」` : ''}，没有落库核验字段；请到${name}后台确认合集是否已加入，如缺失请补挂，不要重投整条作品。`
      }
    }
    add('collection', `${name}合集`, collectionRequested, collectionState, collectionDetail)

    if (platform === 'xiaohongshu') {
      const originalRequested = planHas(p, 'declareOriginal', 'original')
        ? Boolean(p?.declareOriginal === true || p?.original === true)
        : Boolean(res.original === true)
      let originalState = 'unknown'
      let originalDetail = ''
      if (originalRequested) {
        const original = bool(res.original)
        if (original === true) {
          originalState = 'ok'
          originalDetail = '平台回读显示原创声明已开启。'
        } else if (original === false) {
          originalState = 'missing'
          const why = str(res.originalReason)
          originalDetail = `平台回读显示原创声明没有生效${why ? `（${clip(why, 80)}）` : ''}。请到小红书后台核实并补充声明，不要重投整条作品。`
        } else {
          originalDetail = '结果里没有原创声明的核验字段；请到小红书后台确认，如缺失请补充声明，不要重投整条作品。'
        }
      }
      add('original', '小红书原创声明', originalRequested, originalState, originalDetail)
    }
    return out
  }

  return out
}

function carryExtras(computed, previousExtras) {
  if (!Array.isArray(previousExtras) || !previousExtras.length) return computed
  return computed.map((extra) => {
    if (extra.requested) return extra
    const old = previousExtras.find((entry) => entry && entry.key === extra.key && entry.label === extra.label)
      || previousExtras.find((entry) => entry && entry.key === extra.key)
    return old && old.requested ? { ...old } : extra
  })
}

/* ---------------------------------------------------------- plan / target */

function plannedOf(value) {
  if (!isObj(value)) return null
  if (isObj(value.config)) return { ...value, ...value.config }
  if (isObj(value.plan?.config)) return { ...value, ...value.plan.config }
  return value
}

function runPlannedOf(run) {
  if (!isObj(run)) return null
  return plannedOf(run.planned ?? run.plannedConfig ?? run.config ?? run.plan ?? run.planItem ?? null)
}

/** The local, approved target time. Never confused with a platform schedule. */
function resolveTarget({ platform = null, planned = null, run = null, result = null, receipt = null } = {}) {
  const plan = plannedOf(planned)
  const candidates = []
  const add = (value) => {
    const text = scheduleText(value)
    if (text && !candidates.includes(text)) candidates.push(text)
  }
  if (isObj(receipt)) add(receipt.targetScheduledFor)
  if (isObj(planned)) { add(planned.targetScheduledFor); add(planned.scheduledFor); add(planned.plannedFor); add(planned.schedule) }
  if (plan) { add(plan.targetScheduledFor); add(plan.scheduledFor); add(plan.plannedFor); add(plan.schedule) }
  if (isObj(run)) {
    add(run.targetScheduledFor)
    add(run.plannedFor)
    const runPlan = runPlannedOf(run)
    if (runPlan) { add(runPlan.targetScheduledFor); add(runPlan.scheduledFor); add(runPlan.schedule) }
    add(run.scheduledFor)
    add(run.schedule)
    add(run.task?.platforms?.[platform]?.schedule)
  }
  if (isObj(result)) {
    add(result.targetScheduledFor)
    add(result.plannedFor)
    if (!platformScheduleEvidence(result)) { add(result.scheduledFor); add(result.schedule) }
  }
  return candidates[0] || null
}

/* ------------------------------------------------------ platform classify */

function workIdOf(raw) {
  return firstText(raw.workId, raw.videoId, raw.bvid, raw.noteId, raw.awemeId, raw.photoId, raw.itemId)
}

function workUrlOf(platform, raw) {
  const direct = firstText(raw.url, raw.workUrl, raw.videoUrl, raw.shareUrl)
  if (direct) return direct
  const id = workIdOf(raw)
  if (!id) return null
  if (platform === 'youtube') return `https://youtu.be/${id}`
  if (platform === 'bilibili' && /^BV[0-9A-Za-z]+$/u.test(id)) return `https://www.bilibili.com/video/${id}`
  return null
}

function baseOf(platform, raw) {
  return { workId: workIdOf(raw), url: workUrlOf(platform, raw), manageUrl: str(raw.manageUrl) }
}

function cardTextOf(card) {
  if (typeof card === 'string') return card.trim()
  if (isObj(card)) {
    const parts = []
    for (const value of Object.values(card)) if (typeof value === 'string' && value.trim()) parts.push(value.trim())
    return parts.join(' · ')
  }
  return ''
}

function cardPresent(card) {
  if (card == null || card === false) return false
  if (typeof card === 'string') return Boolean(card.trim())
  if (isObj(card)) return Object.keys(card).length > 0
  return false
}

// B站/小红书的卡片必须以结构化 cardInfo 为准；单独的 card 文本（JSON 或纯文本）
// 不能绕过“cardInfo 缺失 → 待核实”的规则。
function cardInfoOf(raw) {
  return isObj(raw.cardInfo) && Object.keys(raw.cardInfo).length ? raw.cardInfo : null
}

function unverifiedFrom(raw, ctx, note) {
  return candidate('unverified', {
    ...baseOf(ctx.platform, raw), evidence: 'none', note,
    statusText: firstText(raw.statusText, raw.card ? clip(cardTextOf(raw.card), 200) : null),
  })
}

function scheduledFrom(raw, ctx, { evidence, workId, url, scheduledFor, label, note }) {
  return candidate('scheduled', {
    evidence: 'platform', workId, url,
    visibility: 'scheduled',
    scheduledFor: scheduledFor ?? null,
    statusText: label || firstText(raw.statusText, raw.scheduledLabel) || null,
    note: note ?? (scheduledFor ? null : '平台已确认排期，但没有读到可解析的具体排期时间；本地目标时间不是平台排期。'),
  })
}

/** YouTube: videoId + visibility is the platform readback. */
function classifyYoutube(raw, ctx) {
  const { offset } = ctx
  const { workId, url, manageUrl } = baseOf('youtube', raw)
  const visibility = str(raw.visibility)?.toLowerCase() || null
  const ev = platformScheduleEvidence(raw)
  const hasWork = Boolean(workId || url)

  if (visibility === 'public') {
    if (hasWork) return candidate('published', { evidence: 'platform', workId, url, visibility: 'public', statusText: firstText(raw.statusText, 'public') })
    return candidate('unverified', { evidence: 'none', workId, url, note: '平台回执说 public，但没有 videoId / 作品地址，不能确认已公开。' })
  }
  if (ev) {
    const note = visibility === 'private' || visibility === 'unlisted'
      ? '平台读到排期，但同一回执的可见性不是 scheduled，请到 Studio 内容页复查。'
      : undefined
    return scheduledFrom(raw, ctx, { evidence: 'platform', workId, url: hasWork ? url : null, scheduledFor: ev.time, label: visibility === 'public' ? ev.label : ev.label, note })
  }
  if (visibility === 'private' || visibility === 'unlisted') {
    return candidate('submitted', { evidence: 'platform', workId, url, visibility, statusText: visibility, note: visibility === 'private' ? '平台回执：作品为私享，尚未公开。' : '平台回执：作品为不公开列出，尚未公开。' })
  }
  if (visibility === 'scheduled') {
    return candidate('submitted', {
      evidence: hasWork ? 'platform' : 'target', workId, url, visibility: null, statusText: 'scheduled',
      note: '驱动报告已设置排期，但没有平台回读的具体排期（scheduledFor 可能只是本地目标），不能确认已排定；请到 Studio 内容页复查。',
    })
  }
  const pending = raw.scheduled === true || raw.scheduleApplied === true || raw.scheduledFor != null || raw.platformScheduledFor != null
  if (pending) {
    return candidate('submitted', {
      evidence: hasWork ? 'platform' : 'target', workId, url, visibility: null,
      statusText: firstText(raw.statusText, 'scheduled'),
      note: '只有本地排期信号，没有平台读回的排期标签；不能确认已排定。',
    })
  }
  if (hasWork) {
    return candidate('submitted', {
      evidence: 'platform', workId, url, visibility: null, statusText: str(raw.statusText),
      note: '平台回执有作品标识，但没有可确认公开范围的字段，不能确认已公开。',
    })
  }
  return candidate('unverified', { evidence: 'none', workId, url, manageUrl, note: 'YouTube 回执缺少 videoId 和公开范围，无法确认发布结果。' })
}

/** Douyin: `card` is the list-card text; scheduledFor alone is only the target. */
function classifyDouyin(raw, ctx) {
  const { offset } = ctx
  const { workId, url, manageUrl } = baseOf('douyin', raw)
  const text = cardTextOf(raw.card)
  if (!cardPresent(raw.card) || !text) {
    return candidate('unverified', { evidence: 'none', workId, url, manageUrl, note: '列表里没有读到这条作品的卡片（card 为空），不能确认已提交；请到抖音创作者中心核实，勿重发。' })
  }
  const ev = platformScheduleEvidence(raw)
  if (ev && !isRejectedText(text)) {
    return scheduledFrom(raw, ctx, { evidence: 'platform', workId, url, scheduledFor: ev.time, label: ev.label })
  }
  const outcome = outcomeFromText(text, { offset, bareScheduled: 'scheduled' })
  const base = { workId, url, manageUrl, statusText: clip(text, 240) }
  if (!outcome) {
    return candidate('submitted', { ...base, evidence: 'platform', note: '列表卡片已出现，但状态文本不可识别；请到抖音创作者中心确认是否已公开。' })
  }
  if (outcome.state === 'scheduled') {
    return candidate('scheduled', { ...base, evidence: 'platform', visibility: 'scheduled', scheduledFor: outcome.scheduledFor ?? null, note: outcome.scheduledFor ? null : '列表卡片显示定时发布，但没有读到具体排期时间；本地目标时间不是平台排期。' })
  }
  return candidate(outcome.state, { ...base, evidence: 'platform', visibility: outcome.visibility ?? null, note: outcome.pending ? '列表卡片显示等待排期，但没有读到具体排期时间。' : null })
}

/** Bilibili: cardInfo is required, and a stale same-title card is never a receipt. */
function classifyBilibili(raw, ctx) {
  const { offset } = ctx
  const { workId, url, manageUrl } = baseOf('bilibili', raw)
  const info = cardInfoOf(raw)
  if (!info) {
    return candidate('unverified', { evidence: 'none', workId, url, manageUrl, note: '没有读到 B 站稿件卡片（cardInfo 缺失），不能确认投稿结果；请到 B 站内容管理核实。' })
  }
  if (raw.cardFresh === false) {
    return candidate('unverified', { evidence: 'none', workId, url, manageUrl, note: '内容管理命中的是同名旧稿（cardFresh=false），不能当成本次投稿回执；请到 B 站内容管理核实。' })
  }
  const tag = str(info.statusTag) || ''
  const statusLine = str(info.statusText) || ''
  const text = norm([tag, statusLine].filter(Boolean).join(' '))
  const base = { workId, url, manageUrl, statusText: clip(text, 240) }
  if (isRejectedText(tag) || isRejectedText(statusLine)) return candidate('rejected', { ...base, evidence: 'platform' })

  if (isPublishedText(tag)) return candidate('published', { ...base, evidence: 'platform', visibility: 'public' })

  const ev = platformScheduleEvidence(raw)
  if (ev) return scheduledFrom(raw, ctx, { evidence: 'platform', workId, url, scheduledFor: ev.time, label: ev.label })

  const specific = specificSchedule(statusLine, offset) || specificSchedule(tag, offset)
  if (isScheduledText(text)) {
    if (specific) {
      return candidate('scheduled', { ...base, evidence: 'platform', visibility: 'scheduled', scheduledFor: specific.text })
    }
    if (isReviewingText(text)) return candidate('reviewing', { ...base, evidence: 'platform' })
    return candidate('scheduled', { ...base, evidence: 'platform', visibility: 'scheduled', scheduledFor: null, note: '平台状态显示定时发布，但没有读到具体排期时间；本地目标时间不是平台排期。' })
  }
  if (isReviewingText(tag) || isReviewingText(statusLine)) return candidate('reviewing', { ...base, evidence: 'platform' })
  if (isPrivateText(text)) return candidate('submitted', { ...base, evidence: 'platform', visibility: 'private' })
  if (isPublishedText(statusLine) || isPublishedText(text)) return candidate('published', { ...base, evidence: 'platform', visibility: 'public' })
  return candidate('submitted', { ...base, evidence: 'platform', note: '平台列表已出现稿件，但状态不可识别；请到 B 站内容管理确认是否已公开。' })
}

/** Wechat: only `scheduledLabel` (the list's "将于…发表") proves a schedule. */
function classifyWechat(raw, ctx) {
  const { offset } = ctx
  const { workId, url, manageUrl } = baseOf('wechat', raw)
  const text = cardTextOf(raw.card)
  if (!cardPresent(raw.card) || !text) {
    return candidate('unverified', { evidence: 'none', workId, url, manageUrl, note: '视频号内容管理列表没有读到这条作品的卡片（card 为空），不能确认发表结果；请到后台核实。' })
  }
  const base = { workId, url, manageUrl, statusText: clip(text, 240) }
  if (isRejectedText(text)) return candidate('rejected', { ...base, evidence: 'platform' })
  if (text && !isScheduledText(text) && isPublishedText(text)) return candidate('published', { ...base, evidence: 'platform', visibility: 'public' })
  const ev = platformScheduleEvidence(raw)
  if (ev) return scheduledFrom(raw, ctx, { evidence: 'platform', workId, url, scheduledFor: ev.time, label: ev.label })
  // 视频号只有 scheduledLabel 能证明排期；卡片文本里的「定时」不足以证明。
  const outcome = outcomeFromText(text, { offset, bareScheduled: 'submitted', textSchedule: false })
  if (!outcome) {
    return candidate('submitted', { ...base, evidence: 'platform', note: '列表卡片已出现，但状态文本不可识别；请到视频号后台确认是否已公开。' })
  }
  return candidate(outcome.state, { ...base, evidence: 'platform', visibility: outcome.visibility ?? null, note: outcome.pending ? '列表卡片显示等待排期，但没有读到平台排期标签。' : null })
}

/** Xiaohongshu: "审核中 + 定时发布" only becomes scheduled with a concrete time. */
function classifyXiaohongshu(raw, ctx) {
  const { offset } = ctx
  const { workId, url, manageUrl } = baseOf('xiaohongshu', raw)
  const info = cardInfoOf(raw)
  if (!info) {
    return candidate('unverified', { evidence: 'none', workId, url, manageUrl, note: '没有读到小红书笔记卡片（cardInfo 缺失），不能确认发布结果；请到笔记管理核实。' })
  }
  if (raw.cardFresh === false) {
    return candidate('unverified', { evidence: 'none', workId, url, manageUrl, note: '笔记列表命中的是旧卡片（cardFresh=false），不能当成本次回执；请到笔记管理核实。' })
  }
  const tag = str(info.statusTag) || ''
  const statusLine = str(info.statusText) || ''
  const rawLines = Array.isArray(info.raw) ? info.raw.filter((line) => typeof line === 'string').map((line) => line.trim()).filter(Boolean) : []
  const text = norm([tag, statusLine, ...rawLines].join(' '))
  const base = { workId, url, manageUrl, statusText: clip([tag, statusLine].filter(Boolean).join(' · '), 240) }
  if (isRejectedText(tag) || isRejectedText(statusLine)) return candidate('rejected', { ...base, evidence: 'platform' })
  if (isPublishedText(tag)) return candidate('published', { ...base, evidence: 'platform', visibility: 'public' })

  const ev = platformScheduleEvidence(raw)
  if (ev) return scheduledFrom(raw, ctx, { evidence: 'platform', workId, url, scheduledFor: ev.time, label: ev.label })

  const statusSpecific = specificSchedule(statusLine, offset)
  if (statusSpecific && (isReviewingText(tag) || isReviewingText(statusLine) || isScheduledText(text))) {
    // xhs 的 statusText 就是「定时时间」那一行（可能只有日期时间，没有“定时”二字）。
    return candidate('scheduled', { ...base, evidence: 'platform', visibility: 'scheduled', scheduledFor: statusSpecific.text })
  }
  const specific = specificSchedule(text, offset)
  if (isScheduledText(text) && specific) {
    return candidate('scheduled', { ...base, evidence: 'platform', visibility: 'scheduled', scheduledFor: specific.text })
  }
  if (isReviewingText(tag) || isReviewingText(statusLine)) return candidate('reviewing', { ...base, evidence: 'platform' })
  if (isPrivateText(tag) || isPrivateText(statusLine)) return candidate('submitted', { ...base, evidence: 'platform', visibility: 'private' })
  if (isPublishedText(statusLine)) return candidate('published', { ...base, evidence: 'platform', visibility: 'public' })
  if (isScheduledText(tag) || isScheduledText(statusLine) || isScheduledText(text)) {
    return candidate('submitted', { ...base, evidence: 'platform', note: '平台显示定时发布，但没有读到具体排期时间；本地目标时间不是平台排期，先按已提交未公开处理。' })
  }
  return candidate('submitted', { ...base, evidence: 'platform', note: '笔记管理已出现这条笔记，但状态不可识别；请到小红书后台确认是否已公开。' })
}

/** Kuaishou: card.status maps 审核中 / 已发布 / 定时; card.date is the only date. */
function classifyKuaishou(raw, ctx) {
  const { offset } = ctx
  const { workId, url, manageUrl } = baseOf('kuaishou', raw)
  const card = isObj(raw.card) ? raw.card : null
  if (!card || (!str(card.status) && !str(card.date) && card.total == null)) {
    return candidate('unverified', { evidence: 'none', workId, url, manageUrl, note: '作品列表没有读到这条作品的卡片（card 为空），不能确认发布结果；请到快手创作者中心核实。' })
  }
  const status = str(card.status) || ''
  const date = str(card.date) || ''
  const text = norm([status, date].filter(Boolean).join(' '))
  const base = { workId, url, manageUrl, statusText: clip(text, 240) }
  if (isRejectedText(status)) return candidate('rejected', { ...base, evidence: 'platform' })

  const ev = platformScheduleEvidence(raw)
  if (ev) return scheduledFrom(raw, ctx, { evidence: 'platform', workId, url, scheduledFor: ev.time, label: ev.label })

  if (isPrivateText(status)) return candidate('submitted', { ...base, evidence: 'platform', visibility: 'private' })
  if (isPublishedText(status)) return candidate('published', { ...base, evidence: 'platform', visibility: 'public' })
  if (isScheduledText(status)) {
    const specific = specificSchedule(date, offset) || specificSchedule(text, offset)
    if (specific) return candidate('scheduled', { ...base, evidence: 'platform', visibility: 'scheduled', scheduledFor: specific.text })
    return candidate('scheduled', { ...base, evidence: 'platform', visibility: 'scheduled', scheduledFor: null, note: '平台状态显示定时发布，但没有读到具体排期时间；本地目标时间不是平台排期。' })
  }
  if (isReviewingText(status)) return candidate('reviewing', { ...base, evidence: 'platform' })
  if (isPublishedText(text)) return candidate('published', { ...base, evidence: 'platform', visibility: 'public' })
  if (isReviewingText(text)) return candidate('reviewing', { ...base, evidence: 'platform' })
  return candidate('submitted', { ...base, evidence: 'platform', note: '平台列表已出现作品，但状态不可识别；请到快手创作者中心确认是否已公开。' })
}

const CLASSIFIERS = Object.freeze({
  youtube: classifyYoutube,
  douyin: classifyDouyin,
  bilibili: classifyBilibili,
  wechat: classifyWechat,
  xiaohongshu: classifyXiaohongshu,
  kuaishou: classifyKuaishou,
})

/**
 * Legacy/generic results: never claim success without a known platform. The
 * safe ceiling is `submitted`; everything else that is not recognised stays
 * `unverified`.
 */
function classifyGeneric(raw, ctx) {
  const { workId, url, manageUrl } = baseOf(ctx.platform, raw)
  const visibility = str(raw.visibility)?.toLowerCase() || null
  const ev = platformScheduleEvidence(raw)
  const scheduleSignal = raw.scheduled === true || raw.scheduleApplied === true || raw.scheduledFor != null
    || raw.platformScheduledFor != null || raw.scheduledLabel != null || raw.scheduleSource === 'platform' || raw.scheduleVerified === true
  if (ev && scheduleSignal) {
    return candidate('scheduled', {
      evidence: 'platform', workId, url, visibility: 'scheduled', scheduledFor: ev.time,
      statusText: ev.label, note: ev.time ? null : '平台标记了排期，但没有可解析的具体排期时间。',
    })
  }
  if (scheduleSignal) {
    return candidate('submitted', {
      evidence: ev ? 'platform' : 'target', workId, url, visibility: null,
      statusText: firstText(raw.scheduledLabel, raw.statusText, raw.scheduledFor),
      note: '只有排期信号/本地目标，没有平台回读的具体排期；不能确认已排定。',
    })
  }
  if (visibility === 'private' || visibility === 'unlisted') {
    return candidate('submitted', { evidence: 'platform', workId, url, visibility, statusText: visibility })
  }
  if (visibility === 'public') {
    return candidate('submitted', { evidence: 'platform', workId, url, visibility: 'public', note: '平台未知，不能仅凭 public 字段确认已公开。' })
  }
  if (raw.published === true) {
    return candidate('submitted', { evidence: 'platform', workId, url, note: '平台未知，不能仅凭 published=true 确认已公开。' })
  }
  const hasCard = raw.card != null && raw.card !== false && !(typeof raw.card === 'string' && !raw.card.trim())
  if (hasCard) return candidate('submitted', { evidence: 'platform', workId, url, statusText: clip(cardTextOf(raw.card), 200) })
  if (workId || url) {
    return candidate('submitted', { evidence: 'platform', workId, url, note: '平台未知，只能确认结果里有作品标识，不能确认已公开。' })
  }
  return candidate('unverified', { evidence: 'none', workId, url, manageUrl, note: '平台未知或结果字段无法识别，按待核实处理。' })
}

/* ------------------------------------------------- previous receipt merge */

function receiptFromValue(value) {
  if (!isObj(value)) return null
  if (RECEIPT_STATES.includes(value.state) && (value.receipt === undefined || isObj(value.receipt))) {
    // A bare receipt (has state + observedAt/evidence/source) or a run-like
    // wrapper that happens to carry a state. Prefer a nested receipt first.
    if (isObj(value.receipt) && RECEIPT_STATES.includes(value.receipt.state)) return value.receipt
    if (RECEIPT_STATES.includes(value.state) && (value.evidence !== undefined || value.source !== undefined || value.observedAt !== undefined || value.label !== undefined)) return value
  }
  if (isObj(value.receipt) && RECEIPT_STATES.includes(value.receipt.state)) return value.receipt
  if (RECEIPT_STATES.includes(value.state)) return value
  return null
}

function previousInfo(previous) {
  if (!isObj(previous)) return { receipt: null, extras: [] }
  const receipt = receiptFromValue(previous)
  let extras = []
  if (Array.isArray(previous.extras)) extras = previous.extras
  else if (Array.isArray(receipt?.extras)) extras = receipt.extras
  return { receipt, extras }
}

/**
 * Should a previously stored receipt stand in front of a newer classification?
 * Positive evidence (published/scheduled/reviewing/submitted) is never lost to
 * a weaker or merely ambiguous result. A later *negative* platform reading may
 * replace reviewing/submitted (e.g. 审核未通过), but never published/scheduled.
 */
function shouldKeepPrevious(oldState, newState) {
  if (oldState === 'published') return true
  if (oldState === 'scheduled') return newState !== 'published' && newState !== 'scheduled'
  if (oldState === 'reviewing') {
    if (newState === 'published' || newState === 'scheduled' || newState === 'reviewing' || newState === 'rejected' || newState === 'not_found') return false
    return true
  }
  if (oldState === 'submitted') {
    if (newState === 'published' || newState === 'scheduled' || newState === 'reviewing' || newState === 'submitted') return false
    if (newState === 'rejected' || newState === 'not_found') return false
    return true
  }
  return false
}

/* -------------------------------------------------------- classification */

function classifyCore({ platform = null, mode = 'now', result = {}, previous = null, planned = null, now = Date.now(), run = null } = {}) {
  const nowMs = toMs(now)
  const observedAt = iso(nowMs)
  const raw = isObj(result) ? result : {}
  const plan = plannedOf(planned)
  const planProvided = Boolean(plan)
  const prev = previousInfo(previous)
  const offset = resolveOffset(plan, run, raw)
  const target = resolveTarget({ platform, planned, run, result: raw, receipt: null })

  const rehearsing = mode === 'rehearsal' || raw.dryRun === true || raw.noSubmit === true || raw.published === false || raw.submitted === false

  let extras = buildExtras({ platform, plan, result: raw, rehearsing })
  if (!planProvided && prev.extras.length) extras = carryExtras(extras, prev.extras)

  let built
  if (rehearsing) {
    built = makeReceipt({
      state: 'rehearsed',
      label: '预演完成，未提交',
      evidence: 'none',
      source: 'driver',
      observedAt,
      targetScheduledFor: target,
      statusText: str(raw.note) ? clip(raw.note, 200) : null,
      note: '预演没有提交作品，也没有平台回执。',
      extras,
    })
  } else {
    const base = baseOf(platform, raw)
    let found
    if (raw.raw !== undefined) {
      found = candidate('unverified', { ...base, evidence: 'none', statusText: clip(raw.raw, 200), note: 'DONE 输出无法解析，不能当作发布结果。' })
    } else if (raw.notFound === true || raw.not_found === true) {
      found = candidate('not_found', { ...base, evidence: 'platform', statusText: str(raw.statusText), note: str(raw.note) || '平台回执称没有找到该作品。' })
    } else if (raw.unverified === true) {
      found = candidate('unverified', { ...base, evidence: 'none', statusText: firstText(raw.statusText, raw.card ? clip(cardTextOf(raw.card), 200) : null), note: '驱动标记 unverified：没有读到可确认的平台状态，请到平台核实，勿重发。' })
    } else if (raw.rejected === true) {
      found = candidate('rejected', { ...base, evidence: 'platform', statusText: str(raw.statusText), note: str(raw.note) })
    } else if (isKnownPlatform(platform)) {
      found = CLASSIFIERS[platform](raw, { offset })
    } else {
      found = classifyGeneric(raw, { platform, offset })
    }

    built = makeReceipt({
      state: found.state,
      label: '结果待核实',
      evidence: found.evidence,
      source: 'driver',
      observedAt,
      workId: found.workId ?? null,
      url: found.url ?? null,
      visibility: found.visibility ?? null,
      scheduledFor: found.scheduledFor ?? null,
      targetScheduledFor: target,
      statusText: found.statusText ?? null,
      note: found.note ?? null,
      manageUrl: found.manageUrl ?? null,
      extras,
    })
  }

  let receipt = built
  const old = prev.receipt
  if (!rehearsing && old && shouldKeepPrevious(old.state, built.state)) {
    const keepSameScheduledBetter = old.state === 'scheduled' && built.state === 'scheduled' && !str(old.scheduledFor) && str(built.scheduledFor)
    if (!keepSameScheduledBetter) {
      const kept = structuredClone(old)
      if (!kept.targetScheduledFor && target) kept.targetScheduledFor = target
      for (const key of ['workId', 'url', 'visibility', 'manageUrl']) {
        if (kept[key] == null && built[key] != null) kept[key] = built[key]
      }
      kept.source = kept.source || 'driver'
      kept.sourceLabel = kept.sourceLabel || (kept.source === 'manual' ? MANUAL_SOURCE_LABEL : DRIVER_SOURCE_LABEL)
      kept.evidence = kept.evidence || (kept.state === 'unverified' ? 'none' : 'platform')
      kept.extras = extras
      receipt = kept
    }
  }
  receipt.extras = extras

  const targetScheduledFor = str(receipt.targetScheduledFor) || target || null
  receipt.targetScheduledFor = targetScheduledFor
  const targetInfo = targetScheduledFor ? parseWhen(targetScheduledFor, offset) : null
  const targetPassed = Boolean(targetInfo && nowMs >= targetInfo.epoch)

  let scheduleDue = false
  if (receipt.state === 'scheduled') {
    const platformTime = receipt.scheduledFor ? parseWhen(receipt.scheduledFor, offset) : null
    const due = platformTime || targetInfo
    scheduleDue = Boolean(due && nowMs >= due.epoch)
  }

  const { label, tone } = labelsAndTone({
    state: receipt.state,
    source: receipt.source || 'driver',
    targetPassed,
    scheduleDue,
    visibility: receipt.visibility,
  })
  receipt.label = label

  const targetPassedUnverified = targetPassedUnverifiedOf(receipt.state, targetPassed)
  const needsVerification = needsVerificationOf(receipt.state, receipt)

  return {
    status: STATE_STATUS[receipt.state] || 'unverified',
    receipt,
    extras,
    needsVerification,
    targetPassedUnverified,
    label,
  }
}

/**
 * Classify one driver DONE payload (or a saved result) into a sourced receipt.
 *
 * @param {object} options
 * @param {string|null} [options.platform]
 * @param {'now'|'rehearsal'|string} [options.mode]
 * @param {object} [options.result] driver DONE payload
 * @param {object|null} [options.previous] earlier receipt (or run with .receipt)
 * @param {object|null} [options.planned] approved platform config (goods/season/collection/album/linkCourse/declareOriginal/schedule)
 * @param {number|Date|string} [options.now]
 */
export function classifyReceipt(options = {}) {
  const opts = isObj(options) ? options : {}
  const { platform = null, mode = 'now', result = {}, previous = null, planned = null, now = Date.now() } = opts
  return classifyCore({ platform, mode, result, previous, planned, now })
}

/**
 * Backwards-compatible status helper: `(mode, result, platform?)` → status.
 * Unknown/generic results never become `succeeded`; rehearsal is always
 * rehearsal; `scheduledFor` alone is only `submitted`.
 */
export function resultStatus(mode, result, platform = null) {
  return classifyCore({ platform: typeof platform === 'string' ? platform : null, mode: typeof mode === 'string' ? mode : 'now', result, now: Date.now() }).status
}

/**
 * Convenience helper for the driver path: same shape as `classifyReceipt`
 * with `mode: 'now'`.
 */
export function receiptFromDriver(platform, result, { planned = null, now = Date.now() } = {}) {
  return classifyCore({ platform, mode: 'now', result, planned, now })
}

/* ----------------------------------------------------------- describe run */

function receiptFromRunValue(run) {
  if (!isObj(run)) return null
  const spots = [run.receipt, run.receiptView, run.classification, run.receiptResult, run.receiptView?.receipt]
  for (const spot of spots) {
    const found = receiptFromValue(spot)
    if (found) return found
  }
  return null
}

function extrasFromRun(run, receipt) {
  for (const value of [run.extras, receipt?.extras, run.receipt?.extras, run.receiptView?.extras, run.classification?.extras, run.receiptResult?.extras]) {
    if (Array.isArray(value)) return value
  }
  return null
}

function baseView({ status, state, label, tone, detail, evidence, source, observedAt, needsVerification, targetPassedUnverified, canRetry, canVerify, extras, receipt = null, target = null, scheduleDue = false, sourceLabel = null }) {
  return {
    status,
    state,
    label,
    tone,
    detail,
    evidence,
    source,
    observedAt,
    needsVerification,
    targetPassedUnverified,
    canRetry,
    canVerify,
    extras: extras || [],
    sourceLabel: sourceLabel || (source === 'manual' ? MANUAL_SOURCE_LABEL : DRIVER_SOURCE_LABEL),
    scheduledFor: receipt?.scheduledFor ?? null,
    targetScheduledFor: target ?? receipt?.targetScheduledFor ?? null,
    url: receipt?.url ?? null,
    workId: receipt?.workId ?? null,
    visibility: receipt?.visibility ?? null,
    manageUrl: receipt?.manageUrl ?? null,
    scheduleDue,
  }
}

function detailOf({ state, receipt, source, target, targetPassed, targetPassedUnverified, scheduleDue, platform }) {
  const manual = source === 'manual'
  const t = target ? displayTime(target) : null
  const url = str(receipt?.url)
  const note = str(receipt?.note)
  let body = ''
  switch (state) {
    case 'rehearsed':
      body = '预演没有提交作品，也没有平台回执；可以重新选择正式发布。'
      break
    case 'unverified':
      body = targetPassed && t
        ? `目标时间 ${t} 已到，但没有读到平台确认公开的证据。请到${platformLabel(platform)}作品列表核实；确认前不要重发。`
        : `没有读到可确认的平台状态。请到${platformLabel(platform)}作品列表核实是否已出现；确认前不要重发。`
      break
    case 'submitted': {
      const where = receipt?.visibility === 'private' ? '私享（仅自己可见）'
        : receipt?.visibility === 'unlisted' ? '不公开列出' : null
      body = manual
        ? (where ? `作品已提交，可见性为${where}，尚未公开。` : '作品已提交，但还没有确认已公开。')
        : (where ? `平台回执确认作品已提交，可见性为${where}，尚未公开。` : '平台回执确认作品已提交，但还没有确认已公开。')
      if (targetPassedUnverified && t) body += ` 目标时间 ${t} 已过，仍未确认公开。`
      break
    }
    case 'reviewing':
      body = '平台显示作品正在审核中。'
      if (targetPassed && t) body += ` 目标时间 ${t} 已到，审核中不等于失败，请稍后复查是否已公开。`
      break
    case 'scheduled': {
      const when = receipt?.scheduledFor ? displayTime(receipt.scheduledFor) : null
      body = when ? `平台回读的排期时间：${when}。` : '平台已确认排期，但没有读到具体排期时间。'
      if (scheduleDue) body += ' 已到平台排期时间，请复查是否已公开。'
      break
    }
    case 'published':
      body = manual
        ? (url ? `平台显示作品已公开：${url}` : '平台显示作品已公开。')
        : (url ? `平台回执显示作品已公开：${url}` : '平台回执显示作品已公开。')
      break
    case 'rejected':
      body = '平台显示作品未通过审核。'
      break
    case 'not_found':
      body = manual
        ? '人工已确认平台没有找到该作品。重试前请再核对平台记录，避免重复投递。'
        : '平台回执称没有找到该作品；可以重试，但请先核对平台记录。'
      break
    default:
      body = '结果待核实。'
  }
  if (manual && state !== 'not_found') body = `人工核实：${body}`
  if (note && !body.includes(note)) body += ` ${note}`
  return body
}

export function describeReceipt(run, options = {}) {
  const record = isObj(run) ? run : {}
  const opts = isObj(options) ? options : {}
  const nowMs = toMs(opts.now ?? Date.now())
  const nowIso = iso(nowMs)
  const platform = typeof record.platform === 'string' ? record.platform : null
  const planned = runPlannedOf(record)
  const raw = isObj(record.result) ? record.result : {}
  const offset = resolveOffset(planned, record, record.task, raw)

  let receipt = receiptFromRunValue(record)
  let extras = extrasFromRun(record, receipt)

  // No saved receipt yet, and work is still in flight.
  if (!receipt && ['queued', 'running', 'checkpoint'].includes(record.status)) {
    const stage = str(record.stage)
    const meta = record.status === 'queued' ? { label: '排队中', tone: 'muted', detail: '已排队，还没有开始发布。' }
      : record.status === 'checkpoint' ? { label: '一轮到点，正在续上', tone: 'live', detail: `上一轮到点，正在续上${stage ? `（${stage.replace(/_/gu, ' ')}）` : ''}。` }
        : { label: '正在发布', tone: 'live', detail: `正在发布${stage ? `：${stage.replace(/_/gu, ' ')}` : ''}。` }
    const target = resolveTarget({ platform, planned, run: record, result: raw, receipt: null })
    return baseView({
      status: record.status, state: null, label: meta.label, tone: meta.tone, detail: meta.detail,
      evidence: 'none', source: 'driver', observedAt: str(record.updatedAt) || str(record.startedAt) || str(record.createdAt) || nowIso,
      needsVerification: false, targetPassedUnverified: false, canRetry: false, canVerify: false,
      extras: extras || buildExtras({ platform, plan: planned, result: {}, pending: true }),
      receipt, target,
    })
  }

  // Cancelled before any receipt: safe unless a submission boundary was crossed.
  if (!receipt && record.status === 'cancelled') {
    const target = resolveTarget({ platform, planned, run: record, result: raw, receipt: null })
    const targetInfo = target ? parseWhen(target, offset) : null
    const targetPassed = Boolean(targetInfo && nowMs >= targetInfo.epoch)
    const possible = record.possibleSubmission === true
    const extrasX = extras || buildExtras({ platform, plan: planned, result: {}, pending: true })
    if (possible) {
      return baseView({
        status: 'unverified', state: 'unverified', label: '已取消，但可能已提交，请核实（勿重发）', tone: 'warm',
        detail: '取消发生在进入提交阶段之后，平台可能已经收到作品。请到平台核实，不要重发。',
        evidence: 'none', source: 'driver', observedAt: str(record.updatedAt) || str(record.finishedAt) || nowIso,
        needsVerification: true, targetPassedUnverified: targetPassed, canRetry: false, canVerify: true,
        extras: extrasX, receipt: null, target,
      })
    }
    return baseView({
      status: 'cancelled', state: null, label: '已取消，未提交', tone: 'muted',
      detail: '这次发布在提交前就取消了，没有平台回执。',
      evidence: 'none', source: 'driver', observedAt: str(record.updatedAt) || str(record.finishedAt) || nowIso,
      needsVerification: false, targetPassedUnverified: false, canRetry: true, canVerify: false,
      extras: extrasX, receipt: null, target,
    })
  }

  // Failed before producing any driver result: never turn a safe failure into
  // a verification warning, and never hide a possible submission.
  if (!receipt && record.status === 'failed' && !isObj(record.result)) {
    const target = resolveTarget({ platform, planned, run: record, result: raw, receipt: null })
    const targetInfo = target ? parseWhen(target, offset) : null
    const targetPassed = Boolean(targetInfo && nowMs >= targetInfo.epoch)
    const possible = record.possibleSubmission === true
    const extrasX = extras || buildExtras({ platform, plan: planned, result: {}, pending: true })
    const message = str(record.failure?.message)
    if (possible) {
      return baseView({
        status: 'unverified', state: 'unverified', label: '提交后中断，结果待核实（请勿重发）', tone: 'warm',
        detail: `${message || '发布在提交阶段中断，结果未知。'} 请到平台核实，不要重发。`,
        evidence: 'none', source: 'driver', observedAt: str(record.updatedAt) || str(record.finishedAt) || nowIso,
        needsVerification: true, targetPassedUnverified: targetPassed, canRetry: false, canVerify: true,
        extras: extrasX, receipt: null, target,
      })
    }
    return baseView({
      status: 'failed', state: null, label: record.failure?.code === 'PREFLIGHT' ? '发布前检查未通过，尚未提交' : '发布未完成，尚未提交', tone: 'bad',
      detail: message || '发布没有开始，也没有提交到平台。',
      evidence: 'none', source: 'driver', observedAt: str(record.updatedAt) || str(record.finishedAt) || nowIso,
      needsVerification: false, targetPassedUnverified: false, canRetry: true, canVerify: false,
      extras: extrasX, receipt: null, target,
    })
  }

  // Terminal run without a saved receipt (legacy run): derive one from result.
  if (!receipt) {
    const classified = classifyCore({ platform, mode: record.mode, result: raw, previous: null, planned: runPlannedOf(record), now: nowMs, run: record })
    // A failure that never actually reached the platform should stay a plain
    // failure rather than a "待核实" warning.
    if (record.status === 'failed' && classified.state === 'unverified' && record.possibleSubmission !== true) {
      const target = resolveTarget({ platform, planned, run: record, result: raw, receipt: null })
      return baseView({
        status: 'failed', state: null, label: '发布未完成，尚未提交', tone: 'bad',
        detail: str(record.failure?.message) || '发布没有完成，也没有平台回执。',
        evidence: 'none', source: 'driver', observedAt: str(record.updatedAt) || str(record.finishedAt) || nowIso,
        needsVerification: false, targetPassedUnverified: false, canRetry: true, canVerify: false,
        extras: extras || classified.extras, receipt: null, target,
      })
    }
    receipt = classified.receipt
    if (!extras) extras = classified.extras
  }

  const state = receipt.state
  const status = STATE_STATUS[state] || 'unverified'
  const target = receipt.targetScheduledFor || resolveTarget({ platform, planned, run: record, result: raw, receipt: null })
  const targetInfo = target ? parseWhen(target, offset) : null
  const targetPassed = Boolean(targetInfo && nowMs >= targetInfo.epoch)

  let scheduleDue = false
  if (state === 'scheduled') {
    const platformTime = receipt.scheduledFor ? parseWhen(receipt.scheduledFor, offset) : null
    const due = platformTime || targetInfo
    scheduleDue = Boolean(due && nowMs >= due.epoch)
  }
  const targetPassedUnverified = targetPassedUnverifiedOf(state, targetPassed)
  const needsVerification = needsVerificationOf(state, receipt)
  const { label, tone } = labelsAndTone({ state, source: receipt.source || 'driver', targetPassed, scheduleDue, visibility: receipt.visibility })
  const source = receipt.source === 'manual' ? 'manual' : 'driver'
  const detail = detailOf({ state, receipt, source, target, targetPassed, targetPassedUnverified, scheduleDue, platform })
  const possible = record.possibleSubmission === true

  let canRetry = false
  let canVerify = false
  if (state === 'not_found' || state === 'rejected') {
    canRetry = true
    canVerify = true
  } else if (state === 'rehearsed') {
    canRetry = true; canVerify = false
  } else if (state === 'published') {
    canRetry = false; canVerify = false
  } else if (state === 'unverified' || state === 'submitted' || state === 'reviewing' || state === 'scheduled') {
    canRetry = false; canVerify = true
  } else {
    canRetry = !possible
    canVerify = possible
  }

  return baseView({
    status, state, label, tone, detail,
    evidence: receipt.evidence || (state === 'unverified' ? 'none' : 'platform'),
    source,
    observedAt: str(receipt.observedAt) || str(record.finishedAt) || str(record.updatedAt) || nowIso,
    needsVerification, targetPassedUnverified, canRetry, canVerify,
    extras: extras || receipt.extras || buildExtras({ platform, plan: planned, result: raw }),
    receipt, target, scheduleDue,
    sourceLabel: receipt.sourceLabel || (source === 'manual' ? MANUAL_SOURCE_LABEL : DRIVER_SOURCE_LABEL),
  })
}

/* ---------------------------------------------------------- manual update */

function protectionState(run, oldReceipt) {
  if (oldReceipt?.state === 'published' || run.status === 'succeeded') return 'published'
  if (oldReceipt?.state === 'scheduled' || run.status === 'scheduled') return 'scheduled'
  return oldReceipt?.state || null
}

function assertManualTransition(oldState, nextState) {
  if (!oldState || oldState === nextState) return
  if (oldState === 'published') {
    throw new Error('已有已公开的平台回执，不能降级或改写为其他状态。')
  }
  if (oldState === 'scheduled') {
    if (nextState === 'published') return
    throw new Error('已有平台确认的排期回执，不能用其他状态覆盖；如已公开请标记为已公开。')
  }
  if (oldState === 'reviewing') {
    if (['published', 'scheduled', 'reviewing', 'not_found'].includes(nextState)) return
    throw new Error('审核中的回执不能降级为未公开/已提交；请按平台实际状态更新。')
  }
  if (oldState === 'submitted') {
    if (['submitted', 'reviewing', 'scheduled', 'published', 'not_found'].includes(nextState)) return
    throw new Error('已提交的回执不能降级为未核实；请按平台实际状态更新。')
  }
  // unverified / rehearsed / rejected / not_found may be corrected by a person.
}

/**
 * Apply a human-confirmed receipt to a run. Pure: returns a new object and
 * never writes, mutates the input, or touches the task/plan/result.
 *
 * input: { state: 'published'|'reviewing'|'scheduled'|'submitted'|'not_found',
 *          url?, workId?, scheduledFor?, scheduledLabel?, statusText?, note?, confirmed? }
 */
export function applyManualReceipt(run, input, options = {}) {
  if (!isObj(run)) throw new Error('发布记录无效。')
  if (!isObj(input)) throw new Error('人工回执内容无效。')
  const state = input.state
  if (!MANUAL_RECEIPT_STATES.includes(state)) throw new Error('未知的人工回执状态。')
  const opts = isObj(options) ? options : {}
  const nowMs = toMs(opts.now ?? Date.now())
  const observedAt = iso(nowMs)

  const next = structuredClone(run)
  const oldReceipt = receiptFromRunValue(run)
  const history = Array.isArray(run.receiptHistory) ? structuredClone(run.receiptHistory) : []

  const note = str(input.note)
  const statusText = str(input.statusText)
  const planned = runPlannedOf(run)
  const raw = isObj(run.result) ? run.result : {}
  const offset = resolveOffset(planned, run, raw)
  const oldTarget = resolveTarget({ platform: run.platform, planned, run, result: raw, receipt: oldReceipt })
  const target = oldTarget || null

  // Guard higher evidence first (including a legacy run whose status alone says so).
  const guarded = protectionState(run, oldReceipt)
  assertManualTransition(guarded, state)

  if (state === 'not_found') {
    if (input.confirmed !== true) throw new Error('标记「平台未找到」必须先勾选确认，防止误点导致重投。')
    if (!note) throw new Error('标记「平台未找到」必须填写核实说明。')
  }

  let scheduledFor = null
  if (state === 'scheduled') {
    const candidateText = str(input.scheduledFor) || str(input.scheduledLabel)
    const specific = candidateText ? specificSchedule(candidateText, offset) : null
    if (!specific || !specific.hasTime) {
      throw new Error('标记「已排期」必须填写平台显示的具体排期时间（含日期和时间），不能用本地目标时间代替。')
    }
    scheduledFor = specific.text
  }

  let historyReceipt = oldReceipt
  if (!historyReceipt && isObj(run.result) && Object.keys(run.result).length) {
    // No stored receipt (legacy run): capture the driver evidence before the
    // manual update supersedes it, so result + history never lose provenance.
    try {
      historyReceipt = classifyCore({ platform: run.platform, mode: run.mode, result: raw, planned, now: nowMs, run }).receipt
    } catch { historyReceipt = null }
  }
  if (historyReceipt) history.push(structuredClone(historyReceipt))

  const oldExtras = Array.isArray(oldReceipt?.extras) ? structuredClone(oldReceipt.extras)
    : Array.isArray(run.extras) ? structuredClone(run.extras) : []
  const workId = str(input.workId) || oldReceipt?.workId || null
  const url = str(input.url) || oldReceipt?.url || null
  const visibility = state === 'published' ? 'public'
    : state === 'scheduled' ? 'scheduled'
      : state === 'submitted' ? (oldReceipt?.visibility ?? null) : null

  const receipt = makeReceipt({
    state,
    label: '结果待核实',
    evidence: 'platform',
    source: 'manual',
    sourceLabel: MANUAL_SOURCE_LABEL,
    observedAt,
    workId,
    url,
    visibility,
    scheduledFor,
    targetScheduledFor: oldReceipt?.targetScheduledFor || target || null,
    statusText,
    note: note || null,
    extras: oldExtras,
    manageUrl: oldReceipt?.manageUrl || str(run.result?.manageUrl) || null,
  })

  const targetInfo = receipt.targetScheduledFor ? parseWhen(receipt.targetScheduledFor, offset) : null
  const targetPassed = Boolean(targetInfo && nowMs >= targetInfo.epoch)
  let scheduleDue = false
  if (state === 'scheduled') {
    const platformTime = parseWhen(receipt.scheduledFor, offset)
    const due = platformTime || targetInfo
    scheduleDue = Boolean(due && nowMs >= due.epoch)
  }
  receipt.label = labelsAndTone({ state, source: 'manual', targetPassed, scheduleDue, visibility }).label

  next.status = STATE_STATUS[state]
  next.receipt = receipt
  next.receiptHistory = history
  next.observedAt = observedAt
  next.updatedAt = observedAt
  next.finishedAt = observedAt
  next.possibleSubmission = state !== 'not_found'
  next.failure = state === 'not_found'
    ? { at: 'manual', code: 'VERIFIED_NOT_PUBLISHED', message: note, resumable: false, source: 'manual' }
    : null
  return next
}
