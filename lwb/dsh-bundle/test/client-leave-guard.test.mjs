// An in-app route change replaces a capability page, so anything the page holds
// only in React state disappears with it. The host therefore publishes one
// generic, releasable guard: a page may say "ask first", and the host defers the
// route until the question is answered. These tests exercise the registry
// itself — the no-guard path, the refusal path, the release path and the
// one-question-at-a-time rule — without rendering the shell.
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import vm from 'node:vm'
import test from 'node:test'

const source = await readFile(new URL('../client.js', import.meta.url), 'utf8')

const guardStart = source.indexOf('    function createLeaveGuardRegistry() {')
const guardEnd = source.indexOf('    const leaveGuards = createLeaveGuardRegistry();', guardStart)
assert.ok(guardStart >= 0 && guardEnd > guardStart, 'the host must define the leave-guard registry')

const guardSource = source.slice(guardStart, guardEnd)
assert.doesNotMatch(guardSource, /React\.|document\.|window\./u,
  'the registry must stay pure so it can be tested without a shell')

const { createLeaveGuardRegistry, leaveGuardConfirmText, leaveGuardConfirm } = vm.runInNewContext(
  `(() => { ${guardSource}\n; return { createLeaveGuardRegistry, leaveGuardConfirmText, leaveGuardConfirm } })()`,
)

const notice = {
  title: '改稿面板里还有没暂存的输入',
  detail: '离开会丢掉刚改的字、时间、动画，或只挂上还没暂存的录音；已经暂存的候选和已采纳内容会保留。',
  hint: '想保存这些输入，请先选择「继续编辑」，在改稿面板点「只暂存」后再离开。',
  keepLabel: '继续编辑',
  leaveLabel: '放弃未暂存修改并离开',
}

test('a page without a guard never blocks navigation', () => {
  const registry = createLeaveGuardRegistry()
  assert.equal(registry.request(), true)
  assert.equal(registry.request(() => false), true, 'no handler means no question')
})

test('a registered page is asked and a cancelled question keeps the route', () => {
  const registry = createLeaveGuardRegistry()
  let asked = ''
  const release = registry.register(() => notice)
  assert.equal(registry.request((text) => { asked = text; return false }), false)
  assert.equal(registry.request(() => true), true, 'a confirmed question lets the route through')
  assert.match(asked, /继续编辑/u)
  assert.match(asked, /放弃未暂存修改并离开/u)
  assert.match(asked, /只暂存/u)
  assert.match(asked, /改稿面板里还有没暂存的输入/u)
  assert.equal(typeof release, 'function')
})

test('release is scoped and idempotent, so no stale guard outlives its page', () => {
  const registry = createLeaveGuardRegistry()
  const asked = []
  const release = registry.register(() => { asked.push('old'); return notice })
  assert.equal(registry.request(() => false), false)

  release()
  assert.equal(registry.request(() => false), true, 'a released page no longer answers')
  assert.doesNotThrow(() => release(), 'a second release is harmless')
  assert.deepEqual(asked, ['old'], 'the released handler is not asked again')

  registry.register(() => { asked.push('new'); return null })
  assert.equal(registry.request(() => false), true)
  assert.deepEqual(asked, ['old', 'new'], 'a later page gets its own, live handler')
})

test('a missing or throwing platform confirm is never read as yes', () => {
  const registry = createLeaveGuardRegistry()
  registry.register(() => notice)
  assert.equal(registry.request(undefined), false)
  assert.equal(registry.request(() => { throw new Error('blocked') }), false)
  assert.equal(leaveGuardConfirm(notice, undefined), false)
  assert.equal(leaveGuardConfirm(notice, () => { throw new Error('blocked') }), false)
})

test('a broken handler is treated as "has something to lose"', () => {
  const registry = createLeaveGuardRegistry()
  registry.register(() => { throw new Error('bug') })
  let asked = ''
  assert.equal(registry.request((text) => { asked = text; return false }), false)
  assert.match(asked, /当前页面还有没保存的修改/u)
  assert.equal(registry.request(() => true), true)
})

test('the in-app dialog answers asynchronously and only once at a time', async () => {
  const registry = createLeaveGuardRegistry()
  registry.register(() => notice)
  let settle
  let questions = 0
  const uninstall = registry.install((warning) => {
    questions += 1
    assert.equal(warning.keepLabel, '继续编辑')
    return new Promise((resolve) => { settle = resolve })
  })

  const pending = registry.request(() => true)
  assert.equal(typeof pending?.then, 'function', 'the dialog deliberately defers the route')
  assert.equal(registry.request(() => true), false, 'a second click cannot stack a second dialog')
  settle(false)
  assert.equal(await pending, false)
  assert.equal(questions, 1)

  // The question is reusable after the first answer; a true answer allows
  // the deferred route and a false one leaves the page exactly where it was.
  const second = registry.request()
  settle(true)
  assert.equal(await second, true)
  assert.equal(questions, 2)

  uninstall()
  assert.equal(registry.request(() => true), true, 'the fallback confirm returns after unmount')
})

