import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import vm from 'node:vm'
import test from 'node:test'

const clientPath = new URL('../client.js', import.meta.url)

async function scriptHelpers() {
  const source = await readFile(clientPath, 'utf8')
  const start = source.indexOf('// --- 写稿页保存前差异与影响')
  const end = source.indexOf('// --- 写稿页保存前差异与影响结束 ---')
  assert.ok(start >= 0 && end > start, 'the script diff helpers must stay in one extractable block')
  return vm.runInNewContext(`${source.slice(start, end)}; ({ scriptSaveImpact, diffScriptText, diffStats, scriptSourceLabel })`, {
    stageData: (detail, stage) => detail?.artifacts?.[stage]?.data,
  })
}

function plain(value) { return JSON.parse(JSON.stringify(value)) }

function detailWith(body, artifacts = {}, extra = {}) {
  return {
    revision: 7,
    artifacts: {
      script: { revision: 4, source: 'manual', data: { body } },
      ...artifacts,
    },
    scriptApproval: { current: true, revision: 4 },
    ...extra,
  }
}

test('an unchanged manuscript reports no new version and no downstream damage', async () => {
  const { scriptSaveImpact } = await scriptHelpers()
  const detail = detailWith('同一篇稿件。', { voiceover: {}, subtitles: {}, video: {} })
  const impact = plain(scriptSaveImpact(detail, '同一篇稿件。'))
  assert.equal(impact.changed, false)
  assert.deepEqual(impact.downstream, [])
  assert.equal(impact.nextRevision, 7)
  assert.equal(impact.approvalLost, false)
  assert.equal(impact.currentRevision, 4)
})

test('a changed manuscript names only the downstream artifacts that actually exist', async () => {
  const { scriptSaveImpact } = await scriptHelpers()
  const detail = detailWith('旧稿。', {
    voiceover: {}, subtitles: {}, video: {}, qc: {}, packaging: {},
  })
  const all = plain(scriptSaveImpact(detail, '新稿。'))
  assert.equal(all.changed, true)
  assert.deepEqual(all.downstream, ['voiceover', 'subtitles', 'video', 'qc', 'packaging'])
  assert.equal(all.nextRevision, 8)
  assert.equal(all.approvalLost, true)

  const onlyVoice = plain(scriptSaveImpact(detailWith('旧稿。', { voiceover: {} }), '新稿。'))
  assert.deepEqual(onlyVoice.downstream, ['voiceover'])
  assert.equal(onlyVoice.approvalLost, true)
  assert.equal(plain(scriptSaveImpact(detailWith('旧稿。', { voiceover: {} }, { scriptApproval: null }), '新稿。')).approvalLost, false)
  assert.equal(plain(scriptSaveImpact(null, '新稿。')).changed, false)
})

test('the local diff keeps a common prefix and suffix and marks only the edit', async () => {
  const { diffScriptText, diffStats } = await scriptHelpers()
  assert.deepEqual(plain(diffScriptText('同一篇稿件。', '同一篇稿件。')), [{ type: 'same', text: '同一篇稿件。' }])
  assert.deepEqual(plain(diffStats(diffScriptText('同一篇稿件。', '同一篇稿件。'))), { added: 0, removed: 0 })

  const replaced = plain(diffScriptText('第一版稿件。', '第二版稿件。'))
  assert.equal(replaced.map((part) => part.text).join(''), '第一二版稿件。')
  assert.deepEqual(plain(diffStats(replaced)), { added: 1, removed: 1 })
  assert.equal(replaced.find((part) => part.type === 'del')?.text, '一')
  assert.equal(replaced.find((part) => part.type === 'ins')?.text, '二')

  const inserted = plain(diffScriptText('开头结尾。', '开头中间结尾。'))
  assert.deepEqual(plain(diffStats(inserted)), { added: 2, removed: 0 })
  assert.equal(inserted.find((part) => part.type === 'ins')?.text, '中间')

  const removed = plain(diffScriptText('开头中间结尾。', '开头结尾。'))
  assert.deepEqual(plain(diffStats(removed)), { added: 0, removed: 2 })
  assert.equal(removed.find((part) => part.type === 'del')?.text, '中间')

  assert.deepEqual(plain(diffStats(diffScriptText('', '全新稿件'))), { added: 4, removed: 0 })
})

test('a large rewrite falls back to one removed and one added block', async () => {
  const { diffScriptText, diffStats } = await scriptHelpers()
  const parts = plain(diffScriptText('甲'.repeat(500), '乙'.repeat(400)))
  assert.deepEqual(parts.map((part) => part.type), ['del', 'ins'])
  assert.deepEqual(plain(diffStats(parts)), { added: 400, removed: 500 })
})

