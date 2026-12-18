import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'

const source = await readFile(new URL('../client.js', import.meta.url), 'utf8')
const start = source.indexOf('    function StudioPage(props) {')
const end = source.indexOf('\n    function LibraryPage(', start)
assert.ok(start >= 0 && end > start)
const studio = source.slice(start, end)

test('the studio page reports the episode selected in its own dropdown', () => {
  assert.match(studio, /props\.onWorkItemChange/u)
  assert.match(studio, /episodeId\s*\n?\s*\?\s*\(episodes \|\| \[\]\)\.find\(\(row\) => row\.id === episodeId\)/u,
    'the identity follows the page selection, not the handoff prop')
  assert.match(studio, /detail\?\.episode\?\.id === episodeId/u, 'an old detail from the previous episode is not reported')
  assert.match(studio, /title: reportedEpisodeTitle/u)
  assert.match(studio, /status: reportedEpisodeStatus/u)
  assert.match(studio, /\[props\.onWorkItemChange, episodeId, Boolean\(reportedEpisode\), reportedEpisodeTitle, reportedEpisodeStatus\]/u,
    'a changed episode id re-reports the work')
  assert.doesNotMatch(studio, /title: episodeId\b/u, 'an internal id is never used as the title')
  assert.match(studio, /props\.onWorkItemChange\(reportedEpisode && reportedEpisodeTitle/u, 'no title means no fabricated work')
  assert.match(studio, /: null\);/u)
})