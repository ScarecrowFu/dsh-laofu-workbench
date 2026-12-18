// A reviewed assistant suggestion is a local draft change, never a write.
// These tests pin the binding rules that stop an old answer or a stale
// sentence/shot/version from overwriting newer input, and the narrow local
// position record that offers "回到上次编辑" only on the same revision.
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'

const source = await readFile(new URL('../client.js', import.meta.url), 'utf8')

const helperStart = source.indexOf('    /* sentence edit helpers: pure, no React or DOM. */')
const helperEnd = source.indexOf('    function EditStateCard(', helperStart)
assert.ok(helperStart >= 0 && helperEnd > helperStart, 'the pure edit helpers must stay extractable')

const helpers = new Function(`${source.slice(helperStart, helperEnd)}
  return {
    editTextError, editFindRow, editLineLabel, editShot, editShotForLine, editShotValue,
    editSuggestionBinding, editSuggestionProblem, editSuggestionFill,
    editFactVariables, editSuggestionVariableProblem,
    editSelectionHandoff, editPositionStorage, editPositionRead, editPositionFor,
    editPositionRemember, editPositionForget, editPositionLabel, editPositionCanResume,
    editPositionView, EDIT_POSITION_STORAGE_KEY, EDIT_POSITION_LIMIT,
  };`)()
assert.doesNotMatch(source.slice(helperStart, helperEnd), /React\.|document\.|window\./u,
  'pure helpers must not depend on React or the DOM')

const plan = {
  chapters: [
    { index: 0, name: '开场' },
    { index: 1, name: '实测' },
  ],
  rows: [
    { index: 1, stableId: 'l-a1', chapterIndex: 0, chapter: '开场', raw: '第一句。', text: '第一句。' },
    {
      index: 2, stableId: 'l-b1', chapterIndex: 1, chapter: '实测',
      raw: '速度是 {{speed}} 次的 {{pct}}。', text: '速度是 十二 次的 百分之四十二。',
    },
    { index: 3, stableId: 'l-b2', chapterIndex: 1, chapter: '实测', raw: '最后一句。', text: '最后一句。' },
  ],
  shots: [
    { index: 1, line: 'l-a1', layout: '全屏', sources: ['a'] },
    { index: 2, line: 'l-b1', layout: '全屏', sources: ['b'] },
    { index: 3, line: 'l-b1', layout: '左右', sources: ['b', 'c'] },
    { index: 4, line: 'l-b2', layout: '全屏', sources: ['c'] },
  ],
}

function createStorage(initial = {}) {
  const values = new Map(Object.entries(initial))
  return {
    getItem(key) { return values.has(key) ? values.get(key) : null },
    setItem(key, value) { values.set(key, String(value)) },
    removeItem(key) { values.delete(key) },
    values,
  }
}

function binding(overrides = {}) {
  return helpers.editSuggestionBinding({
    episodeId: 'ep-1', revision: 7, lineId: 'l-b1', shotIndex: 2, localSeq: 4, ...overrides,
  })
}

function suggestion(overrides = {}) {
  return {
    text: '速度是每秒十二次的百分之四十三。',
    token: { sessionId: 'side-1', turn: '3', nodeKey: 'node-9', fingerprint: '10-abc' },
    binding: binding(),
    ...overrides,
  }
}

test('a suggestion must stay one non-empty sentence without a stable-id prefix', () => {
  assert.match(helpers.editTextError(''), /不能为空/u)
  assert.match(helpers.editTextError('第一句\n第二句'), /不要换行/u)
  assert.match(helpers.editTextError('[l-b1] 第一句'), /不要带 \[编号\]/u)
  assert.match(helpers.editTextError('字'.repeat(2001)), /超过 2000 字/u)
  assert.equal(helpers.editTextError('速度是每秒十二次的百分之四十三。'), '')
})

