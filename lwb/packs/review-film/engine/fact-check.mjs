/**
 * Sentence-level fact checking.
 *
 * `numbers.mjs` asks "does a sentence that states a statistic name a source?".
 * This module answers the next question: "does the number actually match a
 * value in the fact table, and which fact key does it cite?"
 *
 * It is pure: the caller supplies the script rows and the computed facts (plus
 * the raw facts JSON only for `compare` aliases). There is no IO, no clock and
 * no randomness, so the result is deterministic for a given input.
 *
 * The extractor understands Arabic numerals (with thousands separators and
 * optional decimals), `%`, `万`/`亿` magnitudes, common units, ranges and
 * approximate / comparison wording. It deliberately refuses to guess: ranges
 * and approximations never become `mismatch`, malformed numbers and Chinese
 * numerals become `needs-review`, and a value that matches no fact is
 * `no-source`. A `mismatch` needs a concrete fact to bind to: either the same
 * unit plus a qualifier mentioned in the sentence (`合计`, `重试`, ...), or
 * the only fact of that unit kind. A lone percentage with no qualifier is
 * only `needs-review` because "快了 20%" may describe a different ratio than
 * the one `compare` happens to store.
 *
 * Per-sentence statuses:
 *
 *   ok            every numeric claim matches at least one fact value
 *   no-source     a readable claim cannot be tied to any fact value
 *   mismatch      a claim is tied to a concrete fact and its value differs
 *   needs-review  the claim or its scope is too ambiguous to judge safely
 *   no-number     the sentence makes no checkable numeric claim
 */

import { classifyNumberText } from './numbers.mjs'

/* ------------------------------------------------------------------ units */

const SCALE_FACTORS = {
  万亿: 1e12,
  千亿: 1e11,
  百亿: 1e10,
  十亿: 1e9,
  千万: 1e7,
  百万: 1e6,
  十万: 1e5,
  万: 1e4,
  亿: 1e8,
}
const SCALE_SOURCE = '万亿|千亿|百亿|十亿|千万|百万|十万|万|亿'
const SCALE_RE = new RegExp(`^(?:${SCALE_SOURCE})`, 'u')

const RAW_UNITS = [
  // percentage
  ['个百分点', { dimension: 'percent', factor: 1, unit: '%' }],
  ['百分比', { dimension: 'percent', factor: 1, unit: '%' }],
  ['%', { dimension: 'percent', factor: 1, unit: '%' }],
  ['％', { dimension: 'percent', factor: 1, unit: '%' }],
  // tokens
  ['tokens', { dimension: 'tokens', factor: 1, unit: 'tokens' }],
  ['token', { dimension: 'tokens', factor: 1, unit: 'tokens' }],
  ['词元', { dimension: 'tokens', factor: 1, unit: 'tokens' }],
  // money
  ['人民币', { dimension: 'cost', factor: 1, unit: '元', currency: 'CNY' }],
  ['元', { dimension: 'cost', factor: 1, unit: '元', currency: 'CNY' }],
  ['块', { dimension: 'cost', factor: 1, unit: '元', currency: 'CNY' }],
  ['rmb', { dimension: 'cost', factor: 1, unit: '元', currency: 'CNY' }],
  ['美元', { dimension: 'cost', factor: 1, unit: '美元', currency: 'USD' }],
  ['usd', { dimension: 'cost', factor: 1, unit: '美元', currency: 'USD' }],
  // time
  ['毫秒', { dimension: 'duration', factor: 0.001, unit: '秒' }],
  ['milliseconds', { dimension: 'duration', factor: 0.001, unit: '秒' }],
  ['millisecond', { dimension: 'duration', factor: 0.001, unit: '秒' }],
  ['ms', { dimension: 'duration', factor: 0.001, unit: '秒' }],
  ['分钟', { dimension: 'duration', factor: 60, unit: '秒' }],
  ['minutes', { dimension: 'duration', factor: 60, unit: '秒' }],
  ['minute', { dimension: 'duration', factor: 60, unit: '秒' }],
  ['mins', { dimension: 'duration', factor: 60, unit: '秒' }],
  ['min', { dimension: 'duration', factor: 60, unit: '秒' }],
  ['个月', { dimension: 'duration', factor: 30 * 86400, unit: '秒' }],
  ['小时', { dimension: 'duration', factor: 3600, unit: '秒' }],
  ['hours', { dimension: 'duration', factor: 3600, unit: '秒' }],
  ['hour', { dimension: 'duration', factor: 3600, unit: '秒' }],
  ['hrs', { dimension: 'duration', factor: 3600, unit: '秒' }],
  ['hr', { dimension: 'duration', factor: 3600, unit: '秒' }],
  ['秒钟', { dimension: 'duration', factor: 1, unit: '秒' }],
  ['秒', { dimension: 'duration', factor: 1, unit: '秒' }],
  ['seconds', { dimension: 'duration', factor: 1, unit: '秒' }],
  ['second', { dimension: 'duration', factor: 1, unit: '秒' }],
  ['secs', { dimension: 'duration', factor: 1, unit: '秒' }],
  ['sec', { dimension: 'duration', factor: 1, unit: '秒' }],
  ['s', { dimension: 'duration', factor: 1, unit: '秒' }],
  ['天', { dimension: 'duration', factor: 86400, unit: '秒' }],
  ['日', { dimension: 'duration', factor: 86400, unit: '秒' }],
  ['days', { dimension: 'duration', factor: 86400, unit: '秒' }],
  ['day', { dimension: 'duration', factor: 86400, unit: '秒' }],
  ['年', { dimension: 'duration', factor: 365 * 86400, unit: '秒' }],
  ['years', { dimension: 'duration', factor: 365 * 86400, unit: '秒' }],
  ['year', { dimension: 'duration', factor: 365 * 86400, unit: '秒' }],
  ['月', { dimension: 'duration', factor: 30 * 86400, unit: '秒' }],
  ['months', { dimension: 'duration', factor: 30 * 86400, unit: '秒' }],
  ['month', { dimension: 'duration', factor: 30 * 86400, unit: '秒' }],
  ['星期', { dimension: 'duration', factor: 7 * 86400, unit: '秒' }],
  ['周', { dimension: 'duration', factor: 7 * 86400, unit: '秒' }],
  ['weeks', { dimension: 'duration', factor: 7 * 86400, unit: '秒' }],
  ['week', { dimension: 'duration', factor: 7 * 86400, unit: '秒' }],
  // counting units. They are descriptive, so a count claim can match any
  // unit-less fact by value, but never a token / cost / percentage fact.
  ['次', { dimension: 'count', factor: 1, unit: '次' }],
  ['倍', { dimension: 'count', factor: 1, unit: '倍' }],
  ['名', { dimension: 'count', factor: 1, unit: '名' }],
  ['个', { dimension: 'count', factor: 1, unit: '个' }],
  ['题', { dimension: 'count', factor: 1, unit: '题' }],
  ['条', { dimension: 'count', factor: 1, unit: '条' }],
  ['章', { dimension: 'count', factor: 1, unit: '章' }],
  ['句', { dimension: 'count', factor: 1, unit: '句' }],
  ['轮', { dimension: 'count', factor: 1, unit: '轮' }],
  ['位', { dimension: 'count', factor: 1, unit: '位' }],
  ['台', { dimension: 'count', factor: 1, unit: '台' }],
  ['款', { dimension: 'count', factor: 1, unit: '款' }],
  ['人', { dimension: 'count', factor: 1, unit: '人' }],
  ['件', { dimension: 'count', factor: 1, unit: '件' }],
  ['张', { dimension: 'count', factor: 1, unit: '张' }],
  ['套', { dimension: 'count', factor: 1, unit: '套' }],
  ['层', { dimension: 'count', factor: 1, unit: '层' }],
  ['代', { dimension: 'count', factor: 1, unit: '代' }],
  ['核', { dimension: 'count', factor: 1, unit: '核' }],
  ['路', { dimension: 'count', factor: 1, unit: '路' }],
  ['帧', { dimension: 'count', factor: 1, unit: '帧' }],
  ['字', { dimension: 'count', factor: 1, unit: '字' }],
  ['页', { dimension: 'count', factor: 1, unit: '页' }],
  ['集', { dimension: 'count', factor: 1, unit: '集' }],
  ['季', { dimension: 'count', factor: 1, unit: '季' }],
  ['期', { dimension: 'count', factor: 1, unit: '期' }],
  ['分', { dimension: 'count', factor: 1, unit: '分' }],
]

