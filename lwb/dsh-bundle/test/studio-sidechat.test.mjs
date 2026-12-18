import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import vm from 'node:vm'
import test from 'node:test'

const source = await readFile(new URL('../client.js', import.meta.url), 'utf8')

/**
 * The assistant's pure helpers are a closed region in the shell. Extracting
 * them keeps this test on the shipped code while the React component below
 * gets a tiny hook harness for the interaction that matters: nothing happens
 * until the user explicitly starts or inserts.
 */
function helperSource() {
  const start = source.indexOf('const SIDE_CHAT_WIDE_MIN_WIDTH')
  const end = source.indexOf('function SideChatPanel(', start)
  assert.ok(start >= 0 && end > start, 'client must declare the side-assistant helpers')
  return source.slice(start, end)
}

function loadHelpers() {
  return vm.runInNewContext(`(() => {
    ${helperSource()}
    return {
      SIDE_CHAT_WIDE_MIN_WIDTH, SIDE_CHAT_STORAGE_KEY, SIDE_CHAT_SELECTION_LIMIT,
      sideChatItemKey, sideChatItemLabel, sideChatItemStatus, sideChatWorkItem, sideChatSameWorkItem,
      sideChatResolvedWorkItem, sideChatWorkIdentity, sideChatWorkKey, sideChatPathIn,
      sideChatWorkspaceFor, sideChatWorkspaceLabel, sideChatDefaultOpen, sideChatNarrow, sideChatClip,
      sideChatSelectionText, sideChatContextRows, sideChatContextText,
      sideChatReadAssociations, sideChatStoredSession, sideChatRemember, sideChatForget,
      createSideChatSession, insertSideChatContext,
    }
  })()`)
}

function createStorage(initial = {}) {
  const values = new Map(Object.entries(initial))
  return {
    getItem(key) { return values.has(key) ? values.get(key) : null },
    setItem(key, value) { values.set(key, String(value)) },
    removeItem(key) { values.delete(key) },
  }
}

test('the work key is scoped by workspace, pack, and the selected work item', () => {
  const h = loadHelpers()
  assert.equal(h.sideChatWorkKey('w1', 'spoken-video', null), 'w1::spoken-video')
  assert.equal(h.sideChatWorkKey('w1', 'spoken-video', { id: 'ep17' }), 'w1::spoken-video::ep17')
  assert.equal(h.sideChatWorkKey('w2', 'spoken-video', { id: 'ep17' }), 'w2::spoken-video::ep17')
  assert.notEqual(h.sideChatWorkKey('w1', 'spoken-video', { id: 'ep17' }), h.sideChatWorkKey('w1', 'spoken-video', { id: 'ep18' }))
  assert.equal(h.sideChatWorkKey('', null, undefined), 'none::unknown')
  assert.equal(h.sideChatWorkIdentity('spoken-video', { id: 'ep17' }), 'spoken-video::ep17')
  assert.equal(h.sideChatItemKey({ title: '第三课', id: 'ep17' }), 'ep17')
  assert.equal(h.sideChatItemLabel({ title: '第三课', id: 'ep17' }), '第三课')
  assert.equal(h.sideChatItemLabel({ id: 'ep17' }), '')
})

test('a page report has a stable id, an optional real title, and an optional status', () => {
  const h = loadHelpers()
  assert.equal(h.sideChatWorkItem(null), null)
  assert.equal(h.sideChatWorkItem(''), null)
  assert.equal(JSON.stringify(h.sideChatWorkItem('ep17')), '{"id":"ep17","title":"","status":""}')
  assert.equal(JSON.stringify(h.sideChatWorkItem({ id: 'ep17', title: '第三课', status: '已保存' })), '{"id":"ep17","title":"第三课","status":"已保存"}')
  assert.equal(JSON.stringify(h.sideChatWorkItem({ title: '第三课', status: '已保存' })), '{"id":"第三课","title":"第三课","status":"已保存"}')
  // An internal id is never copied into the label, even when it is all the
  // shell knows after a studio handoff.
  assert.equal(h.sideChatItemLabel('ep17'), '')
  assert.equal(h.sideChatWorkItem('ep17').title, '')
  assert.equal(h.sideChatItemStatus({ id: 'ep17', status: 42 }), '42')
  assert.equal(h.sideChatItemStatus({ id: 'ep17', status: '  ' }), '')
  assert.equal(h.sideChatSameWorkItem(null, null), true)
  assert.equal(h.sideChatSameWorkItem({ id: 'a', title: '', status: '' }, { id: 'a', title: '', status: '' }), true)
  assert.equal(h.sideChatSameWorkItem({ id: 'a', title: '一', status: '' }, { id: 'a', title: '二', status: '' }), false)
})

test('a report is scoped to its capability route and a handoff id is never a work identity', () => {
  const h = loadHelpers()
  const reported = { route: 'spoken-video/scripts', item: { id: 'a', title: '第一篇', status: '已保存' } }
  assert.equal(JSON.stringify(h.sideChatResolvedWorkItem(reported, 'spoken-video/scripts')), '{"id":"a","title":"第一篇","status":"已保存"}')
  assert.equal(h.sideChatResolvedWorkItem(reported, 'spoken-video/audio-captions'), null)
  assert.equal(h.sideChatResolvedWorkItem({ route: 'spoken-video/scripts', item: null }, 'spoken-video/scripts'), null)
  assert.equal(h.sideChatResolvedWorkItem(null, 'spoken-video/scripts'), null)
})

test('workspace resolution follows the current Session, then its directory', () => {
  const h = loadHelpers()
  const snapshot = {
    items: [
      { workspaceId: 'w1', title: '工作区一', path: '/root/work/', sessionIds: ['main'] },
      { workspaceId: 'w2', title: '', path: '/root/other', sessionIds: [] },
    ],
  }
  const sessions = { byId: { main: { cwd: '/root/work' }, nested: { cwd: '/root/work/sub' }, outside: { cwd: '/root/work-2' } } }
  assert.equal(h.sideChatWorkspaceFor(snapshot, sessions, 'main')?.workspaceId, 'w1')
  assert.equal(h.sideChatWorkspaceFor(snapshot, sessions, 'nested')?.workspaceId, 'w1')
  assert.equal(h.sideChatWorkspaceFor(snapshot, sessions, 'outside'), undefined)
  assert.equal(h.sideChatWorkspaceFor(snapshot, sessions, undefined), undefined)
  assert.equal(h.sideChatWorkspaceLabel(snapshot.items[0]), '工作区一')
  assert.equal(h.sideChatWorkspaceLabel(snapshot.items[1]), 'other')
  assert.equal(h.sideChatWorkspaceLabel(undefined), '')
  assert.equal(h.sideChatPathIn('/root/work-2', '/root/work'), false)
})

