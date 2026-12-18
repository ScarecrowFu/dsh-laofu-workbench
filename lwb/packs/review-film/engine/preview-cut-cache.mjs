/**
 * Reusable FFmpeg cuts for edit previews of one episode.
 *
 * A preview compiles the changed chapter into a throw-away build root, so
 * every shot used to be cut from its source again on both sides of every
 * preview. The cut for an unchanged shot is a pure function of the verified
 * source bytes and the exact FFmpeg arguments. This module keeps the most
 * recent verified results beside the existing per-episode before-clip cache
 * (the store removes the whole folder on discard, undo, apply and stale
 * candidate recovery, so its lifetime is the candidate's lifetime).
 *
 * Safety contract:
 *   - only a regular, real cache directory and regular cache files are used;
 *     a symlink, corrupt file, missing sidecar or digest mismatch is a miss;
 *   - a hit is copied into the caller's destination and the *copied* bytes are
 *     hashed again before the rename, so the file that is used is the file
 *     whose digest matched;
 *   - publishing writes a unique temporary file, hashes it and renames it
 *     into place (clip first, sidecar last), so a crash only creates a miss;
 *   - the cache never decides which shot is allowed to render: source
 *     verification, the chapter fingerprint and `hyperframes check` all still
 *     run exactly as before; only the repeated FFmpeg trim is skipped;
 *   - entries are bounded by count and total bytes, oldest first, never
 *     evicting the entry just published.
 *
 * The key includes a version tag, the byte-verified source digest and every
 * argument of the cut command except the source and destination paths (the
 * resolved in-point, original-precision durations, crop, fit, size, rate,
 * freeze, fades and filters all live in those arguments).
 */

import { createHash, randomUUID } from 'node:crypto'
import { constants, createReadStream, createWriteStream } from 'node:fs'
import { copyFile, lstat, mkdir, readFile, readdir, rename, rm, writeFile } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import { pipeline } from 'node:stream/promises'

export const CUT_CACHE_VERSION = 1
export const CUT_CACHE_MAX_ENTRIES = 64
export const CUT_CACHE_MAX_BYTES = 192 * 1024 * 1024

const CACHE_SUBDIR = 'cuts'
const KEY_PATTERN = /^[0-9a-f]{64}$/u
const MAX_TEMP_AGE_MS = 60 * 60 * 1000
// Numeric flags keep O_NOFOLLOW where the platform has it (a symlink opened
// through the cache path is refused); the plain read-only flag otherwise.
const READ_FLAGS = (constants.O_RDONLY ?? 0) | (constants.O_NOFOLLOW ?? 0)

const isAbort = (error, signal) => signal?.aborted === true
  || error?.name === 'AbortError' || error?.code === 'ABORT_ERR'

function usableCacheDir(cacheDir) {
  if (typeof cacheDir !== 'string' || !cacheDir.trim()) return null
  const dir = resolve(cacheDir)
  if (dir.length < 4 || dir === resolve('/') || dir === resolve(process.env.HOME ?? '/')) return null
  return dir
}

/** Hash one file through the same no-follow read used for cache copies. */
export async function fileSha256(path, signal) {
  const hash = createHash('sha256')
  for await (const chunk of createReadStream(path, { flags: READ_FLAGS, signal })) hash.update(chunk)
  return hash.digest('hex')
}

const sha256File = fileSha256

/**
 * Fingerprint one cut. Null unless the source digest is a real sha256 and the
 * command signature is an array. `signature` is the exact argv with the
 * source/destination paths replaced by fixed placeholders.
 */
export function cutCacheKey(sourceSha256, signature) {
  if (typeof sourceSha256 !== 'string' || !KEY_PATTERN.test(sourceSha256)) return null
  if (!Array.isArray(signature) || !signature.length) return null
  return createHash('sha256').update(JSON.stringify([
    `review-film-cut/${CUT_CACHE_VERSION}`, sourceSha256, signature.map(String),
  ])).digest('hex')
}

/**
 * Copy a cached cut to `dest` and verify the copied bytes. Returns false for a
 * miss of any kind; cancellation is the only error that propagates.
 */
export async function reuseCut({ cacheDir, key, dest, signal }) {
  const dir = usableCacheDir(cacheDir)
  if (!dir || typeof key !== 'string' || !KEY_PATTERN.test(key)) return false
  signal?.throwIfAborted?.()
  try {
    const cacheInfo = await lstat(dir).catch(() => null)
    if (!cacheInfo?.isDirectory()) return false
    const root = join(dir, CACHE_SUBDIR)
    const rootInfo = await lstat(root).catch(() => null)
    if (!rootInfo?.isDirectory()) return false
    const clipPath = join(root, `${key}.mp4`)
    const metaPath = join(root, `${key}.json`)
    const [clipInfo, metaInfo] = await Promise.all([
      lstat(clipPath).catch(() => null),
      lstat(metaPath).catch(() => null),
    ])
    if (!clipInfo?.isFile() || !metaInfo?.isFile()) return false
    let meta
    try { meta = JSON.parse(await readFile(metaPath, 'utf8')) } catch (error) {
      if (isAbort(error, signal)) throw error
      return false
    }
    if (meta?.version !== CUT_CACHE_VERSION || meta?.key !== key) return false
    if (typeof meta?.sha256 !== 'string' || !KEY_PATTERN.test(meta.sha256)) return false
    if (!(Number(meta?.bytes) > 0) || Number(meta.bytes) !== clipInfo.size) return false

    await mkdir(dirname(dest), { recursive: true, mode: 0o700 })
    const temp = join(dirname(dest), `.${randomUUID()}.cut.tmp`)
    try {
      await pipeline(
        createReadStream(clipPath, { flags: READ_FLAGS, signal }),
        createWriteStream(temp, { flags: 'wx', mode: 0o600 }),
        { signal },
      )
      const copied = await lstat(temp).catch(() => null)
      if (!copied?.isFile() || copied.size !== Number(meta.bytes)) return false
      if (await sha256File(temp, signal) !== meta.sha256) return false
      signal?.throwIfAborted?.()
      await rename(temp, dest)
      return true
    } finally {
      await rm(temp, { force: true }).catch(() => {})
    }
  } catch (error) {
    if (isAbort(error, signal)) throw error
    return false
  }
}