const UNIT_SPECS = RAW_UNITS
  .map(([text, def]) => ({ text: text.toLowerCase(), ...def }))
  .sort((a, b) => b.text.length - a.text.length)

/** Longest-match unit at `index`, with an ASCII word-boundary guard. */
function readUnit(source, index) {
  const rest = source.slice(index)
  if (!rest) return null
  for (const spec of UNIT_SPECS) {
    if (rest.length < spec.text.length) continue
    const candidate = rest.slice(0, spec.text.length)
    if (candidate.toLowerCase() !== spec.text) continue
    const next = rest[spec.text.length]
    if (/[a-z]/u.test(spec.text) && next && /[a-z]/u.test(next)) continue
    return { ...spec, raw: candidate, length: spec.text.length }
  }
  return null
}

/* ---------------------------------------------------------------- masks */

// Spans we never read as numeric claims: dates, times, versions, identifiers,
// ordinals and "0 号" style labels. Order inside the list does not matter.
const IGNORE_PATTERNS = [
  /https?:\/\/[^\s，。；、）)]+/giu,
  /\d{4}\s*[-/.]\s*\d{1,2}\s*[-/.]\s*\d{1,2}/gu,
  /\d{4}\s*年(?:\s*\d{1,2}\s*月(?:\s*\d{1,2}\s*[日号])?)?/gu,
  /\d{4}\s*[-–—~～至到]\s*\d{4}\s*年/gu,
  /\d{1,2}\s*月\s*\d{1,2}\s*[日号]/gu,
  /\d{1,2}\s*\/\s*\d{1,2}/gu,
  /\b\d{1,2}:\d{2}(?::\d{2})?\b/gu,
  /\bv?\d+(?:\.\d+){2,}\b/giu,
  /[A-Za-z][A-Za-z0-9._-]*\d[A-Za-z0-9._-]*/gu,
  /第\s*\d+(?:\.\d+)?\s*(?:章|节|题|轮|期|步|名|位|条|个|次|号|季|集|版|组|页|行|段)?/gu,
  /\d+(?:\.\d+)?\s*号/gu,
]

function ignoredSpans(source) {
  const spans = []
  for (const pattern of IGNORE_PATTERNS) {
    pattern.lastIndex = 0
    for (const match of source.matchAll(pattern)) {
      if (!match[0]) continue
      spans.push([match.index, match.index + match[0].length])
    }
  }
  return spans
}

function overlaps(spans, start, end) {
  return spans.some(([from, to]) => start < to && end > from)
}

function maskSpans(source, spans) {
  const sorted = [...spans].sort((a, b) => a[0] - b[0])
  let output = ''
  let cursor = 0
  for (const [start, end] of sorted) {
    if (start > cursor) output += source.slice(cursor, start)
    output += ' '
    cursor = Math.max(cursor, end)
  }
  return output + source.slice(cursor)
}

/* ------------------------------------------------------------- tokenizer */

const DIGITS_RE = /^\d[\d,]*(?:\.\d+)?/u
const NUMBER_START_RE = /\d[\d,]*(?:\.\d+)?/gu

function skipSpace(source, index) {
  let cursor = index
  while (cursor < source.length && /\s/u.test(source[cursor])) cursor += 1
  return cursor
}

/**
 * Read one numeric token starting at `digitIndex`:
 * `[sign][currency]digits[,digits][.digits] [scale] [unit]`.
 * The sign/currency prefix is only examined when `allowPrefix` is true.
 */