test('a remembered Session is per work key, validated, prunable, and forgettable', () => {
  const h = loadHelpers()
  const storage = createStorage()
  assert.equal(JSON.stringify(h.sideChatReadAssociations(storage)), '{"v":1,"byKey":{}}')
  h.sideChatRemember(storage, 'w1::spoken-video::ep17', 'session-abc')
  assert.equal(h.sideChatStoredSession(storage, 'w1::spoken-video::ep17'), 'session-abc')
  assert.equal(h.sideChatStoredSession(storage, 'w2::spoken-video::ep17'), null)
  h.sideChatForget(storage, 'w1::spoken-video::ep17')
  assert.equal(h.sideChatStoredSession(storage, 'w1::spoken-video::ep17'), null)

  h.sideChatRemember(storage, 'bad-session', 'javascript:alert(1)')
  h.sideChatRemember(storage, 'bad-session-2', 'has spaces')
  assert.equal(h.sideChatStoredSession(storage, 'bad-session'), null)
  assert.equal(h.sideChatStoredSession(storage, 'bad-session-2'), null)

  storage.setItem(h.SIDE_CHAT_STORAGE_KEY, '{not json')
  assert.equal(JSON.stringify(h.sideChatReadAssociations(storage)), '{"v":1,"byKey":{}}')

  for (let index = 0; index < 70; index += 1) {
    h.sideChatRemember(storage, `key-${index}`, `session-${index}`)
  }
  assert.equal(Object.keys(h.sideChatReadAssociations(storage).byKey).length, 64)
})

test('context text includes exactly the checked rows and never fabricates one', () => {
  const h = loadHelpers()
  const rows = h.sideChatContextRows({
    pack: { name: '口播视频' },
    menu: { label: '写稿' },
    item: { title: '第三课' },
    selectionText: '第一行\n第二行',
  })
  assert.equal(rows.map(row => row.id).join(','), 'title,stage,item,selection')
  assert.equal(h.sideChatContextText(rows.map(row => ({ ...row, checked: row.id === 'title' || row.id === 'selection' }))),
    '【当前作品页】\n页面标题：口播视频\n页面选中文字：\n第一行\n第二行')
  assert.equal(h.sideChatContextText(rows.map(row => ({ ...row, checked: false }))), '')
  assert.equal(h.sideChatContextText([]), '')
  assert.equal(h.sideChatClip('x'.repeat(20), 10), 'xxxxxxxxxx…')
})

test('context includes work status and never renders a bare id as the work title', () => {
  const h = loadHelpers()
  const rows = h.sideChatContextRows({
    pack: { name: '口播视频' },
    menu: { label: '写稿' },
    item: { id: 'ep17', title: '第三课', status: '已保存' },
    selectionText: '',
  })
  assert.equal(rows.map(row => row.id).join(','), 'title,stage,item,status')
  assert.equal(JSON.stringify(rows.find(row => row.id === 'item')), '{"id":"item","label":"已选内容","value":"第三课"}')
  assert.equal(JSON.stringify(rows.find(row => row.id === 'status')), '{"id":"status","label":"状态","value":"已保存"}')
  assert.equal(h.sideChatContextRows({ pack: { name: '口播视频' }, item: 'ep17' }).some(row => row.id === 'item'), false)
  assert.equal(h.sideChatContextText([{ id: 'item', label: '已选内容', value: 'ep17', checked: true }]),
    '【当前作品页】\n已选内容：ep17', 'only an explicit value is rendered; the helper never invents one from an id')
})

test('only text selected inside the work page can be captured', () => {
  const h = loadHelpers()
  const inside = { inside: true }
  const outside = { inside: false }
  const root = { contains: node => Boolean(node?.inside) }
  const selection = (anchor, focus) => ({ anchorNode: anchor, focusNode: focus, toString: () => '  选中的内容  ' })
  assert.equal(h.sideChatSelectionText(selection(inside, inside), root), '选中的内容')
  assert.equal(h.sideChatSelectionText(selection(outside, inside), root), '')
  assert.equal(h.sideChatSelectionText(selection(inside, outside), root), '')
  assert.equal(h.sideChatSelectionText(selection(inside, inside), root, 2), '选中')
  assert.equal(h.sideChatSelectionText(undefined, root), '')
})

test('creation uses the work directory and never sends a prompt or model call', async () => {
  const h = loadHelpers()
  const calls = []
  const services = { sessions: { create: async request => { calls.push(request); return 'session-new' } } }
  assert.equal(await h.createSideChatSession(services, '/root/work'), 'session-new')
  assert.equal(JSON.stringify(calls[0]), '{"cwd":"/root/work"}')
  assert.equal('prompt' in calls[0], false)
  assert.equal('workspaceId' in calls[0], false)
  await h.createSideChatSession(services, '')
  assert.equal(JSON.stringify(calls[1]), '{}')
  await assert.rejects(h.createSideChatSession({}, '/root/work'), /DSH 会话服务暂不可用/u)
})

test('context insertion goes through the official draft seam and never submits', () => {
  const h = loadHelpers()
  const binding = { sessionId: 'session-1' }
  const drafts = []
  const services = {
    sessions: { binding: id => id === 'session-1' ? binding : undefined },
    conversation: { input: { requestDraftInitialization: (target, options) => { drafts.push({ target, options }); return 'applied' } } },
  }
  assert.equal(h.insertSideChatContext(services, 'session-1', '【当前作品页】\n页面：口播'), 'applied')
  assert.equal(drafts.length, 1)
  assert.equal(drafts[0].target, binding)
  assert.equal(JSON.stringify(drafts[0].options), JSON.stringify({ prompt: '【当前作品页】\n页面：口播', whenDraftExists: 'append' }))
  assert.equal(h.insertSideChatContext(services, 'session-1', '   '), 'empty')
  assert.equal(h.insertSideChatContext(services, 'missing', 'text'), 'unavailable')
  assert.equal(h.insertSideChatContext({ sessions: { binding: () => binding } }, 'session-1', 'text'), 'unavailable')
  assert.equal(typeof services.conversation.send, 'undefined')
})

