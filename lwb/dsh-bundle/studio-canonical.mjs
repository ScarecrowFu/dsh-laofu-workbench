// Deterministic JSON for the M3 studio digests (cost authorizations).
// Object key order must not change what the user confirmed: the digest is
// recomputed on both sides of an await, from separately built objects.
import { createHash } from 'node:crypto'

export function stableStringify(value) {
  if (value === undefined) return 'null'
  if (value === null || typeof value !== 'object') return JSON.stringify(value)
  if (Array.isArray(value)) return `[${value.map(item => stableStringify(item)).join(',')}]`
  const keys = Object.keys(value).filter(key => value[key] !== undefined).sort()
  return `{${keys.map(key => `${JSON.stringify(key)}:${stableStringify(value[key])}`).join(',')}}`
}

export function digestOf(value) {
  return createHash('sha256').update(stableStringify(value)).digest('hex')
}

export function shortDigest(value) {
  return digestOf(value).slice(0, 12)
}