function readTokenAt(source, digitIndex, options = {}) {
  const { allowPrefix = true } = options
  const digitMatch = DIGITS_RE.exec(source.slice(digitIndex))
  if (!digitMatch) return null
  const digits = digitMatch[0]

  let start = digitIndex
  let sign = 1
  let currency = null
  if (allowPrefix) {
    const beforeCurrency = source[start - 1]
    if (beforeCurrency === '¥' || beforeCurrency === '￥' || beforeCurrency === '$') {
      currency = beforeCurrency === '$' ? 'USD' : 'CNY'
      start -= 1
    }
    const signChar = source[start - 1]
    if (signChar === '-' || signChar === '−' || signChar === '+') {
      const prior = source[start - 2]
      // A hyphen right after a digit is a range/dash, not a negative sign.
      if (!(signChar === '-' && prior !== undefined && /\d/u.test(prior))) {
        sign = signChar === '+' ? 1 : -1
        start -= 1
      }
    }
  }

  let cursor = skipSpace(source, digitIndex + digits.length)
  let scale = null
  const scaleMatch = SCALE_RE.exec(source.slice(cursor))
  if (scaleMatch) {
    scale = scaleMatch[0]
    cursor += scale.length
  }
  let unit = null
  let end = cursor
  const unitStart = skipSpace(source, cursor)
  const unitHit = readUnit(source, unitStart)
  if (unitHit) {
    unit = unitHit
    end = unitStart + unitHit.length
  } else if (scale) {
    end = cursor
  } else {
    end = digitIndex + digits.length
  }

  const intPart = digits.split('.')[0]
  const malformed = digits.includes(',') && !/^\d{1,3}(?:,\d{3})+$/u.test(intPart)

  return {
    start,
    end,
    digits,
    sign,
    currency,
    scale,
    unit,
    malformed,
    text: source.slice(start, end),
  }
}

/** Resolve a token (possibly inheriting scale/unit from a range partner). */
function resolveEndpoint(token, peer) {
  const scale = token.scale ?? peer?.scale ?? null
  const unit = token.unit ?? peer?.unit ?? null
  const currency = token.currency ?? peer?.currency ?? null
  const scaleFactor = scale ? SCALE_FACTORS[scale] : 1
  const factor = unit?.factor ?? 1
  const unitCurrency = unit?.currency ?? null
  const dimension = unit?.dimension ?? (currency ? 'cost' : 'plain')
  const unitLabel = unit?.unit ?? (currency ? (currency === 'USD' ? '美元' : '元') : null)
  const clean = token.digits.replace(/,/gu, '')
  const decimals = clean.includes('.') ? clean.split('.')[1].length : 0
  const mantissa = Number(clean)
  const displayMagnitude = token.sign * mantissa * scaleFactor
  const displayPrecision = (10 ** -decimals) * scaleFactor
  return {
    dimension,
    factor,
    unit: unitLabel,
    unitText: token.unit?.raw ?? peer?.unit?.raw ?? (currency ? unitLabel : null),
    currency: unitCurrency ?? currency ?? null,
    displayValue: displayMagnitude,
    displayPrecision,
    value: displayMagnitude * factor,
    precision: displayPrecision * factor,
    malformed: token.malformed,
  }
}

/* ------------------------------------------------------- context wording */

const APPROX_PREFIX = /(?:大约|约合|约为|约有|大概|将近|接近|近乎|差不多|约|近)$/u
const APPROX_SUFFIX = /^(?:左右|上下|多|余|出头|开外)/u
const COMPARE_PREFIX = [
  ['gt', /(?:超过|多于|高于|大于|逾|不止|突破)$/u],
  ['gte', /(?:至少|最少|不少于|不低于|达到|达)$/u],
  ['lt', /(?:不到|少于|低于|小于|不足|未达|不及)$/u],
  ['lte', /(?:最多|至多|不超过|不高于)$/u],
]
const COMPARE_SUFFIX = [
  ['gte', /^(?:以上)/u],
  ['lte', /^(?:以下|以内)/u],
]
const APPROX_FALSE_PREFIX = /(?:预约|约束|约定|合约|节约|制约|条约|最近|附近)$/u

function contextFlags(source, start, end) {
  const before = source.slice(Math.max(0, start - 10), start).replace(/\s+$/u, '')
  const after = source.slice(end, end + 6)
  let comparison = null
  let approximate = false
  let rest = before
  for (const [mode, pattern] of COMPARE_PREFIX) {
    if (pattern.test(before)) {
      comparison = mode
      rest = before.replace(pattern, '')
      break
    }
  }
  if (!comparison) {
    for (const [mode, pattern] of COMPARE_SUFFIX) {
      if (pattern.test(after)) {
        comparison = mode
        break
      }
    }
  }
  if (!comparison) {
    const approx = APPROX_PREFIX.exec(before)
    if (approx && !(approx[0] === '约' && APPROX_FALSE_PREFIX.test(before)) && !(approx[0] === '近' && /(?:最近|附近)$/u.test(before))) {
      approximate = true
    }
    if (APPROX_SUFFIX.test(after)) approximate = true
  }
  return { comparison, approximate }
}

/* --------------------------------------------------------------- scan */

function claimFromSingle(token, source) {
  const endpoint = resolveEndpoint(token, null)
  const { comparison, approximate } = contextFlags(source, token.start, token.end)
  return {
    start: token.start,
    end: token.end,
    text: source.slice(token.start, token.end),
    kind: 'number',
    dimension: endpoint.dimension,
    unit: endpoint.unit,
    unitText: endpoint.unitText,
    currency: endpoint.currency,
    value: endpoint.value,
    low: null,
    high: null,
    displayValue: endpoint.displayValue,
    displayLow: null,
    displayHigh: null,
    precision: endpoint.precision,
    displayPrecision: endpoint.displayPrecision,
    lowPrecision: null,
    highPrecision: null,
    displayLowPrecision: null,
    displayHighPrecision: null,
    approximate,
    comparison,
    malformed: false,
  }
}