test('wide pages open the aside and narrow pages keep it closed until asked', () => {
  const h = loadHelpers()
  assert.equal(h.sideChatDefaultOpen(1440), true)
  assert.equal(h.sideChatDefaultOpen(h.SIDE_CHAT_WIDE_MIN_WIDTH), true)
  assert.equal(h.sideChatDefaultOpen(h.SIDE_CHAT_WIDE_MIN_WIDTH - 1), false)
  assert.equal(h.sideChatDefaultOpen(undefined), true)
  assert.equal(h.sideChatNarrow(1440), false)
  assert.equal(h.sideChatNarrow(h.SIDE_CHAT_WIDE_MIN_WIDTH), false)
  assert.equal(h.sideChatNarrow(h.SIDE_CHAT_WIDE_MIN_WIDTH - 1), true)
  assert.equal(h.sideChatNarrow(390), true)
  assert.equal(h.sideChatNarrow(undefined), false)
  assert.ok(source.includes(`@media (max-width:${h.SIDE_CHAT_WIDE_MIN_WIDTH}px)`))
  assert.ok(source.includes('.lwb-sidechat-panel[data-open="false"]'))
})

/* ------------------------------------------------------------------ */
/* A small React hook harness for the shipped SideChatPanel component. */
/* ------------------------------------------------------------------ */

function createHookRuntime() {
  const hooks = []
  let index = 0
  let pending = []
  let scheduled = false
  let component
  let props
  let tree
  let disposed = false

  const schedule = () => {
    if (scheduled) return
    scheduled = true
    Promise.resolve().then(() => {
      scheduled = false
      if (!disposed) renderNow()
    })
  }

  const setCell = (cellIndex, next) => {
    const value = typeof next === 'function' ? next(hooks[cellIndex].value) : next
    if (Object.is(value, hooks[cellIndex].value)) return
    hooks[cellIndex].value = value
    schedule()
  }

  const React = {
    Fragment: 'Fragment',
    useState(initial) {
      const cellIndex = index
      index += 1
      if (hooks[cellIndex] === undefined) hooks[cellIndex] = { value: typeof initial === 'function' ? initial() : initial }
      return [hooks[cellIndex].value, next => setCell(cellIndex, next)]
    },
    useRef(initial) {
      const cellIndex = index
      index += 1
      if (hooks[cellIndex] === undefined) hooks[cellIndex] = { current: initial }
      return hooks[cellIndex]
    },
    useEffect(effect, dependencies) {
      const cellIndex = index
      index += 1
      const previous = hooks[cellIndex]
      const changed = previous === undefined || dependencies === undefined || previous.dependencies === undefined
        || dependencies.length !== previous.dependencies.length
        || dependencies.some((value, position) => !Object.is(value, previous.dependencies[position]))
      if (!changed) return
      hooks[cellIndex] = { dependencies: dependencies ? [...dependencies] : undefined }
      pending.push(effect)
    },
  }

  function renderNow() {
    index = 0
    pending = []
    tree = component(props)
    const effects = pending
    pending = []
    for (const effect of effects) {
      const cleanup = effect()
      if (typeof cleanup === 'function') hooks.push({ cleanup })
    }
  }

  return {
    React,
    mount(componentFunction, componentProps) {
      component = componentFunction
      props = componentProps
      renderNow()
      return this
    },
    update(nextProps) {
      props = { ...props, ...nextProps }
      renderNow()
      return this
    },
    get tree() { return tree },
    async settle() {
      for (let round = 0; round < 20; round += 1) await Promise.resolve()
      return tree
    },
    async click(node) {
      const result = node?.props?.onClick?.()
      if (result && typeof result.then === 'function') await result
      await this.settle()
    },
    dispose() {
      disposed = true
      for (const hook of hooks) if (typeof hook?.cleanup === 'function') hook.cleanup()
    },
  }
}

/* Focus hand-offs are observable because a real renderer commits object refs
   before running effects; the harness resolves them while creating the tree. */
const focusEvents = []

function h(type, props, ...children) {
  const node = {
    type,
    props: props || {},
    children: children.flat(Infinity).filter(child => child !== null && child !== undefined && child !== false && child !== true),
  }
  if (node.props.ref && typeof node.props.ref === 'object') node.props.ref.current = node
  if (type === 'button') node.focus = () => { focusEvents.push(node) }
  return node
}

function createEventTarget() {
  const listeners = new Map()
  return {
    addEventListener(type, handler) {
      if (!listeners.has(type)) listeners.set(type, new Set())
      listeners.get(type).add(handler)
    },
    removeEventListener(type, handler) {
      listeners.get(type)?.delete(handler)
    },
    dispatch(type, event = {}) {
      for (const handler of [...(listeners.get(type) || [])]) handler(event)
    },
  }
}

function createWindow(width) {
  return Object.assign(createEventTarget(), {
    innerWidth: width,
    getSelection: () => undefined,
    resize(next) {
      this.innerWidth = next
      this.dispatch('resize', {})
    },
  })
}

function walk(node, visit) {
  if (node === null || node === undefined) return
  if (Array.isArray(node)) { for (const child of node) walk(child, visit); return }
  if (typeof node !== 'object') return
  visit(node)
  for (const child of node.children || []) walk(child, visit)
}

function find(root, predicate) {
  let found
  walk(root, node => { if (found === undefined && predicate(node)) found = node })
  return found
}

function textOf(node) {
  if (node === null || node === undefined || node === false) return ''
  if (typeof node === 'string' || typeof node === 'number') return String(node)
  if (Array.isArray(node)) return node.map(textOf).join('')
  if (typeof node !== 'object') return ''
  return (node.children || []).map(textOf).join('')
}

/** Mount the shipped panel with one published selection and a controllable draft seam. */
function selectionPanelFixture(selection) {
  const panelStart = source.indexOf('function SideChatPanel(')
  const panelEnd = source.indexOf('function SideChatWorkspace(', panelStart)
  assert.ok(panelStart >= 0 && panelEnd > panelStart)
  const storage = createStorage()
  const drafts = []
  const answers = []
  const draft = { result: 'applied' }
  const workspaces = {
    phase: 'ready',
    items: [{ workspaceId: 'w1', title: '测试工作区', path: '/root/work', sessionIds: ['main'] }],
  }
  const sessions = { phase: 'ready', ids: ['main'], byId: { main: { cwd: '/root/work' } } }
  const services = {
    sessions: {
      list: { getSnapshot: () => sessions },
      create: async () => 'session-side-1',
      binding: id => id === 'session-side-1' ? { sessionId: id } : undefined,
      retain: () => {},
    },
    workspaces: { list: { getSnapshot: () => workspaces } },
    uiSession: { adapter: { current: { getSnapshot: () => ({ key: 'main' }) } } },
    conversation: {
      input: {
        requestDraftInitialization: (target, options) => {
          drafts.push({ target, options })
          return draft.result
        },
      },
    },
  }
  const view = createWindow(1280)
  const contentRef = { current: null }
  const runtime = createHookRuntime()
  const context = {
    React: runtime.React,
    h,
    services,
    useObservable(observable, fallback) {
      return observable?.getSnapshot ? observable.getSnapshot() : fallback
    },
    window: view,
    document: createEventTarget(),
    localStorage: storage,
    EmbeddedConversationHost: 'EmbeddedConversationHost',
    showConversation: () => {},
  }
  const api = vm.runInNewContext(`(() => {
    ${helperSource()}
    ${source.slice(panelStart, panelEnd)}
    return { SideChatPanel }
  })()`, context)
  const panel = runtime.mount(api.SideChatPanel, {
    pack: { id: 'review-film', name: '测评改片' },
    menu: { label: '制片台' },
    workItem: { id: 'ep17', title: '第三课' },
    workRef: { current: { contains: () => false } },
    selection,
    contentRef,
    onAssistantAnswer: value => answers.push(value),
    renderSlot: () => null,
    renderFactorySlot: () => null,
    SessionProvider: 'SessionProvider',
  })
  return { panel, drafts, answers, draft, view, contentRef }
}

