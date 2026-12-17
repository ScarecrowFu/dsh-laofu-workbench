/**
 * 平台实际登录账号的身份模型。
 *
 * 浏览器档案只说明 cookie 存在哪，不说明平台当前登录的是谁。这里把
 * 「用户预期账号」「平台页面读回的账号」「检查时间」「证据来源」分开记录，
 * 并给提交前一个不会把 profile 当账号的校验门。
 *
 * 纯 ESM、无第三方依赖、不读写磁盘、不 import 浏览器实现。只有生成出来的
 * 只读探测脚本会被交给 `ego-browser nodejs`，它打开页面读取文本；B 站另用
 * 一次同源只读 GET 读取当前登录账号（uname/mid），不写任何平台状态。
 */

/** 自动探测的事实有效期：24 小时。 */
export const DEFAULT_MAX_AGE_MS = 24 * 60 * 60 * 1000
/** 人工核对的默认可信期更短：2 小时；调用方可用 maxAgeMs 明确覆盖。 */
export const MANUAL_MAX_AGE_MS = 2 * 60 * 60 * 1000
/** 允许的时钟偏差；超过即视为不可信（不乱判过期，也不接受明显未来时间）。 */
const FUTURE_SKEW_MS = 5 * 60 * 1000
/** 太短的包含匹配会把「傅」匹配到「师傅」，只做精确比较。 */
const MIN_CONTAINS_CHARS = 2

/**
 * 各平台创作后台的默认入口。YouTube 没有通用频道地址，必须传 channelUrl。
 * 这些地址只被打开读取，不用于任何提交动作。
 */
export const IDENTITY_HOME_URLS = Object.freeze({
  youtube: '',
  douyin: 'https://creator.douyin.com/creator-micro/home',
  bilibili: 'https://member.bilibili.com/platform/home',
  wechat: 'https://channels.weixin.qq.com/platform/post/list',
  xiaohongshu: 'https://creator.xiaohongshu.com/new/home',
  kuaishou: 'https://cp.kuaishou.com/profile',
})

const GATE_STATUSES = Object.freeze([
  'verified', 'unconfigured', 'missing', 'stale', 'profile_changed',
  'mismatch', 'login_required', 'unavailable',
])

function isObject(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
}

function trimText(value, max = 300) {
  if (value === undefined || value === null) return ''
  return String(value).trim().slice(0, max)
}

function cleanText(value, max = 300) {
  if (value === undefined || value === null) return ''
  return String(value)
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/gu, ' ')
    .replace(/\s+/gu, ' ')
    .trim()
    .slice(0, max)
}

function toMillis(value) {
  if (value instanceof Date) return value.getTime()
  if (typeof value === 'number') return value
  if (typeof value === 'string' && value.trim()) return Date.parse(value)
  return Number.NaN
}

function checkedAtIso(value, fallbackNow = Date.now()) {
  if (value === undefined || value === null || value === '') return new Date(fallbackNow).toISOString()
  const ms = toMillis(value)
  if (!Number.isFinite(ms)) throw new Error('checkedAt 不是有效时间。')
  return new Date(ms).toISOString()
}

/**
 * 归一化用于「是不是同一个名字」的比较：全角/半角、大小写、@、空白。
 * 只做这些字形与排版层面的归一化，不做拼音、同音字或编辑距离匹配。
 */
export function normalizeIdentity(value) {
  return String(value ?? '')
    .normalize('NFKC')
    .replace(/[\u200B-\u200D\uFEFF]/gu, '')
    .trim()
    .replace(/^@+/u, '')
    .toLowerCase()
    .replace(/\s+/gu, '')
}

/**
 * 页面候选/账号名与预期账号是否一致：归一化后相等，或在有足够依据时包含。
 * 短于一方的 2 个字符时只接受相等，避免把通用单字当账号证据。
 */
export function identityTextMatches(expected, actual) {
  const a = normalizeIdentity(expected)
  const b = normalizeIdentity(actual)
  if (!a || !b) return false
  if (a === b) return true
  const shorter = a.length <= b.length ? a : b
  const longer = a.length <= b.length ? b : a
  return shorter.length >= MIN_CONTAINS_CHARS && longer.includes(shorter)
}

/** 当前账号文档里用户预期/已确认的平台账号名；未设置时返回空串。 */
export function expectedOf(accounts, platform) {
  if (!isObject(accounts) || typeof platform !== 'string' || !platform) return ''
  const entry = accounts.identities?.[platform]
  if (typeof entry === 'string') return entry.trim()
  if (isObject(entry) && typeof entry.expected === 'string') return entry.expected.trim()
  return ''
}

export const resolveExpectedIdentity = expectedOf

function evidenceKind(record) {
  const source = record?.evidence?.source
  if (source === 'platform-page' || source === 'platform') return 'platform'
  if (source === 'manual') return 'manual'
  return 'none'
}

function looksLikeRecord(value) {
  if (!isObject(value)) return false
  return ['status', 'checkedAt', 'expected', 'actual', 'accountKey', 'evidence', 'profileId']
    .some((key) => key in value)
}

function durationLabel(ms) {
  if (ms >= 3600_000) {
    const hours = ms / 3600_000
    return Number.isInteger(hours) ? `${hours} 小时` : `${Number(hours.toFixed(1))} 小时`
  }
  if (ms >= 60_000) return `${Math.round(ms / 60_000)} 分钟`
  return `${Math.max(0, Math.round(ms / 1000))} 秒`
}

/**
 * 校验门。两种调用方式都支持：
 *   identityGate({ accounts, platform, profileId, now, maxAgeMs })
 *   identityGate({ expected, record, profileId, now, maxAgeMs, platform? })
 *
 * 判定顺序固定，先回答「有没有资格判」再回答「平台读到了什么」：
 *   unconfigured → missing → profile_changed → stale（预期变了/过期/时间无效）
 *   → mismatch → login_required → unavailable → verified
 * 只要不是 verified，ok 一定是 false；空 expected 永远先返回 unconfigured。
 */
