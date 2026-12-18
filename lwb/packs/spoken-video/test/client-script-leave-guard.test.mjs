// The spoken script editor keeps its text in React state until 保存. The page
// already asks before switching drafts or closing the drawer; these tests cover
// the host route guard and browser-close warning added for the rest of the
// navigation paths. Nothing is rendered here.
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

const { scriptLeaveGuardNotice, attachScriptLeaveGuard } = new Function([
  extractFunction('scriptLeaveGuardNotice'),
  extractFunction('attachScriptLeaveGuard'),
  'return { scriptLeaveGuardNotice, attachScriptLeaveGuard };',
].join('\n'))()

test('a clean or unopened script editor says nothing', () => {
  assert.equal(scriptLeaveGuardNotice(), null)
  assert.equal(scriptLeaveGuardNotice({ dirty: false, title: '草稿' }), null)
})

test('unsaved script text produces one question that names what is kept', () => {
  const notice = scriptLeaveGuardNotice({ dirty: true, title: '晨间咖啡脚本' })
  assert.ok(notice)
  assert.match(notice.title, /写稿编辑器里还有没保存的修改/u)
  assert.match(notice.detail, /正文还没有保存/u)
  assert.match(notice.detail, /已经保存的稿件版本和下游产物会保留/u,
    'a saved script revision is not described as lost')
  assert.match(notice.detail, /晨间咖啡脚本/u)
  assert.match(notice.hint, /保存/u)
  assert.equal(notice.keepLabel, '继续编辑')
  assert.equal(notice.leaveLabel, '放弃未保存的修改并离开')
  assert.doesNotMatch(`${notice.title}${notice.detail}${notice.hint}`, /自动保存|浏览器存储|后台保存/u)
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
  const state = { current: { dirty: true, title: '稿甲' } }
  const release = attachScriptLeaveGuard(leaveGuard, state)
  assert.equal(handlers.length, 1)
  assert.match(handlers[0]().title, /写稿编辑器/u)

  state.current = { dirty: false, title: '稿甲' }
  assert.equal(handlers[0](), null, 'the live handler follows the page state')
  state.current = { dirty: true, title: '稿乙' }
  assert.match(handlers[0]().detail, /稿乙/u)

  release()
  assert.equal(handlers.length, 0)
  assert.doesNotThrow(() => release())
  assert.equal(attachScriptLeaveGuard(undefined, state)(), undefined)
})

test('the page wires the host guard and browser-close warning next to the in-page prompts', () => {
  assert.match(source, /function ScriptPage\(\{ packId, openConversation, openPackMenu, studioItem, openStudio, onWorkItemChange, leaveGuard \}\)/u)
  assert.match(source, /attachScriptLeaveGuard\(leaveGuard, scriptLeaveRef\), \[leaveGuard\]/u)
  assert.match(source, /scriptLeaveRef\.current = \{ dirty, title: detail\?\.title \|\| '' \}/u,
    'the guard reads the same dirty value as the editor')
  assert.match(source, /window\.addEventListener\('beforeunload', warn\)/u)
  assert.match(source, /const dirty = Boolean\(detail\) && body !== savedScript/u)
  assert.match(source, /ask\(\{ title: '放弃未保存的修改？', danger: true, confirm: '放弃修改', copy: '切换稿件后会丢失当前未保存的修改。'/u,
    'the existing in-page draft switch guard stays')
  assert.match(source, /copy: '编辑器里有尚未保存的稿件修改，关闭后会丢失。'/u,
    'the existing drawer close guard stays')
  assert.equal((source.match(/indexedDB/gu) || []).length, 0, 'the guard adds no silent browser storage')
})
