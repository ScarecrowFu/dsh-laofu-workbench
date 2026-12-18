// Opening the dubbing page from a studio manuscript must load that exact
// project, not ask the creator to find the same title again.
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'

const source = await readFile(new URL('../client.js', import.meta.url), 'utf8')

test('the dubbing page consumes the studio project id and loads its script body', () => {
  const start = source.indexOf('    function AudioCaptionsPageV2(')
  const end = source.indexOf('\n    function ', start + 10)
  assert.ok(start >= 0 && end > start)
  const page = source.slice(start, end)
  assert.match(page, /function AudioCaptionsPageV2\(\{ packId, openConversation, lwbAccount, studioItem, onWorkItemChange \}\)/u)
  assert.match(page, /studioHandoffRef = React\.useRef\(studioItem\)/u)
  assert.match(page, /const handoff = studioHandoffRef\.current \|\| audioCaptionsHandoff/u)
  assert.match(page, /remote\(packId, 'get', \{ projectId: handoff \}\)/u)
  assert.match(page, /setSource\(\{ projectId: detail\.id, title: detail\.title \}\); setText\(body\)/u)
  assert.match(page, /没有可配音的已确认稿件正文/u)
})