function ambiguousClaim(source, start, end, reason) {
  return {
    start,
    end,
    text: source.slice(start, end),
    kind: 'ambiguous',
    dimension: 'plain',
    unit: null,
    unitText: null,
    currency: null,
    value: null,
    low: null,
    high: null,
    displayValue: null,
    displayLow: null,
    displayHigh: null,
    precision: null,
    displayPrecision: null,
    lowPrecision: null,
    highPrecision: null,
    displayLowPrecision: null,
    displayHighPrecision: null,
    approximate: false,
    comparison: null,
    malformed: true,
    reason,
  }
}

function claimFromRange(first, second, source) {
  const start = first.start
  const end = second.end
  if (first.malformed || second.malformed) return ambiguousClaim(source, start, end, '千分位写法不规范')

  const left = resolveEndpoint(first, second)
  const right = resolveEndpoint(second, first)
  if (left.dimension !== right.dimension || (left.currency ?? null) !== (right.currency ?? null)) {
    return ambiguousClaim(source, start, end, '区间两端的单位不一致')
  }
  const lowEndpoint = left.value <= right.value ? left : right
  const highEndpoint = left.value <= right.value ? right : left
  const displayLowEndpoint = left.displayValue <= right.displayValue ? left : right
  const displayHighEndpoint = left.displayValue <= right.displayValue ? right : left
  const { approximate } = contextFlags(source, start, end)
  return {
    start,
    end,
    text: source.slice(start, end),
    kind: 'range',
    dimension: left.dimension,
    unit: left.unit,
    unitText: left.unitText,
    currency: left.currency,
    value: null,
    low: lowEndpoint.value,
    high: highEndpoint.value,
    displayValue: null,
    displayLow: displayLowEndpoint.displayValue,
    displayHigh: displayHighEndpoint.displayValue,
    precision: null,
    displayPrecision: null,
    lowPrecision: lowEndpoint.precision,
    highPrecision: highEndpoint.precision,
    displayLowPrecision: displayLowEndpoint.displayPrecision,
    displayHighPrecision: displayHighEndpoint.displayPrecision,
    approximate,
    comparison: null,
    malformed: false,
  }
}

/** Scan a sentence and return claims plus the spans that were masked out. */
function scanClaims(text) {
  const source = String(text ?? '')
  const ignored = ignoredSpans(source)
  const claims = []
  let from = 0
  while (from < source.length) {
    NUMBER_START_RE.lastIndex = from
    const match = NUMBER_START_RE.exec(source)
    if (!match) break
    const digitIndex = match.index
    const digitEnd = digitIndex + match[0].length
    if (overlaps(ignored, digitIndex, digitEnd)) {
      from = digitEnd
      continue
    }

    const token = readTokenAt(source, digitIndex)
    if (!token || overlaps(ignored, token.start, token.end)) {
      from = digitEnd
      continue
    }

    let claim = null
    let consumedEnd = token.end
    const afterToken = skipSpace(source, token.end)
    const connector = /^[–—~～\-至到]/u.exec(source.slice(afterToken))
    if (connector) {
      const secondStart = skipSpace(source, afterToken + connector[0].length)
      if (/^\d/u.test(source[secondStart] ?? '')) {
        const second = readTokenAt(source, secondStart, { allowPrefix: false })
        if (second && !overlaps(ignored, second.start, second.end) && !overlaps(ignored, token.start, second.end)) {
          claim = claimFromRange(token, second, source)
          consumedEnd = second.end
        }
      }
    }
    if (!claim) {
      claim = token.malformed
        ? ambiguousClaim(source, token.start, token.end, '千分位写法不规范')
        : claimFromSingle(token, source)
    }
    claims.push(claim)
    from = Math.max(consumedEnd, digitIndex + 1)
  }
  return { claims, ignored }
}

/* ---------------------------------------------------------- fact entries */

function parseFactNumber(value) {
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) return null
    const text = String(value)
    if (/e/iu.test(text)) return { numeric: value, precision: 1 }
    const decimals = text.includes('.') ? text.split('.')[1].length : 0
    return { numeric: value, precision: 10 ** -decimals }
  }
  if (typeof value !== 'string') return null
  const raw = value.trim().replace(/,/gu, '')
  const match = /^([+-]?)(\d+(?:\.\d+)?)\s*(万亿|千亿|百亿|十亿|千万|百万|十万|万|亿)?\s*([%％])?$/u.exec(raw)
  if (!match) return null
  const decimals = match[2].includes('.') ? match[2].split('.')[1].length : 0
  const scale = match[3] ? SCALE_FACTORS[match[3]] : 1
  const sign = match[1] === '-' ? -1 : 1
  return { numeric: sign * Number(match[2]) * scale, precision: (10 ** -decimals) * scale }
}

function qualifierOf(key) {
  const parts = String(key).split('.')
  return parts.length > 1 ? parts.slice(0, -1).join('.') : key
}

/** How a fact key names its dimension. `.diff` is handled in a second pass. */
function factShape(key) {
  const lower = String(key).toLowerCase()
  const parts = String(key).split('.')
  const suffix = parts.length > 1 ? parts[parts.length - 1].toLowerCase() : ''
  if (suffix === 'tokens') return { dimension: 'tokens', factor: 1, unit: 'tokens', nativeUnit: 'tokens', currency: null }
  if (suffix === 'cost') return { dimension: 'cost', factor: 1, unit: '元', nativeUnit: '元', currency: 'CNY' }
  if (suffix === 'pct') return { dimension: 'percent', factor: 1, unit: '%', nativeUnit: '%', currency: null }
  if (suffix === 'seconds') return { dimension: 'duration', factor: 1, unit: '秒', nativeUnit: '秒', currency: null }
  if (suffix === 'diff') return null
  if (/token|词元/u.test(lower)) return { dimension: 'tokens', factor: 1, unit: 'tokens', nativeUnit: 'tokens', currency: null }
  if (/cost|price|budget|费用|成本|价格|单价|花费|预算/u.test(lower)) {
    return { dimension: 'cost', factor: 1, unit: '元', nativeUnit: '元', currency: 'CNY' }
  }
  if (/pct|percent|百分比|占比|比率|率/u.test(lower)) return { dimension: 'percent', factor: 1, unit: '%', nativeUnit: '%', currency: null }
  if (/seconds?|毫秒|秒/u.test(lower)) return { dimension: 'duration', factor: 1, unit: '秒', nativeUnit: '秒', currency: null }
  if (/minutes?|分钟/u.test(lower)) return { dimension: 'duration', factor: 60, unit: '秒', nativeUnit: '分钟', currency: null }
  if (/hours?|小时/u.test(lower)) return { dimension: 'duration', factor: 3600, unit: '秒', nativeUnit: '小时', currency: null }
  return { dimension: 'plain', factor: 1, unit: null, currency: null }
}