export function identityGate(input = {}) {
  const arg = isObject(input) ? input : {}
  const accounts = isObject(arg.accounts) ? arg.accounts : null
  const platform = typeof arg.platform === 'string' ? arg.platform.trim() : ''
  const has = (key) => Object.prototype.hasOwnProperty.call(arg, key)
  const expected = has('expected') && arg.expected !== undefined
    ? trimText(arg.expected, 200)
    : expectedOf(accounts, platform)
  const rawRecord = has('record') && arg.record !== undefined
    ? arg.record
    : (accounts && platform ? accounts.lastCheck?.[platform] : null)
  const currentProfileId = arg.profileId ?? null
  const nowMs = toMillis(arg.now === undefined ? Date.now() : arg.now)
  if (!Number.isFinite(nowMs)) throw new TypeError('identityGate 的 now 无效。')
  const record = looksLikeRecord(rawRecord) ? rawRecord : null

  const checkedMs = record ? toMillis(record.checkedAt) : Number.NaN
  const checkedAt = record
    ? (Number.isFinite(checkedMs) ? new Date(checkedMs).toISOString()
      : (typeof record.checkedAt === 'string' ? record.checkedAt : null))
    : null

  const make = (status, reason, overrides = {}) => {
    const out = {
      ok: false,
      status,
      platform: platform || null,
      expected,
      actual: trimText(record?.actual, 300) || null,
      accountKey: trimText(record?.accountKey, 200) || null,
      profileId: currentProfileId,
      checkedAt,
      evidence: evidenceKind(record),
      reason,
      label: '',
      record: record || null,
      ...overrides,
    }
    out.label = identityLabel(out)
    out.key = platform ? targetKey(platform, out) : identityKey(out)
    return out
  }

  if (!expected || !normalizeIdentity(expected)) {
    return make('unconfigured', '尚未设置预期账号，无法核实当前登录账号。')
  }

  if (!record) {
    if (isObject(rawRecord) && rawRecord.platform && platform && rawRecord.platform !== platform) {
      return make('missing', `已有检查记录属于其他平台（${rawRecord.platform}），本平台尚未核实。`, {
        record: null, actual: null, accountKey: null, checkedAt: null, evidence: 'none',
      })
    }
    return make('missing', '还没有平台账号核实记录，请先到平台页面检查。')
  }
  if (record.platform && platform && record.platform !== platform) {
    return make('missing', `已有检查记录属于其他平台（${record.platform}），本平台尚未核实。`, {
      record: null, actual: null, accountKey: null, checkedAt: null, evidence: 'none',
    })
  }

  // 浏览器档案变了，上一次的账号读回不再代表当前窗口。
  const recordProfile = record.profileId === undefined || record.profileId === null ? '' : String(record.profileId)
  const currentProfile = currentProfileId === undefined || currentProfileId === null ? '' : String(currentProfileId)
  if (!recordProfile || !currentProfile || recordProfile !== currentProfile) {
    const reason = !recordProfile
      ? '检查记录没有绑定浏览器档案，不能沿用这次核实。'
      : !currentProfile
        ? '本次没有指定浏览器档案，不能沿用旧核实。'
        : `浏览器档案已从「${recordProfile}」变为「${currentProfile}」，旧核实不能沿用。`
    return make('profile_changed', reason)
  }

  // 用户的预期账号已经变了：旧记录核实的是另一个目标。
  const recordExpected = typeof record.expected === 'string' ? record.expected.trim() : ''
  if (!recordExpected) return make('stale', '检查记录没有保存当时的预期账号，请重新核实。')
  if (normalizeIdentity(recordExpected) !== normalizeIdentity(expected)) {
    return make('stale', `预期账号已从「${recordExpected}」变为「${expected}」，请重新核实。`)
  }

  // 检查时间与新鲜度。
  if (!Number.isFinite(checkedMs)) return make('stale', '检查记录的时间无效，请重新核实。')
  if (checkedMs - nowMs > FUTURE_SKEW_MS) return make('stale', '检查时间晚于当前时间，无法确认新鲜度，请重新核实。')
  const sourceKind = evidenceKind(record)
  const maxAgeMs = arg.maxAgeMs === undefined || arg.maxAgeMs === null
    ? (sourceKind === 'manual' ? MANUAL_MAX_AGE_MS : DEFAULT_MAX_AGE_MS)
    : arg.maxAgeMs
  if (typeof maxAgeMs !== 'number' || !Number.isFinite(maxAgeMs) || maxAgeMs < 0) {
    throw new TypeError('identityGate 的 maxAgeMs 必须是非负毫秒数。')
  }
  if (nowMs - checkedMs > maxAgeMs) {
    const prior = typeof record.status === 'string' && record.status && record.status !== 'verified'
      ? `（上次结果：${record.status}）` : ''
    return make('stale', `上次账号核实已超过 ${durationLabel(maxAgeMs)}，请重新核实当前登录账号。${prior}`)
  }

  const recordStatus = record.status
  if (recordStatus === 'mismatch') {
    const actual = trimText(record.actual, 300)
    return make('mismatch', actual
      ? `平台页面显示的账号「${actual}」与预期「${expected}」不一致，请切换账号或重新确认。`
      : '平台页面显示的账号与预期不一致，请切换账号或重新确认。')
  }
  if (recordStatus === 'login_required') {
    const detail = trimText(record.reason, 300)
    return make('login_required', detail || '平台登录已失效或尚未登录，请重新登录后再核实。')
  }
  if (recordStatus === 'unavailable') {
    const detail = trimText(record.reason, 300)
    return make('unavailable', detail || '平台页面没有读到可确认的账号信息，请人工核对。')
  }

  if (recordStatus === 'verified') {
    if (sourceKind === 'none') {
      return make('stale', '检查记录没有平台页面或人工核对的证据来源，不能按已核实通过，请重新核实。')
    }
    const actualText = trimText(record.actual, 300)
    if (!actualText) return make('unavailable', '检查记录标记为已核实，但没有读到实际账号，请重新核实。')
    if (!identityTextMatches(expected, actualText)) {
      return make('mismatch', `检查记录的实际账号「${actualText}」与预期「${expected}」不一致，不能按已核实处理。`)
    }
    return make('verified', sourceKind === 'manual' ? '人工核对的账号与预期一致。' : '平台页面读到的账号与预期一致。', { ok: true })
  }

  return make('stale', '检查记录的状态无法识别，请重新核实。')
}

