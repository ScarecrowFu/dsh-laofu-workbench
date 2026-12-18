import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'

const source = await readFile(new URL('../client.js', import.meta.url), 'utf8')
const start = source.indexOf('    function PublishPage(')
const end = source.indexOf('\n    /* -------------------------------------------------------------- Task view */', start)
assert.ok(start >= 0 && end > start)
const page = source.slice(start, end)

test('the publish page reports the task it has open, not just the pack', () => {
  assert.match(page, /function PublishPage\(\{ openPackMenu, studioItem, onWorkItemChange, leaveGuard \}\)/u)
  assert.match(page, /const openTask = openId \? tasks\.find\(task => task\.id === openId\) \|\| null : null/u)
  assert.match(page, /const openTaskTitle = openTask \? \(openTask\.copy\?\.title \|\| openTask\.video\?\.name \|\| ''\) : ''/u)
  assert.match(page, /onWorkItemChange\(openId \? \{ id: openId, title: openTaskTitle, status: openTaskStatus \} : null\)/u)
  assert.match(page, /\[onWorkItemChange, openId, openTaskTitle, openTaskStatus\]/u, 'changing the open task re-reports it')
  assert.doesNotMatch(page, /title: openId\b/u, 'the task id is a key, never a title')
  assert.match(page, /openTaskStatus/u)
})