function makeEntry(key, rawValue, parsed, shape, order) {
  return {
    key,
    rawValue,
    rawNumeric: parsed.numeric,
    rawPrecision: parsed.precision,
    value: parsed.numeric * shape.factor,
    precision: parsed.precision * shape.factor,
    factor: shape.factor,
    dimension: shape.dimension,
    unit: shape.unit,
    nativeUnit: shape.nativeUnit ?? null,
    currency: shape.currency ?? null,
    qualifier: qualifierOf(key),
    aliases: new Set([qualifierOf(key)]),
    order,
  }
}

function buildFactEntries(facts, rawFacts = {}) {
  if (facts === null || typeof facts !== 'object' || Array.isArray(facts)) return []
  const entries = []
  const diffs = []
  let order = 0
  for (const [key, rawValue] of Object.entries(facts)) {
    const parsed = parseFactNumber(rawValue)
    if (!parsed) continue
    const shape = factShape(key)
    if (shape === null) {
      diffs.push({ key, rawValue, parsed, order })
    } else {
      entries.push(makeEntry(key, rawValue, parsed, shape, order))
    }
    order += 1
  }
  for (const item of diffs) {
    const name = item.key.slice(0, -5)
    const pair = rawFacts?.compare?.[name]
    let shape = { dimension: 'plain', factor: 1, unit: null, currency: null }
    if (Array.isArray(pair)) {
      const left = entries.find((entry) => entry.key === pair[0])
      if (left) shape = { dimension: left.dimension, factor: left.factor, unit: left.unit, nativeUnit: left.nativeUnit, currency: left.currency }
    }
    const entry = makeEntry(item.key, item.rawValue, item.parsed, shape, item.order)
    if (Array.isArray(pair)) addCompareAliases(entry, pair)
    entries.push(entry)
  }
  for (const entry of entries) {
    if (!entry.key.endsWith('.pct') && !entry.key.endsWith('.diff')) continue
    const pair = rawFacts?.compare?.[qualifierOf(entry.key)]
    if (!Array.isArray(pair)) continue
    addCompareAliases(entry, pair)
  }
  entries.sort((a, b) => a.order - b.order)
  return entries
}

/**
 * A compare fact also answers to the names of its two sides ("旧版"/"新版").
 * Numeric run names are left out: a bare `0` alias would bind "0 号" to every
 * percentage or diff fact that happened to compare run 0.
 */
function addCompareAliases(entry, pair) {
  for (const key of pair) {
    const alias = qualifierOf(String(key))
    if (/^\d/u.test(alias) || alias.length < 2) continue
    entry.aliases.add(alias)
  }
}

/* ------------------------------------------------------------- matching */

function compatibleWith(claim, fact) {
  if (claim.currency && fact.currency && claim.currency !== fact.currency) return false
  if (claim.dimension === 'plain') return true
  if (fact.dimension === 'plain') return true
  return fact.dimension === claim.dimension
}

/** Values to compare. A unit-less fact is compared by the written number. */
function axisFor(claim, fact) {
  const plainClaim = claim.dimension === 'plain'
  const plainFact = fact.dimension === 'plain'
  if (claim.kind === 'range') {
    if (!plainClaim && plainFact) {
      return {
        range: true,
        low: claim.displayLow,
        high: claim.displayHigh,
        lowPrecision: claim.displayLowPrecision,
        highPrecision: claim.displayHighPrecision,
        factValue: fact.rawNumeric,
        unitUnverified: true,
      }
    }
    if (plainClaim) {
      return {
        range: true,
        low: claim.low,
        high: claim.high,
        lowPrecision: claim.lowPrecision,
        highPrecision: claim.highPrecision,
        factValue: fact.rawNumeric,
        unitUnverified: false,
      }
    }
    return {
      range: true,
      low: claim.low,
      high: claim.high,
      lowPrecision: claim.lowPrecision,
      highPrecision: claim.highPrecision,
      factValue: fact.value,
      unitUnverified: false,
    }
  }
  if (plainClaim || plainFact) {
    return {
      range: false,
      value: claim.displayValue,
      precision: claim.displayPrecision,
      factValue: fact.rawNumeric,
      unitUnverified: !plainClaim && plainFact,
    }
  }
  return {
    range: false,
    value: claim.value,
    precision: claim.precision,
    factValue: fact.value,
    unitUnverified: false,
  }
}

/** Try to match one claim against one fact. Returns match metadata or null. */
function matchFact(claim, fact) {
  const axis = axisFor(claim, fact)
  if (axis.range) {
    const low = axis.low - axis.lowPrecision / 2 - 1e-9
    const high = axis.high + axis.highPrecision / 2 + 1e-9
    return axis.factValue >= low && axis.factValue <= high
      ? { match: 'range', unitUnverified: axis.unitUnverified }
      : null
  }
  const value = axis.value
  const actual = axis.factValue
  const diff = Math.abs(actual - value)
  const epsilon = Math.max(1e-9, Math.abs(value) * 1e-12)
  if (claim.comparison) {
    let ok = false
    if (claim.comparison === 'gt') ok = actual > value + epsilon
    else if (claim.comparison === 'gte') ok = actual >= value - epsilon
    else if (claim.comparison === 'lt') ok = actual < value - epsilon
    else if (claim.comparison === 'lte') ok = actual <= value + epsilon
    return ok ? { match: 'comparison', unitUnverified: axis.unitUnverified } : null
  }
  if (diff <= epsilon) return { match: 'exact', unitUnverified: axis.unitUnverified }
  if (claim.approximate) {
    const tolerance = Math.max(axis.precision / 2, Math.abs(value) * 0.05)
    return diff <= tolerance + epsilon ? { match: 'approximate', unitUnverified: axis.unitUnverified } : null
  }
  if (diff <= axis.precision / 2 + epsilon) return { match: 'rounded', unitUnverified: axis.unitUnverified }
  return null
}