function fakeChatAnswer({ turn = '3', nodeKey = 'node-3', text = '速度是每秒十二次的百分之四十三。' } = {}) {
  const source = {
    nodeType: 1, isConnected: true, hidden: false, inert: false, parentElement: null,
    contains: () => true, closest: () => null,
  }
  const node = {
    nodeType: 1, isConnected: true, hidden: false, inert: false, parentElement: null,
    textContent: text,
    getAttribute(name) {
      if (name === 'data-chat-turn') return turn
      if (name === 'data-chat-node-key') return nodeKey
      return null
    },
    querySelector: selector => selector === '[data-text-interaction-source]' ? source : null,
    closest: () => null,
  }
  return { node, source }
}

function fakeChatRoot(answers, sessionId = 'session-side-1') {
  const chat = {
    querySelectorAll(selector) {
      if (selector === '[data-chat-flow-kind="assistant-step"]') return answers.map(answer => answer.node)
      return []
    },
  }
  return {
    isConnected: true,
    getAttribute: name => name === 'data-sidechat-session' ? sessionId : null,
    querySelector: selector => selector === '[data-conversation-region="chat"]' ? chat : null,
    querySelectorAll: () => [],
    contains: () => true,
  }
}

function selectChatAnswer(answer, text) {
  const anchor = {
    nodeType: 1, isConnected: true, parentElement: null,
    closest: selector => selector === '[data-text-interaction-source]' ? answer.source : null,
  }
  const focus = { nodeType: 1, parentElement: null }
  answer.source.contains = node => node === anchor || node === focus
  answer.source.closest = selector => selector.includes('assistant-step') ? answer.node : null
  return {
    rangeCount: 1,
    isCollapsed: false,
    toString: () => `  ${text ?? answer.node.textContent}  `,
    anchorNode: anchor,
    focusNode: focus,
  }
}

test('the panel creates only on an explicit click, inserts the checked context, and survives collapsing', async () => {
  const helpers = loadHelpers()
  const panelStart = source.indexOf('function SideChatPanel(')
  const panelEnd = source.indexOf('function SideChatWorkspace(', panelStart)
  assert.ok(panelStart >= 0 && panelEnd > panelStart)

  const storage = createStorage()
  const created = []
  const drafts = []
  const binding = { sessionId: 'session-side-1' }
  const workspaces = { phase: 'ready', items: [{ workspaceId: 'w1', title: '测试工作区', path: '/root/work', sessionIds: ['main'] }] }
  const sessions = { phase: 'ready', ids: ['main'], byId: { main: { cwd: '/root/work' } } }
  const services = {
    sessions: {
      list: { getSnapshot: () => sessions },
      create: async request => { created.push(request); return 'session-side-1' },
      binding: id => id === 'session-side-1' ? binding : undefined,
      retain: () => {},
    },
    workspaces: { list: { getSnapshot: () => workspaces } },
    uiSession: { adapter: { current: { getSnapshot: () => ({ key: 'main' }) } } },
    conversation: {
      input: {
        requestDraftInitialization: (target, options) => { drafts.push({ target, options }); return 'applied' },
      },
    },
  }

  const runtime = createHookRuntime()
  const context = {
    React: runtime.React,
    h,
    services,
    useObservable(observable, fallback) {
      return observable?.getSnapshot ? observable.getSnapshot() : fallback
    },
    window: { innerWidth: 1280, getSelection: () => undefined },
    localStorage: storage,
    EmbeddedConversationHost: 'EmbeddedConversationHost',
    showConversation: () => {},
  }
  const api = vm.runInNewContext(`(() => {
    ${helperSource()}
    ${source.slice(panelStart, panelEnd)}
    return { SideChatPanel }
  })()`, context)

  const panel = runtime.mount(api.SideChatPanel, {
    pack: { id: 'spoken-video', name: '口播视频' },
    menu: { label: '写稿' },
    workItem: { id: 'ep17', title: '第三课' },
    workRef: { current: { contains: () => false } },
    renderSlot: () => null,
    renderFactorySlot: () => null,
    SessionProvider: 'SessionProvider',
  })
  await panel.settle()

  assert.equal(created.length, 0, 'mounting the assistant must not create a Session')
  assert.equal(drafts.length, 0, 'mounting the assistant must not touch a draft')

  const start = find(panel.tree, node => node.type === 'button' && textOf(node).includes('开始独立创作会话'))
  assert.ok(start, 'the explicit start control exists')
  await panel.click(start)

  assert.equal(JSON.stringify(created), JSON.stringify([{ cwd: '/root/work' }]))
  assert.equal('prompt' in created[0], false)
  assert.equal('workspaceId' in created[0], false)
  assert.equal(helpers.sideChatStoredSession(storage, 'w1::spoken-video::ep17'), 'session-side-1')
  assert.ok(find(panel.tree, node => node.type === 'EmbeddedConversationHost' && node.props.sessionId === 'session-side-1'),
    'the retained Session renders through the official embedded conversation host')

  const insert = find(panel.tree, node => node.type === 'button' && textOf(node).includes('插入所选上下文'))
  assert.ok(insert)
  await panel.click(insert)
  assert.equal(drafts.length, 1)
  assert.equal(drafts[0].target, binding)
  assert.equal(JSON.stringify(drafts[0].options), JSON.stringify({ prompt: '【当前作品页】\n页面标题：口播视频\n阶段：写稿', whenDraftExists: 'append' }))

  const collapse = find(panel.tree, node => node.type === 'button' && node.props['aria-label'] === '关闭助理，返回工作页')
  assert.ok(collapse)
  await panel.click(collapse)
  const aside = find(panel.tree, node => String(node.props?.className || '').includes('lwb-sidechat-panel'))
  assert.equal(aside.props['data-open'], 'false')
  assert.ok(find(panel.tree, node => node.type === 'EmbeddedConversationHost'),
    'collapsing must hide the aside without unmounting the retained conversation')
  assert.ok(find(panel.tree, node => String(node.props?.className || '').includes('lwb-sidechat-handle')),
    'a collapsed aside leaves a way to reopen it')

  panel.dispose()
})

