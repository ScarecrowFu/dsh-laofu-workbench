// AI planning must work before any capability pack is loaded: a configured
// scene model runs in the host's restricted, tool-less Session, inside its own
// directory, and is disposed on every path. The existing cost confirmation and
// pack planner stay intact. Everything here is a local fake model.
import assert from 'node:assert/strict'
import { after, test } from 'node:test'
import { mkdtemp, rm, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

// `runtime-config.mjs` resolves the product home at import time, and the
// studio writes index.json below it. Isolate the whole process before the
// service module is loaded so no real product data is read or written.
const productHome = await mkdtemp(join(tmpdir(), 'lwb-studio-native-'))
process.env.LWB_PRODUCT_HOME = productHome
const { LwbPackServices } = await import('../pack-services.mjs')

after(() => rm(productHome, { recursive: true, force: true }))

const SELECTION = Object.freeze({ provider: 'lwb', model: 'deepseek-v4.1-flash' })

function makeHost({ selection = SELECTION, answer = '{"summary":"先确认水温","ideas":[{"title":"咖啡水温实验"}]}' } = {}) {
  const calls = []
  const handlers = new Map()
  const payloads = []
  const created = []
  let reply = answer
  const ctx = {
    agentDefaultModel: { currentSelection: () => selection },
    // No route is registered as configurable: an unprovable credential must
    // not block a scene call (the same rule the pack path follows).
    llm: {},
    on(name, callback) { handlers.set(name, callback); return () => handlers.delete(name) },
    agentPresets: {
      register: async options => { calls.push(['preset.register', options]); return () => {} },
      resolve: async id => ({ id }),
      mount: async (_agentCtx, id) => calls.push(['preset.mount', id]),
    },
    permissionPresets: { set: (_session, value) => calls.push(['permission.set', value]) },
    agents: {
      async create(options) {
        calls.push(['agent.create', options])
        await options.setup({})
        const agent = {
          id: options.sessionId,
          ctx: {
            on: name => calls.push(['agent.on', name]),
            tools: { restrict: policy => calls.push(['tools.restrict', policy]) },
            systemPrompt: { section: section => calls.push(['system.section', section.name]) },
          },
          model: { select: next => calls.push(['agent.model.select', next]) },
          session: { header: { cwd: options.meta.cwd } },
          followup(message) {
            calls.push(['agent.followup', message])
            payloads.push(JSON.parse(message.content[0].text))
          },
          async whenIdle() {
            const handler = handlers.get('session/event')
            handler({ id: agent.id }, { type: 'assistant/message', data: { message: { content: reply } } })
            handler({ id: agent.id }, { type: 'turn/end', data: { reason: { kind: 'completed' } } })
          },
        }
        created.push(agent)
        return { agent, dispose: async () => calls.push(['agent.dispose', options.sessionId]) }
      },
    },
  }
  return { ctx, calls, handlers, payloads, created, setAnswer: value => { reply = value } }
}

async function authorized(services, prompt) {
  const revision = async () => (await services.studio.read()).revision
  const quote = await services.studio.change({ op: 'cost-quote', revision: await revision(), prompt })
  const auth = await services.studio.change({
    op: 'cost-authorize', revision: await revision(),
    planId: quote.quote.id, cap: quote.quote.estimate.creditsMax,
  })
  return { planId: quote.quote.id, authorizationId: auth.authorization.id }
}

test('a configured scene model plans with no capability pack loaded', async () => {
  const host = makeHost()
  const services = new LwbPackServices(host.ctx, {}, {})
  assert.equal(services.studio.providers.size, 0, 'no pack is mounted')

  const auth = await authorized(services, '准备一期咖啡水温实验')

  // The existing confirmation is still the gate: without the authorization the
  // same request is refused before any Session exists.
  await assert.rejects(services.studio.suggest(host.ctx, {
    prompt: '准备一期咖啡水温实验', planId: auth.planId, authorizationId: 'not-the-one',
  }), /授权/)
  assert.equal(host.calls.filter(call => call[0] === 'agent.create').length, 0)

  const suggestion = await services.studio.suggest(host.ctx, {
    prompt: '准备一期咖啡水温实验', ...auth,
  })
  assert.equal(suggestion.ideas[0].title, '咖啡水温实验')
  assert.equal(suggestion.cost.settled, true)
  assert.equal(suggestion.cost.charged, false)

  const create = host.calls.find(call => call[0] === 'agent.create')[1]
  assert.match(create.sessionId, /^lwb-studio-/u, 'the planning Session is its own identity')
  assert.equal(create.meta.agentPreset, 'lwb-pack-no-tools', 'the host uses the same restricted preset')
  assert.deepEqual(create.agentOptions, SELECTION, 'the scene default route is reused')
  assert.equal(create.meta.cwd, join(productHome, 'studio', 'assistant'))
  assert.equal((await stat(create.meta.cwd)).isDirectory(), true, 'the Session has its own local directory')
  assert.ok(host.calls.some(call => call[0] === 'permission.set' && call[1] === 'workspace-write'))
  assert.ok(host.calls.some(call => call[0] === 'tools.restrict'
    && Array.isArray(call[1].allow) && call[1].allow.length === 0), 'no tool may reach the model')
  assert.deepEqual(host.calls.filter(call => call[0] === 'agent.dispose').length, 1, 'the Agent is disposed once')
  assert.equal(host.payloads.length, 1)
  assert.equal(host.payloads[0].prompt, '准备一期咖啡水温实验')
  assert.equal((await services.studio.read()).briefs.length, 0, 'planning stays read-only until acceptance')
})

test('a missing scene model points to settings and creates no Session', async () => {
  const host = makeHost({ selection: null })
  const services = new LwbPackServices(host.ctx, {}, {})
  await assert.rejects(services.studioSuggest(host.ctx, { prompt: '准备一期' }, [], {}, {}),
    /场景任务默认模型/u)
  assert.equal(host.calls.filter(call => call[0] === 'agent.create').length, 0)
})

test('an unavailable restricted preset points to DSH session settings', async () => {
  const host = makeHost()
  host.ctx.agentPresets.register = async () => { throw new Error('preset registry offline') }
  const services = new LwbPackServices(host.ctx, {}, {})
  await assert.rejects(services.studioSuggest(host.ctx, { prompt: '准备一期' }, [], {}, {}),
    /无法创建 AI 策划会话.*DSH 会话设置/u)
  assert.equal(host.calls.filter(call => call[0] === 'agent.create').length, 0)
})

test('a loaded pack planner is still used and flags imported manuscripts for explicit finalization', async () => {
  const host = makeHost({ answer: '{"choice":1}' })
  const services = new LwbPackServices(host.ctx, {}, {})
  const revision = async () => (await services.studio.read()).revision
  await services.studio.change({ op: 'brief', revision: await revision(), title: '一条灵感' })
  await services.studio.change({ op: 'script-import', revision: await revision(), title: '已有稿件', scriptText: '第一段全文。' })

  const seen = []
  services.studio.register({ id: 'spoken-video', name: '口播' }, {
    signal: new AbortController().signal,
    request: operation => operation({ workspacePath: productHome }),
    withAgent: async operation => operation({
      id: 'pack-planner',
      followup(message) { seen.push(JSON.parse(message.content[0].text)) },
      whenIdle() {
        const handler = host.handlers.get('session/event')
        const index = seen[0].choices.find(choice => choice.label === '进入口播配音').index
        handler({ id: 'pack-planner' }, { type: 'assistant/message', data: { message: { content: JSON.stringify({ choice: index }) } } })
        handler({ id: 'pack-planner' }, { type: 'turn/end', data: { reason: { kind: 'completed' } } })
      },
    }),
  }, {
    planner: true,
    list: async () => [],
    actions: {
      write: { label: '加入待写稿', accepts: ['idea'] },
      voiceover: { label: '进入口播配音', accepts: ['script'] },
    },
  })

  const quote = await services.studio.change({ op: 'cost-quote', revision: await revision(), prompt: '给这篇定稿配音', includeTitles: true })
  const auth = await services.studio.change({
    op: 'cost-authorize', revision: await revision(),
    planId: quote.quote.id, cap: quote.quote.estimate.creditsMax,
  })
  const suggestion = await services.studio.suggest(host.ctx, {
    prompt: '给这篇定稿配音', includeTitles: true,
    planId: quote.quote.id, authorizationId: auth.authorization.id,
  })

  assert.equal(seen.length, 1)
  assert.equal(seen[0].choices.length, 2)
  assert.equal(suggestion.choice.label, '进入口播配音')
  assert.equal(suggestion.choice.requiresFinalization, true, 'an imported manuscript cannot be handed off by the model')
  assert.equal(host.calls.filter(call => call[0] === 'agent.create').length, 0, 'the pack planner keeps its own composition')
})