test('the answer is bound to one episode, revision, line, shot and local change', () => {
  const base = binding()
  assert.equal(helpers.editSuggestionProblem(base, binding()), '')
  assert.match(helpers.editSuggestionProblem(base, binding({ episodeId: 'ep-2' })), /作品或剧集已切换/u)
  assert.match(helpers.editSuggestionProblem(base, binding({ revision: 8 })), /r7 更新到 r8/u)
  assert.match(helpers.editSuggestionProblem(base, binding({ lineId: 'l-b2' })), /换了句子/u)
  assert.match(helpers.editSuggestionProblem(base, binding({ shotIndex: 3 })), /镜头选择已变化/u)
  assert.match(helpers.editSuggestionProblem(base, binding({ localSeq: 5 })), /又改过这句/u)
  assert.match(helpers.editSuggestionProblem(base, null), /没有可核对的版本信息/u)
})

test('filling is refused when the answer is no longer current or any binding moved', () => {
  const current = binding()
  assert.equal(helpers.editSuggestionFill(suggestion(), current, { answerLive: true }).ok, true)
  assert.match(helpers.editSuggestionFill(suggestion(), current, { answerLive: false }).error, /不是当前最后一条/u)
  assert.match(helpers.editSuggestionFill(suggestion(), binding({ localSeq: 5 }), { answerLive: true }).error, /又改过这句/u)
  assert.match(helpers.editSuggestionFill(suggestion(), current, { answerLive: true, voicePending: true }).error, /新 WAV/u)
  assert.match(helpers.editSuggestionFill(suggestion({ text: '一\n二' }), current, { answerLive: true }).error, /不要换行/u)
  assert.match(helpers.editSuggestionFill(suggestion({ text: '  ' }), current, { answerLive: true }).error, /不能为空/u)
  const filled = helpers.editSuggestionFill(suggestion({ text: '  新的一句。  ' }), current, { answerLive: true })
  assert.deepEqual(filled, { ok: true, text: '新的一句。' })
})

test('the page-owned handoff names the chapter, sentence, shot, version and original line', () => {
  const handoff = helpers.editSelectionHandoff({
    episodeId: 'ep-1', revision: 7, title: '第三课', plan, lineId: 'l-b1', shotIndex: 3,
  })
  assert.equal(handoff.key, 'ep-1:7:l-b1:3')
  assert.equal(handoff.sequence, 0)
  assert.equal(handoff.workId, 'ep-1')
  assert.equal(handoff.title, '当前改稿选区')
  assert.deepEqual(handoff.fields.map((row) => row.label), ['剧集', '位置', '镜头', '剧本版本', '原句'])
  assert.equal(handoff.fields.find((row) => row.label === '位置').value, '第 02 章「实测」 · 第 1 句')
  assert.equal(handoff.fields.find((row) => row.label === '镜头').value, '镜头 #3')
  assert.equal(handoff.fields.find((row) => row.label === '剧本版本').value, 'r7 · 基准')
  assert.equal(handoff.fields.find((row) => row.label === '原句').value, '速度是 {{speed}} 次的 {{pct}}。')
  assert.match(handoff.request.promptPrefix, /【请助理改这句】/u)
  assert.match(handoff.request.promptPrefix, /速度是 \{\{speed\}\} 次的 \{\{pct\}\}。/u)
  assert.match(handoff.request.promptSuffix, /保持一句、不换行/u)
  assert.equal(handoff.answerAction.label, '用选中回答改稿')

  // The local change sequence travels with the handoff, so a manual edit after
  // the request invalidates it before any answer is selected.
  const sequenced = helpers.editSelectionHandoff({
    episodeId: 'ep-1', revision: 7, title: '第三课', plan, lineId: 'l-b1', shotIndex: 3, localSeq: 4,
  })
  assert.equal(sequenced.key, handoff.key)
  assert.equal(sequenced.sequence, 4)
  assert.deepEqual(sequenced.binding, {
    episodeId: 'ep-1', revision: 7, lineId: 'l-b1', shotIndex: 3, localSeq: 4,
  })

  assert.equal(helpers.editSelectionHandoff({
    episodeId: 'ep-1', revision: 7, title: '第三课', plan, lineId: 'missing', shotIndex: null,
  }), null)
  assert.equal(helpers.editSelectionHandoff({
    episodeId: 'ep-1', revision: 7, title: '第三课', plan, lineId: 'l-b1', shotIndex: 1,
  }), null, 'a shot that starts at another sentence cannot be published for this line')
})