test('an installing page cannot leave its prompt behind either', () => {
  const registry = createLeaveGuardRegistry()
  registry.register(() => notice)
  const uninstall = registry.install(() => false)
  assert.equal(registry.request(() => true), false)
  uninstall()
  assert.equal(registry.request(() => true), true, 'fallback is used once the dialog is released')
})

test('both host route entries defer the commit until the guard answers', () => {
  const navTo = source.slice(source.indexOf('function navTo('), source.indexOf('function showConversation('))
  const showConversation = source.slice(source.indexOf('function showConversation('), source.indexOf('const css ='))
  assert.match(navTo, /return afterLeave\(\(\) => \{/u)
  assert.match(showConversation, /return afterLeave\(\(\) => \{/u)
  assert.match(source, /leaveGuards\.install\(\(warning\) => leaveDialog\.confirm\(warning\)\)/u)
  assert.match(source, /h\(LeaveGuardDialog, \{ dialog: leaveDialog \}\)/u)
  assert.match(source, /leaveGuard: pageLeaveGuard/u)
  assert.match(source, /leaveGuard,\n        StudioNext,/u, 'the pack page receives the narrow registry face')
  assert.match(source, /data-leave-keep/u)
  assert.match(source, /data-leave-confirm/u)
  assert.doesNotMatch(source, /localStorage[^\n]*(leaveGuard|notice|draft|voice)/u,
    'the guard must not persist page text or voice data')
})

test('the platform prompt text names both answers explicitly', () => {
  const text = leaveGuardConfirmText()
  assert.match(text, /「确定」：放弃修改并离开/u)
  assert.match(text, /「取消」：继续编辑/u)
})

function sliceBetween(start, end) {
  const from = source.indexOf(start)
  const to = source.indexOf(end, from + start.length)
  assert.ok(from >= 0 && to > from, `the host must still define ${start}`)
  return source.slice(from, to)
}

const escapeHelpers = vm.runInNewContext(`(() => {
  ${sliceBetween('function sameRouteTarget(', 'function navTo(')}
  ${sliceBetween('function consumeDialogEscape(', '/**\n     * Modal behaviour for a pack')}
  ${sliceBetween('function sideChatEscape(', 'function SideChatPanel(')}
  return { sameRouteTarget, consumeDialogEscape, sideChatEscape }
})()`)

test('a click that names the route already on screen does not ask the leave guard', () => {
  const { sameRouteTarget } = escapeHelpers
  assert.equal(sameRouteTarget({ page: 'capability', capabilityPage: 'p:one' }, 'capability', 'p:one'), true)
  assert.equal(sameRouteTarget({ page: 'studio' }, 'studio', null), true)
  assert.equal(sameRouteTarget({ page: 'capability', capabilityPage: 'p:one' }, 'capability', 'p:two'), false)
  assert.equal(sameRouteTarget({ page: 'studio' }, 'capability', 'p:one'), false)

  const navTo = sliceBetween('function navTo(', 'function showConversation(')
  assert.ok(navTo.indexOf('sameRouteTarget(productState') >= 0, 'navTo must compare the live route')
  assert.ok(navTo.indexOf('sameRouteTarget(productState') < navTo.indexOf('return afterLeave('),
    'the same-route answer must come before the guard')
})

test('the dialog consumes Escape once, so page listeners never see it', () => {
  const { consumeDialogEscape } = escapeHelpers
  let prevented = 0
  let stopped = 0
  const answers = []
  const event = {
    key: 'Escape',
    preventDefault() { prevented += 1 },
    stopPropagation() { stopped += 1 },
  }
  assert.equal(consumeDialogEscape(event, (answer) => answers.push(answer)), true)
  assert.equal(prevented, 1)
  assert.equal(stopped, 1, 'the hand-off must not reach a document-level listener')
  assert.deepEqual(answers, [false], 'Escape answers "stay"')

  let tabAnswers = 0
  assert.equal(consumeDialogEscape({ key: 'Tab' }, () => { tabAnswers += 1 }), false)
  assert.equal(tabAnswers, 0, 'Tab stays with the dialog focus trap')

  const useDialog = sliceBetween('function useDialog(', 'function useOverlay(')
  assert.match(useDialog, /consumeDialogEscape\(event, resolve\)/u)
})

test('the side assistant ignores an Escape another dialog already consumed', () => {
  const { sideChatEscape } = escapeHelpers
  assert.equal(sideChatEscape({ key: 'Escape' }), true)
  assert.equal(sideChatEscape({ key: 'Esc' }), true)
  assert.equal(sideChatEscape({ key: 'Escape', defaultPrevented: true }), false)
  assert.equal(sideChatEscape({ key: 'Enter' }), false)
  assert.equal(sideChatEscape(null), false)

  const panel = sliceBetween('function SideChatPanel(', 'function SideChatWorkspace(')
  assert.match(panel, /sideChatEscape\(event\)/u)
})