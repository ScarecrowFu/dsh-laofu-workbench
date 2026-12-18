// A real render smoke for the seeded studio home. Unlike the source contract
// above, this boots the shipped bundle, answers the studio RPC with synthetic
// rows, and proves the first screen is a product page rather than a crash.
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import vm from 'node:vm'
import test from 'node:test'

const require = createRequire(import.meta.url)
const upstreamRequire = createRequire(new URL('../../../vendor/deepseek-harness/package.json', import.meta.url))
const { JSDOM } = upstreamRequire('jsdom')
const React = require('react')
const { createRoot } = require('react-dom/client')

const clientPath = new URL('../client.js', import.meta.url)

const PACKS = [{
  id: 'spoken-video', packageName: '@scitiger-ai/lwb-spoken-video', name: '口播视频内容创作', version: '0.2.0',
  description: '口播', menus: [{ id: 'scripts', label: '稿件' }, { id: 'signals', label: '信号' }, { id: 'topics', label: '选题' }],
}]
const MARKET = { packs: PACKS.map(pack => ({ ...pack, status: 'loaded', market: { category: '内容创作', order: 0 } })) }

const STUDIO = {
  schema: 1, revision: 8,
  profile: { name: '老傅' },
  briefs: [
    {
      id: 'brief-news', version: 1, title: '今天 deepseek-v4.1 flash 发布了 1214版本，我需要做一期视频',
      note: '今天 deepseek-v4.1 flash 发布了 1214版本，我需要做一期视频', updatedAt: '2026-12-18T09:10:00.000Z',
    },
    {
      id: 'brief-script', version: 2, title: '已有稿件：一次测评', note: '', scriptText: '这是一篇已经写好的口播稿。', updatedAt: '2026-12-18T08:00:00.000Z',
    },
  ],
  links: [{ from: 'studio', id: 'brief-news', to: 'spoken-video', result: { id: 'project-1', title: 'deepseek 1214 版本解读', menu: 'scripts' } }],
  pendingHandoffs: [{ key: 'handoff-key', label: '加入待写稿', to: 'spoken-video', updatedAt: '2026-12-18T09:00:00.000Z' }],
  plans: [],
  planRunner: { running: false },
  preferenceView: { general: {}, platformLayers: [], seriesLayers: [], note: '优先级：本次指令 > 已确认平台稿 > 系列设置 > 平台设置 > 通用偏好' },
  automation: {
    note: '只做本地准备，不发布。',
    safeHandoffActions: [
      { to: 'spoken-video', packName: '口播视频内容创作', action: 'write', label: '加入待写稿', accepts: ['idea'] },
    ],
  },
  creators: [], activeCreatorId: '', library: { suggestions: [], imports: [] },
  sources: [
    {
      id: 'spoken-video', name: '口播视频内容创作',
      actions: [{ key: 'write', label: '加入待写稿', accepts: ['idea'] }],
      rows: [{ id: 'project-1', type: 'project', version: 3, title: 'deepseek 1214 版本解读', status: '待写稿', updatedAt: '2026-12-18T09:20:00.000Z', menu: 'scripts' }],
    },
    {
      id: 'account-review', name: '账号复盘',
      actions: [], rows: [{ id: 'gap-1', type: 'idea', version: 1, title: '版本更新解读的缺口', status: '账号复盘 · 选题', updatedAt: '2026-12-17T12:00:00.000Z', menu: 'topics' }],
    },
  ],
}