test('a filled suggestion may not silently drop or invent fact variables', () => {
  const current = binding()
  const original = '速度是 {{speed}} 次的 {{pct}}。'
  assert.deepEqual(helpers.editFactVariables(original), ['pct', 'speed'])
  assert.equal(helpers.editSuggestionVariableProblem(original, '速度是 {{speed}} 次的 {{pct}}，更快了。'), '')
  assert.match(helpers.editSuggestionVariableProblem(original, '速度是每秒十二次的百分之四十三。'),
    /没有保留事实变量 \{\{pct\}\}、\{\{speed\}\}/u)
  assert.match(helpers.editSuggestionVariableProblem(original, '速度是 {{speed}} 次的 {{rate}}。'),
    /没有保留事实变量 \{\{pct\}\}/u)
  assert.match(helpers.editSuggestionVariableProblem('没有变量。', '速度是 {{speed}}。'),
    /原句没有的事实变量 \{\{speed\}\}/u)
  assert.equal(helpers.editSuggestionVariableProblem('没有变量。', '普通一句。'), '')
  assert.deepEqual(helpers.editFactVariables(''), [])

  const lost = helpers.editSuggestionFill(
    suggestion({ text: '速度是每秒十二次的百分之四十三。', original }), current, { answerLive: true })
  assert.equal(lost.ok, false)
  assert.match(lost.error, /没有保留事实变量/u)
  const kept = helpers.editSuggestionFill(
    suggestion({ text: '速度是 {{speed}} 次的 {{pct}}，更快了。', original }), current, { answerLive: true })
  assert.deepEqual(kept, { ok: true, text: '速度是 {{speed}} 次的 {{pct}}，更快了。' })
  assert.match(helpers.editSuggestionFill(
    suggestion({ text: '速度是 {{speed}} 次的 {{pct}}，更快了。', original }), current, { answerLive: false }).error,
  /不是当前最后一条/u)
})

test('position memory is per episode and stores only revision, line and shot', () => {
  const storage = createStorage()
  assert.equal(helpers.editPositionFor(storage, 'ep-1'), null)
  assert.equal(helpers.editPositionRemember(storage, 'ep-1', { revision: 7, lineId: 'l-b1', shotIndex: 3 }), true)
  assert.deepEqual(helpers.editPositionFor(storage, 'ep-1'), {
    episodeId: 'ep-1', revision: 7, lineId: 'l-b1', shotIndex: 3,
  })
  assert.equal(helpers.editPositionFor(storage, 'ep-2'), null)

  const saved = JSON.parse(storage.getItem(helpers.EDIT_POSITION_STORAGE_KEY))
  assert.deepEqual(saved, { v: 1, byEpisode: { 'ep-1': { revision: 7, lineId: 'l-b1', shotIndex: 3 } } })
  assert.equal(JSON.stringify(saved).includes('速度'), false, 'no sentence or draft text is stored')

  assert.equal(helpers.editPositionForget(storage, 'ep-1'), true)
  assert.equal(helpers.editPositionFor(storage, 'ep-1'), null)
})