/** Keep the cache bounded: oldest entries first, never the just-published key. */
export async function pruneCutCache(root, keepKey = null, options = {}) {
  const { signal, maxEntries = CUT_CACHE_MAX_ENTRIES, maxBytes = CUT_CACHE_MAX_BYTES } = options ?? {}
  const entries = await readdir(root, { withFileTypes: true }).catch(() => [])
  const clips = new Map()
  let total = 0
  const now = Date.now()
  for (const entry of entries) {
    if (!entry.isFile() || entry.isSymbolicLink()) continue
    const path = join(root, entry.name)
    if (entry.name.startsWith('.') && entry.name.endsWith('.tmp')) {
      const info = await lstat(path).catch(() => null)
      if (info && now - info.mtimeMs > MAX_TEMP_AGE_MS) await rm(path, { force: true }).catch(() => {})
      continue
    }
    const match = /^([0-9a-f]{64})\.mp4$/u.exec(entry.name)
    if (!match) continue
    const info = await lstat(path).catch(() => null)
    if (!info?.isFile()) continue
    clips.set(match[1], { size: info.size, mtimeMs: info.mtimeMs, path })
    total += info.size
  }
  let count = clips.size
  if (count <= maxEntries && total <= maxBytes) return
  const oldest = [...clips.entries()]
    .filter(([key]) => key !== keepKey)
    .sort((left, right) => left[1].mtimeMs - right[1].mtimeMs)
  for (const [key, info] of oldest) {
    if (count <= maxEntries && total <= maxBytes) break
    signal?.throwIfAborted?.()
    await rm(info.path, { force: true }).catch(() => {})
    await rm(join(root, `${key}.json`), { force: true }).catch(() => {})
    if (!(await lstat(info.path).catch(() => null))) {
      count -= 1
      total -= info.size
    }
  }
  // Never let the just-published key alone keep the cache above its cap: an
  // oversized single file is removed after the older entries, not kept.
  const kept = keepKey ? clips.get(keepKey) : null
  if (kept && (count > maxEntries || total > maxBytes)) {
    signal?.throwIfAborted?.()
    await rm(kept.path, { force: true }).catch(() => {})
    await rm(join(root, `${keepKey}.json`), { force: true }).catch(() => {})
  }
}

/**
 * Publish a freshly cut file. Best effort: a cache that cannot be written is
 * only a future miss and never fails the preview. Cancellation still
 * propagates so a cancelled preview cannot leave a new cache entry behind.
 */
export async function publishCut({ cacheDir, key, source, signal }) {
  const dir = usableCacheDir(cacheDir)
  if (!dir || typeof key !== 'string' || !KEY_PATTERN.test(key)) return
  signal?.throwIfAborted?.()
  try {
    const cacheInfo = await lstat(dir).catch(() => null)
    if (cacheInfo && !cacheInfo.isDirectory()) return
    if (!cacheInfo) await mkdir(dir, { recursive: true, mode: 0o700 })
    const root = join(dir, CACHE_SUBDIR)
    const rootInfo = await lstat(root).catch(() => null)
    if (rootInfo && !rootInfo.isDirectory()) return
    if (!rootInfo) await mkdir(root, { recursive: true, mode: 0o700 })
    const sourceInfo = await lstat(source).catch(() => null)
    if (!sourceInfo?.isFile()) return

    const stamp = randomUUID()
    const clipTemp = join(root, `.${key}.${stamp}.mp4.tmp`)
    const metaTemp = join(root, `.${key}.${stamp}.json.tmp`)
    try {
      await copyFile(source, clipTemp, constants.COPYFILE_EXCL)
      const digest = await sha256File(clipTemp, signal)
      const info = await lstat(clipTemp)
      if (!info.isFile() || info.size <= 0) return
      await writeFile(metaTemp, JSON.stringify({
        version: CUT_CACHE_VERSION, key, sha256: digest, bytes: info.size, savedAt: new Date().toISOString(),
      }, null, 2), { flag: 'wx', mode: 0o600 })
      signal?.throwIfAborted?.()
      await rename(clipTemp, join(root, `${key}.mp4`))
      await rename(metaTemp, join(root, `${key}.json`))
    } finally {
      await rm(clipTemp, { force: true }).catch(() => {})
      await rm(metaTemp, { force: true }).catch(() => {})
    }
    await pruneCutCache(root, key, { signal }).catch((error) => {
      if (isAbort(error, signal)) throw error
    })
  } catch (error) {
    if (isAbort(error, signal)) throw error
  }
}
