// The side assistant hands a professional page two explicit things: the
// current sentence context to render, and one manually selected final answer.
// These tests pin the generic transport, the local DOM proof and the fact that
// neither path can silently read or send another Session.
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import vm from 'node:vm'
import test from 'node:test'

const source = await readFile(new URL('../client.js', import.meta.url), 'utf8')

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
      SIDE_CHAT_SELECTION_FIELD_LIMIT, SIDE_CHAT_ANSWER_TEXT_LIMIT,
      sideChatBindingValue, sideChatSequenceValue,
      sideChatSelectionValue, sideChatSameSelection, sideChatResolvedSelection,
      sideChatSelectionPrompt, sideChatFingerprint, sideChatAnswerKey,
      sideChatAnswerValue, sideChatResolvedAnswer, sideChatCurrentAnswer,
      sideChatSettledAnswers, sideChatSettledAnswerTurns, sideChatAnswerWatermark,
      sideChatMarkerValue, sideChatRequestValue, sideChatAnswerRequestValue,
      sideChatAnswerAfterRequest, sideChatAnswerTokenLive, sideChatAnswerSelection,
    }
  })()`)
}

function selectionValue(overrides = {}) {
  return {
    key: 'ep-1:7:l-b1:2',
    workId: 'ep-1',
    title: '当前改稿选区',
    fields: [
      { label: '位置', value: '第 02 章「实测」 · 第 1 句' },
      { label: '原句', value: '速度是 12 次的 42%。' },
    ],
    request: {
      label: '请助理改这句',
      inputLabel: '一行改写要求',
      placeholder: '例如：更口语一点',
      requirementLabel: '改写要求',
      promptPrefix: '【请助理改这句】\n第 02 章 · 第 1 句\n原句：速度是 12 次的 42%。',
      promptSuffix: '只改这一句，保持一句。',
    },
    answerAction: { label: '用选中回答改稿', hint: '只读取最后一条完成回答。' },
    ...overrides,
  }
}

function fakeAnswer({ turn = '3', nodeKey = 'node-9', text = '速度是每秒十二次的百分之四十三。', processHidden = false, streaming = false } = {}) {
  const source = {
    nodeType: 1,
    isConnected: true,
    hidden: false,
    inert: false,
    parentElement: null,
    contains: () => true,
    closest: () => null,
  }
  const node = {
    nodeType: 1,
    isConnected: true,
    hidden: false,
    inert: false,
    parentElement: null,
    textContent: text,
    getAttribute(name) {
      if (name === 'data-chat-turn') return turn
      if (name === 'data-chat-node-key') return nodeKey
      return null
    },
    querySelector(selector) {
      if (selector === '[data-text-interaction-source]') return source
      if (selector === '[data-streaming]') return streaming ? source : null
      return null
    },
    closest(selector) {
      if (selector.includes('data-turn-process-hidden')) return processHidden ? source : null
      return null
    },
  }
  return { node, source }
}

function rootFor(answers, sessionId = 'side-1', turns = []) {
  const chat = {
    querySelectorAll(selector) {
      if (selector === '[data-chat-flow-kind="assistant-step"]') return answers.map((answer) => answer.node)
      if (selector === '[data-chat-turn]') return turns.map((turn) => ({ getAttribute: () => String(turn) }))
      return []
    },
  }
  return {
    isConnected: true,
    getAttribute(name) {
      return name === 'data-sidechat-session' ? sessionId : null
    },
    querySelector(selector) {
      return selector === '[data-conversation-region="chat"]' ? chat : null
    },
    querySelectorAll() { return [] },
    contains() { return true },
  }
}

function selectionFor(answer, text = '速度是每秒十二次的百分之四十三。') {
  const anchor = {
    nodeType: 1,
    isConnected: true,
    parentElement: null,
    closest(selector) {
      return selector === '[data-text-interaction-source]' ? answer.source : null
    },
  }
  const focus = { nodeType: 1, parentElement: null }
  answer.source.contains = (node) => node === anchor || node === focus
  answer.source.isConnected = true
  answer.source.closest = (selector) => {
    if (selector.includes('assistant-step')) return answer.node
    return null
  }
  return {
    rangeCount: 1,
    isCollapsed: false,
    toString: () => `  ${text}  `,
    anchorNode: anchor,
    focusNode: focus,
  }
}

test('the page-supplied selection is bounded, route-scoped and work-scoped', () => {
  const h = loadHelpers()
  const value = h.sideChatSelectionValue(selectionValue())
  assert.equal(value.key, 'ep-1:7:l-b1:2')
  assert.equal(value.workId, 'ep-1')
  assert.equal(value.title, '当前改稿选区')
  assert.equal(value.fields.length, 2)
  assert.equal(value.request.label, '请助理改这句')
  assert.equal(value.answerAction.label, '用选中回答改稿')
  assert.equal(value.sequence, 0)

  const sequenced = h.sideChatSelectionValue(selectionValue({
    sequence: 4,
    binding: { episodeId: 'ep-1', revision: 7, lineId: 'l-b1', shotIndex: 2, localSeq: 4, ignored: true },
  }))
  assert.equal(sequenced.sequence, 4)
  assert.equal(JSON.stringify(sequenced.binding),
    JSON.stringify({ episodeId: 'ep-1', revision: 7, lineId: 'l-b1', shotIndex: 2, localSeq: 4 }))
  assert.equal(h.sideChatSameSelection(
    { route: 'r', selection: sequenced }, { route: 'r', selection: { ...sequenced, sequence: 5 } }), false,
  'a local draft change must reach the panel as a new selection')
  assert.equal(h.sideChatSameSelection(
    { route: 'r', selection: sequenced }, { route: 'r', selection: { ...sequenced } }), true)

  assert.equal(h.sideChatSelectionValue(null), null)
  assert.equal(h.sideChatSelectionValue({ ...selectionValue(), key: '' }), null)
  assert.equal(h.sideChatSelectionValue({ ...selectionValue(), request: { label: 'x' } }).request, null,
    'a request without a prompt prefix is not renderable')
  assert.equal(h.sideChatSelectionValue({ ...selectionValue(), answerAction: {} }).answerAction, null)

  const many = selectionValue({
    fields: Array.from({ length: 20 }, (_, index) => ({ label: `f${index}`, value: `v${index}` })),
  })
  assert.equal(h.sideChatSelectionValue(many).fields.length, h.SIDE_CHAT_SELECTION_FIELD_LIMIT)
  assert.equal(h.sideChatSelectionValue(selectionValue({ fields: [{ label: '空', value: '   ' }] })).fields.length, 0)

  const reported = { route: 'review-film/studio', selection: value }
  assert.deepEqual(h.sideChatResolvedSelection(reported, 'review-film/studio', { id: 'ep-1' }), value)
  assert.equal(h.sideChatResolvedSelection(reported, 'review-film/storyboard', { id: 'ep-1' }), null)
  assert.equal(h.sideChatResolvedSelection(reported, 'review-film/studio', { id: 'ep-2' }), null)
  assert.equal(h.sideChatSameSelection(reported, { ...reported }), true)
  assert.equal(h.sideChatSameSelection(reported, { ...reported, route: 'other' }), false)
})

test('the one-line requirement is inserted into the page-owned prompt exactly once', () => {
  const h = loadHelpers()
  const request = selectionValue().request
  assert.equal(h.sideChatSelectionPrompt(request, '  更  口语，保留数字 '),
    '【请助理改这句】\n第 02 章 · 第 1 句\n原句：速度是 12 次的 42%。\n改写要求：更 口语，保留数字\n只改这一句，保持一句。')
  assert.equal(h.sideChatSelectionPrompt(request, ''), '【请助理改这句】\n第 02 章 · 第 1 句\n原句：速度是 12 次的 42%。\n改写要求：\n只改这一句，保持一句。')
  assert.equal(h.sideChatSelectionPrompt(null, 'x'), '')
  assert.equal(h.sideChatSelectionPrompt({ promptPrefix: '  ' }, 'x'), '')
})

test('the answer token identifies this Session and the exact completed answer', () => {
  const h = loadHelpers()
  assert.equal(h.sideChatFingerprint('abc'), h.sideChatFingerprint('abc'))
  assert.notEqual(h.sideChatFingerprint('abc'), h.sideChatFingerprint('abd'))
  const token = { sessionId: 'side-1', turn: '3', nodeKey: 'node-9', fingerprint: h.sideChatFingerprint('答案') }
  const key = h.sideChatAnswerKey(token)
  assert.match(key, /^side-1\n3\nnode-9\n/u)
  assert.equal(h.sideChatAnswerKey({ ...token, sessionId: '' }), '')
  assert.equal(h.sideChatAnswerKey({ ...token, fingerprint: '' }), '')

  const value = h.sideChatAnswerValue({ text: '  建议一句。  ', token, at: 12 })
  assert.equal(value.text, '建议一句。')
  assert.equal(value.key, key)
  assert.equal(value.at, 12)
  assert.equal(h.sideChatAnswerValue({ text: '', token }), null)
  assert.equal(h.sideChatAnswerValue({ text: 'x', token: { sessionId: 'side-1' } }), null)

  const reported = { route: 'review-film/studio', workId: 'ep-1', value }
  assert.deepEqual(h.sideChatResolvedAnswer(reported, 'review-film/studio', { id: 'ep-1' }), value)
  assert.equal(h.sideChatResolvedAnswer(reported, 'review-film/studio', { id: 'ep-2' }), null)
  assert.equal(h.sideChatResolvedAnswer(reported, 'review-film/storyboard', { id: 'ep-1' }), null)
  assert.equal(h.sideChatResolvedAnswer(reported, 'review-film/studio', { id: 'ep-1' }, { workId: 'ep-2' }), null,
    'an answer selected beside another work item never reaches this one')
})

test('the current answer is the last completed answer inside this panel only', () => {
  const h = loadHelpers()
  const first = fakeAnswer({ turn: '3', nodeKey: 'node-9', text: '第一轮。' })
  const hidden = fakeAnswer({ turn: '3', nodeKey: 'node-8', text: '过程。', processHidden: true })
  const latest = fakeAnswer({ turn: '4', nodeKey: 'node-10', text: '第二轮。' })
  const current = h.sideChatCurrentAnswer(rootFor([hidden, first, latest]))
  assert.equal(current.node, latest.node)
  assert.equal(current.turn, '4')
  assert.equal(current.nodeKey, 'node-10')
  assert.equal(current.fingerprint, h.sideChatFingerprint('第二轮。'))
  assert.equal(h.sideChatCurrentAnswer({}), null)
  assert.equal(h.sideChatCurrentAnswer(rootFor([])), null)
})

test('a streaming reply is not a completed answer', () => {
  const h = loadHelpers()
  const settled = fakeAnswer({ turn: '3', nodeKey: 'node-3', text: '完成。' })
  const streaming = fakeAnswer({ turn: '4', nodeKey: 'node-4', text: '还在写。', streaming: true })
  const root = rootFor([settled, streaming], 'side-1', [3, 4])
  const current = h.sideChatCurrentAnswer(root)
  assert.equal(current.node, settled.node)
  assert.equal(current.superseded, true)
  assert.equal(h.sideChatSettledAnswers(root).map(entry => entry.turn).join(','), '3')
  assert.equal(h.sideChatAnswerSelection(selectionFor(streaming, '还在写。'), root, 'side-1').ok, false)
})

test('a captured final answer stays valid only until a newer answer replaces it', () => {
  const h = loadHelpers()
  const answer = fakeAnswer()
  const root = rootFor([answer])
  const captured = h.sideChatAnswerSelection(selectionFor(answer), root, 'side-1')
  assert.equal(captured.ok, true)
  assert.equal(captured.text, '速度是每秒十二次的百分之四十三。')
  assert.equal(captured.token.sessionId, 'side-1')
  assert.equal(captured.token.turn, '3')
  assert.equal(captured.token.nodeKey, 'node-9')
  assert.equal(h.sideChatAnswerTokenLive(root, captured.token), true)

  const newer = fakeAnswer({ turn: '4', nodeKey: 'node-10', text: '更新的回答。' })
  const newerRoot = rootFor([answer, newer])
  assert.equal(h.sideChatAnswerTokenLive(newerRoot, captured.token), false)
  const staleSelection = h.sideChatAnswerSelection(selectionFor(answer), newerRoot, 'side-1')
  assert.equal(staleSelection.ok, false)
  assert.match(staleSelection.reason, /当前最后一条完成回答/u)

  assert.equal(h.sideChatAnswerTokenLive(rootFor([answer], 'side-2'), captured.token), false)
  assert.equal(h.sideChatAnswerTokenLive({ ...root, isConnected: false }, captured.token), false)
})

test('a later user message makes the old completed answer stale before its reply arrives', () => {
  const h = loadHelpers()
  const answer = fakeAnswer({ turn: '3', nodeKey: 'node-9', text: '旧回答。' })
  const root = rootFor([answer], 'side-1', [3, 4])
  const current = h.sideChatCurrentAnswer(root)
  assert.equal(current.superseded, true)
  const captured = h.sideChatAnswerSelection(selectionFor(answer, '旧回答。'), root, 'side-1')
  assert.equal(captured.ok, false)
  assert.match(captured.reason, /又有了新消息/u)

  const live = h.sideChatAnswerSelection(selectionFor(answer, '旧回答。'), rootFor([answer], 'side-1', [3]), 'side-1')
  assert.equal(live.ok, true)
  assert.equal(h.sideChatAnswerTokenLive(rootFor([answer], 'side-1', [3]), live.token), true)
  assert.equal(h.sideChatAnswerTokenLive(root, live.token), false)
})

test('only a real selection in the final answer is accepted', () => {
  const h = loadHelpers()
  const answer = fakeAnswer()
  const root = rootFor([answer])
  assert.equal(h.sideChatAnswerSelection(selectionFor(answer), root, '').ok, false)
  assert.equal(h.sideChatAnswerSelection(selectionFor(answer), root, 'side-1', 3).ok, false)
  assert.match(h.sideChatAnswerSelection(selectionFor(answer), root, 'side-1', 3).reason, /超过 3 字/u)
  assert.equal(h.sideChatAnswerSelection(selectionFor(answer, ''), root, 'side-1').ok, false)
  assert.equal(h.sideChatAnswerSelection({ rangeCount: 1, isCollapsed: true, toString: () => 'x' }, root, 'side-1').ok, false)

  const outside = selectionFor(answer)
  outside.anchorNode = { nodeType: 1, parentElement: null }
  assert.equal(h.sideChatAnswerSelection(outside, root, 'side-1').ok, false)

  const thinking = selectionFor(answer)
  thinking.anchorNode.closest = (selector) => {
    if (selector === '[data-text-interaction-source]') return answer.source
    return thinking.anchorNode
  }
  answer.source.closest = (selector) => (selector.includes('assistant-step') ? answer.node : answer.source)
  assert.equal(h.sideChatAnswerSelection(thinking, root, 'side-1').ok, false)
})

test('a request binds the session, selection sequence and answer marker at insertion time', () => {
  const h = loadHelpers()
  const oldAnswer = fakeAnswer({ turn: '2', nodeKey: 'node-2', text: '旧回答。' })
  const root = rootFor([oldAnswer], 'side-1', [2])
  const marker = h.sideChatAnswerWatermark(root, 'side-1')
  assert.equal(JSON.stringify(marker), JSON.stringify({
    available: true,
    sessionId: 'side-1',
    turn: '2',
    nodeKey: 'node-2',
    fingerprint: h.sideChatFingerprint('旧回答。'),
    maxTurn: 2,
  }))

  const selection = {
    key: 'ep-1:7:l-b1:2',
    sequence: 4,
    workId: 'ep-1',
    binding: { episodeId: 'ep-1', revision: 7, lineId: 'l-b1', shotIndex: 2, localSeq: 4 },
  }
  const request = h.sideChatRequestValue({ sessionId: 'side-1', selection, marker, at: 9 })
  assert.equal(request.sessionId, 'side-1')
  assert.equal(request.selectionKey, 'ep-1:7:l-b1:2')
  assert.equal(request.sequence, 4)
  assert.equal(request.workId, 'ep-1')
  assert.equal(JSON.stringify(request.binding), JSON.stringify(selection.binding))
  assert.equal(request.marker.maxTurn, 2)
  assert.equal(request.at, 9)
  assert.equal(h.sideChatRequestValue({ sessionId: '', selection, marker }), null)
  assert.equal(h.sideChatRequestValue({ sessionId: 'side-1', selection: { key: '  ' }, marker }), null)

  const oldResult = { ok: true, token: { sessionId: 'side-1', turn: '2', nodeKey: 'node-2', fingerprint: marker.fingerprint } }
  const current = { key: 'ep-1:7:l-b1:2', sequence: 4, workId: 'ep-1' }
  assert.match(h.sideChatAnswerAfterRequest(request, oldResult, current, root).reason, /早于这次请求/u)

  const fresh = fakeAnswer({ turn: '3', nodeKey: 'node-3', text: '新回答。' })
  const freshRoot = rootFor([oldAnswer, fresh], 'side-1', [2, 3])
  const freshResult = {
    ok: true,
    token: { sessionId: 'side-1', turn: '3', nodeKey: 'node-3', fingerprint: h.sideChatFingerprint('新回答。') },
  }
  assert.equal(h.sideChatAnswerAfterRequest(request, freshResult, current, freshRoot).ok, true)
  const changed = h.sideChatAnswerAfterRequest(request, freshResult, { ...current, sequence: 5 }, freshRoot)
  assert.equal(changed.ok, false)
  assert.equal(changed.reason, '工作页的句子、镜头或草稿已变化，这次请求已作废；请重新点“请助理改这句”。')
  assert.match(h.sideChatAnswerAfterRequest(request, freshResult, { ...current, workId: 'ep-2' }, freshRoot).reason, /作品已切换/u)
  const laterAnswer = fakeAnswer({ turn: '4', nodeKey: 'node-4', text: '后续回答。' })
  const laterRoot = rootFor([oldAnswer, fresh, laterAnswer], 'side-1', [2, 3, 4])
  const laterResult = {
    ok: true,
    token: { sessionId: 'side-1', turn: '4', nodeKey: 'node-4', fingerprint: h.sideChatFingerprint('后续回答。') },
  }
  assert.match(h.sideChatAnswerAfterRequest(request, laterResult, current, laterRoot).reason, /第一轮/u)
  assert.match(h.sideChatAnswerAfterRequest(request, { ...freshResult, token: { ...freshResult.token, sessionId: 'side-2' } }, current, freshRoot).reason, /侧栏会话/u)
  assert.match(h.sideChatAnswerAfterRequest(null, freshResult, current, freshRoot).reason, /请助理改这句/u)

  // The answer handoff carries the request binding the page supplied.
  const value = h.sideChatAnswerValue({ text: '新回答。', token: freshResult.token, request, at: 10 })
  assert.equal(value.request.selectionKey, request.selectionKey)
  assert.equal(value.request.sequence, 4)
  assert.equal(JSON.stringify(value.request.binding), JSON.stringify(selection.binding))
  assert.equal(h.sideChatAnswerValue({ text: 'x', token: freshResult.token, request: { sessionId: '' } }).request, null)
})

test('a request without a readable answer marker still refuses old and cross-session answers', () => {
  const h = loadHelpers()
  const request = h.sideChatRequestValue({
    sessionId: 'side-1',
    selection: { key: 'ep-1:7:l-b1:2', sequence: 0, workId: 'ep-1' },
    marker: { available: false, maxTurn: 0 },
  })
  const selection = { key: 'ep-1:7:l-b1:2', sequence: 0, workId: 'ep-1' }
  const answer = fakeAnswer({ turn: '3', nodeKey: 'node-3', text: '新回答。' })
  const root = rootFor([answer], 'side-1', [3])
  const result = {
    ok: true,
    token: { sessionId: 'side-1', turn: '3', nodeKey: 'node-3', fingerprint: h.sideChatFingerprint('新回答。') },
  }
  assert.equal(h.sideChatAnswerAfterRequest(request, result, selection, root).ok, true)
  assert.match(h.sideChatAnswerAfterRequest(request, { ...result, token: { ...result.token, turn: '0' } }, selection, root).reason, /轮次/u)
})

test('an answer stays usable when the narrow layout hides the assistant after selection', () => {
  const h = loadHelpers()
  const answer = fakeAnswer()
  const root = rootFor([answer])
  const captured = h.sideChatAnswerSelection(selectionFor(answer), root, 'side-1')
  assert.equal(captured.ok, true)
  // The aside is `display:none` on a narrow screen; the settled answer is
  // still connected and still the last completed one, so filling must work.
  answer.node.hidden = true
  answer.source.hidden = true
  assert.equal(h.sideChatAnswerTokenLive(root, captured.token), true)
})