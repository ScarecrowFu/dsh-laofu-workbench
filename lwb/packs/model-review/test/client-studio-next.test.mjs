// The history page must be able to open the exact task a studio handoff names,
// and the selected experiment must offer the produce continuation in place.
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'

const source = await readFile(new URL('../client.js', import.meta.url), 'utf8')
const start = source.indexOf('    function History(')
const end = source.indexOf('\n    function ', start + 10)
assert.ok(start >= 0 && end > start)
const history = source.slice(start, end)

test('the history page pins the task named by studioItem', () => {
  assert.match(history, /function History\(\{ renderConversation, focusSession, studioItem, StudioNext, openStudio, openPacks, onWorkItemChange \}\)/)
  assert.match(history, /incomingTask\.current = studioItem/)
  assert.match(history, /tasks\.some\(task => task\.id === id\)/)
  assert.match(history, /setSelectedId\(id\)/)
  assert.match(history, /没有找到这条历史测评/u)
})

test('a settled experiment offers the exact version to the produce handoff', () => {
  assert.match(history, /settledTask\(detail\) && StudioNext/)
  assert.match(history, /from: 'model-review', id: detail\.id, version: detail\.updatedAt, type: 'experiment'/)
  assert.match(history, /produce: '用本次结果制片'/)
  assert.match(history, /openPacks/)
})

test('the history page keeps a visible way back to the studio', () => {
  assert.match(history, /openStudio \? h\('button', \{ className: 'mr-button', onClick: openStudio \}, '← 工作室'\)/)
})