/**
 * 跨任务防重用的身份 key。优先平台给出的稳定 accountKey；没有时只在
 * verified / mismatch 下用归一化 expected。profileId 永远不充当平台身份。
 * 返回 null 表示「还不能拿它去证明是同一个平台账号」。
 */
export function identityKey(gateOrRecord) {
  if (!isObject(gateOrRecord)) return null
  const accountKey = trimText(gateOrRecord.accountKey, 200)
  if (accountKey) return `account:${accountKey}`
  if (gateOrRecord.status === 'verified' || gateOrRecord.status === 'mismatch') {
    const expected = normalizeIdentity(gateOrRecord.expected)
    if (expected) return `expected:${expected}`
  }
  return null
}

/** 平台 + 身份；跨平台同名不合并。任何一边缺失就返回 null。 */
export function targetKey(platform, gateOrRecord) {
  let name = platform
  let item = gateOrRecord
  if (isObject(platform)) {
    item = platform
    name = item.platform
  }
  const key = identityKey(item)
  const normalizedPlatform = trimText(name, 40).toLowerCase()
  return key && normalizedPlatform ? `${normalizedPlatform}:${key}` : null
}

/** 两个 gate/record 是否指同一个平台账号；跨平台或任一方无法确定时为 false。 */
export function sameIdentity(a, b) {
  const ka = identityKey(a)
  const kb = identityKey(b)
  if (!ka || !kb || ka !== kb) return false
  const pa = trimText(a?.platform, 40).toLowerCase()
  const pb = trimText(b?.platform, 40).toLowerCase()
  if (pa && pb && pa !== pb) return false
  return true
}

/** 把 ISO 时间显示成中国时区的「12月17日 20:31」。 */
export function formatCheckedAt(value) {
  const ms = toMillis(value)
  if (!Number.isFinite(ms)) return ''
  const date = new Date(ms + 8 * 60 * 60 * 1000)
  const hour = String(date.getUTCHours()).padStart(2, '0')
  const minute = String(date.getUTCMinutes()).padStart(2, '0')
  return `${date.getUTCMonth() + 1}月${date.getUTCDate()}日 ${hour}:${minute}`
}

/** 用户能直接读的中文状态行；时间统一按 Asia/Shanghai 展示。 */
export function identityLabel(gate) {
  const g = isObject(gate) ? gate : {}
  const expected = trimText(g.expected, 300)
  const actual = trimText(g.actual, 300)
  switch (g.status) {
    case 'verified': {
      const who = actual || expected || '当前账号'
      const when = formatCheckedAt(g.checkedAt)
      return when ? `已核实：${who} · ${when}` : `已核实：${who}`
    }
    case 'unconfigured': return '尚未设置预期账号'
    case 'missing': return '尚未核实账号'
    case 'stale': return '需重新核实账号'
    case 'profile_changed': return '浏览器身份已变，请重新核实账号'
    case 'mismatch': return `账号不一致：预期${expected || '未设置'}，实际${actual || '未读到'}`
    case 'login_required': return '登录已失效'
    case 'unavailable': return '页面未读到账号'
    default: return '账号状态未知，请重新核实'
  }
}

export const describeIdentity = identityLabel

/* ------------------------------------------------------------------ *
 * 探测快照 → 规范 record
 * ------------------------------------------------------------------ */

const CANDIDATE_LIMIT = 40
const CANDIDATE_MAX_CHARS = 120

function candidateEntry(value) {
  if (typeof value === 'string') return { text: cleanText(value, CANDIDATE_MAX_CHARS), accountLike: false }
  if (isObject(value)) {
    return {
      text: cleanText(value.text ?? value.name ?? value.label ?? '', CANDIDATE_MAX_CHARS),
      accountLike: Boolean(value.accountLike),
    }
  }
  return { text: '', accountLike: false }
}

function collectCandidates(snapshot, explicitAccount) {
  const out = []
  const seen = new Set()
  const add = (value, forceAccountLike = false) => {
    const entry = candidateEntry(value)
    if (!entry.text) return
    const key = normalizeIdentity(entry.text)
    if (!key || seen.has(key)) return
    seen.add(key)
    out.push({ text: entry.text, accountLike: Boolean(forceAccountLike || entry.accountLike) })
  }
  if (explicitAccount) add(explicitAccount, true)
  for (const value of Array.isArray(snapshot?.candidates) ? snapshot.candidates : []) add(value)
  for (const value of Array.isArray(snapshot?.accountCandidates) ? snapshot.accountCandidates : []) add(value, true)
  return out.slice(0, CANDIDATE_LIMIT)
}

function explicitAccountOf(snapshot) {
  for (const field of ['account', 'accountName', 'currentAccount', 'actual', 'displayName', 'nickname', 'userName']) {
    const value = snapshot?.[field]
    if (typeof value === 'string' && cleanText(value, CANDIDATE_MAX_CHARS)) return cleanText(value, CANDIDATE_MAX_CHARS)
  }
  return null
}

function snapshotAccountKey(snapshot) {
  for (const field of ['accountKey', 'accountId', 'channelId', 'userId', 'uid', 'id']) {
    const value = snapshot?.[field]
    if (typeof value === 'string' || typeof value === 'number') {
      const text = trimText(value, 160)
      if (text) return text
    }
  }
  return null
}

function snapshotLoginRequired(snapshot) {
  if (snapshot?.loginRequired === true || snapshot?.needLogin === true) return true
  const state = String(snapshot?.loginState ?? snapshot?.loginStatus ?? '').toLowerCase()
  return ['login_required', 'login-required', 'required', 'logged_out', 'logged-out', 'expired'].includes(state)
}

