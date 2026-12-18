// A delivered review-film episode must offer the publish handoff in the studio
// page itself, pinned to the revision the delivery actually accepted.
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'

const source = await readFile(new URL('../client.js', import.meta.url), 'utf8')
const start = source.indexOf('    function StudioPage(props) {')
const end = source.indexOf('\n    function LibraryPage(', start)
assert.ok(start >= 0 && end > start)
const studio = source.slice(start, end)

test('studioItem opens the named episode and reports an unknown one', () => {
  assert.match(studio, /React\.useState\(props\.studioItem \|\| activeEpisodeId/)
  assert.match(studio, /props\.studioItem && !rows\.some\(\(row\) => row\.id === props\.studioItem\)/)
  assert.match(studio, /没有找到这次交接的制片项目/u)
})

test('only the current accepted delivery offers prepare-without-upload', () => {
  assert.match(studio, /const deliverable = Boolean\(detail\.delivery\?\.pass\) && Number\(detail\.delivery\.revision\) === Number\(detail\.episode\.revision\)/)
  assert.match(studio, /deliverable && props\.StudioNext/)
  assert.match(studio, /from: 'review-film', id: detail\.episode\.id, version: detail\.episode\.revision, type: 'video'/)
  assert.match(studio, /prepare: '准备多平台发布'/)
  assert.match(studio, /不上传、不提交/u)
})

test('the studio page keeps its return entry', () => {
  assert.match(studio, /props\.openStudio \? h\('button', \{ className: 'rf-button', type: 'button', onClick: props\.openStudio \}, '← 工作室'\)/)
})