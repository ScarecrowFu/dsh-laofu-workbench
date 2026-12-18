// An AI planning candidate that points at an imported manuscript must not hand
// it off directly: the only exit is the editor's explicit “已定稿” checkbox.
// The host and the client are real; the model answer is a local fixture.
import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import vm from 'node:vm'
import { Studio } from '../studio.mjs'

const require = createRequire(import.meta.url)
const upstreamRequire = createRequire(new URL('../../../vendor/deepseek-harness/package.json', import.meta.url))
const { JSDOM } = upstreamRequire('jsdom')
const React = require('react')
const { createRoot } = require('react-dom/client')
const clientPath = new URL('../client.js', import.meta.url)

const ROUTE = { provider: 'lwb', model: 'deepseek-v4.1-flash', state: 'ready' }

async function makeHost(t) {
  const root = await mkdtemp(join(tmpdir(), 'studio-suggestion-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const studio = new Studio(root, { route: async () => ROUTE })
  const state = await studio.read()
  const imported = await studio.change({ op: 'script-import', revision: state.revision, title: '已有口播稿', scriptText: '第一版全文，不能绕过定稿。' })
  return { root, studio, script: imported.brief }
}

async function mountStudio(t, studio, suggestionOf) {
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
  const suggestions = []
  const call = async (path, method, payload) => {
    if (method === 'lwbPacks/visibility') return { ok: true, value: { sessionIds: [], workspacePaths: [] } }
    if (method === 'lwbPacks/list') return { ok: true, value: { packs: [] } }
    if (method === 'lwbPacks/market') return { ok: true, value: { packs: [] } }
    if (method === 'lwbPacks/studio') {
      try { return { ok: true, value: await studio.overview() } }
      catch (error) { return { ok: false, error: { message: error.message } } }
    }
    if (method === 'lwbPacks/studioChange') {
      try { return { ok: true, value: await studio.change(payload?.args?.request) } }
      catch (error) { return { ok: false, error: { message: error.message } } }
    }
    if (method === 'lwbPacks/studioSuggest') {
      const answer = await suggestionOf(payload?.args?.request)
      suggestions.push(answer)
      return { ok: true, value: answer }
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
  const flush = async (rounds = 30) => { for (let index = 0; index < rounds; index += 1) await new Promise(resolve => setTimeout(resolve, 5)) }
  const run = async (fn) => { await React.act(async () => { fn(); await flush() }) }
  const waitFor = async (predicate, timeout = 5000) => {
    const started = Date.now()
    while (Date.now() - started < timeout) {
      if (predicate()) return true
      await React.act(async () => { await new Promise(resolve => setTimeout(resolve, 10)) })
    }
    return Boolean(predicate())
  }
  const waitHost = async (predicate, timeout = 5000) => {
    const started = Date.now()
    while (Date.now() - started < timeout) {
      if (await predicate()) return true
      await React.act(async () => { await new Promise(resolve => setTimeout(resolve, 10)) })
    }
    return Boolean(await predicate())
  }
  await React.act(async () => { root.render(React.createElement(Overlay, {})); await flush() })
  await waitFor(() => container.querySelector('textarea[aria-label="工作室指令"]'))

  const norm = node => String(node?.textContent || '').replace(/\s+/gu, ' ').trim()
  const button = (text, scope = container) => [...scope.querySelectorAll('button')].find(node => norm(node) === text)
  const propsOf = node => node?.[Object.keys(node || {}).find(key => key.startsWith('__reactProps$'))]
  // jsdom's synthetic input events do not reach React 19's tracker here, so
  // call the handler React attached to the real node. Click/change props are
  // the same functions the browser surface invokes.
  const typeInto = async (node, value) => {
    const props = propsOf(node)
    assert.equal(typeof props?.onChange, 'function', 'the field has a React change handler')
    await run(() => props.onChange({ target: { value }, currentTarget: { value }, nativeEvent: {} }))
  }
  const click = async (node) => {
    assert.ok(node, 'target control exists')
    assert.ok(node.disabled !== true, 'target control is enabled')
    const props = propsOf(node)
    assert.equal(typeof props?.onClick, 'function', 'the control has a React click handler')
    await run(() => props.onClick({ target: node, currentTarget: node, preventDefault() {}, stopPropagation() {}, nativeEvent: {} }))
  }

  t.after(async () => {
    await React.act(async () => { root.unmount() })
    for (const [key, descriptor] of Object.entries(originals)) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor)
      else delete globalThis[key]
    }
    for (const cleanup of cleanups.splice(0)) cleanup()
    window.close()
  })
  return { container, norm, button, click, typeInto, run, waitFor, waitHost, suggestions }
}

test('an AI candidate for an imported manuscript opens the editor instead of handing it off', async t => {
  const { studio, script } = await makeHost(t)
  const harness = await mountStudio(t, studio, async request => ({
    summary: '可以给这篇稿件配音',
    choice: {
      title: script.title, status: '', id: script.id, version: script.version, from: 'studio',
      requiresFinalization: true, to: 'spoken-video', action: 'voiceover', label: '进入口播配音',
    },
    ideas: [],
    cost: { settled: true, charged: false, simulatedSpend: 3, balanceAfter: 117 },
    instruction: request.prompt,
  }))
  const { container, norm, button, click, typeInto, waitFor, waitHost, suggestions } = harness

  await typeInto(container.querySelector('textarea[aria-label="工作室指令"]'), '给这篇定稿配音')
  await click(button('AI 策划'))
  await waitFor(() => button('授权并生成方案'))
  await click(button('授权并生成方案'))
  await waitHost(async () => suggestions.length === 1)
  await waitFor(() => norm(container).includes('AI 建议'))

  assert.ok(norm(container).includes('这篇作品稿需要先在编辑器里勾选「已定稿」'), 'the cost of skipping finalization is stated')
  await click(button('进入口播配音 · 已有口播稿'))
  await waitFor(() => container.querySelector(`#studio-script-row-${script.id}`))

  const slot = container.querySelector(`#studio-script-row-${script.id}`)
  assert.ok(slot?.open, 'the manuscript editor is opened for the explicit finalization step')
  assert.equal((await studio.read()).links.length, 0, 'the model candidate created no handoff')
})