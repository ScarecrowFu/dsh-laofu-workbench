// S1 regression: a saved creation brief must keep saying what is still
// missing after the guidance card is gone (refresh, a new page, or a pack
// switch). The row follows the latest studio actions and links: an available
// writing handoff clears the tool reminder, and a recorded downstream row
// means the brief has moved on. Synthetic fixtures only; the bundle is booted
// locally and no pack, model, browser profile or network is used.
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
const PROMPT = '今天 deepseek-v4.1 flash 发布了 1214 版本，我需要做一期视频'

const WRITING_PACK = {
  id: 'spoken-video', packageName: '@scitiger-ai/lwb-spoken-video', name: '口播视频内容创作', version: '0.2.0',
  description: '口播', menus: [{ id: 'scripts', label: '稿件' }],
}
const WRITING_ACTION = { to: 'spoken-video', packName: '口播视频内容创作', action: 'write', label: '加入待写稿', accepts: ['idea'] }

function studioFixture({ packs = [], actions = [], links = [], sources = [] } = {}) {
  return {
    schema: 1, revision: 8,
    profile: { name: '老傅' },
    briefs: [{
      id: 'brief-1214', version: 1, title: PROMPT, note: '',
      updatedAt: '2026-12-18T09:10:00.000Z',
    }],
    links,
    pendingHandoffs: [],
    plans: [], planRunner: { running: false },
    preferenceView: { general: {}, platformLayers: [], seriesLayers: [] },
    automation: { note: '只做本地准备，不发布。', safeHandoffActions: actions },
    creators: [], activeCreatorId: '', library: { suggestions: [], imports: [] },
    sources,
  }
}

async function mountStudio(studio, packs = []) {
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
  const market = { packs: packs.map(pack => ({ ...pack, status: 'loaded', market: { category: '内容创作', order: 0 } })) }
  const call = async (path, method) => {
    if (method === 'lwbPacks/visibility') return { ok: true, value: { sessionIds: [], workspacePaths: [] } }
    if (method === 'lwbPacks/list') return { ok: true, value: { packs } }
    if (method === 'lwbPacks/market') return { ok: true, value: market }
    if (method === 'lwbPacks/studio') return { ok: true, value: studio }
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
  const flush = async (rounds = 30) => { for (let index = 0; index < rounds; index += 1) await new Promise(resolve => setTimeout(resolve, 5)) }
  await React.act(async () => { root.render(React.createElement(Overlay, {})); await flush() })
  const rowOf = text => [...container.querySelectorAll('.studio-row')].find(node => node.textContent.includes(text))
  const unload = async () => {
    await React.act(async () => { root.unmount() })
    for (const [key, descriptor] of Object.entries(originals)) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor)
      else delete globalThis[key]
    }
    for (const cleanup of cleanups.splice(0)) cleanup()
    window.close()
  }
  return { window, container, rowOf, unload }
}

test('after refresh the saved brief row still states both missing conditions', async () => {
  const harness = await mountStudio(studioFixture())
  try {
    const row = harness.rowOf(PROMPT)
    assert.ok(row, 'the saved work is rendered from disk')
    assert.match(row.textContent, /原话里的版本或发布时间还没有核实/)
    assert.match(row.textContent, /口播写作工具尚未加载/)
    const enable = [...row.querySelectorAll('button')].find(node => node.textContent.includes('启用创作工具'))
    assert.ok(enable, 'the row offers a reachable way to enable the writing tool')
  } finally {
    await harness.unload()
  }
})

test('loading a writing action removes only the tool reminder', async () => {
  const harness = await mountStudio(studioFixture({ packs: [WRITING_PACK], actions: [WRITING_ACTION] }), [WRITING_PACK])
  try {
    const row = harness.rowOf(PROMPT)
    assert.ok(row)
    assert.match(row.textContent, /原话里的版本或发布时间还没有核实/)
    assert.doesNotMatch(row.textContent, /口播写作工具尚未加载/)
    assert.equal([...row.querySelectorAll('button')].some(node => node.textContent.includes('启用创作工具')), false)
  } finally {
    await harness.unload()
  }
})

test('a recorded downstream row stops the brief from repeating its old advice', async () => {
  const downstream = {
    id: 'project-1', type: 'project', version: 3, title: 'deepseek 1214 版本解读',
    status: '待写稿', updatedAt: '2026-12-18T09:20:00.000Z', menu: 'scripts',
  }
  const harness = await mountStudio(studioFixture({
    packs: [WRITING_PACK],
    actions: [WRITING_ACTION],
    links: [{ from: 'studio', id: 'brief-1214', to: 'spoken-video', result: { id: 'project-1', title: downstream.title, menu: 'scripts' } }],
    sources: [{ id: 'spoken-video', name: '口播视频内容创作', actions: [{ key: 'write', label: '加入待写稿', accepts: ['idea'] }], rows: [downstream] }],
  }), [WRITING_PACK])
  try {
    const row = harness.rowOf(PROMPT)
    assert.ok(row)
    assert.doesNotMatch(row.textContent, /原话里的版本或发布时间还没有核实/)
    assert.doesNotMatch(row.textContent, /口播写作工具尚未加载/)
    assert.match(row.textContent, /deepseek 1214 版本解读/, 'the downstream work remains visible')
  } finally {
    await harness.unload()
  }
})

test('the blocker helper ignores archived, script and already-handed-off rows', async () => {
  const source = await readFile(clientPath, 'utf8')
  const start = source.indexOf('    // --- studio home helpers ---')
  const end = source.indexOf('    // --- studio home helpers end ---', start)
  assert.ok(start >= 0 && end > start)
  const { studioBriefBlockers } = vm.runInNewContext(`${source.slice(start, end)}
    ;({ studioBriefBlockers })`, {})
  const base = { from: 'studio', id: 'a', type: 'idea', title: PROMPT }
  assert.deepEqual({ ...studioBriefBlockers(base, {}) }, { unverified: true, missingTool: true })
  assert.equal(studioBriefBlockers({ ...base, title: '一条普通想法' }, { hasWritingAction: true }), null)
  assert.deepEqual({ ...studioBriefBlockers({ ...base, title: '一条普通想法' }, {}) }, { unverified: false, missingTool: true })
  assert.equal(studioBriefBlockers({ ...base, archived: true }, {}), null)
  assert.equal(studioBriefBlockers({ ...base, type: 'script' }, {}), null)
  assert.equal(studioBriefBlockers(base, { links: [{ from: 'studio', id: 'a', to: 'spoken-video', result: { id: 'p1' } }] }), null)
})