test('narrowing the window collapses the drawer and keeps the work, Session and a way back', async () => {
  focusEvents.length = 0
  const helpers = loadHelpers()
  const panelStart = source.indexOf('function SideChatPanel(')
  const panelEnd = source.indexOf('function SideChatWorkspace(', panelStart)
  assert.ok(panelStart >= 0 && panelEnd > panelStart)

  const storage = createStorage()
  const workspaces = { phase: 'ready', items: [{ workspaceId: 'w1', title: '测试工作区', path: '/root/work', sessionIds: ['main'] }] }
  const sessions = { phase: 'ready', ids: ['main'], byId: { main: { cwd: '/root/work' } } }
  const services = {
    sessions: {
      list: { getSnapshot: () => sessions },
      create: async () => 'session-side-1',
      binding: () => undefined,
      retain: () => {},
    },
    workspaces: { list: { getSnapshot: () => workspaces } },
    uiSession: { adapter: { current: { getSnapshot: () => ({ key: 'main' }) } } },
  }
  const runtime = createHookRuntime()
  const view = createWindow(1380)
  const doc = createEventTarget()
  const context = {
    React: runtime.React,
    h,
    services,
    useObservable(observable, fallback) {
      return observable?.getSnapshot ? observable.getSnapshot() : fallback
    },
    window: view,
    document: doc,
    localStorage: storage,
    EmbeddedConversationHost: 'EmbeddedConversationHost',
    showConversation: () => {},
  }
  const api = vm.runInNewContext(`(() => {
    ${helperSource()}
    ${source.slice(panelStart, panelEnd)}
    return { SideChatPanel }
  })()`, context)

  const panel = runtime.mount(api.SideChatPanel, {
    pack: { id: 'spoken-video', name: '口播视频' },
    menu: { label: '写稿' },
    workItem: { id: 'ep17', title: '第三课' },
    workRef: { current: { contains: () => false } },
    renderSlot: () => null,
    renderFactorySlot: () => null,
    SessionProvider: 'SessionProvider',
  })
  await panel.settle()

  await panel.click(find(panel.tree, node => node.type === 'button' && textOf(node).includes('开始独立创作会话')))
  const aside = () => find(panel.tree, node => String(node.props?.className || '').includes('lwb-sidechat-panel'))
  const handle = () => find(panel.tree, node => node.type === 'button' && String(node.props?.className || '').includes('lwb-sidechat-handle'))
  assert.equal(aside().props['data-open'], 'true')

  // 1380 -> 390 is the wide-to-narrow crossing that used to leave the drawer
  // covering the page and its menus.
  view.resize(390)
  await panel.settle()
  assert.equal(aside().props['data-open'], 'false', 'entering the narrow layout collapses the drawing assistant')
  assert.ok(handle(), 'the collapsed assistant stays reachable through its handle')
  assert.equal(find(panel.tree, node => String(node.props?.className || '').includes('lwb-sidechat-backdrop')), undefined,
    'a collapsed drawer leaves no backdrop over the work page')
  assert.equal(focusEvents.at(-1), handle(), 'auto-collapse hands keyboard focus to the reopen handle')
  assert.ok(find(panel.tree, node => node.type === 'EmbeddedConversationHost' && node.props.sessionId === 'session-side-1'),
    'collapsing never unmounts the work Session')
  assert.equal(helpers.sideChatStoredSession(storage, 'w1::spoken-video::ep17'), 'session-side-1')

  // Widening again must not reopen it on the user's behalf.
  view.resize(1380)
  await panel.settle()
  assert.equal(aside().props['data-open'], 'false', 'returning to a wide window does not force the assistant open')

  // The explicit handle still opens it in the narrow layout.
  view.resize(390)
  await panel.settle()
  await panel.click(handle())
  assert.equal(aside().props['data-open'], 'true')
  const close = find(panel.tree, node => node.type === 'button' && node.props['aria-label'] === '关闭助理，返回工作页')
  assert.equal(focusEvents.at(-1), close, 'an explicit open moves focus into the assistant')

  // Resizing inside the same narrow layout is not a crossing and must not
  // yank the drawer out from under the user.
  view.resize(360)
  await panel.settle()
  assert.equal(aside().props['data-open'], 'true')

  // A dialog above the assistant consumes its own Escape. The assistant must
  // not collapse as a second answer to the same key press.
  doc.dispatch('keydown', { key: 'Escape', defaultPrevented: true, preventDefault: () => {} })
  await panel.settle()
  assert.equal(aside().props['data-open'], 'true',
    'an Escape already consumed by a dialog leaves the assistant open')

  let prevented = false
  doc.dispatch('keydown', { key: 'Escape', preventDefault: () => { prevented = true } })
  await panel.settle()
  assert.equal(prevented, true)
  assert.equal(aside().props['data-open'], 'false', 'Escape collapses the assistant')
  assert.equal(focusEvents.at(-1), handle(), 'Escape returns focus to the reopen handle')
  assert.ok(find(panel.tree, node => node.type === 'EmbeddedConversationHost' && node.props.sessionId === 'session-side-1'),
    'Escape closing keeps the work Session mounted')
  assert.equal(helpers.sideChatStoredSession(storage, 'w1::spoken-video::ep17'), 'session-side-1',
    'the work association survives every collapse')

  panel.dispose()
})