async function mountStudio(studioData = STUDIO) {
  const dom = new JSDOM('<!doctype html><title>DSH</title><body></body>', { url: 'http://localhost/' })
  const window = dom.window
  window.localStorage.setItem('lwb.workbench.v3', JSON.stringify({ page: 'studio', baseContractVersion: 9, stateUpdatedAt: Date.now() }))
  Object.defineProperty(window, 'matchMedia', {
    configurable: true,
    value: () => ({ get matches() { return false }, addEventListener() {}, removeEventListener() {} }),
  })
  const events = new Map()
  const cleanups = []
  const ctx = {
    services: new Map(),
    get(name) { return this.services.get(name) },
    provide(name, value) { this.services.set(name, value) },
    on(event, handler) {
      const handlers = events.get(event) || new Set()
      handlers.add(handler)
      events.set(event, handlers)
      return () => handlers.delete(handler)
    },
    effect(fn) {
      const cleanup = fn()
      if (typeof cleanup === 'function') cleanups.push(cleanup)
      return cleanup
    },
  }
  const slots = new Map()
  ctx.slots = {
    inject(name, register) { return register() },
    register({ name }, component) { slots.set(name, component); return () => slots.delete(name) },
  }
  ctx.provide('slots', ctx.slots)
  const current = { ...studioData, briefs: [...(studioData.briefs || [])] }
  let created = 0
  const call = async (path, method, options) => {
    if (method === 'lwbPacks/visibility') return { ok: true, value: { sessionIds: [], workspacePaths: [] } }
    if (method === 'lwbPacks/list') return { ok: true, value: { packs: PACKS } }
    if (method === 'lwbPacks/market') return { ok: true, value: MARKET }
    if (method === 'lwbPacks/studio') return { ok: true, value: current }
    if (method === 'lwbPacks/studioChange') {
      const request = options?.args?.request || {}
      current.revision += 1
      if (request.op === 'brief') {
        const brief = { id: 'brief-created-' + (++created), title: request.title, note: request.note || '', version: 1, updatedAt: new Date().toISOString() }
        current.briefs = [brief, ...current.briefs]
        return { ok: true, value: { revision: current.revision, brief } }
      }
      return { ok: true, value: { revision: current.revision } }
    }
    return { ok: true, value: {} }
  }
  ctx.provide('connection', { rpc: { call }, state: { subscribe: () => () => {}, getSnapshot: () => 'connected' } })
  for (const name of ['sessions', 'workspaces', 'uiWorkspace', 'layout', 'locale', 'modules', 'remote']) ctx.provide(name, {})
  ctx.provide('layout', { toggleSidebar() {} })

  let plugin
  const primitives = new Proxy({}, { get: () => () => null })
  vm.runInNewContext(await readFile(clientPath, 'utf8'), {
    window: Object.assign(window, { __ModuleLoader__: { load({ factory }) {
      plugin = factory((name) => name === '@deepseek-ai/dsh-client-ui-primitives' ? primitives : require(name))
    } } }),
    document: window.document, localStorage: window.localStorage,
    MutationObserver: window.MutationObserver, Node: window.Node, NodeFilter: window.NodeFilter,
    AbortController, URL, setInterval: () => 0, clearInterval() {}, requestAnimationFrame: callback => setTimeout(callback, 0), queueMicrotask, console,
    fetch: async () => ({ ok: false }),
    crypto: { getRandomValues: bytes => bytes.fill(1) },
  })
  plugin.apply(ctx)

  const container = window.document.createElement('div')
  window.document.body.append(container)
  const root = createRoot(container)
  const originals = Object.fromEntries(['window', 'document', 'IS_REACT_ACT_ENVIRONMENT'].map(key => [key, Object.getOwnPropertyDescriptor(globalThis, key)]))
  Object.assign(globalThis, { window, document: window.document, IS_REACT_ACT_ENVIRONMENT: true })
  const Overlay = slots.get('shell.overlay')
  assert.ok(Overlay, 'the workbench overlay is registered')
  const flush = async (rounds = 6) => { for (let index = 0; index < rounds; index += 1) await new Promise(resolve => setTimeout(resolve, 0)) }
  await React.act(async () => { root.render(React.createElement(Overlay, {})); await flush() })
  const unload = async () => {
    await React.act(async () => { root.unmount() })
    for (const [key, descriptor] of Object.entries(originals)) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor)
      else delete globalThis[key]
    }
    for (const cleanup of cleanups.splice(0)) cleanup()
    window.close()
  }
  return { window, container, unload }
}

