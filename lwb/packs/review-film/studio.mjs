import { join } from 'node:path'
import { createHash } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { lstat } from 'node:fs/promises'
import { SIZES } from './engine/cover.mjs'
import { applyExperimentSet } from './engine/experiment-set.mjs'

function handoffOf(value) {
  if (!value || typeof value !== 'object') return null
  const handoffId = typeof value.handoffId === 'string' ? value.handoffId.trim().slice(0, 128) : ''
  if (!handoffId) return null
  const key = typeof value.key === 'string' ? value.key.slice(0, 4000) : ''
  return { handoffId, ...(key ? { key } : {}) }
}

function projectFacts(material) {
  const facts = { values: {}, prices: [0, 0, 0], runs: {}, expect: {} }
  if (material.type === 'idea') facts.brief = { title: material.title, note: material.note, source: material.id }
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
  return facts
}

export function filmStudio(store, runs) {
  function entry(item) {
    const ready = item.delivery?.pass && item.revision === item.delivery.revision
    return { id: item.id, type: ready ? 'video' : 'project', version: item.revision, menu: 'studio',
      updatedAt: item.updatedAt, title: item.title, status: ready ? '成片已验收' : '制作中' }
  }
  return {
    planner: true,
    list: () => store.entries().map(item => {
      const run = runs?.list(item.id)?.[0]
      if (!run || run.createdAt < item.updatedAt && !runs.active(item.id)) return entry(item)
      if (runs.active(item.id)) return { ...entry(item), type: 'running', status: '制片中', note: run.progress.at(-1)?.label }
      if (run.status === 'failed') return { ...entry(item), attention: true, status: '制片需处理', note: run.error }
      return entry(item)
    }),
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
        accepts: ['experiment', 'idea', 'experiment-set'], label: '创建制片项目', handoffIdempotent: true,
        async receive(ctx, material, _instruction, handoff) {
          if (material?.type === 'experiment-set') return applyExperimentSet(store, material, handoff)
          const sourceHandoff = handoffOf(handoff)
          if (sourceHandoff) {
            const existing = store.entries().find(entry => entry.sourceHandoff?.handoffId === sourceHandoff.handoffId)
            if (existing) {
              // A previous attempt may have written the episode but stopped
              // before its facts. Revision 0 is the just-created state; any
              // later save means someone already owns that file, so leave it.
              const project = await store.readProject(existing.id)
              if (project.episode.revision === 0) {
                await store.saveFacts(existing.id, JSON.stringify(projectFacts(material)), 0).catch(error => {
                  if (error?.code !== 'REVISION_CONFLICT') throw error
                })
              }
              return { id: existing.id, title: existing.title, menu: 'studio' }
            }
          }
          const item = await store.create(material.title, sourceHandoff ? { sourceHandoff } : undefined)
          await store.saveFacts(item.id, JSON.stringify(projectFacts(material)), item.revision)
          return { id: item.id, title: item.title, menu: 'studio' }
        },
      },
    },
  }
}
