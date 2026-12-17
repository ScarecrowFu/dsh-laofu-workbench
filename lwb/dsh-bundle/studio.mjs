// The host holds briefs and links. Media, measurements and execution remain
// with their owner. A handoff resolves the selected record again on the host.
import { suggest } from './studio-assistant.mjs'
import { randomUUID } from 'node:crypto'
import { mkdir } from 'node:fs/promises'
import { join } from 'node:path'
import { readJson, writeJsonAtomic, SerialQueue } from '../pack-sdk/store.mjs'

function clean(value, size = 160) {
  return typeof value === 'string' ? value.trim().slice(0, size) : ''
}

/** A target that accepts {handoffId, key} must never create the same thing twice. */
const HANDOFF_UNCERTAIN = '上次交接可能已完成，请在目标核对。这条待确认记录已保留，不会自动重复交接；核对后可在工作室清除它。'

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
    const entry = { id, name, scope, provider, request: operation => scope.request(context => {
      scope.signal.throwIfAborted()
      return operation(context)
    }) }
    this.providers.set(id, entry)
    return () => { if (this.providers.get(id) === entry) this.providers.delete(id) }
  }

  async read() {
    let state
    try { state = await readJson(this.file) }
    catch (e) {
      if (e.code !== 'ENOENT') throw e
      state = { schema: 1, revision: 0, briefs: [], profile: {}, links: [] }
    }
    // Older studio files have no pending log; keep the shape stable without
    // rewriting until the next real change.
    return { ...state, pendingHandoffs: Array.isArray(state.pendingHandoffs) ? state.pendingHandoffs : [] }
  }

  /** The file is shared by every studio operation; tests may replace this seam to simulate a failed write. */
  async writeState(state) {
    await mkdir(this.root, { recursive: true, mode: 0o700 })
    await writeJsonAtomic(this.file, state)
  }

  /** The handoffs that were started but have neither a link nor a dismissal yet. */
  async pendingHandoffs() {
    return (await this.read()).pendingHandoffs ?? []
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

  async suggest(ctx, input) {
    const provider = [...this.providers.values()].find(item => item.provider.planner)
    if (!provider) throw new Error('请先加载口播创作或测评制片以使用 AI 策划。')
    const state = await this.overview()
    const records = [
      ...state.briefs.filter(row => !row.archived).map(row => ({ ...row, type: 'idea', from: 'studio' })),
      ...state.sources.flatMap(source => source.rows.map(row => ({ ...row, from: source.id }))),
    ].sort((a, b) => String(b.updatedAt).localeCompare(String(a.updatedAt)))
    const choices = input.includeTitles ? records.slice(0, 12).flatMap(row =>
      state.sources.flatMap(target => target.actions.filter(action => action.accepts.includes(row.type)).map(action =>
        ({ title: row.title, status: row.status, id: row.id, version: row.version, from: row.from,
          to: target.id, action: action.key, label: action.label })))) : []
    return provider.request(() => suggest(ctx, provider.scope, input, choices, state.profile))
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
        const row = { title, day: clean(input.day, 10), series: clean(input.series, 80), note: clean(input.note, 4000), updatedAt: now }
        if (current) Object.assign(current, row, { version: current.version + 1 })
        else state.briefs.unshift({ ...row, id: randomUUID(), version: 1 })
      } else if (op === 'plan') {
        if (!Array.isArray(input.ideas) || !input.ideas.length || input.ideas.length > 7) throw new Error('请选择 1 至 7 条内容。')
        const ideas = input.ideas.map(item => {
          const title = clean(item.title)
          if (!title) throw new Error('内容标题不能为空。')
          return { id: randomUUID(), version: 1, title, series: clean(item.series, 80), note: clean(item.note, 4000),
            day: clean(item.day, 10), updatedAt: now }
        })
        state.briefs.unshift(...ideas)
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
        const instruction = clean(input.instruction, 500)
        const key = JSON.stringify([input.from, input.id, input.version, input.to, input.action, instruction])
        // Fail closed before even asking the source again: a target that
        // cannot deduplicate a handoff must not be called twice for this key.
        if (state.pendingHandoffs.some(row => row.key === key) && action.handoffIdempotent !== true) throw new Error(HANDOFF_UNCERTAIN)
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
        const existing = state.links.find(link => link.key === key)
        if (existing) return existing.result

        // Persist the intent before calling the target. The handoffId is the
        // idempotency key the receiver keeps on its own record, so a crash
        // between receive and the link write can be retried without creating a
        // second task/project. The pending write deliberately leaves revision
        // alone: the success path still bumps it exactly once, as before.
        let pending = state.pendingHandoffs.find(row => row.key === key)
        if (!pending) {
          pending = {
            key, handoffId: randomUUID(), from: input.from, id: input.id, version: artifact.version,
            to: input.to, action: input.action, label: action.label, instruction,
            createdAt: now, updatedAt: now, attempts: 0,
          }
          state.pendingHandoffs.unshift(pending)
          await this.writeState(state)
        }
        const handoffId = pending.handoffId
        try {
          result = await target.request(context => action.receive(context, artifact, instruction, { handoffId, key }))
        } catch (error) {
          // Keep the pending record; record the last failure only as best
          // effort, because the durable pending record is what matters.
          const current = state.pendingHandoffs.find(row => row.handoffId === handoffId)
          if (current) {
            current.attempts = (current.attempts ?? 0) + 1
            current.lastError = clean(error?.message, 300)
            current.updatedAt = new Date().toISOString()
            await this.writeState(state).catch(() => {})
          }
          throw error
        }
        state.pendingHandoffs = state.pendingHandoffs.filter(row => row.key !== key && row.handoffId !== handoffId)
        state.links.unshift({ key, from: input.from, id: input.id, to: input.to, at: now, label: action.label, result })
      } else if (op === 'handoff-dismiss') {
        const key = typeof input.key === 'string' ? input.key : ''
        const handoffId = typeof input.handoffId === 'string' ? input.handoffId : ''
        if (!key && !handoffId) throw new Error('请指定要清除的待确认交接。')
        const index = state.pendingHandoffs.findIndex(row => (key && row.key === key) || (handoffId && row.handoffId === handoffId))
        if (index === -1) throw new Error('没有找到这条待确认交接。')
        const [removed] = state.pendingHandoffs.splice(index, 1)
        result = { dismissed: true, key: removed.key, handoffId: removed.handoffId }
      } else throw new Error('未知的工作室操作。')
      state.revision++
      await this.writeState(state)
      return result ?? { saved: true }
    })
  }
}