/* ----------------------------------------------------- qualifier mentions */

function escapeRegex(text) {
  return text.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&')
}

function mentionsAlias(text, alias, claimSpans) {
  const value = String(alias ?? '').trim()
  if (!value) return false
  if (/^\d+(?:\.\d+)?$/u.test(value)) {
    const pattern = new RegExp(`(?<![\\d.,])${escapeRegex(value)}(?![\\d.,])`, 'gu')
    for (const match of text.matchAll(pattern)) {
      if (!overlaps(claimSpans, match.index, match.index + match[0].length)) return true
    }
    return false
  }
  // One-character Chinese aliases ("新", "旧") are too easy to hit by accident.
  if (value.length < 2) return false
  let from = 0
  while (from <= text.length) {
    const at = text.indexOf(value, from)
    if (at === -1) return false
    if (!overlaps(claimSpans, at, at + value.length)) return true
    from = at + value.length
  }
  return false
}

function mentionedFacts(facts, text, claimSpans) {
  return facts.filter((fact) => [...fact.aliases].some((alias) => mentionsAlias(text, alias, claimSpans)))
}

/* ------------------------------------------------------------- evaluate */

const SCOPED = new Set(['tokens', 'cost', 'percent', 'duration'])

function rawValueText(value) {
  return typeof value === 'string' ? value : String(value)
}

function publicClaim(claim) {
  return {
    text: claim.text,
    kind: claim.kind,
    value: claim.value ?? null,
    low: claim.low ?? null,
    high: claim.high ?? null,
    displayValue: claim.displayValue ?? null,
    displayLow: claim.displayLow ?? null,
    displayHigh: claim.displayHigh ?? null,
    unit: claim.unit ?? null,
    unitText: claim.unitText ?? null,
    dimension: claim.dimension ?? 'plain',
    approximate: Boolean(claim.approximate),
    comparison: claim.comparison ?? null,
    currency: claim.currency ?? null,
    start: claim.start,
    end: claim.end,
    ...(claim.reason ? { reason: claim.reason } : {}),
  }
}

function reviewResult(base, explanation, candidates = []) {
  return {
    ...base,
    status: 'needs-review',
    explanation,
    factKey: null,
    factValue: null,
    factKeys: [],
    candidates,
    match: null,
    unitUnverified: false,
    references: [],
  }
}

function mismatchResult(base, fact, explanation) {
  return {
    ...base,
    status: 'mismatch',
    explanation,
    factKey: fact.key,
    factValue: fact.rawValue,
    factKeys: [fact.key],
    candidates: [],
    match: 'mismatch',
    unitUnverified: false,
    references: [{ factKey: fact.key, factValue: fact.rawValue, match: 'mismatch', unitUnverified: false }],
  }
}

