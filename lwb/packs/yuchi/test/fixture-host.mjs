/**
 * A real pack scope over a fixture DSH.
 *
 * `LwbPackServices`, workspace ownership and session policy are the real host
 * code; only the session controller — the part that would call a model — is a
 * stand-in that answers from a script. Shared by the integration tests and the
 * live browser bench, so both exercise the same wiring.
 *
 * Nothing here ships in the pack.
 */
import { fileURLToPath } from 'node:url'

import { LwbPackServices } from '../../../dsh-bundle/pack-services.mjs'
import { LwbPackWorkspaces } from '../../../dsh-bundle/pack-workspaces.mjs'
import { inspectLwbPack } from '../../../dsh-bundle/pack-manager.mjs'

/** The default script: enough to tell a birth, a merge, a heartbeat and a chat apart. */
export function scriptedReply({ system, prompt }) {
  if (system.includes('情绪分类器')) return 'worried'
  if (prompt.includes('第一次睁开眼睛')) return '……这里有我的位置？'
  if (prompt.includes('更新进你的长期记忆')) return '- 船长不喝咖啡，喜欢桂花茶。'
  if (prompt.includes('空闲回合')) return '- 船长不喝咖啡，喜欢桂花茶。\n别忘了喝茶。'
  return '面包放这了。吃了再忙。'
}

/**
 * @param {object} options
 * @param {string} options.root - workspace root for every pack.
 * @param {(turn: { sessionId: string, system: string, prompt: string }) => string|null} [options.reply] - `null` ends the turn with thinking only.
 */
