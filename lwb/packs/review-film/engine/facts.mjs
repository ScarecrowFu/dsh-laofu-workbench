/**
 * The fact table: every number a review episode says out loud.
 *
 * The rules come from the source engine and are deliberately strict:
 *
 * - each run names its source and statistical scope, because "四题合计" and
 *   "整场合计" are different numbers and mixing them is the failure mode this
 *   whole feature exists to prevent;
 * - the per-run token total must equal read + input + output;
 * - costs use three separate per-million prices and round half up to the cent;
 * - `expect` is a regression guard, not documentation: a mismatch stops the build.
 *
 * Nothing here calls a model or reads a file; the caller owns both.
 */

import {
  DecimalError,
  costCents,
  costUnits,
  formatCents,
  formatUnits,
  parseDecimal,
  percentChangeCents,
} from './decimal.mjs'

export class FactsError extends Error {
  constructor(message, path = null) {
    super(message)
    this.name = 'FactsError'
    this.path = path
  }
}

function isObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function isNonNegativeInteger(value) {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0
}

function text(value) {
  return typeof value === 'string' && value.trim().length > 0
}

/** Replace `{{name}}` with a computed fact. Unknown names are an error, never blank. */
export function fill(value, facts) {
  if (Array.isArray(value)) return value.map((item) => fill(item, facts))
  if (isObject(value)) {
    const result = {}
    for (const [key, item] of Object.entries(value)) result[key] = fill(item, facts)
    return result
  }
  if (typeof value !== 'string') return value
  return value.replace(/\{\{([^{}]+)\}\}/gu, (_match, name) => {
    const key = name.trim()
    if (!(key in facts)) throw new FactsError(`事实未定义：${key}`, key)
    return String(facts[key])
  })
}

/**
 * Compute every derived fact.
 *
 * The returned map is exactly what templates may reference: user values,
 * `<run>.tokens`, `<run>.cost`, `<run>.seconds`, `<group>.tokens`,
 * `<group>.cost`, `<compare>.diff` and `<compare>.pct`.
 */
export function computeFacts(raw = {}) {
  if (!isObject(raw)) throw new FactsError('事实表必须是对象。')
  const facts = { ...(raw.values ?? {}) }
  if (!isObject(raw.values ?? {})) throw new FactsError('values 必须是对象。', 'values')

  const prices = raw.prices
  if (!Array.isArray(prices) || prices.length !== 3) {
    throw new FactsError('需要三档单价（每百万缓存读、未缓存输入、输出）。', 'prices')
  }
  let priceUnits
  try {
    priceUnits = prices.map((price) => parseDecimal(price))
  } catch (error) {
    if (error instanceof DecimalError) throw new FactsError(`单价无效：${error.message}`, 'prices')
    throw error
  }
  if (priceUnits.some((units) => units < 0n)) throw new FactsError('单价不能为负数。', 'prices')

  const runs = raw.runs ?? {}
  if (!isObject(runs)) throw new FactsError('runs 必须是对象。', 'runs')
  const groups = new Map()

  for (const [name, item] of Object.entries(runs)) {
    if (!isObject(item)) throw new FactsError(`${name} 必须是对象。`, `runs.${name}`)
    if (!text(item.source) || !text(item.scope)) {
      throw new FactsError(`${name} 缺来源或轮次范围`, `runs.${name}`)
    }
    const counts = [item.read, item.input, item.output]
    if (!counts.every(isNonNegativeInteger)) {
      throw new FactsError('Token 必须为非负整数', `runs.${name}`)
    }
    const total = counts[0] + counts[1] + counts[2]
    if (item.total !== undefined && item.total !== total) {
      throw new FactsError(`${name} Token 总数冲突`, `runs.${name}`)
    }
    const units = costUnits(priceUnits, counts)
    facts[`${name}.tokens`] = total
    facts[`${name}.cost`] = formatCents(costCents(units))
    if (item.seconds !== undefined) facts[`${name}.seconds`] = item.seconds
    const group = item.group ?? '合计'
    const current = groups.get(group) ?? { tokens: 0, units: 0n }
    groups.set(group, { tokens: current.tokens + total, units: current.units + units })
  }

  for (const [group, sum] of groups) {
    facts[`${group}.tokens`] = sum.tokens
    facts[`${group}.cost`] = formatCents(costCents(sum.units))
  }

  const compare = raw.compare ?? {}
  if (!isObject(compare)) throw new FactsError('compare 必须是对象。', 'compare')
  for (const [name, pair] of Object.entries(compare)) {
    if (!Array.isArray(pair) || pair.length !== 2) {
      throw new FactsError(`${name} 需要两个事实名`, `compare.${name}`)
    }
    const [leftName, rightName] = pair
    if (!(leftName in facts)) throw new FactsError(`事实未定义：${leftName}`, `compare.${name}`)
    if (!(rightName in facts)) throw new FactsError(`事实未定义：${rightName}`, `compare.${name}`)
    let left
    let right
    try {
      left = parseDecimal(facts[leftName])
      right = parseDecimal(facts[rightName])
    } catch (error) {
      if (error instanceof DecimalError) throw new FactsError(`${name} 引用了非数字事实。`, `compare.${name}`)
      throw error
    }
    facts[`${name}.diff`] = formatUnits(right - left)
    const percent = percentChangeCents(left, right)
    if (percent !== null) facts[`${name}.pct`] = formatCents(percent)
  }

  const expect = raw.expect ?? {}
  if (!isObject(expect)) throw new FactsError('expect 必须是对象。', 'expect')
  for (const [name, expected] of Object.entries(expect)) {
    if (String(facts[name]) !== String(expected)) {
      throw new FactsError(`数字冲突 ${name} 预期 ${expected} 计算 ${facts[name]}`, `expect.${name}`)
    }
  }

  return facts
}

/** A non-fatal notice for the evidence page, e.g. prices left at zero. */
export function factWarnings(raw = {}) {
  const warnings = []
  const prices = Array.isArray(raw.prices) ? raw.prices : []
  const runs = Object.keys(raw.runs ?? {}).length
  if (runs > 0 && prices.length === 3 && prices.every((price) => Number(price) === 0)) {
    warnings.push('三档单价都是 0：成本会算成 0.00，确认是否漏填。')
  }
  return warnings
}
