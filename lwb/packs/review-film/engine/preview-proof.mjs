/**
 * Content evidence for one rendered edit preview.
 *
 * A preview clip is only worth adopting while the material it shows still
 * exists with the same bytes. The renderer therefore reports, for exactly the
 * two windows it rendered, which asset aliases and which sentence voices it
 * read and their sha256 digests. Naming aliases and stable ids (never paths)
 * keeps the record independent of where the episode lives and gives the store
 * everything it needs to resolve the files itself on adoption.
 *
 * The record is internal: it is attached to the renderer's return value as a
 * non-enumerable `proof` property, so the public `{before, after}` result and
 * the candidate's stored preview shape stay unchanged. It never comes from the
 * browser request, and the store resolves every alias/id itself before use.
 */

import { createHash } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { lstat } from 'node:fs/promises'

export const PREVIEW_PROOF_VERSION = 1
export const PREVIEW_PROOF_ASSETS = 512
export const PREVIEW_PROOF_VOICES = 4096

const SHA256 = /^[0-9a-f]{64}$/u

export class PreviewProofError extends Error {
  constructor(message) {
    super(message)
    this.name = 'PreviewProofError'
    this.code = 'PREVIEW_PROOF'
  }
}

function isObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

/** A non-empty lookup key. An alias is never joined into a path. */
function aliasKey(value, label) {
  if (typeof value !== 'string' || !value.trim() || value.length > 200
    || /[\u0000-\u001f\u007f]/u.test(value)) {
    throw new PreviewProofError(`${label}无效。`)
  }
  return value
}

/** A sentence id becomes a file name, so it must stay one path segment. */
function lineKey(value, label) {
  if (value === '.' || value === '..' || /[\\/]/u.test(value)) {
    throw new PreviewProofError(`${label}无效。`)
  }
  return aliasKey(value, label)
}

function proofList(value, limit, label) {
  if (value === undefined) return []
  if (!Array.isArray(value) || value.length > limit) throw new PreviewProofError(`${label}数量无效。`)
  return value
}

function uniqueRows(rows, keyName, label) {
  const map = new Map()
  for (const row of rows) {
    const key = row[keyName]
    const previous = map.get(key)
    if (previous && previous.sha256 !== row.sha256) {
      throw new PreviewProofError(`${label}「${key}」有互相矛盾的摘要。`)
    }
    map.set(key, row)
  }
  return [...map.values()].sort((left, right) => left[keyName].localeCompare(right[keyName]))
}

/**
 * Validate and normalize a proof record.
 *
 * `null`/`undefined` means "no proof was supplied"; anything else must be a
 * complete record. Malformed input throws instead of being silently ignored,
 * so a renderer bug cannot record a preview that looks verified.
 */
export function normalizePreviewProof(value) {
  if (value === undefined || value === null) return null
  if (!isObject(value) || value.version !== PREVIEW_PROOF_VERSION) {
    throw new PreviewProofError('校验记录版本无效。')
  }
  const source = value.source ?? 'renderer'
  if (!['renderer', 'candidate'].includes(source)) throw new PreviewProofError('校验记录来源无效。')
  const assets = proofList(value.assets, PREVIEW_PROOF_ASSETS, '素材').map((row) => {
    if (!isObject(row) || typeof row.sha256 !== 'string' || !SHA256.test(row.sha256)) {
      throw new PreviewProofError('素材摘要无效。')
    }
    return { alias: aliasKey(row.alias, '素材别名'), sha256: row.sha256 }
  })
  const voices = proofList(value.voices, PREVIEW_PROOF_VOICES, '配音').map((row) => {
    if (!isObject(row) || typeof row.sha256 !== 'string' || !SHA256.test(row.sha256)) {
      throw new PreviewProofError('配音摘要无效。')
    }
    return { id: lineKey(row.id, '句子编号'), sha256: row.sha256 }
  })
  return {
    version: PREVIEW_PROOF_VERSION,
    source,
    assets: uniqueRows(assets, 'alias', '素材'),
    voices: uniqueRows(voices, 'id', '配音'),
  }
}

/**
 * Attach the proof without changing the renderer's public result shape.
 * `Object.keys(result)` stays `['before', 'after']`; the gateway reads
 * `result.proof` directly.
 */
export function attachPreviewProof(result, proof) {
  const normalized = normalizePreviewProof(proof)
  if (!normalized) throw new PreviewProofError('缺少校验记录。')
  Object.defineProperty(result, 'proof', {
    value: normalized,
    enumerable: false,
    configurable: false,
    writable: false,
  })
  return result
}

/** `null` for a renderer that did not report evidence (legacy or a test double). */
export function previewProofOf(result) {
  const value = isObject(result) ? result.proof : null
  return value === undefined ? null : value
}

/**
 * Stream one regular file into sha256.
 *
 * A missing file, a directory or a link is `null`, which callers treat as
 * "cannot prove this content". Hashing never loads a full video into memory.
 */
export async function digestFile(path, signal) {
  signal?.throwIfAborted?.()
  const info = await lstat(path).catch(() => null)
  if (!info?.isFile()) return null
  const hash = createHash('sha256')
  try {
    for await (const chunk of createReadStream(path, { signal })) {
      signal?.throwIfAborted?.()
      hash.update(chunk)
    }
  } catch (error) {
    if (signal?.aborted || error?.name === 'AbortError' || error?.code === 'ABORT_ERR') throw error
    return null
  }
  return hash.digest('hex')
}