test('switching work disconnects the old session and clears pending context but keeps it resumable', async () => {
  const helpers = loadHelpers()
  const panelStart = source.indexOf('function SideChatPanel(')
  const panelEnd = source.indexOf('function SideChatWorkspace(', panelStart)
  assert.ok(panelStart >= 0 && panelEnd > panelStart)

  const storage = createStorage()
  const created = []
  const workspaces = { phase: 'ready', items: [{ workspaceId: 'w1', title: '测试工作区', path: '/root/work', sessionIds: ['main'] }] }
  const sessions = { phase: 'ready', ids: ['main'], byId: { main: { cwd: '/root/work' } } }
  const services = {
    sessions: {
      list: { getSnapshot: () => sessions },
      create: async request => {
        created.push(request)
        const id = `session-side-${created.length}`
        sessions.ids.push(id)
        sessions.byId[id] = { cwd: request.cwd }
        return id
      },
      retain: () => {},
    },
    workspaces: { list: { getSnapshot: () => workspaces } },
    uiSession: { adapter: { current: { getSnapshot: () => ({ key: 'main' }) } } },
  }
  const runtime = createHookRuntime()
  const node = { inside: true }
  const context = {
    React: runtime.React,
    h,
    services,
    useObservable(observable, fallback) {
      return observable?.getSnapshot ? observable.getSnapshot() : fallback
    },
    window: {
      innerWidth: 1280,
      getSelection: () => ({ anchorNode: node, focusNode: node, toString: () => '  选中的段落  ' }),
    },
    localStorage: storage,
    EmbeddedConversationHost: 'EmbeddedConversationHost',
    showConversation: () => {},
  }
  const api = vm.runInNewContext(`(() => {
    ${helperSource()}
    ${source.slice(panelStart, panelEnd)}
    return { SideChatPanel }
  })()`, context)

  const workA = { id: 'work-a', title: '第一期', status: '制作中' }
  const workB = { id: 'work-b', title: '第二期', status: '制作中' }
  const panel = runtime.mount(api.SideChatPanel, {
    pack: { id: 'spoken-video', name: '口播视频' },
    menu: { label: '写稿' },
    workItem: workA,
    workRef: { current: { contains: candidate => candidate === node } },
    renderSlot: () => null,
    renderFactorySlot: () => null,
    SessionProvider: 'SessionProvider',
  })
  await panel.settle()

  await panel.click(find(panel.tree, control => control.type === 'button' && textOf(control).includes('开始独立创作会话')))
  assert.equal(helpers.sideChatStoredSession(storage, 'w1::spoken-video::work-a'), 'session-side-1')
  assert.ok(find(panel.tree, item => item.type === 'EmbeddedConversationHost' && item.props.sessionId === 'session-side-1'))

  await panel.click(find(panel.tree, control => control.type === 'button' && textOf(control).includes('读取页面选中文字')))
  assert.ok(find(panel.tree, item => String(item.props?.className || '').includes('lwb-sidechat-selection')),
    'the selected page text is staged while work A is active')

  runtime.update({ workItem: workB })
  await panel.settle()
  assert.equal(find(panel.tree, item => item.type === 'EmbeddedConversationHost'), undefined,
    'work B must not keep showing work A\'s conversation')
  assert.equal(find(panel.tree, item => String(item.props?.className || '').includes('lwb-sidechat-selection')), undefined,
    'pending page selection is cleared when the work changes')
  assert.ok(find(panel.tree, control => control.type === 'button' && textOf(control).includes('开始独立创作会话')),
    'work B starts from its own explicit start state')
  assert.equal(helpers.sideChatStoredSession(storage, 'w1::spoken-video::work-a'), 'session-side-1',
    'the previous association is kept so returning can resume it')
  assert.ok(textOf(panel.tree).includes('当前作品') && textOf(panel.tree).includes('第二期'),
    'the assistant names the work it is now associated with')

  await panel.click(find(panel.tree, control => control.type === 'button' && textOf(control).includes('开始独立创作会话')))
  assert.equal(helpers.sideChatStoredSession(storage, 'w1::spoken-video::work-b'), 'session-side-2')

  runtime.update({ workItem: workA })
  await panel.settle()
  const resume = find(panel.tree, control => control.type === 'button' && textOf(control).includes('继续上次创作会话'))
  assert.ok(resume, 'returning to work A offers its stored session')
  await panel.click(resume)
  assert.ok(find(panel.tree, item => item.type === 'EmbeddedConversationHost' && item.props.sessionId === 'session-side-1'),
    'resuming restores the original association')

  panel.dispose()
})