export async function createFixtureHost({ root, reply = scriptedReply }) {
  const logs = new Map()
  const cwds = new Map()
  const agents = new Map()
  /** Host-level listeners (`agent/created`, `agent/status`), as `ctx.on` registers them. */
  const hooks = new Map()
  const emit = (name, payload) => hooks.get(name)?.(payload)
  /** Scheduled tasks by id, as the host schedule service keeps them. */
  const schedules = new Map()
  const live = (sessionId, cwd) => {
    const agent = {
      id: sessionId, session: { header: { cwd } },
      // The public Model API, as DSH 0.2.2 exposes it: a recorded choice wins,
      // otherwise the Agent's live options follow the deployment default. A pack
      // Session names its own route here, because `agent/request` may no longer
      // change provider or model.
      model: (() => {
        let recorded = null
        return {
          current: () => (recorded ? { ...recorded } : { provider: 'fixture', model: 'deterministic-test' }),
          select: (selection) => { recorded = { ...selection } },
        }
      })(),
      // Turns run one after another, as an Agent's inbox does.
      pending: Promise.resolve(),
      whenIdle: async () => { await agent.pending },
      tools: new Map(),
      ctx: {
        on() {},
        tools: {
          restrict() { return () => {} },
          register(definition) { agent.tools.set(definition.name, definition); return () => agent.tools.delete(definition.name) },
        },
        systemPrompt: { section(section) { agent.system = section.text } },
      },
      // A notice or a channel message: one turn, answered from the script.
      followup: (message) => { agent.pending = agent.pending.then(() => turn(sessionId, message.content, message.source)) },
      inject: (message) => { logs.get(sessionId)?.push({ type: 'event', event: { type: 'user/message', seq: logs.get(sessionId).length + 1, data: { content: message.content, source: message.source } } }) },
      cancel: () => { agent.cancelled = true },
    }
    agents.set(sessionId, agent)
    return agent
  }
  const requests = []
  let fail = false
  /** One turn: `running`, the scripted answer appended to the log, `idle`. */
  async function turn(sessionId, content, source) {
    if (fail) throw new Error('模型暂不可用')
    const agent = agents.get(sessionId)
    emit('agent/status', { agent, status: 'running' })
    try {
      const system = agent.system?.() || ''
      const prompt = content.map(item => item.text).join('')
      requests.push({ sessionId, system, prompt, source })
      // A reasoning model thinks first; `null` from the script is a turn cut off mid-thought.
      const text = reply({ sessionId, system, prompt, source })
      const thought = { type: 'reasoning', text: `（思考）${prompt.slice(0, 40)}` }
      // Records keep the sequence number on the event, where DSH puts it: a
      // wrapper-level `seq` is not part of the wire shape, and a reader that
      // looks for one gets `undefined` on a real host while a fixture that
      // obliges would hide exactly that.
      const log = logs.get(sessionId)
      log.push(
        { type: 'event', event: { type: 'user/message', seq: log.length + 1, data: { content, ...(source ? { source } : {}) } } },
        { type: 'event', event: { type: 'assistant/message', seq: log.length + 2, data: { message: { content: text === null ? [thought] : [thought, { type: 'text', text }] } } } },
      )
    } finally {
      // Listeners run off the turn, as the host's emit does not await them.
      queueMicrotask(() => emit('agent/status', { agent, status: 'idle' }))
    }
  }
  /** Context pressure per Session, as the token meter would report it. */
  const pressure = new Map()
  const ctx = {
    on(name, listener) { hooks.set(name, listener) },
    get(name) {
      if (name !== 'schedule') return undefined
      // DSH 0.2.2's Host-wide task manager: typed timing, explicit target, and
      // id-addressed edit/view/history. The fixture keeps the same durable map
      // the pack's delivery hook reads.
      const entry = (item) => ({ ...item.record, target: { kind: 'session', sessionId: item.sessionId } })
      return {
        async create(request, actorSessionId) {
          const sessionId = request.target?.sessionId ?? actorSessionId
          const record = { id: `schedule-${schedules.size + 1}`, title: request.title, prompt: request.prompt, timing: request.timing, scheduledAt: '2030-01-01T13:00:00.000Z', status: 'active' }
          schedules.set(record.id, { sessionId, record })
          return entry(schedules.get(record.id))
        },
        async catalog() { return [...schedules.values()].map(entry) },
        async view({ id }) { const item = schedules.get(id); return item ? entry(item) : { id, code: 'schedule_not_found' } },
        async edit(request) {
          const item = schedules.get(request.id)
          if (!item) return { id: request.id, code: 'schedule_not_found' }
          if (request.action === 'delete') { schedules.delete(request.id); return { id: request.id, deleted: true } }
          Object.assign(item.record, request.patch)
          return entry(item)
        },
        async history() { return { records: [] } },
      }
    },
    credentials: {},
    agentDefaultModel: { currentSelection: () => ({ provider: 'fixture', model: 'deterministic-test' }) },
    permissionPresets: { set(session, preset) { session.permission = preset } },
    agentPresets: {
      register: async () => {}, resolve: async id => ({ id }),
    },
    agents: { get: id => agents.get(id) },
    sessionController: {
      // As in DSH: `create` reuses a named Session only while it is blank; one
      // that has a reply gets a freshly minted identity. Resume is `resolveAgent`.
      async create({ sessionId, cwd }) {
        if (logs.get(sessionId)?.length) {
          const minted = `${sessionId}-minted`
          logs.set(minted, []); cwds.set(minted, cwd); live(minted, cwd)
          return { sessionId: minted }
        }
        if (!logs.has(sessionId)) { logs.set(sessionId, []); cwds.set(sessionId, cwd) }
        if (!agents.has(sessionId)) live(sessionId, cwd)
        return { sessionId }
      },
      async resolveAgent(sessionId) {
        if (agents.has(sessionId)) return { agent: agents.get(sessionId) }
        if (!logs.has(sessionId)) return { error: Object.assign(new Error('not found'), { code: 'session/not-found' }) }
        const agent = live(sessionId, cwds.get(sessionId))
        await hooks.get('agent/created')?.({ agent })
        return { agent }
      },
      // Standard-preset sessions route their model through here; the fixture's
      // script ignores the choice, but the call has to exist.
      async selectModel() {},
      async prompt({ sessionId, content }) {
        if (fail) throw new Error('模型暂不可用')
        const agent = agents.get(sessionId)
        const run = agent.pending.then(() => turn(sessionId, content))
        agent.pending = run.catch(() => {})
        await run
      },
      async *follow({ address }) { yield { type: 'snapshot', records: logs.get(address.sessionId) || [] } },
      async projections({ sessionId }) {
        const turns = (logs.get(sessionId) || []).filter(r => r.event.type === 'assistant/message').length
        return { asOfSeq: turns * 2, values: { sessionStats: { turns }, tokenUsage: { uncachedInputTokens: 100 * turns, outputTokens: 20 * turns }, contextPressure: pressure.get(sessionId) || {} } }
      },
    },
  }
  const manifest = (await inspectLwbPack(fileURLToPath(new URL('..', import.meta.url)))).manifest
  let services = null
  return {
    ctx, logs, agents, requests, manifest, schedules, hooks,
    /** Deliver a due schedule, the way the host does: into its bound Session. */
    async fire(id) {
      const { sessionId, record } = schedules.get(id)
      const found = await ctx.sessionController.resolveAgent(sessionId)
      found.agent.followup({ content: [{ type: 'text', text: `[SCHEDULE REMINDER]\n${record.prompt}` }], source: { kind: 'schedule' } })
      await found.agent.whenIdle()
    },
    /** Call one of a Session's pack tools the way the model would. */
    async callTool(sessionId, name, args) {
      const tool = agents.get(sessionId)?.tools.get(name)
      if (!tool) throw new Error(`no tool ${name} on ${sessionId}`)
      return tool.execute(args, { agent: { id: sessionId }, signal: AbortSignal.timeout(60_000) })
    },
    fail: value => { fail = value },
    pressure: (sessionId, value) => { pressure.set(sessionId, value) },
    /** A fresh services instance each time, over the same session log: a host restart. */
    mount: () => {
      services = new LwbPackServices(ctx, new LwbPackWorkspaces({ root }))
      return services.mount(manifest)
    },
    unmount: async () => {
      await services?.unmount(manifest.id)
      agents.clear()
    },
  }
}
