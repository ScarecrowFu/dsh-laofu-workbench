import { join } from 'node:path'
import { lstat } from 'node:fs/promises'

export function arenaStudio(store) {
  function row(match) {
    const ready = match.export?.status === 'succeeded' && /^video-[a-z0-9-]+\.mp4$/iu.test(match.export.file)
    return { id: match.id, title: match.title, version: match.updatedAt, updatedAt: match.updatedAt, menu: 'history',
      type: ready ? 'video' : match.status === 'running' ? 'running' : 'project',
      status: ready ? '已导出视频' : match.status === 'running' ? '比赛中' : '比赛记录' }
  }
  return {
    async list() { return (await store.list()).map(row) },
    async export(ctx, id) {
      const match = await store.get(id)
      if (row(match).type !== 'video') throw new Error('请先导出比赛视频。')
      const path = join(store.directory(id), match.export.file)
      if (!(await lstat(path)).isFile()) throw new Error('视频已失效。')
      return { ...row(match), path }
    },
  }
}
