import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'

const source = await readFile(new URL('../client.js', import.meta.url), 'utf8')

function page(name, endMarker) {
  const start = source.indexOf(`    function ${name}(`)
  const end = source.indexOf(endMarker, start)
  assert.ok(start >= 0 && end > start, `${name} must stay a standalone page`)
  return source.slice(start, end)
}

const script = page('ScriptPage', '\n    function ContentSchedulePage(')
const audio = page('AudioCaptionsPageV2', '\n    function VideoPreviewPageV2(')
const video = page('VideoPreviewPageV2', '\n    function PublishPageV4(')
const publish = page('PublishPageV4', '\n    async function apply(')

test('the script page follows the manuscript or writing target selected on the page', () => {
  assert.match(script, /function ScriptPage\(\{ packId, openConversation, openPackMenu, studioItem, openStudio, onWorkItemChange, leaveGuard \}\)/u)
  assert.match(script, /const workProjectId = openProject \|\| form\.targetId \|\| null/u)
  assert.match(script, /title: workTitle, status: workStatus/u)
  assert.match(script, /\[onWorkItemChange, workProjectId, workTitle, workStatus\]/u, 'switching the manuscript re-reports the work')
  assert.doesNotMatch(script, /title: workProjectId\b/u, 'the project id is a key, never a title')
})

test('the voiceover page follows the selected script and drops back to tool scope for manual text', () => {
  assert.match(audio, /function AudioCaptionsPageV2\(\{ packId, openConversation, lwbAccount, studioItem, onWorkItemChange \}\)/u)
  assert.match(audio, /onWorkItemChange\(source\?\.projectId \? \{ id: source\.projectId, title: workTitle, status: workStatus \} : null\)/u)
  assert.match(audio, /\[onWorkItemChange, source\?\.projectId, workTitle, workStatus\]/u)
  assert.doesNotMatch(audio, /title: source\?\.projectId\b/u)
})

test('the video page and publish drawer report their own selected source', () => {
  assert.match(video, /function VideoPreviewPageV2\(\{ packId, openConversation, onWorkItemChange \}\)/u)
  assert.match(video, /onWorkItemChange\(selectedId \? \{ id: selectedId, title: workTitle, status: workStatus \} : null\)/u)
  assert.match(video, /\[onWorkItemChange, selectedId, workTitle, workStatus\]/u)
  assert.doesNotMatch(video, /title: selectedId\b/u)

  assert.match(publish, /function PublishPageV4\(\{ packId, openConversation, lwbAccount, studioItem, StudioNext, openStudio, openPacks, onWorkItemChange \}\)/u)
  assert.match(publish, /onWorkItemChange\(openProject \? \{ id: openProject, title: openTitle, status: openStatus \} : null\)/u)
  assert.match(publish, /\[onWorkItemChange, openProject, openTitle, openStatus\]/u)
  assert.doesNotMatch(publish, /title: openProject\b/u)
})

test('no reported title is taken from an internal id', () => {
  for (const text of [script, audio, video, publish]) {
    assert.doesNotMatch(text, /title: (?:workProjectId|source\?\.projectId|selectedId|openProject|openId)\b/u)
    assert.match(text, /onWorkItemChange/u)
  }
})
