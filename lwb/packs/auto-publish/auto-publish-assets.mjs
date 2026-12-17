/**
 * Freezing handoff media inside the auto-publish workspace.
 *
 * A publish task is a promise about exact bytes: what was accepted in the
 * studio must still be what the confirmation page hashes and the drivers
 * upload. Handoff therefore copies the video and supplied covers into
 * `data/assets/<taskId>/` before the task record is written, and the task's
 * `video.path` / `covers[*]` point at those copies. Original paths and
 * digests stay in `sourceAssets`; derived covers keep their own provenance in
 * `coversDerived`.
 *
 * Missing 4:3 / 3:4 covers are only derived from a same-orientation source
 * (4:3 from 16:9, 3:4 from 9:16). When sharp is unavailable or the source is
 * unusable the gap is left in place — a missing cover is better than a
 * fabricated crop.
 */
import { createHash } from 'node:crypto'
import { createReadStream, createWriteStream } from 'node:fs'
import { mkdir, mkdtemp, rename, rm, stat } from 'node:fs/promises'
import { basename, extname, join, resolve } from 'node:path'
import { pipeline } from 'node:stream/promises'
import { COVER_EXT } from './auto-publish-importer.mjs'
import { fileDigest } from './auto-publish-content.mjs'

/** Every cover ratio the studio handoff may carry. Only 16:9/4:3/3:4 are required by platforms. */
export const ASSET_COVER_RATIOS = ['16:9', '4:3', '3:4', '9:16']

/** Which existing cover a missing platform ratio may be cut from. Same orientation only. */
const DERIVE_FROM = { '4:3': '16:9', '3:4': '9:16' }
const TARGET_SHAPE = { '4:3': [4, 3], '3:4': [3, 4] }

const TASK_ID = /^[a-f0-9-]{36}$/u

function assertTaskId(id) {
  const value = String(id || '')
  if (!TASK_ID.test(value)) throw new Error('任务标识无效。')
  return value
}

/** Where a task's frozen media lives. Never accepts a path segment from the caller. */
export function taskAssetsDir(dataRoot, taskId) {
  return join(resolve(String(dataRoot || '')), 'assets', assertTaskId(taskId))
}

function extensionOf(path) {
  const ext = extname(String(path || '')).toLowerCase()
  return /^\.[a-z0-9]{1,10}$/u.test(ext) ? ext : ''
}

/** Copy one file once, hashing the bytes that actually landed, not a second read. */
async function copyAndDigest(source, target, missingMessage) {
  const before = await stat(source).catch(() => null)
  if (!before?.isFile() || !before.size) throw new Error(missingMessage)
  const hash = createHash('sha256')
  await pipeline(
    createReadStream(source),
    async function* (chunks) {
      for await (const chunk of chunks) {
        hash.update(chunk)
        yield chunk
      }
    },
    createWriteStream(target, { flags: 'wx', mode: 0o600 }),
  )
  const after = await stat(source).catch(() => null)
  const copied = await stat(target)
  if (!after || after.size !== before.size || after.mtimeMs !== before.mtimeMs || after.ino !== before.ino || copied.size !== before.size) {
    throw new Error('素材在交接冻结时发生了变化，请重试。')
  }
  return { bytes: copied.size, sha256: hash.digest('hex') }
}

async function loadSharp() {
  try {
    const loaded = await import('sharp')
    return loaded.default || loaded
  } catch {
    return null
  }
}

/**
 * Cut a same-orientation cover to the target ratio without enlarging it.
 * Returns null when the source orientation cannot honestly become the target.
 */
async function deriveCover(source, targetRatio, output) {
  const sharp = await loadSharp()
  if (!sharp) return null
  const meta = await sharp(source).metadata()
  const orientation = Number(meta.orientation) || 1
  const swap = orientation >= 5 && orientation <= 8
  const width = swap ? meta.height : meta.width
  const height = swap ? meta.width : meta.height
  if (!width || !height) throw new Error('无法读取源封面尺寸。')
  const landscape = targetRatio === '4:3'
  if (landscape ? width <= height : width >= height) return null
  const [rw, rh] = TARGET_SHAPE[targetRatio]
  // Use an exact integer multiple of the ratio so the result is exactly 4:3
  // or 3:4 rather than "close enough after rounding".
  const unit = Math.min(Math.floor(width / rw), Math.floor(height / rh))
  if (unit < 1) throw new Error('源封面太小，无法裁出目标画幅。')
  const outWidth = unit * rw
  const outHeight = unit * rh
  const info = await sharp(source)
    .rotate()
    .resize({ width: outWidth, height: outHeight, fit: 'cover', position: 'centre' })
    .jpeg({ quality: 92 })
    .toFile(output)
  const digest = await fileDigest(output, COVER_EXT)
  return {
    bytes: digest.bytes,
    sha256: digest.sha256,
    width: info.width || outWidth,
    height: info.height || outHeight,
  }
}

