// The sentence editor holds unstaged text, timing, animation and a chosen WAV
// in React state only. When the host replaces the page, that input is gone.
// The page therefore registers one generic leave guard with the host; these
// tests cover the question it answers, the release path, and the rule that a
// bare shot selection is not lost input.
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'

const source = await readFile(new URL('../client.js', import.meta.url), 'utf8')

const helperStart = source.indexOf('    /* sentence edit helpers: pure, no React or DOM. */')
const helperEnd = source.indexOf('    function EditStateCard(', helperStart)
assert.ok(helperStart >= 0 && helperEnd > helperStart, 'the pure edit helpers must stay extractable')

const helpers = new Function(`${source.slice(helperStart, helperEnd)}
  return {
    editLeaveGuardNotice, editAttachLeaveGuard,
    editOpenState, editFormForShot, editDraftDirty, editFormChange,
  };`)()

const plan = {
  chapters: [{ index: 0, name: '开场' }],
  rows: [
    { index: 1, stableId: 'l-a1', chapterIndex: 0, chapter: '开场', raw: '第一句。', sub: '第一句。', text: '第一句。', hasNumber: false },
  ],
  shots: [
    { index: 1, line: 'l-a1', layout: '全屏', sources: ['a'], number: null, off: 0.2, numberDelay: null, numberEffect: null },
    { index: 2, line: 'l-a1', layout: '左右', sources: ['b'], number: null, off: 0.4, numberDelay: null, numberEffect: null },
    { index: 3, line: 'l-a1', layout: '全屏', sources: ['c'], number: '12', off: -0.5, numberDelay: 1.2, numberEffect: 'roll' },
  ],
}

test('a page without an open editor, or without unstaged input, says nothing', () => {
  assert.equal(helpers.editLeaveGuardNotice(), null)
  assert.equal(helpers.editLeaveGuardNotice({ editTarget: null, editUnsaved: true }), null)
  assert.equal(helpers.editLeaveGuardNotice({ editTarget: { lineId: 'l-a1' }, editUnsaved: false }), null)
})

test('unstaged text, timing, animation or a chosen WAV produce one explicit question', () => {
  const notice = helpers.editLeaveGuardNotice({ editTarget: { lineId: 'l-a1' }, editUnsaved: true })
  assert.ok(notice)
  assert.match(notice.title, /没暂存/u)
  assert.match(notice.detail, /刚改的字、时间、动画/u)
  assert.match(notice.detail, /只挂上还没暂存的录音/u)
  assert.match(notice.detail, /已经暂存的候选和已采纳内容会保留/u,
    'a staged candidate is not described as lost')
  assert.match(notice.hint, /只暂存/u, 'the creator is told how to keep the input')
  assert.equal(notice.keepLabel, '继续编辑')
  assert.equal(notice.leaveLabel, '放弃未暂存修改并离开')
  assert.doesNotMatch(`${notice.title}${notice.detail}${notice.hint}`, /自动保存|浏览器存储|后台保存/u,
    'the guard never promises a silent save')
})

test('picking another shot is a selection, not unstaged input', () => {
  const opened = helpers.editOpenState({ candidate: null }, plan, { lineId: 'l-a1', shotIndex: 1 })
  const switched = helpers.editFormForShot({ form: opened.form, plan, lineId: 'l-a1', shotIndex: 2 })

  assert.equal(helpers.editDraftDirty(switched, opened.baseline), true,
    'the panel still knows the selection moved')
  assert.equal(helpers.editFormChange(switched, null, plan, 'l-a1'), false,
    'the leave guard must not stop a creator who only picked another shot')

  assert.equal(helpers.editFormChange({ ...switched, text: '改过的。' }, null, plan, 'l-a1'), true)
  assert.equal(helpers.editFormChange({ ...switched, off: 0.9 }, null, plan, 'l-a1'), true)

  const numbered = helpers.editOpenState({ candidate: null }, plan, { lineId: 'l-a1', shotIndex: 3 })
  assert.equal(helpers.editFormChange({ ...numbered.form, numberEffect: 'pop' }, null, plan, 'l-a1'), true,
    'animation is part of the unstaged input')
})

test('registration reads the latest page state and release removes exactly it', () => {
  const handlers = []
  const leaveGuard = {
    register(handler) {
      handlers.push(handler)
      let live = true
      return () => {
        if (!live) return
        live = false
        const at = handlers.indexOf(handler)
        if (at >= 0) handlers.splice(at, 1)
      }
    },
  }
  const state = { current: { editTarget: { lineId: 'l-a1' }, editUnsaved: true } }
  const release = helpers.editAttachLeaveGuard(leaveGuard, state)

  assert.equal(handlers.length, 1)
  assert.match(handlers[0]().title, /没暂存/u)

  state.current = { editTarget: { lineId: 'l-a1' }, editUnsaved: false }
  assert.equal(handlers[0](), null, 'the live handler follows the page, not the render that registered it')

  release()
  assert.equal(handlers.length, 0)
  assert.doesNotThrow(() => release(), 'a second release is harmless')
  assert.equal(helpers.editAttachLeaveGuard(undefined, state)(), undefined,
    'a page rendered without the host interface must still work')
})

test('the page registers with the host and clears its answer before a confirmed switch', () => {
  assert.match(source, /editAttachLeaveGuard\(props\.leaveGuard, editLeaveState\)/u)
  assert.match(source, /editLeaveState\.current = \{ editTarget, editUnsaved \}/u)
  assert.match(source, /onUnsavedChange: markEditUnsaved/u)
  assert.match(source, /const change = Boolean\(editFormChange\(form, candidate, plan, target\.lineId\) \|\| voicePending\)/u)
  assert.match(source, /const unsavedNow = change/u)
  assert.match(source, /setEditPageAfterLeave\(true\)/u)
  assert.match(source, /if \(props\.openPackMenu\) props\.openPackMenu\('episodes'\)/u,
    'the confirmed page switch is still the one host entry used after the render clears dirty state')
  assert.match(source, /window\.addEventListener\('beforeunload', warn\)/u,
    'the browser-close warning remains separate from the host route guard')
  // The guard adds no browser storage: the editor's two scoped id-only stores
  // are still the only ones, and neither holds text or WAV data.
  assert.equal((source.match(/localStorage/gu) || []).length, 1)
  assert.equal((source.match(/sessionStorage/gu) || []).length, 1)
  assert.doesNotMatch(source, /indexedDB/u)
})