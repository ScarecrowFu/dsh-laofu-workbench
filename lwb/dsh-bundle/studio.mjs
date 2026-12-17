// The host holds briefs and links. Media, measurements and execution remain
// with their owner. A handoff resolves the selected record again on the host.
import { randomUUID } from 'node:crypto'
import { mkdir } from 'node:fs/promises'
import { join } from 'node:path'
import { readJson, writeJsonAtomic, SerialQueue } from '../pack-sdk/store.mjs'

function clean(value, size = 160) {
  return typeof value === 'string' ? value.trim().slice(0, size) : ''
}

export class Studio {
  constructor(root) {
    this.root = join(root, 'studio')
    this.file = join(this.root, 'index.json')
    this.providers = new Map()
    this.queue = new SerialQueue()
  }

  register(manifest, scope, provider) {
    const { id, name } = manifest
    if (this.providers.has(id)) throw new Error('重复的工作室入口')
    const entry = { id, name, provider, request: operation => scope.request(context => {
      scope.signal.throwIfAborted()
      return operation(context)
    }) }
    this.providers.set(id, entry)
    return () => { if (this.providers.get(id) === entry) this.providers.delete(id) }
  }

  async read() {
    try { return await readJson(this.file) }
    catch (e) {
      if (e.code !== 'ENOENT') throw e
      return { schema: 1, revision: 0, briefs: [], profile: {}, links: [] }
    }
  }

  async overview() {
    const state = await this.read()
    const sources = await Promise.all([...this.providers.values()].map(async ({ id, name, provider, request }) => {
      const info = { id, name, actions: Object.entries(provider.actions ?? {}).map(([key, action]) =>
        ({ key, label: action.label, accepts: action.accepts })) }
      try {
        const rows = await request(context => provider.list(context))
        return { ...info, rows }
      } catch (e) {
        return { id, name, rows: [], actions: [], error: e.message }
      }
    }))
    return { ...state, sources }
  }

  async change(input) {
    return this.queue.run('studio', async () => {
      const state = await this.read()
      if (input?.revision !== state.revision) throw new Error('工作室有新内容，请刷新后重试。')
      const now = new Date().toISOString()
      const { op } = input
      let result
      if (op === 'profile') {
        state.profile = { name: clean(input.name, 60), audience: clean(input.audience, 300), style: clean(input.style, 500) }
      } else if (op === 'brief') {
        const title = clean(input.title)
        if (!title) throw new Error('先写下内容标题或想法。')
        const current = input.id && state.briefs.find(row => row.id === input.id)
        if (input.id && !current) throw new Error('找不到这条内容。')
        const row = { title, series: clean(input.series, 80), note: clean(input.note, 4000), updatedAt: now }
        if (current) Object.assign(current, row, { version: current.version + 1 })
        else state.briefs.unshift({ ...row, id: randomUUID(), version: 1 })
      } else if (op === 'archive') {
        const row = state.briefs.find(item => item.id === input.id)
        if (!row) throw new Error('找不到这条内容。')
        row.archived = !row.archived
      } else if (op === 'handoff') {
        const target = this.providers.get(input.to)
        const actions = target?.provider.actions
        if (!actions || !Object.hasOwn(actions, input.action)) throw new Error('请先加载目标能力。')
        const action = actions[input.action]
        const from = this.providers.get(input.from)
        const read = async () => {
          if (input.from !== 'studio') {
            if (!from?.provider.export) throw new Error('来源已卸载，请重新加载。')
            return from.request(context => from.provider.export(context, input.id, input.version))
          }
          const row = state.briefs.find(item => item.id === input.id && !item.archived)
          return row && { ...row, type: 'idea', profile: state.profile }
        }
        const artifact = await read()
        if (!artifact || artifact.version !== input.version || !action.accepts.includes(artifact.type)) {
          throw new Error('来源已变更或不适用，请刷新后重新选择。')
        }
        const key = JSON.stringify([input.from, input.id, artifact.version, input.to, input.action, clean(input.instruction, 500)])
        const existing = state.links.find(link => link.key === key)
        if (existing) return existing.result
        result = await target.request(context => action.receive(context, artifact, clean(input.instruction, 500)))
        state.links.unshift({ key, from: input.from, id: input.id, to: input.to, at: now, label: action.label, result })
      } else throw new Error('未知的工作室操作。')
      state.revision++
      await mkdir(this.root, { recursive: true, mode: 0o700 })
      await writeJsonAtomic(this.file, state)
      return result ?? { saved: true }
    })
  }
}
