// End-to-end studio flow: the shipped browser bundle talks to a real Studio
// host instance (real revision checks, real dedupe, real handoff keys) over a
// synthetic RPC. The host and providers are local fixtures only; nothing here
// reads a user directory, a platform, or the network.
import assert from 'node:assert/strict'
import { readFile, mkdtemp, rm } from 'node:fs/promises'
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

const PACKS = [
  {
    id: 'spoken-video', packageName: '@scitiger-ai/lwb-spoken-video', name: '口播视频内容创作', version: '0.2.0',
    description: '口播', menus: [{ id: 'scripts', label: '稿件' }, { id: 'audio-captions', label: '配音' }],
  },
]
const marketOf = packs => ({ packs: packs.map(pack => ({ ...pack, status: 'loaded', market: { category: '内容创作', order: 0 } })) })

async function makeHost(t) {
  const root = await mkdtemp(join(tmpdir(), 'studio-flow-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const studio = new Studio(root)
  const mountProvider = (id, name, provider) => studio.register({ id, name }, {
    signal: new AbortController().signal, request: operation => operation({ workspacePath: root }),
  }, provider)
  return { root, studio, mountProvider }
}

/** A local writing/dubbing target that records real receives by handoffId. */
function writingProvider() {
  const projects = new Map()
  let receives = 0
  return {
    projects,
    get receives() { return receives },
    provider: {
      actions: {
        write: {
          label: '加入待写稿', accepts: ['idea'], handoffIdempotent: true,
          receive: async (context, artifact, instruction, meta) => {
            receives += 1
            if (!projects.has(meta.handoffId)) projects.set(meta.handoffId, { id: 'project-' + (projects.size + 1), title: artifact.title })
            const project = projects.get(meta.handoffId)
            return { id: project.id, menu: 'scripts', title: project.title }
          },
        },
        voiceover: {
          label: '进入口播配音', accepts: ['script'],
          receive: async (context, artifact, instruction, meta) => {
            receives += 1
            if (!projects.has(meta.handoffId)) projects.set(meta.handoffId, { id: 'project-' + (projects.size + 1), title: artifact.title })
            const project = projects.get(meta.handoffId)
            return { id: project.id, menu: 'audio-captions', title: project.title }
          },
        },
      },
      list: async () => [],
    },
  }
}

/** A production target that accepts ideas; it must never be chosen silently. */
function filmProvider() {
  return {
    provider: {
      actions: {
        produce: {
          label: '创建制片项目', accepts: ['idea'], handoffIdempotent: true,
          receive: async (context, artifact) => ({ id: 'film-1', menu: 'film', title: artifact.title }),
        },
      },
      list: async () => [],
    },
  }
}

async function mountStudio(t, studio, packs = PACKS) {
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
  const call = async (path, method, payload) => {
    if (method === 'lwbPacks/visibility') return { ok: true, value: { sessionIds: [], workspacePaths: [] } }
    if (method === 'lwbPacks/list') return { ok: true, value: { packs } }
    if (method === 'lwbPacks/market') return { ok: true, value: marketOf(packs) }
    if (method === 'lwbPacks/studio') {
      try { return { ok: true, value: await studio.overview() } }
      catch (error) { return { ok: false, error: { message: error.message } } }
    }
    if (method === 'lwbPacks/studioChange') {
      try { return { ok: true, value: await studio.change(payload?.args?.request) } }
      catch (error) { return { ok: false, error: { message: error.message } } }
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
  // Async host reads settle after the first act round, so poll in a real act
  // window instead of guessing a fixed number of ticks.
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
  const buttons = (text, scope = container) => [...scope.querySelectorAll('button')].filter(node => norm(node) === text)
  const propsOf = node => node?.[Object.keys(node || {}).find(key => key.startsWith('__reactProps$'))]
  // jsdom's synthetic input events do not reach React 19's tracker here, so
  // call the handler React attached to the real node. Click/change props are
  // the same functions the browser surface invokes.
  const typeInto = async (node, value) => {
    const props = propsOf(node)
    assert.equal(typeof props?.onChange, 'function', 'the field has a React change handler')
    await run(() => props.onChange({ target: { value }, currentTarget: { value }, nativeEvent: {} }))
  }
  const fireClick = node => {
    const props = propsOf(node)
    assert.ok(node, 'target control exists')
    assert.ok(node.disabled !== true, 'target control is enabled')
    assert.equal(typeof props?.onClick, 'function', 'the control has a React click handler')
    props.onClick({ target: node, currentTarget: node, preventDefault() {}, stopPropagation() {}, nativeEvent: {} })
  }
  const click = async (node) => { if (!node) assert.ok(node, 'target control exists'); await run(() => fireClick(node)) }
  const check = async (node) => {
    const props = propsOf(node)
    assert.equal(typeof props?.onChange, 'function', 'the checkbox has a React change handler')
    await run(() => props.onChange({ target: { checked: !node.checked }, currentTarget: { checked: !node.checked }, nativeEvent: {} }))
  }

  const unload = async () => {
    await React.act(async () => { root.unmount() })
    for (const [key, descriptor] of Object.entries(originals)) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor)
      else delete globalThis[key]
    }
    for (const cleanup of cleanups.splice(0)) cleanup()
    window.close()
  }
  t.after(unload)
  return { window, container, studio, norm, button, buttons, typeInto, click, check, fireClick, run, flush, waitFor, waitHost }
}

test('the brief operation returns a stable id and keeps the creator on edit', async t => {
  const { studio } = await makeHost(t)
  await studio.change({ op: 'creator-create', revision: 0, name: '本地作者' })
  await studio.change({ op: 'creator-create', revision: (await studio.read()).revision, name: '另一个账号' })
  const state = await studio.read()
  const firstCreator = state.creators[0].id

  const created = await studio.change({ op: 'brief', revision: state.revision, title: '同名想法', creatorId: firstCreator })
  assert.equal(typeof created.brief.id, 'string')
  assert.equal(created.brief.version, 1)
  assert.equal(created.brief.creatorId, firstCreator)
  assert.equal(created.revision, state.revision + 1)

  const edited = await studio.change({ op: 'brief', revision: created.revision, id: created.brief.id, title: '同名想法（改）' })
  assert.equal(edited.brief.id, created.brief.id, 'editing addresses the same stable work')
  assert.equal(edited.brief.version, 2)
  assert.equal(edited.brief.creatorId, firstCreator, 'editing never reassigns who created the work')
  const after = await studio.read()
  assert.equal(after.briefs.length, 1)
})

test('a creation sentence binds to its own brief, marks done only from facts, and hands off once', async t => {
  const { studio, mountProvider } = await makeHost(t)
  const writing = writingProvider()
  mountProvider('spoken-video', '口播视频内容创作', writing.provider)
  const harness = await mountStudio(t, studio)
  const { container, typeInto, button, click, fireClick, check } = harness

  const sentence = '做一期关于咖啡风味的视频'
  await typeInto(container.querySelector('textarea[aria-label="工作室指令"]'), sentence)
  const go = button('继续 ↗')
  await harness.run(() => { fireClick(go); fireClick(go) })
  await harness.waitHost(async () => (await studio.read()).briefs.length === 1)
  await harness.waitFor(() => container.querySelector('.studio-flow'))

  let state = await studio.read()
  assert.equal(state.briefs.length, 1, 'a double click does not create two briefs')
  const brief = state.briefs[0]
  assert.equal(brief.title, sentence)

  const flow = container.querySelector('.studio-flow')
  assert.ok(flow, 'the guidance card is shown for the saved brief')
  const steps = () => [...container.querySelectorAll('.studio-flow-steps li')].map(node => node.getAttribute('data-done'))
  assert.deepEqual(steps(), ['true', 'false', 'false', null], 'only the saved fact is done before any check')

  const verify = flow.querySelector('input[type="checkbox"]')
  assert.ok(verify, 'the creator can record their own fact check')
  await check(verify)
  assert.deepEqual(steps(), ['true', 'true', 'false', null])

  // A same-titled work created after the card was shown must not capture the
  // handoff: the card follows the id the host returned.
  const newer = await studio.change({ op: 'brief', revision: state.revision, title: sentence })
  assert.notEqual(newer.brief.id, brief.id)
  await click(button('刷新工作室'))
  await harness.waitFor(() => container.querySelectorAll('article.studio-row').length >= 2)

  await click([...flow.querySelectorAll('button')].find(node => harness.norm(node) === '加入待写稿'))
  await harness.waitHost(async () => (await studio.read()).links.length === 1)
  state = await studio.read()
  assert.equal(state.links.length, 1)
  assert.equal(state.links[0].id, brief.id, 'the original work is handed off, not the same-titled one')
  assert.equal(state.links[0].from, 'studio')
  assert.equal(state.pendingHandoffs.length, 0)
  assert.equal(writing.projects.size, 1)
})

test('without a writing action an idea never silently becomes a production project', async t => {
  const { studio, mountProvider } = await makeHost(t)
  mountProvider('review-film', '测评制片', filmProvider().provider)
  const harness = await mountStudio(t, studio, [])
  const { container, typeInto, button } = harness

  await typeInto(container.querySelector('textarea[aria-label="工作室指令"]'), '做一期关于咖啡风味的视频')
  await harness.run(() => harness.fireClick(button('继续 ↗')))
  await harness.waitFor(() => container.querySelector('.studio-flow'))

  const flow = container.querySelector('.studio-flow')
  assert.ok(flow)
  assert.match(harness.norm(flow), /启用创作工具/)
  assert.ok(!harness.norm(flow).includes('创建制片项目'), 'the production action is not offered as the writing step')
  assert.ok(button('下一步：补充资料'), 'the idea stays local instead of jumping to production')
  assert.ok(!button('下一步：创建制片项目'))
})

test('a filtered script row can still be opened and only the editor can hand it off', async t => {
  const { studio, mountProvider } = await makeHost(t)
  const writing = writingProvider()
  mountProvider('spoken-video', '口播视频内容创作', writing.provider)
  await studio.change({ op: 'creator-create', revision: 0, name: '本机创作号' })
  const state = await studio.read()
  const imported = await studio.change({ op: 'script-import', revision: state.revision, title: '已有口播稿', scriptText: '第一版全文' })
  const script = imported.brief
  const harness = await mountStudio(t, studio)
  const { container, norm, button, click, typeInto, fireClick, check } = harness

  assert.match(container.textContent, /账号：本机创作号/, 'the creator name is shown with the work')
  assert.match(container.querySelector('article.studio-focus-item')?.textContent || '', /账号：本机创作号/, 'the recent item keeps the creator')
  assert.match(container.querySelector('article.studio-row')?.textContent || '', /账号：本机创作号/, 'the work row keeps the creator')

  // Hide every row in the all-works list; the recent panel must still be able
  // to bring the script editor back into view.
  await typeInto(container.querySelector('input[aria-label="搜索内容"]'), 'zzz')
  assert.ok(!container.querySelector(`#studio-script-row-${script.id}`), 'the row is filtered out of the document')
  await click(button('下一步：继续编辑稿件'))
  await harness.waitFor(() => container.querySelector(`#studio-script-row-${script.id}`))

  const slot = container.querySelector(`#studio-script-row-${script.id}`)
  assert.ok(slot, 'the filter is cleared so the row exists again')
  assert.equal(slot.open, true)
  assert.match(norm(slot), /编辑作品稿/)

  const rowArticle = slot.closest('article.studio-row')
  const more = [...rowArticle.querySelectorAll('details')].find(node => norm(node.querySelector('summary')) === '更多操作')
  assert.ok(more)
  assert.ok(![...more.querySelectorAll('button')].some(node => norm(node) === '进入口播配音'), 'the shortcut that skipped 定稿 is gone')
  assert.ok([...more.querySelectorAll('button')].some(node => norm(node) === '继续编辑稿件'))

  // Editing through the real entry saves one record and keeps its creator.
  const textarea = slot.querySelector('textarea')
  await typeInto(textarea, '第二版全文')
  const save = [...slot.querySelectorAll('button')].find(node => norm(node) === '保存作品稿')
  await harness.run(() => { fireClick(save); fireClick(save) })
  await harness.waitHost(async () => (await studio.read()).briefs[0]?.version === 2)
  let after = await studio.read()
  assert.equal(after.briefs.length, 1, 'a double save does not import twice')
  assert.equal(after.briefs[0].version, 2)
  assert.equal(after.briefs[0].scriptText, '第二版全文')
  assert.equal(after.briefs[0].creatorId, script.creatorId)

  // The explicit finalization path carries the revision returned by the save.
  const finalized = slot.querySelector('input[type="checkbox"]')
  await check(finalized)
  await click([...slot.querySelectorAll('button')].find(node => norm(node) === '保存并进入口播配音'))
  await harness.waitHost(async () => (await studio.read()).links.length === 1)
  after = await studio.read()
  assert.equal(after.links.length, 1)
  assert.equal(after.links[0].from, 'studio')
  assert.equal(after.links[0].id, script.id)
  assert.equal(writing.projects.size, 1)
  assert.equal(after.briefs[0].creatorId, script.creatorId, 'the creator binding survives save and handoff')
})

test('a review sentence is saved before the loaded review tool opens', async t => {
  const { studio } = await makeHost(t)
  const packs = [{
    id: 'account-review', packageName: '@scitiger-ai/lwb-account-review', name: '账号复盘', version: '0.1.0',
    description: '复盘', menus: [{ id: 'review', label: '复盘' }],
  }]
  const harness = await mountStudio(t, studio, packs)
  const { container, typeInto, button } = harness

  await typeInto(container.querySelector('textarea[aria-label="工作室指令"]'), '复盘上周的发布数据')
  await harness.run(() => harness.fireClick(button('继续 ↗')))
  await harness.waitHost(async () => (await studio.read()).briefs.length === 1)

  const state = await studio.read()
  assert.equal(state.briefs[0].title, '复盘上周的发布数据', 'the request is a work before any navigation')
  assert.equal(state.links.length, 0)
})

test('review, topic and publish sentences keep their goal when the tool is missing', async t => {
  const { studio } = await makeHost(t)
  const harness = await mountStudio(t, studio, [])
  const { container, typeInto, button } = harness

  const ask = async (text, count) => {
    await typeInto(container.querySelector('textarea[aria-label="工作室指令"]'), text)
    await harness.run(() => harness.fireClick(button('继续 ↗')))
    await harness.waitHost(async () => (await studio.read()).briefs.length === count)
    await harness.waitFor(() => container.querySelector('.studio-flow'))
  }

  await ask('复盘上周的发布数据', 1)
  await ask('找选题：咖啡器具', 2)
  await ask('把成片发到抖音，明晚19:45', 3)

  const state = await studio.read()
  assert.deepEqual(state.briefs.map(row => row.title), ['把成片发到抖音，明晚19:45', '找选题：咖啡器具', '复盘上周的发布数据'])
  assert.equal(state.links.length, 0, 'no tool was loaded, so nothing was handed off')
  assert.ok(container.querySelector('.studio-home'), 'the studio stays open instead of silently navigating away')
  assert.ok(container.querySelector('.studio-flow'))
})