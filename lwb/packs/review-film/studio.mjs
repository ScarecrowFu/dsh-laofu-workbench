import { join } from 'node:path'
import { createHash } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { lstat } from 'node:fs/promises'
import { SIZES } from './engine/cover.mjs'

export function filmStudio(store) {
  function entry(item) {
    const ready = item.delivery?.pass && item.revision === item.delivery.revision
    return { id: item.id, type: ready ? 'video' : 'project', version: item.revision, menu: 'studio',
      updatedAt: item.updatedAt, title: item.title, status: ready ? '成片已验收' : '制作中' }
  }
  return {
    planner: true,
    list: () => store.entries().map(entry),
    async export(ctx, id) {
      const item = store.entries().find(row => row.id === id)
      if (!item || entry(item).type !== 'video') throw new Error('需要重新验收本版成片。')
      const { episode, dir } = await store.readProject(id)
      const path = join(dir, 'out', '成片.mp4')
      const hash = createHash('sha256')
      for await (const chunk of createReadStream(path)) hash.update(chunk)
      if (hash.digest('hex') !== item.delivery.sha256) throw new Error('成片有变化，请重新验收。')
      const covers = {}
      for (const size of SIZES) {
        const file = join(dir, 'out', '封面', size.name + '.png')
        if ((await lstat(file).catch(() => null))?.isFile()) covers[size.name.replace('比', ':')] = file
      }
      return { ...entry(item), path, covers, description: episode.summary || episode.subtitle, version: episode.revision }
    },
    actions: {
      produce: {
        accepts: ['experiment', 'idea'], label: '创建制片项目',
        async receive(ctx, material) {
          const facts = { values: {}, prices: [0, 0, 0], runs: {}, expect: {} }
          if (material.type === 'experiment') {
            // No pricing claim. Keep first and cumulative data separate and
            // explicitly preserve cache writes, absent from the 3-price model.
            facts.evidence = { task: material.id, version: material.version, runs: material.runs }
            for (const [i, run] of material.runs.entries()) {
              const t = run.first?.tokens
              const counts = t && [t.uncachedInput, t.output, t.cacheRead, t.cacheWrite]
              if (counts?.every(Number.isSafeInteger)) facts.values['实验' + (i + 1) + '首轮用量'] = counts.reduce((a, b) => a + b)
            }
          }
          const item = await store.create(material.title)
          await store.saveFacts(item.id, JSON.stringify(facts), item.revision)
          if (material.type === "idea" && material.note) await store.saveMeta(item.id, { summary: material.note }, item.revision + 1)
          return { id: item.id, title: item.title, menu: 'studio' }
        },
      },
    },
  }
}