function evaluateClaim(claim, context) {
  const base = {
    ...publicClaim(claim),
    status: 'needs-review',
    explanation: '',
    factKey: null,
    factValue: null,
    factKeys: [],
    candidates: [],
    match: null,
    unitUnverified: false,
    converted: false,
    references: [],
  }

  if (claim.kind === 'ambiguous') {
    return reviewResult(base, `「${claim.text}」无法可靠解析：${claim.reason ?? '写法不规范'}。`)
  }
  if (claim.currency === 'USD' && !context.entries.some((entry) => entry.currency === 'USD')) {
    return reviewResult(base, `「${claim.text}」是美元口径，事实表没有可对照的币种，无法自动核对。`)
  }

  const compatible = context.entries.filter((fact) => compatibleWith(claim, fact))
  const mentioned = mentionedFacts(compatible, context.text, context.claimSpans)
  const matched = []
  for (const fact of compatible) {
    const result = matchFact(claim, fact)
    if (result) matched.push({ fact, ...result })
  }

  if (matched.length > 0) {
    const verified = matched.filter((item) => !item.unitUnverified)
    let chosen = verified.length > 0 ? verified : matched
    if (SCOPED.has(claim.dimension) && mentioned.length > 0) {
      const overlap = chosen.filter((item) => mentioned.includes(item.fact))
      if (overlap.length > 0) {
        chosen = overlap
      } else if (mentioned.length === 1) {
        const expected = mentioned[0]
        const matchedKeys = [...new Set(matched.map((item) => item.fact.key))].join('、')
        return mismatchResult(
          base,
          expected,
          `口径不符：「${claim.text}」的数值对上了 ${matchedKeys}，但按句中口径应为 ${expected.key} = ${rawValueText(expected.rawValue)}。`,
        )
      } else {
        return reviewResult(
          base,
          `「${claim.text}」对上了事实，但句中出现多个口径（${mentioned.map((fact) => fact.key).join('、')}），无法确定引用哪一条。`,
          mentioned.map((fact) => fact.key),
        )
      }
    }
    const references = chosen.map((item) => ({
      factKey: item.fact.key,
      factValue: item.fact.rawValue,
      match: item.match,
      unitUnverified: Boolean(item.unitUnverified),
    }))
    const notes = []
    if (chosen.some((item) => item.match === 'rounded')) notes.push('按句子精度取整一致')
    if (chosen.some((item) => item.match === 'approximate')) notes.push('在约数容差内一致')
    if (chosen.some((item) => item.match === 'range')) notes.push('落在区间内')
    if (chosen.some((item) => item.match === 'comparison')) notes.push('满足比较关系')
    if (chosen.some((item) => item.unitUnverified)) notes.push('事实未标注单位，按数值一致')
    const converted = chosen.some((item) => item.fact.nativeUnit && claim.unitText
      && item.fact.dimension === claim.dimension
      && item.fact.nativeUnit.toLowerCase() !== claim.unitText.toLowerCase())
    if (converted) notes.push('按单位换算一致')
    const explanation = `已对上 ${references.map((ref) => `${ref.factKey} = ${rawValueText(ref.factValue)}`).join('、')}${notes.length ? `（${notes.join('；')}）` : ''}。`
    return {
      ...base,
      status: 'ok',
      explanation,
      factKey: references[0].factKey,
      factValue: references[0].factValue,
      factKeys: [...new Set(references.map((ref) => ref.factKey))],
      candidates: [],
      match: references[0].match,
      unitUnverified: references.some((ref) => ref.unitUnverified),
      converted,
      references,
    }
  }

  const pool = mentioned.length > 0 ? mentioned : (compatible.length === 1 ? compatible : [])
  const compatibleText = compatible.length === 0
    ? '事实表没有同单位数字'
    : claim.dimension === 'plain'
      ? `事实表里有 ${compatible.length} 条数字，但没有能对上的值`
      : `同单位事实有 ${compatible.length} 条`

  if (claim.kind === 'range' || claim.approximate) {
    if (compatible.length === 0) {
      return { ...base, status: 'no-source', explanation: `事实表里没有能与「${claim.text}」对照的同单位数字。` }
    }
    const hint = mentioned.length > 0 ? `可能对应 ${mentioned.map((fact) => fact.key).join('、')}` : compatibleText
    return reviewResult(
      base,
      `「${claim.text}」是约数或区间，事实表里没有相符的值（${hint}），需人工确认。`,
      mentioned.map((fact) => fact.key),
    )
  }

  if (claim.comparison) {
    if (pool.length === 1) {
      return mismatchResult(base, pool[0], `比较关系不成立：${pool[0].key} = ${rawValueText(pool[0].rawValue)}，与句中「${claim.text}」不符。`)
    }
    if (compatible.length === 0) {
      return { ...base, status: 'no-source', explanation: `事实表里没有能与「${claim.text}」比较的同单位数字。` }
    }
    return reviewResult(
      base,
      `「${claim.text}」是比较说法，但无法确定对应哪条事实（${compatible.length} 条候选），需人工确认。`,
      compatible.map((fact) => fact.key),
    )
  }

  if (pool.length === 1) {
    // A percentage without a qualifier is too easy to confuse with an
    // unrelated ratio (speed-up, share, savings): ask instead of asserting.
    if (claim.dimension === 'percent' && mentioned.length === 0) {
      return reviewResult(
        base,
        `「${claim.text}」没有对上的事实；事实表仅有一条占比类事实 ${pool[0].key} = ${rawValueText(pool[0].rawValue)}，请确认口径或补充事实。`,
        [pool[0].key],
      )
    }
    return mismatchResult(base, pool[0], `与事实不符：${pool[0].key} = ${rawValueText(pool[0].rawValue)}，句中写的是「${claim.text}」。`)
  }
  if (pool.length > 1) {
    return reviewResult(
      base,
      `「${claim.text}」可能对应多条事实（${pool.map((fact) => fact.key).join('、')}），无法确定口径，需人工确认。`,
      pool.map((fact) => fact.key),
    )
  }
  return {
    ...base,
    status: 'no-source',
    explanation: compatible.length > 0
      ? `事实表里找不到能对上「${claim.text}」的数值（${compatibleText}，请写明口径）。`
      : `事实表里找不到能对上「${claim.text}」的数值。`,
  }
}

/* ---------------------------------------------------------------- rows */

const CHINESE_STAT = /[零〇一二两三四五六七八九十百千万亿]+(?:万亿|千亿|百亿|十亿|千万|百万|十万|万|亿|元|美元|分钟|秒钟|秒|倍|圈|次|名|%|％)/u

function countStatuses(claims) {
  const statuses = new Set(claims.map((claim) => claim.status))
  if (statuses.has('mismatch')) return 'mismatch'
  if (statuses.has('needs-review')) return 'needs-review'
  if (statuses.has('no-source')) return 'no-source'
  return 'ok'
}