test('the script drawer previews the diff before save, compares and undoes after save', async () => {
  const source = await readFile(clientPath, 'utf8')
  const start = source.indexOf('function ScriptPage(')
  const end = source.indexOf('\n    function AudioCaptionsPage', start)
  assert.ok(start >= 0 && end > start, 'ScriptPage must remain a standalone component')
  const page = source.slice(start, end)

  assert.match(page, /保存前预览/u)
  assert.match(page, /正文与当前版完全相同，保存不会生成新版本/u)
  assert.match(page, /保存会作废已列出的下游产物/u)
  assert.match(page, /与上一版比较/u)
  assert.match(page, /撤回上一处手改/u)
  assert.match(page, /readScriptVersion/u)
  assert.match(page, /undoScript/u)
  assert.match(page, /detail\?\.scriptPrevious/u)
  assert.match(page, /currentScript\.source === 'manual'/u)
  assert.match(page, /currentScript\.source === 'manual' && !dirty/u, 'an unsaved edit blocks the one-click undo')
  assert.match(page, /disabled: projectBusy \|\| saving \|\| undoBusy/u, 'the editor is locked while a save or undo is in flight')
  assert.match(page, /loaded\.id === projectId && current !== loaded\.saved \? current : saved/u, 'a different project or a save syncs; newer local edits are preserved')
  assert.match(page, /approveScript', \{ projectId: detail\.id, expectedScriptRevision: scriptRevision \}/u, 'entering dubbing confirms the exact displayed script version')
  assert.match(page, /确认当前稿件/u, 'the read view can re-confirm an exact version after save or undo')
  assert.match(page, /hasSavedScript \?/u, 'the read view offers a direct dubbing entry for an existing script')

  const detailStart = source.indexOf('function useDetail(')
  const detailEnd = source.indexOf('function StageDots', detailStart)
  assert.ok(detailStart >= 0 && detailEnd > detailStart)
  const detailHook = source.slice(detailStart, detailEnd)
  assert.match(detailHook, /requestRef\.current !== token/u, 'a slow response from a previously opened project is ignored')
  assert.match(detailHook, /requestRef\.current = token/u)

  const undoStart = page.indexOf('const undoLastManual = () => {')
  const undoEnd = page.indexOf('const stepPills', undoStart)
  assert.ok(undoStart >= 0 && undoEnd > undoStart)
  const undo = page.slice(undoStart, undoEnd)
  assert.match(undo, /dirty\) \{ setError\('当前编辑尚未保存/u, 'undo refuses to overwrite an unsaved local edit')
  assert.match(undo, /remote\(packId, 'undoScript'/u)
  assert.doesNotMatch(undo, /startVoiceover|startSubtitles|startVideoRender|startTechnicalQc|startPackaging|analyzeScript|media\.start/u, 'undo must not start a paid or background action')
})
test('the script drawer footer gives the status its own line in a narrow drawer', async () => {
  const source = await readFile(clientPath, 'utf8')
  const start = source.indexOf('function ScriptPage(')
  const end = source.indexOf('\n    function AudioCaptionsPage', start)
  assert.ok(start >= 0 && end > start, 'ScriptPage must remain a standalone component')
  const page = source.slice(start, end)

  assert.match(page, /className: 'sv-drawer sv-drawer-wide sv-sc-drawer'/u, 'the drawer is the width container the footer keys off')
  assert.match(page, /className: 'sv-tp-drawer-foot sv-sc-drawer-foot'/u)
  assert.equal((page.match(/className: 'sv-sc-foot-actions'/gu) || []).length, 3,
    'edit, saved and empty states share the wrapping action group')

  assert.match(source, /\.sv-sc-drawer \{ container-type:inline-size; \}/u)
  assert.match(source, /\.sv-sc-drawer-foot \{ flex-wrap:wrap; \}/u)
  assert.match(source, /\.sv-sc-foot-actions \{[^}]*display:flex;[^}]*flex:none;[^}]*flex-wrap:wrap;[^}]*\}/u)
  assert.match(source, /@container \(max-width:600px\) \{[\s\S]*?\.sv-sc-drawer-foot > \.sv-sc-ritual,[\s\S]*?\.sv-sc-drawer-foot > \.sv-sc-gate-note \{ flex:1 1 100%; \}[\s\S]*?\.sv-sc-drawer-foot > \.sv-sc-foot-actions \{ flex:1 1 100%; justify-content:flex-start; \}/u,
    'narrow drawers stack the status row above a wrapping action row')
})

test('entering dubbing after an edit confirms that version without starting dubbing', async () => {
  const source = await readFile(clientPath, 'utf8')
  const start = source.indexOf('function ScriptPage(')
  const end = source.indexOf('\n    function AudioCaptionsPage', start)
  assert.ok(start >= 0 && end > start, 'ScriptPage must remain a standalone component')
  const page = source.slice(start, end)

  const approveStart = page.indexOf('const approve = () => {')
  const approveEnd = page.indexOf('const confirmCurrentScript', approveStart)
  assert.ok(approveStart >= 0 && approveEnd > approveStart, 'the dubbing handoff must stay in one confirmable block')
  const approve = page.slice(approveStart, approveEnd)

  assert.match(approve, /保存后会确认这一版稿件并打开配音页/u, 'a dirty handoff says it confirms the version it just saved')
  assert.match(approve, /会确认当前稿件/u, 'a clean handoff names the version it confirms')
  assert.match(approve, /不会调用配音服务生成音频/u, 'opening dubbing does not claim to call the dubbing service')
  assert.match(approve, /approveRevision\(saved\.artifact\?\.revision/u, 'the confirmation is bound to the saved revision')
  assert.doesNotMatch(approve, /startAudioTask|startVoiceover|startSubtitles|startVideoRender|media\.start/u, 'entering dubbing must not start a paid or background action')
})