/**
 * Copy a handoff's video and existing covers into the task's own directory,
 * then derive the missing 4:3 / 3:4 covers from same-orientation sources.
 *
 * The directory is renamed into place only after every copy succeeds. On any
 * failure the temporary directory is removed so no half-frozen task leaks.
 *
 * @returns {Promise<{
 *   taskId: string, dir: string, frozenAt: string,
 *   video: { path: string, bytes: number, sha256: string },
 *   covers: Record<string, string>,
 *   sourceAssets: object, coversDerived: object,
 * }>}
 */
export async function freezeTaskAssets({ dataRoot, taskId, video, covers, now = new Date() } = {}) {
  const id = assertTaskId(taskId)
  if (typeof dataRoot !== 'string' || !dataRoot.trim()) throw new Error('发布工作区不可用，无法冻结素材。')
  const root = resolve(String(dataRoot || ''))
  const assetsRoot = join(root, 'assets')
  await mkdir(assetsRoot, { recursive: true, mode: 0o700 })
  const temp = await mkdtemp(join(assetsRoot, '.tmp-'))
  const at = new Date(now).toISOString()

  try {
    const sourcePath = String(video?.path || '').trim()
    if (!sourcePath) throw new Error('成片已丢失，请回到来源检查。')
    const videoFile = `video${extensionOf(sourcePath)}`
    const videoMeta = await copyAndDigest(sourcePath, join(temp, videoFile), '成片已丢失，请回到来源检查。')

    const supplied = {}
    const incoming = covers && typeof covers === 'object' ? covers : {}
    for (const ratio of ASSET_COVER_RATIOS) {
      const raw = incoming[ratio]
      if (typeof raw !== 'string' || !raw.trim()) continue
      const path = raw.trim()
      const file = `cover-${ratio.replace(':', 'x')}${extensionOf(path)}`
      const meta = await copyAndDigest(path, join(temp, file), `封面 ${ratio} 已丢失或为空，请回到来源检查。`)
      supplied[ratio] = { file, sourcePath: path, ...meta }
    }

    const derived = {}
    for (const [ratio, sourceRatio] of Object.entries(DERIVE_FROM)) {
      if (supplied[ratio]) continue
      const source = supplied[sourceRatio]
      if (!source) continue
      const file = `derived-${ratio.replace(':', 'x')}.jpg`
      try {
        const result = await deriveCover(join(temp, source.file), ratio, join(temp, file))
        if (result) derived[ratio] = { file, sourceRatio, ...result }
      } catch {
        // Derivation is best-effort. Leave the platform gap visible rather
        // than writing a wrong or partially written cover into the task.
        await rm(join(temp, file), { force: true }).catch(() => {})
      }
    }

    const dir = taskAssetsDir(root, id)
    const frozenVideo = join(dir, videoFile)
    const frozenCovers = {}
    for (const [ratio, item] of Object.entries(supplied)) frozenCovers[ratio] = join(dir, item.file)
    for (const [ratio, item] of Object.entries(derived)) frozenCovers[ratio] = join(dir, item.file)

    const sourceCovers = {}
    for (const [ratio, item] of Object.entries(supplied)) {
      sourceCovers[ratio] = {
        sourcePath: item.sourcePath,
        frozenPath: frozenCovers[ratio],
        bytes: item.bytes,
        sha256: item.sha256,
      }
    }
    const coversDerived = {}
    for (const [ratio, item] of Object.entries(derived)) {
      const source = supplied[item.sourceRatio]
      coversDerived[ratio] = {
        path: frozenCovers[ratio],
        sha256: item.sha256,
        bytes: item.bytes,
        width: item.width,
        height: item.height,
        format: 'jpeg',
        sourceRatio: item.sourceRatio,
        sourcePath: join(dir, source.file),
        sourceOriginalPath: source.sourcePath,
        sourceSha256: source.sha256,
        derivedAt: at,
        method: 'sharp-cover-centre',
      }
    }

    const frozen = {
      taskId: id,
      dir,
      frozenAt: at,
      video: { path: frozenVideo, bytes: videoMeta.bytes, sha256: videoMeta.sha256 },
      covers: frozenCovers,
      sourceAssets: {
        schema: 1,
        frozenAt: at,
        video: {
          sourcePath,
          frozenPath: frozenVideo,
          name: basename(sourcePath),
          bytes: videoMeta.bytes,
          sha256: videoMeta.sha256,
        },
        covers: sourceCovers,
      },
      coversDerived,
    }
    // Nothing below can fail after this point, so a directory at the final
    // path is always complete.
    await rename(temp, dir)
    return frozen
  } catch (error) {
    await rm(temp, { recursive: true, force: true }).catch(() => {})
    throw error
  }
}

/** Delete one task's frozen copies. Missing directories are fine. */
export async function removeTaskAssets(dataRoot, taskId) {
  await rm(taskAssetsDir(dataRoot, taskId), { recursive: true, force: true })
}
