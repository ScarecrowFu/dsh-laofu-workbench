/**
 * Fixed-point decimal helpers.
 *
 * Money and percentages in this pack must be computed once and identically to
 * the Python engine: `Decimal(str(value))`, ROUND_HALF_UP, costs to the cent.
 * Floating point is not an acceptable stand-in — 0.1 + 0.2 is exactly the kind
 * of error a viewer notices when a price table is on screen.
 *
 * Values are carried as BigInt "units" scaled by 1e6. That covers every price,
 * token count and cost this pack handles (tokens are integers, prices and costs
 * have at most six decimals).
 */

export const SCALE = 1_000_000n
const PER_MILLION = 1_000_000n
/** `Σ(priceUnits × count)` is 1e12 times the currency amount; cents are 1e10. */
const CENTS_DENOMINATOR = PER_MILLION * PER_MILLION / 100n

export class DecimalError extends Error {
  constructor(message) {
    super(message)
    this.name = 'DecimalError'
  }
}

/** Parse a decimal number or numeric string into scale-1e6 BigInt units. */
export function parseDecimal(value) {
  const text = typeof value === 'number' ? String(value) : String(value ?? '').trim()
  if (!/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)$/u.test(text)) {
    throw new DecimalError(`不是有效数字：${text || '(空)'}`)
  }
  const negative = text.startsWith('-')
  const unsigned = text.replace(/^[+-]/u, '')
  const [whole = '0', fraction = ''] = unsigned.split('.')
  if (fraction.length > 6) throw new DecimalError(`小数位超过 6 位：${text}`)
  const units = BigInt(whole || '0') * SCALE + BigInt((fraction + '000000').slice(0, 6))
  return negative ? -units : units
}

/** Python `str(Decimal)` shape: no exponent, trailing zeros trimmed, `0` stays `0`. */
export function formatUnits(units) {
  const negative = units < 0n
  const absolute = negative ? -units : units
  const whole = absolute / SCALE
  const fraction = (absolute % SCALE).toString().padStart(6, '0').replace(/0+$/u, '')
  return `${negative ? '-' : ''}${whole}${fraction ? `.${fraction}` : ''}`
}

/** Round to `decimals` places, half away from zero (Python ROUND_HALF_UP). */
export function roundUnitsTo(units, decimals) {
  if (!Number.isInteger(decimals) || decimals < 0 || decimals > 6) {
    throw new DecimalError(`无效的小数位：${decimals}`)
  }
  const negative = units < 0n
  const absolute = negative ? -units : units
  const factor = 10n ** BigInt(6 - decimals)
  let rounded = absolute / factor
  if ((absolute % factor) * 2n >= factor) rounded += 1n
  return (negative ? -rounded : rounded) * factor
}

/** Fixed-width decimal string, e.g. cost `12.64`, percentage `-12.40`. */
export function formatFixed(units, decimals = 2) {
  const rounded = roundUnitsTo(units, decimals)
  const negative = rounded < 0n
  const absolute = negative ? -rounded : rounded
  const factor = 10n ** BigInt(6 - decimals)
  const whole = absolute / SCALE
  const fraction = ((absolute % SCALE) / factor).toString().padStart(decimals, '0')
  return `${negative ? '-' : ''}${whole}${decimals ? `.${fraction}` : ''}`
}

/** Integer division rounded half away from zero. Denominator must be positive. */
export function divideRoundHalfUp(numerator, denominator) {
  if (denominator <= 0n) throw new DecimalError('除数必须为正数。')
  const negative = numerator < 0n
  const absolute = negative ? -numerator : numerator
  let quotient = absolute / denominator
  if ((absolute % denominator) * 2n >= denominator) quotient += 1n
  return negative ? -quotient : quotient
}

/**
 * Exact cost numerator from `priceUnits` (per million) and integer counts.
 *
 * The value is kept unrounded because a group total must sum the exact costs
 * before rounding once. Rounding each run first and adding the cents is a
 * different number (the reference fixture gives 12.63 instead of 12.64), and
 * the fact table is not allowed to drift from the engine.
 */
export function costUnits(priceUnits, counts) {
  let total = 0n
  for (let index = 0; index < counts.length; index += 1) {
    total += priceUnits[index] * BigInt(counts[index])
  }
  return total
}

/** Cents from an exact cost numerator, half away from zero. */
export function costCents(units) {
  return divideRoundHalfUp(units, CENTS_DENOMINATOR)
}

/** Percentage change in hundredths of a percent, e.g. `12.40` → 1240n. */
export function percentChangeCents(leftUnits, rightUnits) {
  if (leftUnits === 0n) return null
  return divideRoundHalfUp((rightUnits - leftUnits) * 10_000n, leftUnits)
}

export function formatCents(cents) {
  const negative = cents < 0n
  const absolute = negative ? -cents : cents
  return `${negative ? '-' : ''}${absolute / 100n}.${(absolute % 100n).toString().padStart(2, '0')}`
}