function checkRow(row, position, entries, numbers = {}) {
  const text = String(row?.sub ?? row?.text ?? '')
  const override = row?.stableId ? numbers[row.stableId] : null
  const provenance = override && typeof override === 'object'
    ? {
      kind: override.kind === 'descriptive' ? 'descriptive' : 'stat',
      source: typeof override.source === 'string' && override.source.trim() ? override.source.trim() : null,
    }
    : null
  const { claims: rawClaims, ignored } = scanClaims(text)
  const claimSpans = rawClaims.map((claim) => [claim.start, claim.end])
  const context = { text, entries, claimSpans }
  const results = rawClaims.map((claim) => evaluateClaim(claim, context))

  // Anything left after claims/dates/identifiers was masked may still be a
  // Chinese numeral ("三十万元") the Arabic scanner cannot read. Do not call
  // that "no number": ask for review instead of silently passing it.
  const leftover = maskSpans(text, [...claimSpans, ...ignored])
  if (classifyNumberText(leftover) === 'stat') {
    const fragment = CHINESE_STAT.exec(leftover)?.[0] ?? leftover.trim().slice(0, 24)
    results.push({
      text: fragment,
      kind: 'unparsed',
      value: null,
      low: null,
      high: null,
      displayValue: null,
      displayLow: null,
      displayHigh: null,
      unit: null,
      unitText: null,
      dimension: 'plain',
      approximate: false,
      comparison: null,
      currency: null,
      start: null,
      end: null,
      status: 'needs-review',
      explanation: `「${fragment}」是中文数字或非阿拉伯数字写法，暂不自动核对。`,
      factKey: null,
      factValue: null,
      factKeys: [],
      candidates: [],
      match: null,
      unitUnverified: false,
      converted: false,
      references: [],
    })
  }

  const references = results.flatMap((claim) => claim.references.map((ref) => ({ ...ref, claim: claim.text })))
  const factKeys = [...new Set(results.flatMap((claim) => claim.factKeys))]
  const hasNumber = results.length > 0

  let status = hasNumber ? countStatuses(results) : 'no-number'
  let explanation = ''
  if (!hasNumber) {
    explanation = ignored.length > 0
      ? '只有日期、编号等，不含需要回查的数字。'
      : '不含需要回查的数字。'
  } else if (status === 'ok') {
    const unique = []
    const seen = new Set()
    for (const ref of references) {
      if (seen.has(ref.factKey)) continue
      seen.add(ref.factKey)
      unique.push(`${ref.factKey} = ${rawValueText(ref.factValue)}`)
    }
    const notes = []
    if (results.some((claim) => claim.match === 'rounded')) notes.push('按句子精度取整一致')
    if (results.some((claim) => claim.match === 'approximate')) notes.push('在约数容差内一致')
    if (results.some((claim) => claim.match === 'range')) notes.push('落在区间内')
    if (results.some((claim) => claim.match === 'comparison')) notes.push('满足比较关系')
    if (results.some((claim) => claim.unitUnverified)) notes.push('事实未标注单位，按数值一致')
    if (results.some((claim) => claim.converted)) notes.push('按单位换算一致')
    explanation = `已对上 ${unique.join('、')}${notes.length ? `（${notes.join('；')}）` : ''}。`
  } else {
    const reasons = results.filter((claim) => claim.status !== 'ok').map((claim) => claim.explanation.replace(/。$/u, ''))
    explanation = `${reasons.join('；')}。`
  }

  return {
    stableId: row?.stableId ?? null,
    index: row?.index ?? position + 1,
    chapterIndex: row?.chapterIndex ?? null,
    chapter: row?.chapter ?? null,
    text,
    provenance,
    hasNumber,
    status,
    passed: !hasNumber || status === 'ok',
    explanation,
    claims: results,
    references,
    factKeys,
    factKey: references[0]?.factKey ?? null,
    factValue: references[0]?.factValue ?? null,
  }
}

function summarize(rows) {
  const summary = {
    total: rows.length,
    numbered: 0,
    ok: 0,
    noSource: 0,
    mismatch: 0,
    needsReview: 0,
    noNumber: 0,
    pass: true,
  }
  for (const row of rows) {
    if (row.hasNumber) summary.numbered += 1
    if (row.status === 'ok') summary.ok += 1
    else if (row.status === 'no-source') summary.noSource += 1
    else if (row.status === 'mismatch') summary.mismatch += 1
    else if (row.status === 'needs-review') summary.needsReview += 1
    else summary.noNumber += 1
  }
  summary.pass = summary.mismatch === 0 && summary.noSource === 0 && summary.needsReview === 0
  return summary
}

/* --------------------------------------------------------------- public */

/**
 * Extract numeric claims from one sentence.
 *
 * Values are normalized: durations become seconds, percentages are percentage
 * points, `万`/`亿` are applied. `displayValue`/`displayLow`/`displayHigh` keep
 * the number as written (before unit conversion).
 *
 * @param {string} text - sentence text (display text without `{{...}}`).
 * @returns {Array<object>} claims in reading order.
 */
export function extractClaims(text) {
  return scanClaims(text).claims.map(publicClaim)
}

/**
 * Check every sentence's numeric claims against the computed fact table.
 *
 * @param input.rows - parsed script rows (`sub` is the text checked; `text` is a fallback).
 * @param input.facts - computed facts map, e.g. `{ '合计.tokens': 318594684, ... }`.
 * @param input.rawFacts - raw facts JSON, used only for `compare` aliases.
 * @param input.numbers - optional `episode.numbers` provenance (`{ [stableId]: { kind, source } }`);
 *   attached to each row verbatim as `provenance` so the UI can show a hand-entered source.
 * @returns `{ rows, summary }`. Each row has `stableId, index, chapterIndex, chapter, text,
 *   hasNumber, status, passed, explanation, claims, references, factKeys, factKey, factValue,
 *   provenance`. Each claim adds `kind, value, low, high, unit, dimension, approximate,
 *   comparison, status, explanation, factKey, factValue, factKeys, candidates, match,
 *   unitUnverified, references`. Summary: `{ total, numbered, ok, noSource, mismatch,
 *   needsReview, noNumber, pass }`; `pass` means no mismatch / no-source / needs-review.
 *   `hasNumber` counts checkable numeric claims only: dates, ordinals and "0 号" labels are
 *   masked out, while Chinese numerals count and become `needs-review`.
 */
export function checkFacts(input = {}) {
  const rows = Array.isArray(input.rows) ? input.rows : []
  const facts = input.facts !== null && typeof input.facts === 'object' && !Array.isArray(input.facts) ? input.facts : {}
  const rawFacts = input.rawFacts !== null && typeof input.rawFacts === 'object' && !Array.isArray(input.rawFacts) ? input.rawFacts : {}
  const numbers = input.numbers !== null && typeof input.numbers === 'object' && !Array.isArray(input.numbers) ? input.numbers : {}
  const entries = buildFactEntries(facts, rawFacts)
  const checked = rows.map((row, position) => checkRow(row, position, entries, numbers))
  return { rows: checked, summary: summarize(checked) }
}

/** One-line summary used by plan diagnostics and by the UI. */
export function factCheckSummaryText(summary = {}) {
  const parts = [`${summary.ok ?? 0} 句一致`]
  if (summary.mismatch) parts.push(`${summary.mismatch} 句与事实不符`)
  if (summary.noSource) parts.push(`${summary.noSource} 句无事实来源`)
  if (summary.needsReview) parts.push(`${summary.needsReview} 句需人工确认`)
  const numbered = summary.numbered ?? 0
  return `逐句事实回查（${numbered} 句含数字）：${parts.join('，')}。`
}
