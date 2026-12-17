/**
 * What makes a piece of media "the same" across paths, tasks and copies.
 *
 * Size, mtime and inode are useful for noticing a changed file in place, but
 * they are not an identity: a copied file has a new inode and an edited file
 * can keep its size. The content digest is what duplicate protection and the
 * confirmation boundary are allowed to compare.
 */
import { createHash } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { stat } from 'node:fs/promises'
import { extname, isAbsolute } from 'node:path'

export async function fileDigest(file, allowedExtensions = null) {
  const path = String(file || '')
  const info = isAbsolute(path) && (!allowedExtensions || allowedExtensions.has(extname(path).toLowerCase()))
    ? await stat(path).catch(() => null)
    : null
  if (!info || !info.isFile() || !info.size) throw new Error('素材不存在、格式不支持或文件为空，请重新选择。')
  const hash = createHash('sha256')
  for await (const chunk of createReadStream(path)) hash.update(chunk)
  return { path, bytes: info.size, mtimeMs: info.mtimeMs, ino: info.ino, sha256: hash.digest('hex') }
}

/** Hash a small, stable value (no BigInt or cycles in our inputs). */
export function digestValue(value) {
  return createHash('sha256').update(JSON.stringify(value)).digest('hex')
}

/**
 * Content hashes for old task records that predate the digest field.
 *
 * New runs carry `authorization.contentSha256`, so this is only a compatibility
 * path for tasks already on disk. A missing file yields null instead of an
 * invented match.
 */
export async function contentByTaskId(tasks, cache = new Map()) {
  for (const task of tasks || []) {
    if (cache.has(task.id) || !task.video?.path) continue
    try {
      cache.set(task.id, (await fileDigest(task.video.path)).sha256)
    } catch {
      cache.set(task.id, null)
    }
  }
  return cache
}
