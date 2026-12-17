/**
 * Probe every asset an episode references and keep a contact sheet per hash.
 *
 * This is the bridge between "a file in media/" and everything downstream: the
 * storyboard validator needs to know a source exists, the scene compiler needs
 * width/height/duration/marks, and the page needs a thumbnail.
 */

import { mkdir, readFile, stat, writeFile } from 'node:fs/promises'
import { extname, join, relative, resolve, sep } from 'node:path'
import { AssetError, contactSheet, probeMedia, sha256File } from './assets.mjs'
import { autoMarksFor } from './automarks.mjs'

function inside(root, target) {
  const rel = relative(root, target)
  return rel !== '' && rel !== '..' && !rel.startsWith(`..${sep}`)
}

export async function analyzeEpisodeAssets({ episodeDir, assets, signal, onProgress }) {
  const media = {}
  const assetInfo = {}
  const entries = Object.entries(assets ?? {})
  // Hashing a 1 GB screen recording on every page view is not acceptable.
  // A matching file name + size + mtime reuses the previous probe and digest.
  let cached = {}
  try {
    cached = JSON.parse(await readFile(join(episodeDir, 'build', 'media.json'), 'utf8'))
  } catch { /* first analysis */ }
  let index = 0
  for (const [alias, item] of entries) {
    signal?.throwIfAborted?.()
    index += 1
    onProgress?.({ alias, done: index, total: entries.length })
    if (!item || typeof item.file !== 'string') {
      media[alias] = { ...item, error: '素材缺少 file 字段' }
      continue
    }
    const file = resolve(episodeDir, item.file)
    if (!inside(episodeDir, file)) {
      media[alias] = { ...item, error: '素材路径越界' }
      continue
    }
    let digest
    let info
    let autoMarks = {}
    try {
      const fileStat = await stat(file)
      item.mtimeMs = fileStat.mtimeMs
      item.size = fileStat.size
      const previous = cached[alias]
      if (previous && previous.file === item.file && previous.size === fileStat.size && previous.mtimeMs === fileStat.mtimeMs && previous.sha256) {
        digest = previous.sha256
        info = { kind: previous.kind, width: previous.width, height: previous.height, fps: previous.fps, duration: previous.duration }
      } else {
        digest = await sha256File(file)
        info = await probeMedia(file, { signal })
      }
      autoMarks = info.kind === 'video'
        ? (previous && previous.sha256 === digest && previous.autoMarks ? previous.autoMarks : await autoMarksFor(file, info, { signal, max: 40 }).catch(() => ({})))
        : {}
    } catch (error) {
      media[alias] = { ...item, error: error instanceof AssetError ? error.message : String(error?.message ?? error) }
      continue
    }
    const extension = extname(file).toLowerCase()
    if (!['.png', '.jpg', '.jpeg', '.webp', '.mov', '.mp4', '.m4v', '.webm', '.mkv'].includes(extension)) {
      media[alias] = { ...item, error: '不支持的格式' }
      continue
    }
    const thumbPath = join(episodeDir, 'build', 'thumbs', `${alias}-${digest.slice(0, 8)}.jpg`)
    let thumb = null
    try {
      await stat(thumbPath)
    } catch {
      try {
        await contactSheet(file, info, thumbPath, { signal })
      } catch (error) {
        media[alias] = { ...item, ...info, sha256: digest, error: `缩略图失败：${error.message}` }
        continue
      }
    }
    try {
      thumb = `data:image/jpeg;base64,${(await readFile(thumbPath)).toString('base64')}`
    } catch { /* thumbnail is a convenience */ }
    const record = { ...item, ...info, sha256: digest, marks: item.marks ?? {}, autoMarks }
    assetInfo[alias] = record
    media[alias] = { ...record, thumb }
  }
  await mkdir(join(episodeDir, 'build'), { recursive: true })
  await writeFile(join(episodeDir, 'build', 'media.json'), JSON.stringify(assetInfo, null, 2), { mode: 0o600 })
  return { media, assetInfo, errors: Object.values(media).filter((item) => item.error).length }
}