function snapshotProbeError(snapshot) {
  const value = snapshot?.probeError ?? snapshot?.error
  if (!value) return ''
  if (typeof value === 'string') return cleanText(value, 300)
  if (isObject(value)) return cleanText(value.message ?? value.code ?? JSON.stringify(value), 300)
  return cleanText(value, 300)
}

/**
 * 把一次只读探测快照变成规范 record。
 *
 * 安全策略：只有 header/nav/avatar 候选命中预期才 verified；`snapshot.account`
 * 明确给出的其他账号可以判 mismatch；只有零散候选、没有明确账号时判
 * unavailable，不把候选里的任意文字猜成「实际账号」。
 */
export function recordFromProbe({
  platform, profileId = null, expected, snapshot, checkedAt, source = 'platform-page',
} = {}) {
  if (!isObject(snapshot)) throw new Error('recordFromProbe 需要探测快照 snapshot。')
  const platformName = trimText(platform ?? snapshot.platform, 60)
  if (!platformName) throw new Error('recordFromProbe 需要 platform。')
  const evidenceSource = source === 'manual' ? 'manual'
    : (source === 'platform-page' || source === 'platform') ? 'platform-page' : null
  if (!evidenceSource) throw new Error('source 只能是 platform-page 或 manual。')

  const profile = profileId ?? snapshot.profileId ?? null
  const exp = trimText(expected ?? snapshot.expected, 200)
  const when = checkedAtIso(checkedAt)
  const url = cleanText(snapshot.url ?? snapshot.href ?? '', 1000)
  const title = cleanText(snapshot.title ?? '', 200)
  const explicit = explicitAccountOf(snapshot)
  const entries = collectCandidates(snapshot, explicit)
  const candidateTexts = entries.map((entry) => entry.text)
  const accountKey = snapshotAccountKey(snapshot)

  const build = (status, { actual = null, matchedText = null, reason, accountKeyOverride } = {}) => ({
    platform: platformName,
    profileId: profile,
    expected: exp,
    actual: actual ? trimText(actual, 200) : null,
    accountKey: accountKeyOverride === undefined ? accountKey : (accountKeyOverride || null),
    status,
    reason,
    checkedAt: when,
    evidence: {
      source: evidenceSource,
      url,
      title,
      matchedText: matchedText ? trimText(matchedText, 200) : null,
      candidates: candidateTexts,
    },
  })

  if (snapshotLoginRequired(snapshot)) {
    const hint = cleanText(snapshot.loginReason ?? snapshot.loginHint ?? snapshot.loginMessage ?? '', 240)
    return build('login_required', {
      reason: hint ? `登录已失效或需要重新登录：${hint}` : '登录已失效或需要重新登录。',
    })
  }

  const probeError = snapshotProbeError(snapshot)
  if (probeError) {
    return build('unavailable', { reason: `身份探测失败：${probeError}` })
  }

  if (!exp || !normalizeIdentity(exp)) {
    return build('unavailable', {
      actual: explicit,
      reason: candidateTexts.length
        ? `尚未设置预期账号；已收集 ${candidateTexts.length} 个候选，请从候选中选择后再核实。`
        : '尚未设置预期账号；页面也没有读到账号候选。',
    })
  }

  if (explicit) {
    if (identityTextMatches(exp, explicit)) {
      return build('verified', {
        actual: explicit,
        matchedText: explicit,
        reason: `平台页面读到的账号「${explicit}」与预期一致。`,
      })
    }
    return build('mismatch', {
      actual: explicit,
      reason: `平台页面显示的账号「${explicit}」与预期「${exp}」不一致。`,
    })
  }

  const hit = entries.find((entry) => identityTextMatches(exp, entry.text))
  if (hit) {
    return build('verified', {
      actual: hit.text,
      matchedText: hit.text,
      reason: `平台页面读到的账号「${hit.text}」与预期一致。`,
    })
  }

  const otherAccount = entries.find((entry) => entry.accountLike)
  if (otherAccount) {
    return build('mismatch', {
      actual: otherAccount.text,
      reason: `平台页面显示的账号「${otherAccount.text}」与预期「${exp}」不一致。`,
    })
  }

  if (candidateTexts.length) {
    return build('unavailable', {
      reason: `页面候选没有命中预期账号「${exp}」，无法确认当前登录账号，请人工核对。`,
    })
  }
  return build('unavailable', { reason: '页面没有读到账号候选，无法确认当前登录账号，请人工核对。' })
}

/* ------------------------------------------------------------------ *
 * 解析 ego 输出
 * ------------------------------------------------------------------ */