test('malformed or hostile position records are ignored, and the registry stays bounded', () => {
  const storage = createStorage({
    [helpers.EDIT_POSITION_STORAGE_KEY]: JSON.stringify({
      v: 1,
      byEpisode: {
        '__proto__': { revision: 1, lineId: 'x', shotIndex: null },
        bad: { revision: -1, lineId: 'x', shotIndex: null },
        bad2: { revision: 2, lineId: '', shotIndex: null },
        bad3: { revision: 2, lineId: 'x', shotIndex: 1.5 },
        ok: { revision: 2, lineId: 'l-b1', shotIndex: null },
      },
    }),
  })
  const read = helpers.editPositionRead(storage)
  assert.deepEqual(Object.keys(read.byEpisode), ['ok'])
  assert.equal(Object.getPrototypeOf(read.byEpisode), null)

  storage.setItem(helpers.EDIT_POSITION_STORAGE_KEY, '{not json')
  assert.deepEqual(Object.keys(helpers.editPositionRead(storage).byEpisode), [])

  for (let index = 0; index < helpers.EDIT_POSITION_LIMIT + 5; index += 1) {
    helpers.editPositionRemember(storage, `ep-${index}`, { revision: 1, lineId: 'l-b1', shotIndex: null })
  }
  assert.equal(Object.keys(helpers.editPositionRead(storage).byEpisode).length, helpers.EDIT_POSITION_LIMIT)
})

test('the editor wires the suggestion and resume into the existing local draft path', () => {
  assert.match(source, /publishSelection\(editSelectionHandoff\(/u)
  assert.match(source, /sideChat: props\.sideChat/u)
  assert.match(source, /verifyAssistantAnswer\(suggestion\.token\)/u)
  assert.match(source, /update\('text', result\.text\)/u)
  assert.match(source, /request\.selectionKey !== liveSelection\.key/u)
  assert.match(source, /binding: requestBinding/u)
  assert.match(source, /typeof suggestion\.original === 'string'/u)
  assert.match(source, /'data-edit-suggestion-fill': 'true'/u)
  assert.match(source, /'data-edit-suggestion': 'true'/u)
  assert.match(source, /editPositionRemember\(editPositionStorage\(\), episodeId/u)
  assert.match(source, /editPositionForget\(editPositionStorage\(\), episodeId\)/u)
  assert.match(source, /'data-edit-resume-go': 'true'/u)

  const fillStart = source.indexOf('const fillSuggestion = ')
  const fillEnd = source.indexOf('const ignoreSuggestion = ', fillStart)
  assert.ok(fillStart >= 0 && fillEnd > fillStart)
  const fill = source.slice(fillStart, fillEnd)
  assert.doesNotMatch(fill, /api\(/u, 'filling a suggestion never calls the gateway')
  assert.match(fill, /editSuggestionFill\(suggestion, current, \{ answerLive, voicePending \}\)/u)
})

test('the resume view only offers the same revision and a still-existing line and shot', () => {
  const position = { episodeId: 'ep-1', revision: 7, lineId: 'l-b1', shotIndex: 3 }
  const context = { episodeId: 'ep-1', revision: 7, plan }
  const ready = helpers.editPositionView(position, context)
  assert.equal(ready.canResume, true)
  assert.equal(ready.label, '第 02 章「实测」 · 第 1 句 · 镜头 #3')
  assert.equal(ready.lineId, 'l-b1')
  assert.equal(ready.shotIndex, 3)

  const stale = helpers.editPositionView(position, { ...context, revision: 8 })
  assert.equal(stale.canResume, false)
  assert.match(stale.hint, /版本已变化，不自动跳转/u)
  assert.equal(stale.lineId, 'l-b1')

  assert.equal(helpers.editPositionView({ ...position, lineId: 'missing' }, context).canResume, false)
  assert.equal(helpers.editPositionView({ ...position, shotIndex: 1 }, context).canResume, false,
    'a shot starting at another sentence is not resumed')
  assert.equal(helpers.editPositionView(position, { ...context, episodeId: 'ep-2' }), null)
  assert.equal(helpers.editPositionCanResume(position, context), true)
  assert.equal(helpers.editPositionCanResume({ ...position, revision: 6 }, context), false)
})