test('the real studio home renders the brief, decisions, opportunities and secondary panels', async () => {
  const harness = await mountStudio()
  try {
    const text = harness.container.textContent
    assert.match(text, /今日工作室/)
    assert.match(text, /老傅，今天接着做/)
    assert.match(text, /1 条交接待核对/)
    assert.match(text, /deepseek 1214 版本解读/)
    assert.match(text, /下一步：加入待写稿/)
    assert.match(text, /复盘选题机会/)
    assert.match(text, /版本更新解读的缺口/)
    assert.match(text, /后台进度/)
    assert.match(text, /已有稿件/)
    assert.match(text, /偏好/)
    assert.match(text, /后台计划/)
    // The archived/engineering controls are not part of the first read.
    const details = [...harness.container.querySelectorAll('details.studio-secondary')]
    assert.ok(details.length >= 3)
    assert.ok(details.every(node => !node.open), 'preferences, plans and tools start collapsed')
    assert.ok(harness.container.querySelector('.studio-panel'))

    // The news sentence goes to the creation flow, not the publish branch.
    await React.act(async () => { await new Promise(resolve => setTimeout(resolve, 0)) })
    const textarea = harness.container.querySelector('.studio-quick-input textarea')
    assert.ok(textarea)
    // React's jsdom input fallback wants the legacy attachEvent API, so drive the
// component's own handlers through the fiber props instead of a synthetic
// input event. This still exercises the shipped onChange/onKeyDown wiring.
    const propsKey = () => Object.keys(textarea).find(key => key.startsWith('__reactProps$'))
    await React.act(async () => {
      textarea[propsKey()].onChange({ target: { value: '今天 deepseek-v4.1 flash 发布了 1214版本，我需要做一期视频' } })
      await new Promise(resolve => setTimeout(resolve, 0))
    })
    await React.act(async () => {
      textarea[propsKey()].onKeyDown({ key: 'Enter', nativeEvent: { isComposing: false }, preventDefault() {} })
      await new Promise(resolve => setTimeout(resolve, 0))
    })
    const flow = harness.container.querySelector('.studio-flow')
    assert.ok(flow, 'the creation guidance appears')
    assert.match(flow.textContent, /创作流程/)
    assert.match(flow.textContent, /这条想法已保存为作品/)
    assert.match(flow.textContent, /加入待写稿/)
    assert.match(flow.textContent, /发布前另行确认/)
  } finally {
    await harness.unload()
  }
})
test('an empty studio leads with the compact input and four aligned entry points', async () => {
  const empty = {
    ...STUDIO, revision: 1, profile: {}, briefs: [], links: [], pendingHandoffs: [], plans: [],
    planRunner: { running: false }, creators: [], activeCreatorId: '', library: { suggestions: [], imports: [] },
    sources: [
      { id: 'spoken-video', name: '口播视频内容创作', actions: [], rows: [] },
      { id: 'account-review', name: '账号复盘', actions: [], rows: [] },
    ],
    automation: { safeHandoffActions: [], note: '' },
  }
  const harness = await mountStudio(empty)
  try {
    const text = harness.container.textContent
    assert.match(text, /今天想做什么？/)
    const input = harness.container.querySelector('.studio-quick-input')
    const entry = harness.container.querySelector('.studio-entry-row')
    assert.ok(input && entry)
    assert.ok(input.compareDocumentPosition(entry) & harness.window.Node.DOCUMENT_POSITION_FOLLOWING, 'the input comes before the entry row')
    assert.match(entry.textContent, /创作账号/)
    assert.match(entry.textContent, /从历史稿学习/)
    assert.match(entry.textContent, /已有稿件/)
    assert.match(entry.textContent, /已有成片/)
    assert.match(entry.textContent, /发布工具未加载/)
    assert.match(entry.textContent, /启用发布工具/)
    // Empty decision, recent and progress panels do not push the input down.
    assert.equal(harness.container.querySelectorAll('.studio-panel').length, 0)
    assert.equal(harness.container.querySelector('.studio-focus'), null)
    assert.doesNotMatch(text, /待你决定/)
    assert.doesNotMatch(text, /最近继续/)
    assert.doesNotMatch(text, /后台进度/)
    assert.doesNotMatch(text, /全部作品/)
    assert.match(text, /暂无待办或后台任务/)
  } finally {
    await harness.unload()
  }
})
test('an empty studio still saves a creation sentence and explains how to continue locally', async () => {
  const empty = {
    ...STUDIO, revision: 1, profile: {}, briefs: [], links: [], pendingHandoffs: [], plans: [],
    planRunner: { running: false }, creators: [], activeCreatorId: '', library: { suggestions: [], imports: [] },
    sources: [], automation: { safeHandoffActions: [], note: '' },
  }
  const harness = await mountStudio(empty)
  try {
    const textarea = harness.container.querySelector('.studio-quick-input textarea')
    assert.ok(textarea)
    const propsKey = () => Object.keys(textarea).find(key => key.startsWith('__reactProps$'))
    await React.act(async () => {
      textarea[propsKey()].onChange({ target: { value: '做一期关于咖啡风味的视频' } })
      await new Promise(resolve => setTimeout(resolve, 0))
    })
    await React.act(async () => {
      textarea[propsKey()].onKeyDown({ key: 'Enter', nativeEvent: { isComposing: false }, preventDefault() {} })
    })
    for (let index = 0; index < 20 && !harness.container.querySelector('.studio-flow'); index += 1) {
      await React.act(async () => { await new Promise(resolve => setTimeout(resolve, 5)) })
    }
    const flow = harness.container.querySelector('.studio-flow')
    assert.ok(flow, 'a brief and its next steps are shown without any pack')
    assert.match(flow.textContent, /这条想法已保存为作品/)
    assert.match(flow.textContent, /启用创作工具/)
    assert.match(flow.textContent, /继续本地编辑/)
    assert.match(flow.textContent, /没有能力包也能先保存/)
    assert.match(flow.textContent, /发布前另行确认/)
    assert.match(harness.container.textContent, /已记下这条创作要求/)
  } finally {
    await harness.unload()
  }
})