const ANSI_ESCAPE = /\u001B\[[0-?]*[ -/]*[@-~]/gu

function isSnapshotLike(value) {
  if (!isObject(value)) return false
  return ['candidates', 'loginRequired', 'needLogin', 'loginState', 'loginStatus', 'url', 'title',
    'probeError', 'error', 'account', 'accountName', 'accountKey', 'expected', 'platform', 'profileId',
    'channelId', 'id'].some((key) => Object.prototype.hasOwnProperty.call(value, key))
}

function parseSnapshotText(text, label) {
  let parsed
  try {
    parsed = JSON.parse(text)
  } catch (error) {
    throw new Error(`${label} 的 JSON 无法解析：${error.message}`)
  }
  if (!isObject(parsed)) throw new Error(`${label} 不是 JSON 对象。`)
  if (!isSnapshotLike(parsed)) throw new Error(`${label} 不是身份探测快照（缺少 candidates / loginRequired / url 等字段）。`)
  return parsed
}

/**
 * 从 ego 的混合输出里找 `IDENTITY {json}` 协议行（取最后一条），
 * 找不到时退回最后一个 JSON 对象。畸形输出抛清晰错误，不猜。
 */
export function parseIdentityProbeOutput(output, { platform, profileId, expected, checkedAt = new Date().toISOString() } = {}) {
  if (output === undefined || output === null) throw new Error('身份探测没有输出，找不到 IDENTITY 行或 JSON。')
  const raw = String(output).replace(ANSI_ESCAPE, '').replace(/\r\n?/gu, '\n')
  if (!raw.trim()) throw new Error('身份探测没有输出，找不到 IDENTITY 行或 JSON。')
  const lines = raw.split('\n')

  let snapshot = null
  let protocolError = null
  for (let index = lines.length - 1; index >= 0; index -= 1) {
    const line = lines[index]
    // 这一行本身就是 JSON 快照（候选文本里可能恰好有 "IDENTITY {"），别当协议行。
    if (line.trimStart().startsWith('{')) continue
    if (!/(?:^|[^A-Za-z0-9_])IDENTITY\s+\{/u.test(line)) continue
    let cursor = 0
    let localError = null
    while ((cursor = line.indexOf('IDENTITY', cursor)) !== -1) {
      const rest = line.slice(cursor + 'IDENTITY'.length).trimStart()
      if (rest.startsWith('{')) {
        try {
          const parsed = JSON.parse(rest)
          if (isSnapshotLike(parsed)) { snapshot = parsed; break }
          localError = new Error('IDENTITY 后面的 JSON 不是身份探测快照。')
        } catch (error) {
          localError = error
        }
      }
      cursor += 'IDENTITY'.length
    }
    if (snapshot) break
    if (!protocolError) {
      protocolError = new Error(`身份探测输出里的 IDENTITY JSON 无法解析：${localError?.message || '不是有效 JSON 对象'}（${cleanText(line, 120)}）`)
    }
  }
  if (!snapshot && protocolError) throw protocolError

  if (!snapshot) {
    const trimmedAll = raw.trim()
    if (trimmedAll.startsWith('{') && trimmedAll.endsWith('}')) {
      try { snapshot = parseSnapshotText(trimmedAll, '身份探测输出') } catch { /* 不是整段 JSON，再找最后一行 */ }
    }
  }
  if (!snapshot) {
    let sawJson = false
    for (let index = lines.length - 1; index >= 0; index -= 1) {
      const line = lines[index].trim()
      if (!line.startsWith('{')) continue
      let parsed
      try { parsed = JSON.parse(line) } catch { continue }
      sawJson = true
      if (isSnapshotLike(parsed)) { snapshot = parsed; break }
    }
    if (!snapshot) {
      throw new Error(sawJson
        ? '最后一行 JSON 不是身份探测快照（缺少 candidates / loginRequired / url 等字段）。'
        : '没有找到身份探测输出：需要一行 "IDENTITY {json}"，或最后一行是探测快照 JSON。')
    }
  }

  const chosenPlatform = platform ?? snapshot.platform
  if (!chosenPlatform) throw new Error('解析身份探测输出需要 platform（或快照里带 platform）。')
  return recordFromProbe({
    platform: chosenPlatform,
    profileId: profileId ?? snapshot.profileId ?? null,
    expected: expected ?? snapshot.expected ?? '',
    snapshot,
    checkedAt,
    source: 'platform-page',
  })
}

/* ------------------------------------------------------------------ *
 * 人工核对记录
 * ------------------------------------------------------------------ */

/**
 * 用户在平台页面亲眼核对后写入的记录。必须同时给出预期、实际和核对时间；
 * 缺任何一项都直接报错，不会用默认值凑一个 verified。
 */
export function manualIdentityRecord(input = {}) {
  const arg = isObject(input) ? input : {}
  const platform = trimText(arg.platform, 60)
  if (!platform) throw new Error('人工核对记录需要 platform。')
  if (arg.expected === undefined || arg.expected === null || !normalizeIdentity(arg.expected)) {
    throw new Error('人工核对记录需要非空的预期账号 expected。')
  }
  if (arg.actual === undefined || arg.actual === null || !normalizeIdentity(arg.actual)) {
    throw new Error('人工核对记录需要非空的实际账号 actual。')
  }
  if (arg.checkedAt === undefined || arg.checkedAt === null || arg.checkedAt === '') {
    throw new Error('人工核对记录需要核对时间 checkedAt。')
  }
  const expected = trimText(arg.expected, 200)
  const actual = trimText(arg.actual, 200)
  const checkedAt = checkedAtIso(arg.checkedAt)
  const matched = identityTextMatches(expected, actual)
  const note = cleanText(arg.note ?? '', 200)
  const accountKey = trimText(arg.accountKey, 200) || null
  const reason = matched
    ? `用户已在平台页面人工核对，实际账号「${actual}」与预期一致。${note ? `备注：${note}` : ''}`
    : `用户人工核对的实际账号「${actual}」与预期「${expected}」不一致。${note ? `备注：${note}` : ''}`
  return {
    platform,
    profileId: arg.profileId ?? null,
    expected,
    actual,
    accountKey,
    status: matched ? 'verified' : 'mismatch',
    reason,
    checkedAt,
    evidence: {
      source: 'manual',
      url: cleanText(arg.url ?? '', 1000),
      title: cleanText(arg.title ?? '', 200),
      matchedText: matched ? actual : null,
      candidates: [actual],
    },
  }
}

/**
 * 便捷入口：用户此刻在页面上确认，checkedAt 默认取当前时间；显式传入时仍以
 * 传入时间为准。expected/actual 仍必须非空，其它规则与 manualIdentityRecord 相同。
 */
export function manualIdentityCheck(input = {}) {
  const arg = isObject(input) ? input : {}
  const checkedAt = arg.checkedAt === undefined || arg.checkedAt === null || arg.checkedAt === ''
    ? new Date().toISOString()
    : arg.checkedAt
  return manualIdentityRecord({ ...arg, checkedAt })
}

/* ------------------------------------------------------------------ *
 * 只读 ego 探测脚本
 * ------------------------------------------------------------------ */

function jsLiteral(value) {
  return JSON.stringify(value)
    .replace(/\u2028/gu, '\\u2028')
    .replace(/\u2029/gu, '\\u2029')
    .replace(/</gu, '\\u003c')
    .replace(/>/gu, '\\u003e')
    .replace(/&/gu, '\\u0026')
}

/**
 * 生成交给 `ego-browser nodejs` 的只读身份探测脚本。
 *
 * - 只 `goto` 并 `evaluate` 读取 header/nav/avatar 附近的可见文本，不点击、
 *   不上传、不填表、不调用平台写接口；结束时 `task.finish({ keep: [] })`。
 * - expected / profileId / URL 全部走一次 JSON 字面量注入，转义引号、换行、
 *   U+2028/U+2029 与 HTML 标签字符，用户输入不会成为可执行代码。
 * - 输出一条 `IDENTITY {json}` 协议行，交给 parseIdentityProbeOutput。
 */
export function buildIdentityProbeScript({
  platform, expected, profileId = null, homeUrl, channelUrl, spaceId = null,
} = {}) {
  const name = typeof platform === 'string' ? platform.trim() : ''
  if (!Object.prototype.hasOwnProperty.call(IDENTITY_HOME_URLS, name)) {
    throw new Error(`没有 ${name || '空'} 平台的账号身份探测。`)
  }
  let target = trimText(homeUrl, 2000)
  if (!target && name === 'youtube') target = trimText(channelUrl, 2000)
  if (!target) target = IDENTITY_HOME_URLS[name] || ''
  if (!target) throw new Error('YouTube 身份探测需要 channelUrl（频道地址）。')
  let parsed
  try { parsed = new URL(target) } catch { throw new Error(`身份探测的页面地址无效：${target}`) }
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') throw new Error('身份探测只支持 http(s) 页面地址。')

  const input = {
    platform: name,
    expected: expected === undefined || expected === null ? '' : String(expected).trim(),
    profileId: profileId === undefined || profileId === null || profileId === '' ? null : profileId,
    homeUrl: target,
    spaceId: spaceId === undefined ? null : spaceId,
  }
  return PROBE_SCRIPT.replace('@@INPUT@@', () => jsLiteral(input))
}

const PROBE_SCRIPT = String.raw`/**
 * 只读身份探测：打开平台创作后台或频道页，只读取页面上可见的账号候选。
 * 不点击发布/上传，不填写任何表单，不调用平台写接口；只做 page.goto、
 * page.evaluate，以及 B 站一次同源只读账号信息 GET。
 * 由 ego-browser nodejs 从 stdin 执行；协议行：IDENTITY <json>
 */
const { listTaskSpaces, taskSpace, claimTaskSpace, takeOverTaskSpace } = globalThis;
const INPUT = @@INPUT@@;
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function messageOf(error) {
  return error && error.message ? String(error.message) : String(error);
}

function emitIdentity(snapshot) {
  console.log("IDENTITY " + JSON.stringify(snapshot));
}

async function pickSpace() {
  const wanted = INPUT.spaceId;
  if (wanted !== null && wanted !== undefined && wanted !== "") {
    let entry = null;
    try {
      entry = (await listTaskSpaces()).find((space) => space.id === wanted);
    } catch (_) {}
    if (entry) {
      if (entry.ownership === "user") return await claimTaskSpace(wanted);
      if (entry.ownership === "agentDelegatedToUser") return await takeOverTaskSpace(wanted);
      return await taskSpace(wanted);
    }
  }
  const name = "identity probe " + INPUT.platform + " " + Date.now();
  return await taskSpace(name, INPUT.profileId ? { profileId: INPUT.profileId } : {});
}

async function openPage(task) {
  const pages = await task.pages();
  let page = pages && pages[0] ? pages[0] : null;
  if (!page && typeof task.adopt === "function") {
    const tabs = (await task.tabs()) || [];
    if (tabs[0] && tabs[0].page) page = await task.adopt(tabs[0].page);
  }
  if (!page && typeof task.newPage === "function") page = await task.newPage();
  if (!page) throw new Error("TaskSpace 没有可用页面。");
  return page;
}

async function settle(page) {
  for (let index = 0; index < 14; index += 1) {
    await sleep(600);
    try {
      const state = await page.evaluate(() => {
        const text = String((document.body && document.body.innerText) || "");
        return { ready: document.readyState || "", length: text.length };
      });
      if (state && state.ready === "complete" && state.length > 20) break;
    } catch (_) {}
  }
  await sleep(1200);
}

async function collect(page) {
  try {
    const value = await page.evaluate(async (platform) => {
      const norm = (value) => String(value == null ? "" : value)
        .normalize("NFKC")
        .replace(/\u200b|\u200c|\u200d|\ufeff/g, "")
        .replace(/\s+/g, " ")
        .trim();
      const STOP = /^(首页|首页推荐|创作中心|创作者中心|创作首页|返回首页|发布|发布视频|发布作品|发布笔记|上传|上传视频|投稿|内容管理|作品管理|笔记管理|稿件管理|数据中心|数据|数据分析|评论|评论管理|粉丝|粉丝管理|获赞|关注|消息|通知|私信|帮助|帮助中心|设置|账号|账号设置|账号管理|账号中心|我的账号|切换账号|退出账号|退出|退出登录|注销|登录|登录\/注册|登录注册|注册|搜索|更多|全部|菜单|个人中心|创作者服务|创作服务|服务市场|创作者学院|创作学院|反馈|关于我们|下载|下载客户端|客户端|直播|电商|课堂|学堂|活动|任务|会员|权益|合规|原创|创作平台|服务平台)$/;
      const BAD = /^[\d\s.,:：+\-/%（）()]+$/;
      const DATE = /^\d{4}[-/.年]\d{1,2}/;
      const AVATAR_WORDS = /^(头像|头像图片|用户头像|默认头像|个人头像|avatar|profile|user|账号头像)$/i;
      const out = [];
      const seen = new Set();
      const add = (value) => {
        const text = norm(value);
        if (!text || text.length < 2 || text.length > 40) return;
        if (STOP.test(text) || BAD.test(text) || DATE.test(text)) return;
        if (/^(Lv|LV|VIP|vip)[.\s\d]*$/.test(text)) return;
        if (AVATAR_WORDS.test(text)) return;
        const key = text.toLowerCase();
        if (seen.has(key)) return;
        seen.add(key);
        out.push(text);
      };
      const visible = (el) => {
        if (!el) return false;
        const rect = el.getBoundingClientRect();
        if (rect.width < 1 || rect.height < 1) return false;
        const style = window.getComputedStyle(el);
        return style.visibility !== "hidden" && style.display !== "none" && Number(style.opacity || "1") > 0;
      };
      const topLimit = 420;

      // 1) 语义 header/nav 里的最内层可见文字；只取叶子，不把整块导航拼成乱串。
      const navRoots = [...document.querySelectorAll('header, nav, [role="banner"], [role="navigation"]')];
      for (const root of navRoots) {
        const rootRect = root.getBoundingClientRect();
        if (rootRect.width < 8 || rootRect.height < 8 || rootRect.top > topLimit) continue;
        const leaves = [...root.querySelectorAll("*")].slice(0, 800);
        for (const el of leaves) {
          if (el.children.length > 0) continue;
          if (!visible(el)) continue;
          const rect = el.getBoundingClientRect();
          if (rect.top < 0 || rect.top > topLimit) continue;
          add(el.innerText || el.textContent || "");
        }
      }

      // 2) 顶部账号/昵称/头像相关节点；不扫正文，避免把视频标题当账号证据。
      // The real creator consoles use hashed name classes (抖音 name-_lSSDc,
      // 快手 user-info-name). Only extend the strong selectors for that
      // platform; never treat a page heading or video title as the account.
      const extraStrong = platform === "douyin" ? ', [class*="name-" i]'
        : platform === "kuaishou" ? ', [class*="user-info-name" i]'
          : platform === "xiaohongshu" ? ', [class*="name-box" i]' : '';
      // 抖音把账号名放在 <main> 里的页头区域；只有这个平台专用强选择器
      // 允许越过 main 排除，且仍受顶部区域与文字长度限制。
      const inMainAllowed = (el) => platform === "douyin" && /(?:^|\s)name-/i.test(String(el.className || ""));
      const strong = 'header [class*="nickname" i], header [class*="userName" i], header [class*="user-name" i], header [class*="username" i], header [class*="account" i], [class*="nickname" i], [class*="userName" i], [class*="user-name" i], [class*="username" i], [data-username], [data-user-name], [data-nickname], [data-account], [aria-label*="账号"], [aria-label*="用户"]' + extraStrong;
      for (const el of [...document.querySelectorAll(strong)].slice(0, 60)) {
        const rect = el.getBoundingClientRect();
        if (rect.width < 1 || rect.height < 1 || rect.top < 0 || rect.top > topLimit) continue;
        if (el.closest("main, article") && !inMainAllowed(el)) continue;
        add(el.getAttribute("aria-label") || el.getAttribute("title") || el.innerText || el.textContent || "");
        for (const img of el.querySelectorAll ? el.querySelectorAll("img[alt], img[title]") : []) {
          add(img.getAttribute("alt") || img.getAttribute("title") || "");
        }
      }
      const avatarSelectors = 'img[class*="avatar" i], [class*="avatar" i] img, header img[alt], header img[title], nav img[alt], nav img[title], [role="banner"] img[alt], [role="banner"] img[title]';
      for (const img of [...document.querySelectorAll(avatarSelectors)].slice(0, 60)) {
        const rect = img.getBoundingClientRect();
        if (rect.width < 12 || rect.height < 12 || rect.top < 0 || rect.top > topLimit + 80) continue;
        add(img.getAttribute("alt") || img.getAttribute("title") || "");
      }
      for (const img of [...document.querySelectorAll("img[alt], img[title]")].filter((item) => {
        const cls = String(item.className || "");
        if (!/avatar|portrait|head|user|account/i.test(cls)) return false;
        const rect = item.getBoundingClientRect();
        return rect.width >= 12 && rect.height >= 12 && rect.top >= 0 && rect.top <= topLimit + 80;
      }).slice(0, 30)) {
        add(img.getAttribute("alt") || img.getAttribute("title") || "");
      }

      // 账号名只信强账号选择器；不强求，读不到就让 host 走 unavailable。
      const accountNodes = [...document.querySelectorAll('[class*="nickname" i], [class*="userName" i], [class*="user-name" i], [class*="username" i], [data-username], [data-user-name], [data-nickname]' + extraStrong)];
      const accountTexts = [];
      for (const el of accountNodes.slice(0, 20)) {
        const rect = el.getBoundingClientRect();
        if (rect.width < 1 || rect.height < 1 || rect.top < 0 || rect.top > topLimit) continue;
        if (el.closest("main, article") && !inMainAllowed(el)) continue;
        const text = norm(el.innerText || el.textContent || el.getAttribute("aria-label") || "");
        if (!text || text.length < 2 || text.length > 40) continue;
        if (STOP.test(text) || BAD.test(text) || DATE.test(text)) continue;
        if (!accountTexts.includes(text)) accountTexts.push(text);
      }
      // WeChat's account name sits in the bottom sidebar footer, outside the
      // top 420px where the generic selectors look. Its own account-info node
      // is unambiguous (diagnosed on the real creator page 2026-12-17).
      if (platform === "wechat") {
        for (const el of [...document.querySelectorAll('[class*="account-info" i]')].slice(0, 8)) {
          if (!visible(el)) continue;
          const text = norm(el.innerText || el.textContent || "");
          if (text && text.length >= 2 && text.length <= 40 && !STOP.test(text) && !BAD.test(text)) {
            add(text);
            if (!accountTexts.includes(text)) accountTexts.push(text);
          }
        }
      }
      // YouTube Studio's channel label lives in the left drawer; "我的频道"
      // is the label, the remaining line is the channel name. The stable key
      // is already taken from /channel/UC... in the URL.
      if (platform === "youtube") {
        const label = document.querySelector("#entity-label-container");
        if (label) {
          const lines = String(label.innerText || "").split(/\n+/).map(norm).filter(Boolean).filter((text) => text !== "我的频道");
          const text = lines.length ? lines[lines.length - 1] : "";
          if (text && text.length >= 2 && text.length <= 80 && !STOP.test(text) && !BAD.test(text)) {
            add(text);
            if (!accountTexts.includes(text)) accountTexts.push(text);
          }
        }
      }
      // Bilibili's creator header hides the uname behind an avatar popover;
      // its own same-origin nav endpoint is the reliable readback (GET only).
      let platformAccount = null;
      let platformKey = null;
      if (platform === "bilibili") {
        try {
          const response = await fetch("https://api.bilibili.com/x/web-interface/nav", { credentials: "include" });
          const data = await response.json();
          if (data && data.code === 0 && data.data && data.data.isLogin && data.data.uname) {
            platformAccount = norm(data.data.uname);
            platformKey = data.data.mid == null ? null : String(data.data.mid);
            if (platformAccount) add(platformAccount);
          }
        } catch (_) {}
      }
      const account = platformAccount || (accountTexts.length === 1 ? accountTexts[0] : null);

      // 3) 登录失效线索：URL 指向认证页，或出现明确的登录提示；「退出登录」不算。
      const url = location.href;
      const title = document.title || "";
      const bodyText = String((document.body && document.body.innerText) || "").slice(0, 30000);
      const urlHit = /passport|accounts\.google\.com|youtube\.com\/signin|\/(?:login|signin|sign-in)(?:[/?#.]|$)|oauth2?\//i.test(url);
      const textHit = /(扫码登录|手机号登录|验证码登录|请先登录|请登录|登录已失效|登录失效|重新登录|立即登录|账号登录|未登录|登录后(?:继续|即可|查看|使用|可)|Sign in to|Sign in|Log in|登录\s*[\/|｜]\s*注册)/i.exec(bodyText);
      const titleHit = /(登录|Sign in|Log in)/i.exec(title);
      let loginRequired = false;
      let loginReason = null;
      if (urlHit) {
        loginRequired = true;
        loginReason = "URL 指向登录页：" + url;
      } else if (textHit) {
        loginRequired = true;
        loginReason = "页面提示：" + textHit[0];
      } else if (titleHit) {
        loginRequired = true;
        loginReason = "页面标题：" + titleHit[0];
      }

      // 4) 账号稳定 ID：只从 URL / meta / 明确 data 属性读，读不到就是 null。
      let accountKey = null;
      try {
        accountKey = platformKey || null;
        if (!accountKey && platform === "douyin") {
          const m = bodyText.match(/抖音号[：:]\s*([A-Za-z0-9._-]{2,80})/u);
          if (m) accountKey = m[1];
        }
        if (!accountKey && platform === "xiaohongshu") {
          const m = bodyText.match(/小红书账号[：:]\s*([0-9A-Za-z._-]{3,80})/u);
          if (m) accountKey = m[1];
        }
        const pathMatch = location.pathname.match(/\/channel\/(UC[0-9A-Za-z_-]{10,})/);
        if (pathMatch) accountKey = pathMatch[1];
        if (!accountKey) {
          const query = new URLSearchParams(location.search);
          for (const key of ["channelId", "channel_id", "userId", "user_id", "uid", "mid"]) {
            const value = query.get(key);
            if (value && /^[\w.-]{3,80}$/.test(value)) { accountKey = value; break; }
          }
        }
        if (!accountKey) {
          const meta = document.querySelector('meta[name="channelId"], meta[property="og:channel_id"], meta[name="userId"], meta[name="uid"]');
          if (meta) {
            const content = norm(meta.getAttribute("content") || "");
            if (content && /^[\w.-]{3,80}$/.test(content)) accountKey = content;
          }
        }
        if (!accountKey) {
          const holder = document.querySelector("[data-channel-id], [data-user-id], [data-account-id]");
          if (holder) {
            const value = norm(holder.getAttribute("data-channel-id") || holder.getAttribute("data-user-id") || holder.getAttribute("data-account-id") || "");
            if (value && /^[\w.-]{3,80}$/.test(value)) accountKey = value;
          }
        }
      } catch (_) {}

      return {
        url: url,
        title: title,
        candidates: out.slice(0, 40),
        account: account,
        accountKey: accountKey,
        loginRequired: loginRequired,
        loginReason: loginReason,
      };
    }, INPUT.platform);
    return value && typeof value === "object" ? value : {};
  } catch (error) {
    return { error: messageOf(error), candidates: [] };
  }
}

const BASE = {
  platform: INPUT.platform,
  profileId: INPUT.profileId,
  expected: INPUT.expected,
  url: "",
  title: "",
  candidates: [],
  account: null,
  accountKey: null,
  loginRequired: false,
  loginReason: null,
  capturedAt: null,
};

(async () => {
  let task = null;
  let snapshot = BASE;
  try {
    task = await pickSpace();
    const page = await openPage(task);
    await page.goto(INPUT.homeUrl, { timeout: 90000 });
    await settle(page);
    let collected = await collect(page);
    if (collected && !collected.error && !collected.loginRequired &&
        (!Array.isArray(collected.candidates) || collected.candidates.length === 0)) {
      await sleep(2500);
      collected = await collect(page);
    }
    if (!collected || collected.error) {
      snapshot = Object.assign({}, BASE, { probeError: (collected && collected.error) || "页面没有返回可用的身份快照。" });
    } else {
      snapshot = Object.assign({}, BASE, {
        url: collected.url || "",
        title: collected.title || "",
        candidates: Array.isArray(collected.candidates) ? collected.candidates : [],
        account: collected.account || null,
        accountKey: collected.accountKey || null,
        loginRequired: Boolean(collected.loginRequired),
        loginReason: collected.loginReason || null,
        capturedAt: new Date().toISOString(),
      });
    }
  } catch (error) {
    snapshot = Object.assign({}, BASE, { probeError: messageOf(error) });
  } finally {
    try { emitIdentity(snapshot); } catch (_) {}
    if (task) {
      try {
        await task.finish({ keep: [] });
      } catch (error) {
        console.log("CLEANUP_FAILED " + messageOf(error));
      }
    }
  }
})().catch((error) => {
  try { emitIdentity(Object.assign({}, BASE, { probeError: messageOf(error) })); } catch (_) {}
});
`

export { GATE_STATUSES }
