// A review gap is an idea-like studio source. The topics page must name the
// same id/version the account-review provider exports, or the handoff would
// resolve a different row.
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'

const source = await readFile(new URL('../client.js', import.meta.url), 'utf8')
const start = source.indexOf('    function Topics({')
const end = source.indexOf('\n    function Settings(', start)
assert.ok(start >= 0 && end > start)
const topics = source.slice(start, end)

test('each gap offers a direct writing-queue handoff', () => {
  assert.match(topics, /function Topics\(\{ openPackMenu, StudioNext, openStudio, openPacks \}\)/)
  assert.match(topics, /id: `\$\{currentKey\}-\$\{index\}`/)
  assert.match(topics, /version: dataValue\.generatedAt, type: 'idea'/)
  assert.match(topics, /prefer: \['write'\]/)
  assert.match(topics, /只建本地草稿，不上传、不提交/u)
})

test('the gap page keeps its own studio return entry', () => {
  assert.match(topics, /openStudio \? h\('button', \{ type: 'button', className: 'ar-button', onClick: openStudio \}, '← 工作室'\)/)
})