test('the shell keeps the professional page mounted beside the assistant', () => {
  const overlayStart = source.indexOf('function WorkbenchOverlay(')
  const overlayEnd = source.indexOf('function startSingleTabGuard(', overlayStart)
  assert.ok(overlayStart >= 0 && overlayEnd > overlayStart)
  const overlay = source.slice(overlayStart, overlayEnd)
  assert.ok(overlay.includes('const workRef = React.useRef(null)'))
  assert.ok(overlay.includes('const reportWorkItem = React.useCallback'))
  assert.ok(overlay.includes('sideChatResolvedWorkItem(reportedWorkItem, state.capabilityPage)'))
  assert.ok(overlay.includes('onWorkItemChange: reportWorkItem'))
  assert.ok(overlay.includes('h(SideChatWorkspace'))
  assert.ok(overlay.includes('pack: selected.pack, menu: selected.menu, workItem'))
  assert.ok(overlay.includes("sideChat ? 'lwb-overlay-body lwb-sidechat-body' : 'lwb-overlay-body'"))
  assert.ok(overlay.includes("const page = h('div'"))
  assert.ok(overlay.includes('}, page)'), 'the page element is passed as children, not re-created by the assistant')

  const capabilityStart = source.indexOf('function CapabilityPage(')
  const capabilityEnd = source.indexOf('function MobileNavToggle(', capabilityStart)
  const capability = source.slice(capabilityStart, capabilityEnd)
  assert.ok(capability.includes('function CapabilityPage({ renderConversation, focusSession, onWorkItemChange, sideChat, leaveGuard })'),
    'the side-assistant injection stays on the page signature beside the generic leave guard')
  assert.ok(capability.includes('onWorkItemChange,'), 'the host callback reaches every professional page')
  assert.ok(capability.includes('studioItem: state.studioItem'), 'the original handoff id remains available to pages')

  const workspaceStart = source.indexOf('function SideChatWorkspace(')
  const workspaceEnd = source.indexOf('function WorkbenchOverlay(', workspaceStart)
  assert.ok(workspaceStart >= 0 && workspaceEnd > workspaceStart)
  const workspace = source.slice(workspaceStart, workspaceEnd)
  assert.ok(workspace.includes("className: 'lwb-sidechat-work', ref: workRef"))
  assert.ok(workspace.includes('h(SideChatPanel'))

  const panelStart = source.indexOf('function SideChatPanel(')
  const panelEnd = workspaceStart
  const panel = source.slice(panelStart, panelEnd)
  assert.ok(panel.includes('EmbeddedConversationHost'))
  assert.equal(/\.send\s*\(/u.test(panel), false, 'the assistant never sends a message by itself')
  assert.equal(panel.includes('conversation.send'), false)
  assert.ok(panel.includes('在 DSH 对话中打开'), 'the non-embedding path is a real navigation, not a fake composer')
})
test('a published edit selection writes one explicit prompt and one answer handoff, never a send', async () => {
  const panelStart = source.indexOf('function SideChatPanel(')
  const panelEnd = source.indexOf('function SideChatWorkspace(', panelStart)
  assert.ok(panelStart >= 0 && panelEnd > panelStart)

  const selection = {
    key: 'ep17:7:l-b1:2',
    workId: 'ep17',
    title: '当前改稿选区',
    fields: [
      { label: '位置', value: '第 02 章「实测」 · 第 1 句' },
      { label: '镜头', value: '镜头 #2' },
      { label: '剧本版本', value: 'r7 · 基准' },
      { label: '原句', value: '速度是 12 次的 42%。' },
    ],
    request: {
      label: '请助理改这句',
      inputLabel: '一行改写要求',
      placeholder: '例如：更口语一点',
      requirementLabel: '改写要求',
      promptPrefix: '【请助理改这句】\n第 02 章「实测」 · 第 1 句 · 镜头 #2 · 稿件 r7\n原句：速度是 12 次的 42%。',
      promptSuffix: '只改这一句：保持一句、不换行。',
    },
    answerAction: { label: '用选中回答改稿', hint: '只读取这条侧栏会话最后一条回答里你选中的一段。' },
  }

  const storage = createStorage()
  const drafts = []
  const answers = []
  const workspaces = { phase: 'ready', items: [{ workspaceId: 'w1', title: '测试工作区', path: '/root/work', sessionIds: ['main'] }] }
  const sessions = { phase: 'ready', ids: ['main'], byId: { main: { cwd: '/root/work' } } }
  const services = {
    sessions: {
      list: { getSnapshot: () => sessions },
      create: async () => 'session-side-1',
      binding: id => id === 'session-side-1' ? { sessionId: id } : undefined,
      retain: () => {},
    },
    workspaces: { list: { getSnapshot: () => workspaces } },
    uiSession: { adapter: { current: { getSnapshot: () => ({ key: 'main' }) } } },
    conversation: {
      input: {
        requestDraftInitialization: (target, options) => { drafts.push({ target, options }); return 'applied' },
      },
    },
  }

  const view = createWindow(1280)
  const contentRef = { current: null }
  const runtime = createHookRuntime()
  const context = {
    React: runtime.React,
    h,
    services,
    useObservable(observable, fallback) {
      return observable?.getSnapshot ? observable.getSnapshot() : fallback
    },
    window: view,
    document: createEventTarget(),
    localStorage: storage,
    EmbeddedConversationHost: 'EmbeddedConversationHost',
    showConversation: () => {},
  }
  const api = vm.runInNewContext(`(() => {
    ${helperSource()}
    ${source.slice(panelStart, panelEnd)}
    return { SideChatPanel }
  })()`, context)

  const panel = runtime.mount(api.SideChatPanel, {
    pack: { id: 'review-film', name: '测评改片' },
    menu: { label: '制片台' },
    workItem: { id: 'ep17', title: '第三课' },
    workRef: { current: { contains: () => false } },
    selection,
    contentRef,
    onAssistantAnswer: value => answers.push(value),
    renderSlot: () => null,
    renderFactorySlot: () => null,
    SessionProvider: 'SessionProvider',
  })
  await panel.settle()

  const requirementInput = () => find(panel.tree, node => node.type === 'input' && node.props.placeholder === '例如：更口语一点')
  const request = () => find(panel.tree, node => node.type === 'button' && node.props['data-sidechat-request'] === 'true')
  assert.ok(requirementInput(), 'the one-line requirement field is beside the assistant')
  assert.equal(requirementInput().props.disabled, true, 'the request waits for an open side Session')
  assert.equal(request().props.disabled, true)

  await panel.click(find(panel.tree, node => node.type === 'button' && textOf(node).includes('开始独立创作会话')))
  assert.equal(requirementInput().props.disabled, false)
  requirementInput().props.onChange({ target: { value: '更口语，保留数字' } })
  await panel.settle()
  assert.equal(request().props.disabled, false)
  await panel.click(request())

  assert.equal(drafts.length, 1)
  assert.deepEqual(drafts[0].target, { sessionId: 'session-side-1' })
  assert.equal(JSON.stringify(drafts[0].options), JSON.stringify({
    prompt: '【请助理改这句】\n第 02 章「实测」 · 第 1 句 · 镜头 #2 · 稿件 r7\n原句：速度是 12 次的 42%。\n改写要求：更口语，保留数字\n只改这一句：保持一句、不换行。',
    whenDraftExists: 'append',
  }))
  assert.equal(typeof services.conversation.send, 'undefined', 'the assistant never sends on the creator behalf')

  const sourceNode = {
    nodeType: 1, isConnected: true, hidden: false, inert: false, parentElement: null,
    contains: () => true, closest: () => null,
  }
  const answerNode = {
    nodeType: 1, isConnected: true, hidden: false, inert: false, parentElement: null,
    textContent: '速度是每秒十二次的百分之四十三。',
    getAttribute(name) {
      if (name === 'data-chat-turn') return '3'
      if (name === 'data-chat-node-key') return 'node-9'
      return null
    },
    querySelector: selector => selector === '[data-text-interaction-source]' ? sourceNode : null,
    closest: selector => selector.includes('data-turn-process-hidden') ? null : null,
  }
  const chat = { querySelectorAll: () => [answerNode] }
  const root = {
    isConnected: true,
    getAttribute: name => name === 'data-sidechat-session' ? 'session-side-1' : null,
    querySelector: selector => selector === '[data-conversation-region="chat"]' ? chat : null,
    querySelectorAll: () => [],
    contains: () => true,
  }
  const anchor = {
    nodeType: 1, isConnected: true, parentElement: null,
    closest: selector => selector === '[data-text-interaction-source]' ? sourceNode : null,
  }
  const focus = { nodeType: 1, parentElement: null }
  sourceNode.contains = node => node === anchor || node === focus
  sourceNode.closest = selector => selector.includes('assistant-step') ? answerNode : null
  view.getSelection = () => ({
    rangeCount: 1,
    isCollapsed: false,
    toString: () => '速度是每秒十二次的百分之四十三。',
    anchorNode: anchor,
    focusNode: focus,
  })
  // A render commits the virtual content node into the ref; point the panel at
  // the answer tree the selection belongs to, exactly as the browser would.
  contentRef.current = root
  const answerAction = find(panel.tree, node => node.type === 'button' && node.props['data-sidechat-answer'] === 'true')
  assert.ok(answerAction)
  await panel.click(answerAction)

  assert.equal(answers.length, 1)
  assert.equal(answers[0].text, '速度是每秒十二次的百分之四十三。')
  assert.equal(answers[0].token.sessionId, 'session-side-1')
  assert.equal(answers[0].token.turn, '3')
  assert.equal(answers[0].token.nodeKey, 'node-9')
  assert.match(answers[0].token.fingerprint, /^[0-9a-f]+-[0-9a-f]+$/u)

  panel.dispose()
})

function requestSelection(overrides = {}) {
  return {
    key: 'ep17:7:l-b1:2',
    workId: 'ep17',
    sequence: 3,
    binding: { episodeId: 'ep17', revision: 7, lineId: 'l-b1', shotIndex: 2, localSeq: 3 },
    fields: [
      { label: '位置', value: '第 02 章「实测」 · 第 1 句' },
      { label: '镜头', value: '镜头 #2' },
    ],
    request: {
      label: '请助理改这句',
      inputLabel: '一行改写要求',
      placeholder: '例如：更口语一点',
      requirementLabel: '改写要求',
      promptPrefix: '【请助理改这句】\n第 02 章 · 第 1 句 · 镜头 #2 · 稿件 r7\n原句：速度是 12 次的 42%。',
      promptSuffix: '只改这一句：保持一句、不换行。',
    },
    answerAction: { label: '用选中回答改稿', hint: '只读取这条侧栏会话最后一条回答里你选中的一段。' },
    ...overrides,
  }
}

async function startRequestSession(fixture) {
  const { panel } = fixture
  await panel.settle()
  await panel.click(find(panel.tree, node => node.type === 'button' && textOf(node).includes('开始独立创作会话')))
  const input = find(panel.tree, node => node.type === 'input')
  input.props.onChange({ target: { value: '更口语，保留数字' } })
  await panel.settle()
}

function clickRequest(panel) {
  return panel.click(find(panel.tree, node => node.type === 'button' && node.props['data-sidechat-request'] === 'true'))
}

function clickAnswer(panel) {
  return panel.click(find(panel.tree, node => node.type === 'button' && node.props['data-sidechat-answer'] === 'true'))
}

test('an answer is bound to the request inserted before its completed round', async () => {
  const selection = requestSelection()
  const fixture = selectionPanelFixture(selection)
  const { panel, answers, contentRef, view } = fixture
  await startRequestSession(fixture)

  // An old completed answer exists before the request is inserted.
  const oldAnswer = fakeChatAnswer({ turn: '3', nodeKey: 'node-old', text: '旧回答。' })
  contentRef.current = fakeChatRoot([oldAnswer])
  await clickRequest(panel)
  assert.ok(find(panel.tree, node => node.props['data-sidechat-request-bound'] === 'true'),
    'the successful insertion records the request marker')
  assert.equal(find(panel.tree, node => node.props['data-sidechat-request-missing'] === 'true'), undefined)

  // The old answer is still the last completed answer, but predates the request.
  contentRef.current = fakeChatRoot([oldAnswer])
  view.getSelection = () => selectChatAnswer(oldAnswer, '旧回答。')
  await clickAnswer(panel)
  assert.equal(answers.length, 0)
  assert.match(textOf(panel.tree), /早于这次请求/u)

  // Only the first completed round after insertion may be handed over.
  const fresh = fakeChatAnswer({ turn: '4', nodeKey: 'node-new', text: '新回答。' })
  contentRef.current = fakeChatRoot([oldAnswer, fresh])
  view.getSelection = () => selectChatAnswer(fresh, '新回答。')
  await clickAnswer(panel)
  assert.equal(answers.length, 1)
  assert.equal(answers[0].request.selectionKey, selection.key)
  assert.equal(answers[0].request.sequence, 3)
  assert.equal(JSON.stringify(answers[0].request.binding), JSON.stringify(selection.binding))
  assert.equal(find(panel.tree, node => node.props['data-sidechat-request-bound'] === 'true'), undefined,
    'the request is consumed after one answer is handed over')

  panel.dispose()
})

test('a request that did not reach the draft never binds the next answer', async () => {
  const selection = requestSelection()
  const fixture = selectionPanelFixture(selection)
  const { panel, answers, contentRef, view, draft } = fixture
  draft.result = 'preserved'
  await startRequestSession(fixture)

  const oldAnswer = fakeChatAnswer({ turn: '3', nodeKey: 'node-old', text: '旧回答。' })
  contentRef.current = fakeChatRoot([oldAnswer])
  await clickRequest(panel)
  assert.equal(find(panel.tree, node => node.props['data-sidechat-request-bound'] === 'true'), undefined)
  assert.ok(find(panel.tree, node => node.props['data-sidechat-request-missing'] === 'true'))

  contentRef.current = fakeChatRoot([oldAnswer])
  view.getSelection = () => selectChatAnswer(oldAnswer, '旧回答。')
  await clickAnswer(panel)
  assert.equal(answers.length, 0)
  assert.match(textOf(panel.tree), /请助理改这句/u)

  // A later applied insertion records the marker, so only the following round qualifies.
  draft.result = 'applied'
  await clickRequest(panel)
  assert.ok(find(panel.tree, node => node.props['data-sidechat-request-bound'] === 'true'))
  const fresh = fakeChatAnswer({ turn: '4', nodeKey: 'node-new', text: '新回答。' })
  contentRef.current = fakeChatRoot([oldAnswer, fresh])
  view.getSelection = () => selectChatAnswer(fresh, '新回答。')
  await clickAnswer(panel)
  assert.equal(answers.length, 1)

  panel.dispose()
})

test('a changed local draft drops the request marker and switching back never revives it', async () => {
  const selection = requestSelection()
  const fixture = selectionPanelFixture(selection)
  const { panel, answers, contentRef, view } = fixture
  await startRequestSession(fixture)

  const oldAnswer = fakeChatAnswer({ turn: '3', nodeKey: 'node-old', text: '旧回答。' })
  contentRef.current = fakeChatRoot([oldAnswer])
  await clickRequest(panel)
  assert.ok(find(panel.tree, node => node.props['data-sidechat-request-bound'] === 'true'))

  // A manual edit changes the local sequence, invalidating the request.
  const edited = requestSelection({
    sequence: 4,
    binding: { episodeId: 'ep17', revision: 7, lineId: 'l-b1', shotIndex: 2, localSeq: 4 },
  })
  panel.update({ selection: edited })
  await panel.settle()
  assert.equal(find(panel.tree, node => node.props['data-sidechat-request-bound'] === 'true'), undefined)

  const fresh = fakeChatAnswer({ turn: '4', nodeKey: 'node-new', text: '新回答。' })
  contentRef.current = fakeChatRoot([oldAnswer, fresh])
  view.getSelection = () => selectChatAnswer(fresh, '新回答。')
  await clickAnswer(panel)
  assert.equal(answers.length, 0)
  assert.match(textOf(panel.tree), /请助理改这句|已作废/u)

  // Returning to the original sentence and sequence must not restore the marker.
  panel.update({ selection })
  await panel.settle()
  assert.equal(find(panel.tree, node => node.props['data-sidechat-request-bound'] === 'true'), undefined)
  contentRef.current = fakeChatRoot([oldAnswer, fresh])
  view.getSelection = () => selectChatAnswer(fresh, '新回答。')
  await clickAnswer(panel)
  assert.equal(answers.length, 0)

  panel.dispose()
})
