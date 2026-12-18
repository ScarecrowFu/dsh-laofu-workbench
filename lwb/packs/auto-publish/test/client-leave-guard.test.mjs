// Publish draft edits live in React state until 保存. Without a guard, a
// host route change or 返回列表 silently drops typed copy, platform switches,
// schedules and visibility choices. These tests cover the question the page
// gives the host, registration/latest-state behaviour and the in-page
// confirmation wiring. Nothing is rendered here.
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'

const source = await readFile(new URL('../client.js', import.meta.url), 'utf8')

function braceEnd(start) {
  let depth = 0
  let quote = ''
  for (let i = source.indexOf('{', start); i < source.length; i += 1) {
    const char = source[i]
    if (quote) {
      if (char === '\\') { i += 1; continue }
      if (char === quote) quote = ''
      continue
    }
    if (char === "'" || char === '"' || char === '`') { quote = char; continue }
    if (char === '{') depth += 1
    else if (char === '}') {
      depth -= 1
      if (depth === 0) return i
    }
  }
  assert.fail(`unclosed block at ${start}`)
}

function extractFunction(name) {
  const start = source.indexOf(`function ${name}(`)
  assert.notEqual(start, -1, `client should define ${name}`)
  // Skip the parameter list: a destructured default parameter contains a
  // brace that is not the function body.
  let i = source.indexOf('(', start)
  let depth = 0
  for (; i < source.length; i += 1) {
    if (source[i] === '(') depth += 1
    else if (source[i] === ')') {
      depth -= 1
      if (depth === 0) break
    }
  }
  return source.slice(start, braceEnd(source.indexOf('{', i)) + 1)
}

const { draftLeaveGuardNotice, attachDraftLeaveGuard } = new Function([
  extractFunction('draftLeaveGuardNotice'),
  extractFunction('attachDraftLeaveGuard'),
  'return { draftLeaveGuardNotice, attachDraftLeaveGuard };',
].join('\n'))()

test('a clean draft or an unopened task says nothing', () => {
  assert.equal(draftLeaveGuardNotice(), null)
  assert.equal(draftLeaveGuardNotice({ dirty: false, title: '标题' }), null)
})

test('unsaved edits produce one explicit question that names what is kept', () => {
  const notice = draftLeaveGuardNotice({ dirty: true, title: '【合成】发布草稿' })
  assert.ok(notice)
  assert.match(notice.title, /没保存/u)
  assert.match(notice.detail, /平台文字、开关、时间、可见性或封面设置/u)
  assert.match(notice.detail, /已经保存的草稿、锁定专稿、回执和发布记录会保留/u,
    'a saved draft and receipts are not described as lost')
  assert.match(notice.hint, /保存/u, 'the creator is told how to keep the input')
  assert.equal(notice.keepLabel, '继续编辑')
  assert.equal(notice.leaveLabel, '放弃未保存的修改并离开')
  assert.match(notice.detail, /【合成】发布草稿/u, 'the question names the work being left')
  assert.doesNotMatch(`${notice.title}${notice.detail}${notice.hint}`, /自动保存|浏览器存储|后台保存/u,
    'the guard never promises a silent save')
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
  const state = { current: { dirty: true, title: '草稿甲' } }
  const release = attachDraftLeaveGuard(leaveGuard, state)
  assert.equal(handlers.length, 1)
  assert.match(handlers[0]().title, /没保存/u)

  state.current = { dirty: false, title: '草稿甲' }
  assert.equal(handlers[0](), null, 'the live handler follows the page, not the render that registered it')

  state.current = { dirty: true, title: '草稿乙' }
  assert.match(handlers[0]().detail, /草稿乙/u)

  release()
  assert.equal(handlers.length, 0)
  assert.doesNotThrow(() => release(), 'a second release is harmless')
  assert.equal(attachDraftLeaveGuard(undefined, state)(), undefined,
    'a page rendered without the host interface must still work')
})

test('the page wires the host guard, browser close warning and in-page back confirmation', () => {
  assert.match(source, /function PublishPage\(\{ openPackMenu, studioItem, onWorkItemChange, leaveGuard \}\)/u)
  assert.match(source, /function TaskView\(\{ taskId, data, onBack, onChanged, leaveGuard \}\)/u)
  assert.match(source, /leaveGuard,\s*\n\s*\}\);/u, 'PublishPage passes leaveGuard into TaskView')
  assert.match(source, /attachDraftLeaveGuard\(leaveGuard, leaveStateRef\), \[leaveGuard\]/u)
  assert.match(source, /leaveStateRef\.current = \{ dirty: formDirty, title: draft\.copy\?\.title \|\| '' \}/u,
    'the guard reads the same formDirty baseline as the save button')
  assert.match(source, /if \(formDirty\) \{ setLeaveConfirm\(true\); return; \}/u,
    '返回列表 asks first instead of silently dropping edits')
  assert.match(source, /'data-test': 'publish-leave-confirm'/u)
  assert.match(source, /setLeaveConfirm\(false\); onBack\(\);/u, 'the confirmed path is the normal back')
  assert.match(source, /window\.addEventListener\('beforeunload', warn\)/u,
    'reload/close remains a separate browser warning')
  assert.match(source, /leaveConfirm \? h\(Panel/u, 'the in-page confirmation renders a real dialog')
  assert.equal((source.match(/indexedDB/gu) || []).length, 0, 'the guard adds no silent browser storage')
})
