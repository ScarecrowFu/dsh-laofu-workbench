import { randomUUID } from 'node:crypto'
import { appendFile, mkdir, rename, rm, stat } from 'node:fs/promises'
import { basename, extname, join } from 'node:path'
import { SerialQueue } from '../../pack-sdk/store.mjs'
import { COVER_EXT, VIDEO_EXT } from './auto-publish-importer.mjs'

/** Browser-picked files are copied into the owner's workspace. Original files never change. */
export class MediaInbox {
  constructor(root) {
    this.root = join(root, 'data', 'inbox')
    this.pending = new Map()
    this.queue = new SerialQueue()
  }

  async begin({ name, size }) {
    const file = basename(String(name)).replace(/[^\p{L}\p{N} _.()-]/gu, '_').slice(-180)
    const ext = extname(file).toLowerCase()
    const limit = VIDEO_EXT.has(ext) ? 4 * 1024 ** 3 : COVER_EXT.has(ext) ? 25 * 1024 ** 2 : 0
    if (!Number.isSafeInteger(size) || size < 1 || size > limit) throw new Error('视频需在 4 GB 以内，图片需在 25 MB 以内。请检查格式和大小。')
    const id = randomUUID()
    const dir = join(this.root, id)
    await mkdir(dir, { recursive: true, mode: 0o700 })
    this.pending.set(id, { dir, file, size, offset: 0 })
    return { id }
  }

  part({ id, offset, data, cancel }) {
    return this.queue.run(id, async () => {
      const item = this.pending.get(id)
      if (!item) throw new Error('导入已结束。')
      if (cancel) {
        this.pending.delete(id)
        await rm(item.dir, { recursive: true, force: true })
        return { cancelled: true }
      }
      if (offset !== item.offset || typeof data !== 'string' || data.length > 800000) throw new Error('分片无效，请重新选择文件。')
      const bytes = Buffer.from(data, 'base64')
      if (!bytes.length || offset + bytes.length > item.size) throw new Error('文件大小不匹配。')
      const temp = join(item.dir, '.part')
      await appendFile(temp, bytes, { mode: 0o600 })
      item.offset += bytes.length
      if (item.offset !== item.size) return { offset: item.offset }
      if ((await stat(temp)).size !== item.size) throw new Error('导入不完整。')
      const path = join(item.dir, item.file)
      await rename(temp, path)
      this.pending.delete(id)
      return { offset: item.size, path }
    })
  }

  async close() {
    await Promise.allSettled([...this.pending.keys()].map(id => this.part({ id, cancel: true })))
  }
}
