// The publish shelf must open the exact passing cut a studio source row names,
// then offer the multi-platform draft handoff without another upload.
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'

const source = await readFile(new URL('../client.js', import.meta.url), 'utf8')

function page(name, endMarker) {
  const start = source.indexOf(`function ${name}(`)
  const end = source.indexOf(endMarker, start)
  assert.ok(start >= 0 && end > start, `${name} must stay a standalone page`)
  return source.slice(start, end)
}

const publish = page('PublishPageV4', '\n    async function apply(')
const script = page('ScriptPage', '\n    function ContentSchedulePage(')

test('the publish page opens the exact passing cut from studioItem', () => {
  assert.match(publish, /function PublishPageV4\(\{ packId, openConversation, lwbAccount, studioItem, StudioNext, openStudio, openPacks, onWorkItemChange \}\)/)
  assert.match(publish, /if \(studioItem\) \{\s*const item = shelfItems\.find\(\(row\) => row\.id === studioItem\);/)
  assert.match(publish, /setOpenProject\(item\.id\)/)
  assert.match(publish, /没有找到这条过检成片/u)
})

test('the passing cut offers prepare with its own revision and no upload', () => {
  assert.match(publish, /const qcPassed = detail\?\.artifacts\?\.qc\?\.data\?\.passed === true/)
  assert.match(publish, /qcPassed && StudioNext/)
  assert.match(publish, /from: 'spoken-video', id: detail\.id, version: detail\.revision, type: 'video'/)
  assert.match(publish, /prepare: '准备多平台发布'/)
  assert.match(publish, /不会重新上传，也不会提交/u)
})

test('the script page opens the handed-over project and both pages return to studio', () => {
  assert.match(script, /setOpenProject\(selected\.projectId\)/)
  assert.match(script, /setDrawerMode\('read'\)/)
  assert.match(script, /openStudio \? h\('button', \{ type: 'button', className: 'lwb-plain-button', onClick: openStudio \}, '← 工作室'\)/)
  assert.match(publish, /openStudio \? h\('button', \{ type: 'button', className: 'lwb-plain-button', onClick: openStudio \}, '← 工作室'\)/)
})