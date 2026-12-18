import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import vm from 'node:vm'
import { Studio } from '../studio.mjs'

const clientPath = new URL('../client.js', import.meta.url)

async function setupStudio(t) {
  const root = await mkdtemp(join(tmpdir(), 'conversation-material-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  return { root, studio: new Studio(root) }
}

const answer = (text, sessionTitle = '一次测评', sessionId = 'session-1') => ({
  kind: 'answer', text, source: { sessionId, sessionTitle, messageId: 'message-1' },
})
const attachment = (name, text) => ({ kind: 'file', text, source: { name } })

test('conversation material saves one unfinished brief with order, sources, and the pinned account', async t => {
  const { studio } = await setupStudio(t)
  const created = await studio.change({ op: 'creator-create', revision: 0, name: '本地作者' })
  const result = await studio.change({
    revision: 1,
    op: 'conversation-material',
    title: '  两段回答与附件  ',
    items: [answer('第一段回答的原文。'), attachment('参考.md', '# 附件原文\n第二行'), answer('第二段回答。')],
  })
  assert.equal(result.saved, true)
  assert.equal(result.revision, 2)
  const brief = result.brief
  assert.equal(brief.title, '两段回答与附件')
  assert.equal(brief.version, 1)
  assert.equal(brief.creatorId, created.creator.id)
  assert.equal(brief.scriptText, undefined, 'an unfinished excerpt is not a finalized manuscript')
  assert.equal(brief.material.version, 1)
  assert.deepEqual(brief.material.items.map(item => item.kind), ['answer', 'file', 'answer'])
  assert.deepEqual(brief.material.items.map(item => item.text), [
    '第一段回答的原文。', '# 附件原文\n第二行', '第二段回答。',
  ])
  assert.equal(brief.material.items[1].source.name, '参考.md')
  assert.match(brief.note, /来自对话「一次测评」/u)
  assert.match(brief.note, /2 段回答、1 个文本附件/u)
  assert.match(brief.note, /尚未定稿/u)

  const state = await studio.read()
  assert.equal(state.briefs.length, 1)
  assert.deepEqual(state.links, [], 'saving never hands off by itself')
  // The overview projects the same row as an idea, not a script.
  const overview = await studio.overview()
  const row = overview.briefs.find(item => item.id === brief.id)
  assert.equal(row.creatorId, created.creator.id)
  assert.equal(row.scriptText, undefined)
})

test('an explicit creator wins over the active account and a missing creator is refused', async t => {
  const { studio } = await setupStudio(t)
  const first = await studio.change({ op: 'creator-create', revision: 0, name: '账号一' })
  const second = await studio.change({ op: 'creator-create', revision: 1, name: '账号二' })
  const activeBefore = (await studio.read()).activeCreatorId
  const result = await studio.change({
    revision: 2,
    op: 'conversation-material',
    title: '指定账号',
    creatorId: first.creator.id,
    items: [answer('同一段回答。')],
  })
  assert.equal(result.brief.creatorId, first.creator.id)
  assert.notEqual(result.brief.creatorId, second.creator.id)
  assert.equal((await studio.read()).activeCreatorId, activeBefore, 'the operation does not switch the active account')

  await assert.rejects(
    studio.change({ revision: 3, op: 'conversation-material', title: '未知账号', creatorId: 'missing', items: [answer('内容')] }),
    /找不到这个创作账号/u,
  )
  assert.equal((await studio.read()).briefs.length, 1)
})

test('conversation material rejects duplicates, bad attachments, and oversized content without changing state', async t => {
  const { studio } = await setupStudio(t)
  await studio.change({ op: 'creator-create', revision: 0, name: '本地作者' })
  const base = { op: 'conversation-material', items: [answer('已经选中的一段。')] }

  await assert.rejects(studio.change({ ...base, revision: 1, title: '' }), /先写下作品标题/u)
  await assert.rejects(studio.change({ ...base, revision: 1, title: 'x'.repeat(121) }), /121 字.*120.*未保存.*不会截断/u)
  await assert.rejects(
    studio.change({ ...base, revision: 1, title: '重复', items: [answer('同一段。'), answer('同一段。')] }),
    /重复/u,
  )
  await assert.rejects(
    studio.change({ ...base, revision: 1, title: '附件', items: [attachment('参考.pdf', '内容')] }),
    /不是 \.txt 或 \.md/u,
  )
  await assert.rejects(
    studio.change({ ...base, revision: 1, title: '缺来源', items: [{ kind: 'answer', text: '内容', source: { sessionTitle: '无编号' } }] }),
    /缺少来源对话/u,
  )
  await assert.rejects(
    studio.change({ ...base, revision: 1, title: '跨会话', items: [answer('第一场'), answer('第二场', '另一场', 'session-2')] }),
    /只能来自同一个对话/u,
  )
  await assert.rejects(
    studio.change({ ...base, revision: 1, title: '单项超长', items: [answer('x'.repeat(12001))] }),
    /12001 字.*12000.*未保存.*不会截断/u,
  )
  await assert.rejects(
    studio.change({ ...base, revision: 1, title: '总量超长', items: [answer('x'.repeat(12000)), answer('y'.repeat(12000)), answer('z')] }),
    /24001 字.*24000.*未保存.*不会截断/u,
  )
  await assert.rejects(
    studio.change({ ...base, revision: 1, title: '过多', items: Array.from({ length: 9 }, (_, index) => answer(`第 ${index} 段`)) }),
    /最多保存 8 项/u,
  )
  assert.equal((await studio.read()).briefs.length, 0, 'refusals leave the studio unchanged')
})

test('an unassigned preview stays unassigned even if a creator appears before save', async t => {
  const { studio } = await setupStudio(t)
  const first = await studio.change({
    revision: 0, op: 'conversation-material', title: '无账号草稿',
    assignCreator: false, items: [answer('还没有账号时选中的回答。')],
  })
  assert.equal(first.brief.creatorId, undefined)
  const created = await studio.change({ op: 'creator-create', revision: 1, name: '后来创建的账号' })
  // The preview pinned "no account"; a later active account must not be used.
  const second = await studio.change({
    revision: 2, op: 'conversation-material', title: '仍未指定',
    assignCreator: false, items: [answer('第二段回答。', '另一次对话', 'session-2')],
  })
  assert.equal(second.brief.creatorId, undefined)
  // A fresh preview opened after the account exists binds it as shown.
  const third = await studio.change({
    revision: 3, op: 'conversation-material', title: '有账号',
    items: [answer('账号存在后的回答。', '第三次对话', 'session-3')],
  })
  assert.equal(third.brief.creatorId, created.creator.id)
})

test('a saved excerpt keeps its exact text, including edges and newlines', async t => {
  const { studio } = await setupStudio(t)
  const raw = '  首行前后都有空格  \n\n第三行保留空行\n'
  const result = await studio.change({
    revision: 0, op: 'conversation-material', title: '逐字保存', items: [answer(raw)],
  })
  assert.equal(result.brief.material.items[0].text, raw)
  assert.equal(result.brief.material.items[0].text.length, raw.length)
})

test('a saved material becomes the same work manuscript in order and keeps every source', async t => {
  const { studio } = await setupStudio(t)
  const models = await clientModels()
  const saved = await studio.change({
    revision: 0, op: 'conversation-material', title: '一次测评 · 对话摘录',
    items: [answer('第一段回答原文。'), attachment('参考.md', '# 附件原文\n第二行'), answer('第二段回答。')],
  })
  const composed = models.conversationMaterialDraftText(saved.brief.material.items)
  // Only the raw text travels into the editable manuscript: stored order,
  // blank-line separated, with no source labels, numbering, or machine ids.
  assert.equal(composed, '第一段回答原文。\n\n# 附件原文\n第二行\n\n第二段回答。')
  assert.equal(composed, saved.brief.material.items.map(item => item.text).join('\n\n'))
  assert.doesNotMatch(composed, /session-1|message-1|材料 1|回答片段|文本附件|一次测评/u)

  // Seeding is refused once the work already has a stored manuscript.
  assert.equal(models.conversationMaterialSeedText({ ...saved.brief, scriptText: '已有稿件。' }), '')
  assert.equal(models.conversationMaterialSeedText({ ...saved.brief, scriptText: '   ' }), composed)
  assert.equal(models.conversationMaterialSeedText(saved.brief), composed)

  const before = await studio.read()
  const updated = await studio.change({
    revision: before.revision, op: 'script-import', id: saved.brief.id,
    title: saved.brief.title, scriptText: composed,
  })
  assert.equal(updated.brief.id, saved.brief.id, 'the draft is the same work, not a detached copy')
  assert.equal(updated.brief.creatorId, saved.brief.creatorId, 'folding the material keeps the work account')
  assert.equal(updated.brief.scriptText, composed)
  assert.deepEqual(updated.brief.material.items, saved.brief.material.items, 'saving the manuscript never drops the source record')
  assert.equal(updated.brief.note, saved.brief.note)
  const after = await studio.read()
  assert.deepEqual(after.links, [])
  assert.deepEqual(after.pendingHandoffs, [], 'filling an editable draft stays local and does not hand off')
})

/* ------------------------------------------------------------- client models */

async function clientModels() {
  const source = await readFile(clientPath, 'utf8')
  const start = source.indexOf('const CONVERSATION_MATERIAL_LIMITS = Object.freeze({')
  const end = source.indexOf('\n    const conversationMaterialListeners', start)
  assert.ok(start >= 0 && end > start, 'client must define the conversation material models')
  return vm.runInNewContext(`(() => { ${source.slice(start, end)}\n; return {
    CONVERSATION_MATERIAL_LIMITS, conversationMaterialDefaultTitle, conversationMaterialItemKey,
    conversationMaterialTotalLength, conversationMaterialValidation, conversationMaterialSourceLabel,
    conversationMaterialDraftText, conversationMaterialSeedText, conversationMaterialSaveRequest,
    conversationMaterialResumeLabel, conversationMaterialSelectionText,
  } })()`)
}

async function clientStore(packOperation = async () => { throw new Error('not used in these cases') }) {
  const source = await readFile(clientPath, 'utf8')
  const start = source.indexOf('const CONVERSATION_MATERIAL_LIMITS = Object.freeze({')
  const end = source.indexOf('\n    /** One "选入作品" action', start)
  assert.ok(start >= 0 && end > start, 'client must define the conversation material draft store')
  const sandbox = {
    React: { useSyncExternalStore: () => undefined },
    packOperation,
    document: undefined,
    Date,
  }
  return vm.runInNewContext(`(() => { ${source.slice(start, end)}\n; return {
    state: () => conversationMaterialState,
    append: conversationMaterialAppend,
    addAnswer: addConversationMaterialSelection,
    addFile: addConversationMaterialFile,
    set: setConversationMaterial,
    update: updateConversationMaterialItem,
    remove: removeConversationMaterialItem,
    move: moveConversationMaterialItem,
    loadAccount: loadConversationMaterialAccount,
    saveRequest: conversationMaterialSaveRequest,
    resumeLabel: conversationMaterialResumeLabel,
    useStore: useConversationMaterial,
  } })()`, sandbox)
}

test('client validation refuses the same item, total, title, and empty-content limits without shortening', async () => {
  const models = await clientModels()
  assert.deepEqual(
    { ...models.CONVERSATION_MATERIAL_LIMITS },
    { items: 8, itemChars: 12000, totalChars: 24000, titleChars: 120, fileBytes: 1048576 },
  )
  assert.equal(models.conversationMaterialValidation('', [answer('x')]), '先写下作品标题。')
  assert.match(models.conversationMaterialValidation('x'.repeat(121), [answer('x')]), /121 字.*120.*不会截断/u)
  assert.equal(models.conversationMaterialValidation('标题', []), '先选择至少一段回答或一个文本附件。')
  assert.match(models.conversationMaterialValidation('标题', [answer('x'.repeat(12001))]), /12001 字.*12000.*不会截断/u)
  assert.match(
    models.conversationMaterialValidation('标题', [answer('x'.repeat(12000)), answer('y'.repeat(12000)), answer('z')]),
    /24001 字.*24000.*不会截断/u,
  )
  assert.match(models.conversationMaterialValidation('标题', Array.from({ length: 9 }, (_, index) => answer(String(index)))), /最多保存 8 项/u)
  assert.notEqual(models.conversationMaterialValidation('标题', [answer('  ')]), '')
})

test('client dedupe keys and labels name the exact source without exposing machine ids', async () => {
  const models = await clientModels()
  const first = { kind: 'answer', text: '同一段', source: { sessionId: 's' } }
  const same = { kind: 'answer', text: '同一段', source: { sessionId: 's' } }
  const otherSession = { kind: 'answer', text: '同一段', source: { sessionId: 't' } }
  assert.equal(models.conversationMaterialItemKey(first), models.conversationMaterialItemKey(same))
  assert.notEqual(models.conversationMaterialItemKey(first), models.conversationMaterialItemKey(otherSession))
  assert.equal(models.conversationMaterialSourceLabel({ kind: 'file', source: { name: '参考.txt' } }), '本地文件 参考.txt')
  assert.equal(models.conversationMaterialSourceLabel({ kind: 'answer', source: { sessionTitle: '一次测评' } }), '对话「一次测评」')
  assert.equal(models.conversationMaterialSourceLabel(answer('正文')), '对话「一次测评」')
  assert.doesNotMatch(models.conversationMaterialSourceLabel(answer('正文')), /session-1|message-1/u)
  assert.equal(models.conversationMaterialDefaultTitle('  一次 测评  '), '一次 测评 · 对话摘录')
  assert.equal(models.conversationMaterialDefaultTitle(''), '对话摘录')
  assert.equal(models.conversationMaterialTotalLength([{ text: '12' }, { text: '345' }]), 5)
})

/* The client reads the real DOM contract: the vendor marks answer text with
   `data-text-interaction-source`, each rendered node carries `data-chat-turn`
   and `data-chat-flow-kind`, and the slot action lives in that Turn's
   `data-turn-tail`. These fakes implement only those lookups. */
function domElement(attributes = {}, classes = []) {
  const element = {
    nodeType: 1,
    attributes: { ...attributes },
    classes: new Set(classes),
    parentElement: null,
    children: [],
    isConnected: true,
    getAttribute(name) { return name in this.attributes ? this.attributes[name] : null; },
    hasAttribute(name) { return name in this.attributes; },
    append(child) { child.parentElement = this; this.children.push(child); return child; },
    contains(node) {
      for (let current = node; current; current = current.parentElement) if (current === this) return true;
      return false;
    },
    closest(selector) {
      for (let current = this; current; current = current.parentElement) if (matchesSelector(current, selector)) return current;
      return null;
    },
    querySelector(selector) { return this.querySelectorAll(selector)[0] || null; },
    querySelectorAll(selector) {
      const found = [];
      const visit = (node) => {
        for (const child of node.children) {
          if (matchesSelector(child, selector)) found.push(child);
          visit(child);
        }
      };
      visit(this);
      return found;
    },
  };
  return element;
}

function matchesSelector(element, selector) {
  return selector.split(',').map(value => value.trim()).filter(Boolean).some(token => {
    if (token.startsWith('.')) return element.classes.has(token.slice(1));
    const attribute = /^\[([\w-]+)(?:="([^"]*)")?\]$/u.exec(token);
    if (!attribute) throw new Error(`unsupported test selector: ${token}`);
    if (!(attribute[1] in element.attributes)) return false;
    return attribute[2] === undefined || String(element.attributes[attribute[1]]) === attribute[2];
  });
}

function textNode(parent, value) {
  const node = { nodeType: 3, parentElement: parent, value };
  return node;
}

function answerNode(root, { turn = '1', text = '回答' } = {}) {
  const node = domElement({ 'data-chat-flow-kind': 'assistant-step', 'data-chat-turn': turn });
  const source = node.append(domElement({ 'data-text-interaction-source': '' }));
  const selected = textNode(source, text);
  root.append(node);
  return { node, source, selected };
}

function actionFor(root, turn = '1') {
  const tail = root.append(domElement({ 'data-turn-tail': turn }));
  const button = tail.append(domElement({}));
  return { tail, button };
}

const selectionOf = (anchor, focus, text = '选中的回答') => ({
  rangeCount: 1, isCollapsed: false, anchorNode: anchor, focusNode: focus, toString: () => text,
})

test('selection reading accepts only the clicked answer and rejects another answer, sidebar, private Session, and composer', async () => {
  const models = await clientModels()
  const root = domElement({ 'data-conversation-region': 'chat' });
  const earlier = answerNode(root, { turn: '1', text: '同一轮里较早的回答' });
  const current = answerNode(root, { turn: '1', text: '这一轮的最后回答' });
  const otherTurn = answerNode(root, { turn: '2', text: '另一轮回答' });
  const currentAction = actionFor(root, '1');
  const otherAction = actionFor(root, '2');

  assert.equal(
    models.conversationMaterialSelectionText(selectionOf(current.selected, current.selected, '  回答片段  '), currentAction.button),
    '回答片段',
  )
  assert.equal(
    models.conversationMaterialSelectionText(selectionOf(earlier.selected, earlier.selected), currentAction.button),
    '',
    'an earlier answer in the same Turn cannot be stamped onto the closing action',
  )
  assert.equal(
    models.conversationMaterialSelectionText(selectionOf(current.selected, current.selected), otherAction.button),
    '',
    'selecting A then clicking B is refused even though both are DSH answers',
  )
  assert.equal(
    models.conversationMaterialSelectionText(selectionOf(otherTurn.selected, otherTurn.selected), currentAction.button),
    '',
    'another Turn is another answer',
  )

  const user = domElement({ 'data-text-interaction-source': '', 'data-message-bubble': '' });
  const userText = textNode(user, '用户消息');
  assert.equal(models.conversationMaterialSelectionText(selectionOf(userText, userText), currentAction.button), '')

  const reasoning = domElement({ 'data-variant': 'think' });
  const reasoningSource = reasoning.append(domElement({ 'data-text-interaction-source': '' }));
  const reasoningText = textNode(reasoningSource, '思考过程');
  const reasoningNode = current.node; // the reasoning body sits inside the answer node
  reasoningNode.append(reasoning);
  assert.equal(models.conversationMaterialSelectionText(selectionOf(reasoningText, reasoningText), currentAction.button), '')

  const composer = current.node.append(domElement({ 'data-composer-seat': '' }));
  const composerSource = composer.append(domElement({ 'data-text-interaction-source': '' }));
  const composerText = textNode(composerSource, '输入区文字');
  assert.equal(models.conversationMaterialSelectionText(selectionOf(composerText, composerText), currentAction.button), '')

  // A private/embedded conversation can render the same slots; it must not own material.
  const privateRoot = domElement({ 'data-conversation-region': 'chat' });
  const privatePanel = domElement({}, ['lwb-sidechat-panel']);
  privatePanel.append(privateRoot);
  const privateAnswer = answerNode(privateRoot, { turn: '1', text: '独立会话回答' });
  const privateAction = actionFor(privateRoot, '1');
  assert.equal(models.conversationMaterialSelectionText(selectionOf(privateAnswer.selected, privateAnswer.selected), privateAction.button), '')

  const sidebarRoot = domElement({ 'data-conversation-region': 'chat' });
  const sidebar = domElement({ 'data-sidebar-scrollport': '' });
  sidebar.append(sidebarRoot);
  const sidebarAnswer = answerNode(sidebarRoot, { turn: '1', text: '侧栏回答' });
  const sidebarAction = actionFor(sidebarRoot, '1');
  assert.equal(models.conversationMaterialSelectionText(selectionOf(sidebarAnswer.selected, sidebarAnswer.selected), sidebarAction.button), '')

  const paneRoot = domElement({ 'data-conversation-region': 'chat' });
  const pane = domElement({}, ['lwb-conversation-pane']);
  pane.append(paneRoot);
  const paneAnswer = answerNode(paneRoot, { turn: '1', text: '左栏回答' });
  const paneAction = actionFor(paneRoot, '1');
  assert.equal(models.conversationMaterialSelectionText(selectionOf(paneAnswer.selected, paneAnswer.selected), paneAction.button), '')

  const outside = { nodeType: 3, parentElement: null }
  assert.equal(models.conversationMaterialSelectionText(selectionOf(current.selected, outside), currentAction.button), '', 'both ends must stay in one source')
  assert.equal(models.conversationMaterialSelectionText({ rangeCount: 1, isCollapsed: true, anchorNode: current.selected, focusNode: current.selected, toString: () => 'x' }, currentAction.button), '')
  assert.equal(models.conversationMaterialSelectionText(null, currentAction.button), '')
  assert.equal(models.conversationMaterialSelectionText(selectionOf(current.selected, current.selected), null), '', 'an unattributed selection is refused')

  const staleRoot = domElement({ 'data-conversation-region': 'chat' });
  const stale = answerNode(staleRoot, { turn: '1', text: '刷新前的回答' });
  const staleAction = actionFor(staleRoot, '1');
  stale.source.isConnected = false;
  assert.equal(models.conversationMaterialSelectionText(selectionOf(stale.selected, stale.selected), staleAction.button), '', 'a detached old transcript cannot feed the current action')
})

test('the client draft refuses a second Session, deduplicates, keeps order, and survives closing', async () => {
  const store = await clientStore()
  assert.equal(store.addAnswer({ sessionId: 's1', sessionTitle: '第一场', messageId: 'm1', text: '第一段' }), true)
  assert.equal(store.state().open, true)
  assert.equal(store.state().draft.sessionId, 's1')
  assert.equal(store.state().draft.title, '第一场 · 对话摘录')
  assert.equal(store.addAnswer({ sessionId: 's1', sessionTitle: '第一场', messageId: 'm2', text: '第二段' }), true)
  assert.equal(store.state().draft.items.length, 2)

  assert.equal(store.addAnswer({ sessionId: 's1', sessionTitle: '第一场', messageId: 'm2', text: '第一段' }), false)
  assert.equal(store.state().draft.items.length, 2, 'an identical excerpt is not added twice')
  assert.match(store.state().notice.text, /已经.*不会重复/u)

  assert.equal(store.addAnswer({ sessionId: 's2', sessionTitle: '第二场', messageId: 'm3', text: '另一场' }), false)
  assert.equal(store.state().draft.items.length, 2, 'another Session cannot append silently')
  assert.match(store.state().notice.text, /另一个对话/u)

  assert.equal(store.addFile('参考.txt', '附件原文', 's1', '第一场'), true)
  assert.equal(store.addFile('参考.txt', '附件原文', 's1', '第一场'), false)
  assert.deepEqual([...store.state().draft.items.map(item => item.kind)], ['answer', 'answer', 'file'])

  const second = store.state().draft.items[1]
  store.move(second.id, -1)
  assert.deepEqual([...store.state().draft.items.map(item => item.text)], ['第二段', '第一段', '附件原文'])
  store.remove(second.id)
  assert.deepEqual([...store.state().draft.items.map(item => item.text)], ['第一段', '附件原文'])

  store.set({ open: false })
  assert.equal(store.state().open, false)
  assert.equal(store.state().draft.items.length, 2, 'closing the preview protects the unsaved draft')
})

test('an unsaved draft stays pinned across Session and account switches and reopens only in its Session', async () => {
  const studio = {
    revision: 9,
    activeCreatorId: 'creator-a',
    creators: [{ id: 'creator-a', name: '账号甲' }, { id: 'creator-b', name: '账号乙' }],
  }
  const store = await clientStore(async () => ({ ...studio }))
  assert.equal(store.addAnswer({ sessionId: 's1', sessionTitle: '第一场', messageId: 'm1', text: '未保存材料' }), true)
  const draftId = store.state().draft.id
  await store.loadAccount(draftId)
  assert.equal(store.state().account.creatorId, 'creator-a')

  // The studio account changes after the preview was opened. The draft keeps
  // the account it showed and the next save request still targets that account.
  studio.activeCreatorId = 'creator-b'
  await store.loadAccount(draftId)
  assert.equal(store.state().account.creatorId, 'creator-a', 'a later read does not silently repin the draft')
  const request = store.saveRequest(store.state().draft, store.state().account, 9)
  assert.equal(request.creatorId, 'creator-a')
  assert.equal(request.assignCreator, true)
  assert.equal(request.items[0].source.sessionId, 's1')
  assert.equal(request.items[0].source.sessionTitle, '第一场')
  assert.equal(request.items[0].source.messageId, 'm1')

  store.set({ open: false })
  assert.equal(store.resumeLabel(store.state().draft, 's1'), '继续编辑选入作品 · 1 项')
  assert.equal(store.resumeLabel(store.state().draft, 's1', '账号甲'), '继续编辑选入作品 · 1 项 · 账号：账号甲')
  assert.equal(store.resumeLabel(store.state().draft, 's2'), '', 'another Session never shows the draft')

  // Adding from the new Session is refused, leaving the pinned draft intact
  // instead of silently merging or discarding it.
  assert.equal(store.addAnswer({ sessionId: 's2', sessionTitle: '第二场', messageId: 'm2', text: '另一场材料' }), false)
  assert.equal(store.state().draft.sessionId, 's1')
  assert.deepEqual([...store.state().draft.items.map(item => item.text)], ['未保存材料'])
})

test('the client draft refuses an oversized item or total and leaves the draft untouched', async () => {
  const store = await clientStore()
  store.addAnswer({ sessionId: 's1', sessionTitle: '第一场', text: '正常内容' })
  const before = store.state().draft.items.length
  assert.equal(store.addAnswer({ sessionId: 's1', sessionTitle: '第一场', text: 'x'.repeat(12001) }), false)
  assert.equal(store.state().draft.items.length, before)
  assert.match(store.state().notice.text, /12001 字.*12000.*不会截断/u)

  store.addAnswer({ sessionId: 's1', sessionTitle: '第一场', text: 'y'.repeat(12000) })
  assert.equal(store.state().draft.items.length, 2)
  assert.equal(store.addAnswer({ sessionId: 's1', sessionTitle: '第一场', text: 'z'.repeat(12000) }), false)
  assert.equal(store.state().draft.items.length, 2)
  assert.match(store.state().notice.text, /24000.*不会截断/u)
})

test('the conversation page mounts one preview and registers one answer action', async () => {
  const source = await readFile(clientPath, 'utf8')
  assert.match(
    source,
    /ctx\.slots\.inject\('conversation\.chat\.assistant-actions', \(\) => ctx\.slots\.register\(\{\s*name: 'conversation\.chat\.assistant-actions', id: 'lwb-conversation-material',[\s\S]*?\}, ConversationMaterialAction\)\)/u,
  )
  assert.match(source, /h\(ConversationOverlay, \{ renderSlot, useSessions, useWorkspaces \}\), h\(ConversationMaterialEditor\)/u)
  assert.match(source, /conversationMaterialSelectionText\(selection, event\?\.currentTarget\)/u)
  assert.match(source, /conversationMaterialResumeLabel\(draft, conversationSessionId, material\.account\?\.creatorName\)/u)
  assert.match(source, /className: 'lwb-material-resume'/u)
  assert.match(source, /accept: '\.txt,\.md,text\/plain,text\/markdown'/u)
  const picker = source.slice(
    source.indexOf('const addFile = async (event) =>'),
    source.indexOf('const save = async () =>', source.indexOf('const addFile = async (event) =>')),
  )
  assert.ok(picker.length > 0)
  assert.doesNotMatch(picker, /webkitdirectory/u, 'the excerpt picker does not walk a directory')

  // The studio shows the saved material in full and offers one explicit seed
  // into the same local work. Seeding is local-only: no save, handoff, or AI call.
  assert.match(source, /row\.material\?\.items/u)
  assert.match(source, /conversationMaterialSourceLabel\(item\)/u)
  assert.match(source, /className: 'studio-material-text'/u)
  assert.match(source, /按顺序放入作品稿/u)
  assert.match(source, /const seed = material\.studioSeed/u)
  assert.match(source, /studioSeed: \{ id: row\.id, text, seq: conversationMaterialId\('seed'\) \}/u)
  const seed = source.slice(
    source.indexOf('const seedMaterialDraft = (row) =>'),
    source.indexOf('const openScriptRow', source.indexOf('const seedMaterialDraft = (row) =>')),
  )
  assert.ok(seed.length > 0)
  assert.match(seed, /conversationMaterialSeedText\(row\)/u)
  assert.doesNotMatch(seed, /mutate\(|packOperation\(|studioSuggest/u, 'the one-click seed never saves, hands off, or calls a model')
  // A work whose manuscript is already stored is never replaced by a seed.
  assert.match(source, /if \(!seedForRow \|\| rowText\.trim\(\)\) return;/u)

  // The studio material list is an ordered list; it does not repeat a manual
  // "第 N 项" number, and its readable source never renders machine ids.
  const studioMaterial = source.slice(
    source.indexOf("className: 'studio-row-material'"),
    source.indexOf('blockers && h(', source.indexOf("className: 'studio-row-material'")),
  )
  assert.ok(studioMaterial.length > 0)
  assert.doesNotMatch(studioMaterial, /第 \$\{index \+ 1\} 项/u, 'the ordered list is the only numbering')
  assert.doesNotMatch(studioMaterial, /sessionId|messageId|会话 |消息 /u, 'readable sources only')

  // AI planning receives the typed instruction and its cost scope only; an
  // unsaved or saved material draft is never attached to the suggestion call.
  const suggestCall = source.slice(
    source.indexOf("packOperation('studioSuggest'"),
    source.indexOf('setCost(null)', source.indexOf("packOperation('studioSuggest'")),
  )
  assert.ok(suggestCall.length > 0)
  assert.doesNotMatch(suggestCall, /material|conversationMaterialState|draft\.items/u)
})
