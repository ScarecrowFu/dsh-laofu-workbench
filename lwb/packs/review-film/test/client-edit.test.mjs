// The sentence editor is the creator's direct path from one spoken line (and
// optionally its shot) to a staged edit. These tests exercise the real rules
// the panel uses: opening is read-only, number controls follow the shot, a
// preview is required before applying, and switching shots never resets the
// stored in-point or effect.
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'
import { planProject } from '../engine/project.mjs'

const source = await readFile(new URL('../client.js', import.meta.url), 'utf8')

const helperStart = source.indexOf('    /* sentence edit helpers: pure, no React or DOM. */')
const helperEnd = source.indexOf('    function EditStateCard(', helperStart)
assert.ok(helperStart >= 0 && helperEnd > helperStart, 'the pure edit helpers must stay extractable')

const helpers = new Function(`${source.slice(helperStart, helperEnd)}
  return {
    editShotHasNumber, editFindRow, editLineLabel, editShotsForLine, editShot, editShotForLine,
    editShotFixed, editShotValue, editNumber, editShotTiming, editTimingFor, editFormFromCandidate,
    editFormForShot, editBaselineFor, editOpenState, editLoadOpen, editDraftDirty, editDirty,
    editFormDirty, editFormChange, editIncludeOff, editValidate, editStagePayload, editFresh, editCanApply, editCanPreview,
    editCanStage, editUndoAvailable, editLiveRevision, editUndoView,
    editCandidateNoop, editTextDiff, editFieldChanges,
    editImpactRows, editPreviewNotice, editApplyNotice, editFileError, editClipUrl,
    editRunActive, editRunLabel, editCandidateMatches, editUndoLabel, editExcerpt,
    EDIT_NUMBER_EFFECTS, EDIT_OFF_LIMIT,
  };`)()
assert.doesNotMatch(source.slice(helperStart, helperEnd), /React\.|document\.|window\./u,
  'pure helpers must not depend on React or the DOM')

const plan = {
  chapters: [
    { index: 0, name: '开场' },
    { index: 1, name: '实测' },
  ],
  rows: [
    { index: 1, stableId: 'l-a1', chapterIndex: 0, chapter: '开场', raw: '第一句。', sub: '第一句。', text: '第一句。', hasNumber: false },
    { index: 2, stableId: 'l-a2', chapterIndex: 0, chapter: '开场', raw: '第二句。', sub: '第二句。', text: '第二句。', hasNumber: false },
    {
      index: 3, stableId: 'l-b1', chapterIndex: 1, chapter: '实测',
      raw: '速度是 {{speed}} 次的 {{pct}}。', sub: '速度是 12 次的 42%。', text: '速度是 十二 次的 百分之四十二。', hasNumber: true,
    },
    { index: 4, stableId: 'l-b2', chapterIndex: 1, chapter: '实测', raw: '最后一句。', sub: '最后一句。', text: '最后一句。', hasNumber: false },
  ],
  shots: [
    { index: 1, line: 'l-a1', layout: '全屏', sources: ['a'], number: null, off: null, numberDelay: null, numberEffect: null },
    { index: 2, line: 'l-b1', layout: '全屏', sources: ['b'], number: '12', off: 0.4, numberDelay: 0.3, numberEffect: 'pop' },
    { index: 3, line: 'l-b1', layout: '左右', sources: ['b', 'c'], number: '8', off: -0.5, numberDelay: 1.2, numberEffect: 'roll' },
    { index: 4, line: 'l-b2', layout: '全屏', sources: ['c'], number: null, off: 0.2, numberDelay: null, numberEffect: null },
  ],
}

function candidate(overrides = {}) {
  return {
    id: '11111111-1111-4111-8111-111111111111',
    baseRevision: 7,
    lineId: 'l-b1',
    chapterIndex: 1,
    lineIndex: 3,
    shotIndex: 3,
    before: { text: '速度是 {{speed}} 次的 {{pct}}。', off: -0.5, numberDelay: 1.2, numberEffect: 'roll' },
    after: { text: '速度是 {{speed}} 次的 43%。', off: -0.3, numberDelay: 0.5, numberEffect: 'pop' },
    impact: {
      voice: 'replaced', subtitle: true, shots: [2, 3], reuseChapters: ['01'],
      deltaSec: null, numberReview: true,
    },
    preview: { before: { start: 12, duration: 2.1 }, after: { start: 12, duration: 2.4 } },
    ...overrides,
  }
}

function form(overrides = {}) {
  return {
    text: '速度是 {{speed}} 次的 43%。',
    shotIndex: 3,
    off: -0.3,
    numberDelay: 0.5,
    numberEffect: 'pop',
    voiceData: '',
    voiceName: '',
    ...overrides,
  }
}

test('the plan exposes the raw sentence and stored shot timing the editor opens with', () => {
  const planned = planProject({
    episode: { id: 'ep-1', number: 'EP1', title: '测试', accent: '#336699', cuts: {}, numbers: {}, lineIds: {} },
    script: '### 开场\n[a] 第一句，{{pct}}。\n### 实测\n[b] 速度是 {{speed}} 次。\n',
    facts: { prices: [0, 0, 0], values: { speed: 12, pct: 42 } },
    assets: {},
    storyboard: {
      shots: [
        { line: 'a', layout: '全屏', sources: [{ id: '素材A' }] },
        { line: 'b', layout: '全屏', sources: [{ id: '素材B' }], number: '12', off: 0.4, numberDelay: 0.3, numberEffect: 'pop' },
      ],
    },
  })
  assert.equal(planned.rows[0].raw, '第一句，{{pct}}。', 'the raw line keeps fact variables')
  assert.equal(planned.rows[0].sub, '第一句，42。')
  assert.equal(planned.rows[1].raw, '速度是 {{speed}} 次。')
  assert.equal(planned.shots[1].off, 0.4)
  assert.equal(planned.shots[1].numberDelay, 0.3)
  assert.equal(planned.shots[1].numberEffect, 'pop')
  assert.equal(planned.shots[1].number, '12')
  assert.equal(planned.shots[0].off, null, 'an absent in-point stays null rather than becoming zero')
})

test('opening a sentence is read-only and starts from the raw plan text', async () => {
  const calls = []
  const api = async (name, request) => {
    calls.push({ name, request })
    return { candidate: null, undo: null }
  }
  const opened = await helpers.editLoadOpen(api, 'ep-1', plan, { lineId: 'l-b1', shotIndex: null })

  assert.deepEqual(calls.map((call) => call.name), ['editState'])
  assert.equal(calls[0].request.id, 'ep-1')
  assert.equal(opened.mode, 'ready')
  assert.equal(opened.candidate, null, 'opening must not create a candidate')
  assert.equal(opened.form.text, '速度是 {{speed}} 次的 {{pct}}。',
    'the draft keeps fact variables instead of baking filled values into the script')
  assert.equal(opened.form.shotIndex, 2, 'the first shot of the line is selected by default')
  assert.equal(opened.form.off, 0.4, 'the shot keeps its stored in-point')
  assert.equal(opened.form.numberDelay, 0.3)
  assert.equal(opened.form.numberEffect, 'pop')
  assert.equal(helpers.editDraftDirty(opened.form, opened.baseline), false)
})

test('a shot entry keeps that shot, and the first shot is only a fallback', () => {
  const opened = helpers.editOpenState({ candidate: null, undo: null }, plan, { lineId: 'l-b1', shotIndex: 3 })
  assert.equal(opened.form.shotIndex, 3)
  assert.equal(opened.form.off, -0.5)
  assert.equal(opened.form.numberDelay, 1.2)
  assert.equal(opened.form.numberEffect, 'roll')

  const otherLine = helpers.editOpenState({ candidate: null, undo: null }, plan, { lineId: 'l-a1', shotIndex: 99 })
  assert.equal(otherLine.form.shotIndex, 1, 'a foreign shot is not accepted as the entry')
})

test('an existing candidate opens as a candidate, never as another staged write', () => {
  const stored = candidate()
  const opened = helpers.editOpenState({ candidate: stored, undo: null }, plan, { lineId: 'l-b1', shotIndex: null })
  assert.equal(opened.mode, 'ready')
  assert.equal(opened.candidate.id, stored.id)
  assert.equal(opened.form.text, stored.after.text)
  assert.equal(opened.form.shotIndex, 3)
  assert.equal(opened.form.off, -0.3, 'the staged in-point is shown, not the plan default')
  assert.equal(opened.form.numberEffect, 'pop')
  assert.equal(opened.baseline.text, stored.after.text)
  assert.equal(helpers.editCanApply(opened.candidate, 7, {
    dirty: helpers.editFormDirty(opened.form, opened.candidate, opened.baseline),
  }), true, 'a stored candidate with its preview can be applied after a refresh')

  const conflict = helpers.editOpenState({ candidate: stored, undo: null }, plan, { lineId: 'l-b2', shotIndex: null })
  assert.equal(conflict.mode, 'conflict')
  assert.equal(conflict.candidate.id, stored.id)

  const textOnly = candidate({
    shotIndex: null,
    before: { text: '速度是 {{speed}} 次的 {{pct}}。', off: null, numberDelay: null, numberEffect: null },
    after: { text: '速度是 {{speed}} 次的 43%。', off: null, numberDelay: null, numberEffect: null },
  })
  const fromShot = helpers.editOpenState({ candidate: textOnly, undo: null }, plan, { lineId: 'l-b1', shotIndex: 3 })
  assert.equal(fromShot.form.shotIndex, null, 'a stored candidate keeps its own (absent) shot')
  assert.equal(helpers.editFormDirty(fromShot.form, textOnly, fromShot.baseline), false)
})

test('local draft changes are recognised without a candidate', () => {
  const opened = helpers.editOpenState({ candidate: null, undo: null }, plan, { lineId: 'l-b1', shotIndex: null })
  assert.equal(helpers.editDraftDirty(opened.form, opened.baseline), false)

  const typed = { ...opened.form, text: `${opened.form.text}加一句。` }
  assert.equal(helpers.editDraftDirty(typed, opened.baseline), true)
  assert.equal(helpers.editFormDirty(typed, null, opened.baseline), true)

  const shot3 = helpers.editFormForShot({
    form: opened.form, plan, lineId: 'l-b1', shotIndex: 3, candidate: null,
  })
  const baseline3 = { ...opened.baseline, ...helpers.editTimingFor(plan, 'l-b1', 3, null) }
  assert.equal(shot3.off, -0.5, 'switching shots reads the stored in-point instead of resetting to zero')
  assert.equal(shot3.numberDelay, 1.2)
  assert.equal(shot3.numberEffect, 'roll')
  assert.equal(helpers.editDraftDirty(shot3, baseline3), false, 'selecting another shot alone is not a change')

  assert.equal(helpers.editDraftDirty({ ...shot3, off: -0.2 }, baseline3), true)
  assert.equal(helpers.editDraftDirty({ ...shot3, numberEffect: 'pop' }, baseline3), true)
})

test('only a real field change can replace a candidate', () => {
  const stored = candidate()
  const stagedForm = helpers.editFormFromCandidate(stored)
  assert.equal(helpers.editFormChange(stagedForm, stored, plan, 'l-b1'), false)

  const otherShot = helpers.editFormForShot({
    form: stagedForm, plan, lineId: 'l-b1', shotIndex: 2, candidate: stored,
  })
  assert.equal(helpers.editFormChange(otherShot, stored, plan, 'l-b1'), false,
    'picking another shot without touching content is not a new edit')
  assert.equal(helpers.editDirty(otherShot, stored), true,
    'but the old preview and apply no longer match the selection')

  assert.equal(helpers.editFormChange({ ...otherShot, off: 0.1 }, stored, plan, 'l-b1'), true)
  assert.equal(helpers.editFormChange({ ...stagedForm, numberEffect: 'roll' }, stored, plan, 'l-b1'), true)
  assert.equal(helpers.editFormChange({ ...stagedForm, text: '新文字。' }, stored, plan, 'l-b1'), true)
})

test('switching back to a staged shot returns the candidate timing', () => {
  const stored = candidate()
  const formWithStaged = helpers.editFormFromCandidate(stored)
  const switchedAway = helpers.editFormForShot({
    form: formWithStaged, plan, lineId: 'l-b1', shotIndex: 2, candidate: stored,
  })
  assert.equal(switchedAway.off, 0.4)
  assert.equal(switchedAway.numberEffect, 'pop')
  assert.equal(helpers.editFormDirty(switchedAway, stored, helpers.editBaselineFor({
    plan, lineId: 'l-b1', shotIndex: stored.shotIndex, text: stored.after.text, candidate: stored,
  })), true, 'another shot makes the old preview inapplicable')
  assert.equal(helpers.editCanApply(stored, 7, { dirty: true }), false)
  const switchedBack = helpers.editFormForShot({
    form: switchedAway, plan, lineId: 'l-b1', shotIndex: 3, candidate: stored,
  })
  assert.equal(switchedBack.off, -0.3)
  assert.equal(switchedBack.numberDelay, 0.5)
  assert.equal(switchedBack.numberEffect, 'pop')
})

test('number controls follow the selected shot, not the sentence text', () => {
  assert.equal(helpers.editShotHasNumber(helpers.editShot(plan, 2)), true)
  assert.equal(helpers.editShotHasNumber(helpers.editShot(plan, 3)), true)
  assert.equal(helpers.editShotHasNumber(helpers.editShot(plan, 4)), false)
  assert.equal(helpers.editShotHasNumber(null), false)

  const numberOnShot = helpers.editValidate(form({ text: '这里的文字没有数字。' }), { plan, lineId: 'l-b1' })
  assert.equal(numberOnShot.ok, true)
  assert.equal(numberOnShot.hasNumber, true, 'the shot still carries a number element')

  const numberOnlyInText = helpers.editValidate(
    form({ text: '最后一句有 12 次。', shotIndex: 4, off: 0.2 }),
    { plan, lineId: 'l-b2' },
  )
  assert.equal(numberOnlyInText.hasNumber, false, 'text digits alone do not create shot controls')

  const noShot = helpers.editValidate(
    form({ shotIndex: null, off: 0, numberDelay: 2 }),
    { plan, lineId: 'l-b1' },
  )
  assert.equal(noShot.hasNumber, false)
  assert.equal(noShot.ok, true, 'number timing has no shot to attach to and is not an error')
})

test('input limits are enforced without arbitrary truncation', () => {
  const tooFar = helpers.editValidate(form({ off: 30.1 }), { plan, lineId: 'l-b1' })
  assert.match(tooFar.errors.off, /-30 到 30 秒/u)
  const tooEarly = helpers.editValidate(form({ off: -30.1 }), { plan, lineId: 'l-b1' })
  assert.match(tooEarly.errors.off, /-30 到 30 秒/u)
  assert.equal(helpers.editValidate(form({ off: 30 }), { plan, lineId: 'l-b1' }).ok, true)

  assert.match(helpers.editValidate(form({ numberDelay: 30.01 }), { plan, lineId: 'l-b1' }).errors.numberDelay, /0 到 30 秒/u)
  assert.equal(helpers.editValidate(form({ numberDelay: 30 }), { plan, lineId: 'l-b1' }).ok, true)
  assert.match(helpers.editValidate(form({ numberDelay: -0.01 }), { plan, lineId: 'l-b1' }).errors.numberDelay, /0 到 30 秒/u)

  const longText = '字'.repeat(2000)
  assert.equal(helpers.editValidate(form({ text: longText }), { plan, lineId: 'l-b1' }).ok, true)
  assert.match(
    helpers.editValidate(form({ text: `${longText}字` }), { plan, lineId: 'l-b1' }).errors.text,
    /超过 2000 字/u,
  )
  const payload = helpers.editStagePayload({
    id: 'ep-1', expectedRevision: 7, lineId: 'l-b1', form: form({ text: longText }), plan,
  })
  assert.equal(payload.text.length, 2000, 'valid text is sent intact, not truncated')
})

test('invalid sentence and shot input is stopped before the gateway', () => {
  assert.match(helpers.editValidate(form({ text: '   ' }), { plan, lineId: 'l-b1' }).errors.text, /不能为空/u)
  assert.match(helpers.editValidate(form({ text: '第一句。\n第二句。' }), { plan, lineId: 'l-b1' }).errors.text, /不要换行/u)
  assert.match(helpers.editValidate(form({ text: '[l-b1] 速度是 13 次。' }), { plan, lineId: 'l-b1' }).errors.text, /不要带 \[编号\]/u)
  assert.match(
    helpers.editValidate(form({ shotIndex: 1, off: 0 }), { plan, lineId: 'l-b1' }).errors.shot,
    /只能调整从这一句开始的镜头/u,
  )
  assert.match(
    helpers.editValidate(form({ shotIndex: null, off: 0.5 }), { plan, lineId: 'l-b1' }).errors.off,
    /没有绑定镜头/u,
  )
})

test('the stage payload names the previous candidate and reuses its WAV only when text is unchanged', () => {
  const initial = helpers.editStagePayload({
    id: 'ep-1', expectedRevision: 7, lineId: 'l-b1', form: form(), plan,
  })
  assert.equal(initial.previousCandidateId, null)
  assert.equal('reuseVoiceFrom' in initial, false)
  assert.equal(initial.text, '速度是 {{speed}} 次的 43%。')
  assert.equal(initial.shotIndex, 3)
  assert.equal(initial.off, -0.3)
  assert.equal(initial.numberDelay, 0.5)
  assert.equal(initial.numberEffect, 'pop')

  const stored = candidate()
  const restaged = helpers.editStagePayload({
    id: 'ep-1', expectedRevision: 7, lineId: 'l-b1', form: form(), plan, previousCandidate: stored,
    includeOff: helpers.editIncludeOff(form(), stored, false),
  })
  assert.equal(restaged.previousCandidateId, stored.id)
  assert.equal(restaged.reuseVoiceFrom, stored.id, 'the candidate WAV survives an unrelated restage')
  assert.equal(restaged.off, -0.3, 'the staged in-point survives a text-only restage')

  assert.equal(helpers.editIncludeOff(form(), null, false), false)
  assert.equal(helpers.editIncludeOff(form(), stored, false), true)
  assert.equal(helpers.editIncludeOff(form({ shotIndex: 2 }), stored, false), false,
    'a different shot keeps its own stored in-point')
  assert.equal(helpers.editIncludeOff(form({ shotIndex: 2 }), stored, true), true)
  assert.equal(helpers.editIncludeOff(form({ shotIndex: null }), candidate({ shotIndex: null }), false), false)

  const textChanged = helpers.editStagePayload({
    id: 'ep-1', expectedRevision: 7, lineId: 'l-b1',
    form: form({ text: '速度是 {{speed}} 次的 44%。' }), plan, previousCandidate: stored,
  })
  assert.equal(textChanged.previousCandidateId, stored.id)
  assert.equal('reuseVoiceFrom' in textChanged, false, 'old audio must not stand in for new text')

  const newVoice = helpers.editStagePayload({
    id: 'ep-1', expectedRevision: 7, lineId: 'l-b1',
    form: form({ voiceData: 'UklGRg==' }), plan, previousCandidate: stored,
  })
  assert.equal(newVoice.voiceData, 'UklGRg==')
  assert.equal('reuseVoiceFrom' in newVoice, false)

  const untouchedOff = helpers.editStagePayload({
    id: 'ep-1', expectedRevision: 7, lineId: 'l-b1', form: form(), plan, includeOff: false,
  })
  assert.equal('off' in untouchedOff, false, 'the shot keeps its original in-point unless the seconds field changed')

  const fixedShot = helpers.editStagePayload({
    id: 'ep-1', expectedRevision: 7, lineId: 'l-b1',
    form: form({ shotIndex: 2, off: 0.4 }), plan,
  })
  assert.equal(fixedShot.shotIndex, 2)
  assert.equal('off' in fixedShot, false, 'a chapter first shot keeps its in-point')
})

test('number fields are sent only for a selected shot that carries a number', () => {
  const onShot = helpers.editStagePayload({
    id: 'ep-1', expectedRevision: 7, lineId: 'l-b1',
    form: form({ text: '这里没有数字。' }), plan,
  })
  assert.equal(onShot.numberDelay, 0.5)
  assert.equal(onShot.numberEffect, 'pop')

  const noShotNumber = helpers.editStagePayload({
    id: 'ep-1', expectedRevision: 7, lineId: 'l-b2',
    form: form({ text: '最后一句有 12 次。', shotIndex: 4, off: 0.2, numberDelay: 2, numberEffect: 'pop' }), plan,
  })
  assert.equal('numberDelay' in noShotNumber, false)
  assert.equal('numberEffect' in noShotNumber, false)

  const noShot = helpers.editStagePayload({
    id: 'ep-1', expectedRevision: 7, lineId: 'l-b1',
    form: form({ shotIndex: null, off: 0, numberDelay: 2 }), plan,
  })
  assert.equal('shotIndex' in noShot, false)
  assert.equal('numberDelay' in noShot, false)
})

test('staging and preview need a real, current change', () => {
  assert.equal(helpers.editCanStage(null, 7, { dirty: false }), false, 'opening alone cannot write a candidate')
  assert.equal(helpers.editCanStage(null, 7, { dirty: true }), true)
  assert.equal(helpers.editCanStage(candidate(), 7, { dirty: true }), true)
  assert.equal(helpers.editCanStage(candidate(), 8, { dirty: true }), false)
  assert.equal(helpers.editCanStage(null, 7, { dirty: true, runningPreview: true }), false)

  assert.equal(helpers.editCanPreview(null, 7, { dirty: false }), false)
  assert.equal(helpers.editCanPreview(null, 7, { dirty: true }), true)
  assert.equal(helpers.editCanPreview(candidate({ preview: null }), 7, {}), true)
  assert.equal(helpers.editCanPreview(candidate(), 8, {}), false)
  assert.equal(helpers.editCanPreview(candidate(), 7, { valid: false }), false)
})

test('apply requires a current preview and no unstaged input', () => {
  assert.equal(helpers.editCanApply(candidate(), 7), true)
  assert.equal(helpers.editCanApply(candidate({ preview: null }), 7), false,
    'the gateway requires a preview before commit; the button cannot promise it early')
  assert.equal(helpers.editCanApply(candidate(), 8), false, 'an old base revision blocks apply')
  assert.equal(helpers.editCanApply(candidate(), 7, { dirty: true }), false,
    'text, a new WAV or a shot change invalidates the old preview')
  assert.equal(helpers.editCanApply(candidate(), 7, { busy: true }), false)
  assert.equal(helpers.editCanApply(candidate(), 7, { runningPreview: true }), false)
  assert.equal(helpers.editCanApply(null, 7), false)
  assert.equal(helpers.editFresh(candidate(), 7), true)
  assert.equal(helpers.editFresh(candidate(), 8), false)
})

test('one step of undo is offered only when no candidate is in the way', () => {
  const undo = { id: '22222222-2222-4222-8222-222222222222', revision: 6, lineId: 'l-b1' }
  assert.equal(helpers.editUndoAvailable(undo, null), true)
  assert.equal(helpers.editUndoAvailable(undo, null, 6), true)
  assert.equal(helpers.editUndoAvailable(undo, null, 7), false, 'a later revision makes undo stale')
  assert.equal(helpers.editUndoAvailable(undo, candidate()), false)
  assert.equal(helpers.editUndoAvailable(null, null), false)
  assert.match(helpers.editUndoLabel(plan, undo), /第 02 章「实测」 · 第 1 句/u)
})

test('a no-op candidate is recognised so the panel does not promise an apply', () => {
  const same = candidate({
    after: { text: '速度是 {{speed}} 次的 {{pct}}。', off: -0.5, numberDelay: 1.2, numberEffect: 'roll' },
    impact: { ...candidate().impact, voice: 'unchanged' },
  })
  assert.equal(helpers.editCandidateNoop(same), true)
  assert.equal(helpers.editCanApply(same, 7), false)
  assert.equal(helpers.editCandidateNoop(candidate()), false)
  assert.equal(helpers.editCandidateNoop(candidate({ impact: { ...candidate().impact, voice: 'replaced' } })), false)
})

test('the before/after text diff is compact and keeps the shared parts', () => {
  const diff = helpers.editTextDiff('速度是 12 次。', '速度是 13 次。')
  assert.equal(diff.same, false)
  assert.equal(diff.prefix, '速度是 1')
  assert.equal(diff.removed, '2')
  assert.equal(diff.added, '3')
  assert.equal(diff.suffix, ' 次。')
  assert.deepEqual(helpers.editTextDiff('一样', '一样'), { same: true, prefix: '一样', removed: '', added: '', suffix: '' })
})

test('changed timing fields are listed, unchanged ones are omitted', () => {
  const rows = helpers.editFieldChanges(candidate(), { hasNumber: true })
  assert.deepEqual(rows.map((row) => row.key), ['off', 'numberDelay', 'numberEffect'])
  assert.equal(rows[0].before, '-0.50 秒')
  assert.equal(rows[0].after, '-0.30 秒')
  assert.equal(rows[1].after, '0.50 秒')
  assert.equal(rows[2].before, '滚动入数')
  assert.equal(rows[2].after, '直接弹出')

  assert.deepEqual(helpers.editFieldChanges(candidate(), { hasNumber: false }).map((row) => row.key), ['off'])
})

test('impact rows stay honest about missing voice and unknown duration', () => {
  const missing = {
    voice: 'missing', subtitle: true, shots: [2, 3], reuseChapters: ['01'],
    deltaSec: null, numberReview: true,
  }
  const rows = helpers.editImpactRows(missing)
  const voice = rows.find((row) => row.key === 'voice')
  assert.match(voice.value, /静音占位/u)
  assert.equal(voice.tone, 'orange')
  assert.match(rows.find((row) => row.key === 'reuse').value, /预计可复用/u)
  assert.match(rows.find((row) => row.key === 'reuse').value, /出片时核对缓存/u)
  assert.match(rows.find((row) => row.key === 'reuse').value, /无法估算/u)
  assert.doesNotMatch(rows.find((row) => row.key === 'reuse').value, /提前|推迟|顺移/u)
  assert.match(rows.find((row) => row.key === 'delta').value, /未知/u)
  assert.match(rows.find((row) => row.key === 'number').value, /核对来源/u)
  assert.doesNotMatch(rows.find((row) => row.key === 'number').value, /有变化/u)
  assert.match(rows.find((row) => row.key === 'shots').value, /#2、#3/u)

  const known = helpers.editImpactRows({
    voice: 'replaced', subtitle: false, shots: [], reuseChapters: [],
    deltaSec: 0.4, numberReview: false,
  })
  assert.match(known.find((row) => row.key === 'voice').value, /新 WAV/u)
  assert.match(known.find((row) => row.key === 'reuse').value, /没有可复用章节/u)
  assert.match(known.find((row) => row.key === 'reuse').value, /后续章节预计推迟 0\.40 秒/u)
  assert.equal(known.find((row) => row.key === 'delta').value, '+0.40 秒')
  assert.equal(known.find((row) => row.key === 'number').value, '无变化')
})

test('impact copy separates a voice swap from a text change and names later-chapter movement', () => {
  const plan3 = {
    chapters: [
      { index: 0, name: '开场' },
      { index: 1, name: '实测' },
      { index: 2, name: '收束' },
    ],
  }
  const swap = candidate({
    chapterIndex: 1,
    before: { text: '同一句。' },
    after: { text: '同一句。' },
    impact: {
      voice: 'replaced', subtitle: true, shots: [6], reuseChapters: ['开场', '收束'],
      deltaSec: -0.8, numberReview: false,
    },
  })
  const swapRows = helpers.editImpactRows(swap.impact, swap, plan3)
  const swapVoice = swapRows.find((row) => row.key === 'voice').value
  assert.match(swapVoice, /预览使用新录音/u)
  assert.match(swapVoice, /采纳后替换原声/u)
  assert.match(swapVoice, /请核对/u)
  assert.doesNotMatch(swapVoice, /确认补配|需要补配/u)
  const swapSubtitle = swapRows.find((row) => row.key === 'subtitle').value
  assert.match(swapSubtitle, /文字不变/u)
  assert.match(swapSubtitle, /时间按新录音调整/u)
  assert.doesNotMatch(swapSubtitle, /新文字/u)
  const swapReuse = swapRows.find((row) => row.key === 'reuse').value
  assert.match(swapReuse, /预计可复用（开场、收束）/u)
  assert.match(swapReuse, /后续章节预计提前 0\.80 秒/u)
  assert.doesNotMatch(swapReuse, /顺移/u)
  assert.equal(swapRows.find((row) => row.key === 'delta').value, '-0.80 秒')

  // A WAV with the same duration moves nothing; say so instead of "顺移".
  const equalSwap = candidate({
    chapterIndex: 1,
    before: { text: '同一句。' },
    after: { text: '同一句。' },
    impact: { ...swap.impact, deltaSec: 0 },
  })
  const equalRows = helpers.editImpactRows(equalSwap.impact, equalSwap, plan3)
  assert.equal(equalRows.find((row) => row.key === 'subtitle').value, '文字不变；时间不变')
  assert.match(equalRows.find((row) => row.key === 'reuse').value, /后续章节时间不变/u)
  assert.doesNotMatch(equalRows.find((row) => row.key === 'reuse').value, /提前|推迟|顺移/u)

  // The last chapter has no later chapter to move; do not promise one.
  const last = candidate({
    chapterIndex: 2,
    before: { text: '同一句。' },
    after: { text: '同一句。' },
    impact: { ...swap.impact, reuseChapters: ['开场', '实测'] },
  })
  const lastReuse = helpers.editImpactRows(last.impact, last, plan3)
    .find((row) => row.key === 'reuse').value
  assert.match(lastReuse, /预计可复用（开场、实测）/u)
  assert.doesNotMatch(lastReuse, /后续章节|提前|推迟|顺移/u)

  // A real rewrite keeps the normal subtitle warning and a positive shift.
  const rewritten = candidate({
    chapterIndex: 0,
    before: { text: '旧句。' },
    after: { text: '新句。' },
    impact: {
      voice: 'replaced', subtitle: true, shots: [2], reuseChapters: ['实测', '收束'],
      deltaSec: 1.25, numberReview: true,
    },
  })
  const rewrittenRows = helpers.editImpactRows(rewritten.impact, rewritten, plan3)
  assert.match(rewrittenRows.find((row) => row.key === 'subtitle').value, /会随新文字更新/u)
  assert.match(rewrittenRows.find((row) => row.key === 'reuse').value, /后续章节预计推迟 1\.25 秒/u)

  // Unknown duration names no amount; a missing voice still says "占位".
  const missingVoice = candidate({
    chapterIndex: 1,
    before: { text: '旧句。' },
    after: { text: '新句。' },
    impact: {
      voice: 'missing', subtitle: true, shots: [], reuseChapters: ['开场', '收束'],
      deltaSec: null, numberReview: false,
    },
  })
  const missingRows = helpers.editImpactRows(missingVoice.impact, missingVoice, plan3)
  assert.match(missingRows.find((row) => row.key === 'voice').value, /静音占位/u)
  assert.match(missingRows.find((row) => row.key === 'subtitle').value, /会随新文字更新/u)
  assert.match(missingRows.find((row) => row.key === 'reuse').value, /缺配音，后续章节时间暂无法估算/u)
  assert.doesNotMatch(missingRows.find((row) => row.key === 'reuse').value, /提前|推迟|顺移/u)
  assert.match(missingRows.find((row) => row.key === 'delta').value, /未知/u)

  // A timing-only edit with unchanged text must not claim the words changed.
  const timingOnly = candidate({
    chapterIndex: 1,
    before: { text: '同一句。', off: -0.5 },
    after: { text: '同一句。', off: -0.3 },
    impact: {
      voice: 'unchanged', subtitle: false, shots: [3], reuseChapters: ['开场', '收束'],
      deltaSec: 0, numberReview: false,
    },
  })
  const timingRows = helpers.editImpactRows(timingOnly.impact, timingOnly, plan3)
  assert.equal(timingRows.find((row) => row.key === 'subtitle').value, '文字不变')
  assert.doesNotMatch(timingRows.find((row) => row.key === 'subtitle').value, /新文字/u)
  assert.match(timingRows.find((row) => row.key === 'reuse').value, /后续章节时间不变/u)
  assert.equal(timingRows.find((row) => row.key === 'delta').value, '0.00 秒')
})

test('preview and apply language never lets old audio stand in for a new line', () => {
  assert.match(helpers.editPreviewNotice({ voice: 'missing' }), /静音占位/u)
  assert.match(helpers.editPreviewNotice({ voice: 'missing' }), /旧配音顶替/u)
  assert.match(helpers.editPreviewNotice({ voice: 'missing' }), /可自行补录/u)
  assert.match(helpers.editPreviewNotice({ voice: 'missing' }), /云端配音费用待确认/u)
  assert.doesNotMatch(helpers.editPreviewNotice({ voice: 'missing' }), /会产生费用|必须补配/u)
  assert.match(helpers.editPreviewNotice({ voice: 'replaced' }), /新 WAV/u)
  assert.match(helpers.editPreviewNotice({ voice: 'unchanged' }), /现有配音/u)
  assert.match(helpers.editPreviewNotice({ voice: 'unchanged' }), /不产生费用/u)

  const appliedMissing = helpers.editApplyNotice(candidate({ impact: { ...candidate().impact, voice: 'missing' } }))
  assert.match(appliedMissing, /可自行补录/u)
  assert.match(appliedMissing, /云端配音费用待确认/u)
  assert.match(appliedMissing, /旧配音不会顶替/u)
  assert.match(appliedMissing, /重新核对来源/u)
  assert.doesNotMatch(appliedMissing, /必须补配|会产生费用/u)

  const appliedReplaced = helpers.editApplyNotice(candidate({
    impact: { ...candidate().impact, voice: 'replaced', numberReview: false },
  }))
  assert.match(appliedReplaced, /新 WAV/u)
  assert.match(appliedReplaced, /确认/u)
  assert.doesNotMatch(appliedReplaced, /必须补配/u)
})

test('the voice picker rejects non-WAV, empty and oversized files', () => {
  assert.equal(helpers.editFileError({ name: 'line.wav', size: 1000 }), '')
  assert.match(helpers.editFileError({ name: 'line.mp3', size: 1000 }), /\.wav/u)
  assert.match(helpers.editFileError({ name: 'line.wav', size: 0 }), /空的/u)
  assert.match(helpers.editFileError({ name: 'line.wav', size: 21 * 1024 * 1024 }), /20 MB/u)
})

test('clip helpers normalise the video preview protocol', () => {
  assert.equal(helpers.editClipUrl({ mediaType: 'video/mp4', data: 'AAAA' }), 'data:video/mp4;base64,AAAA')
  assert.equal(helpers.editClipUrl({ data: 'AAAA' }), 'data:audio/wav;base64,AAAA')
  assert.equal(helpers.editClipUrl({ data: '' }), '')
  assert.equal(helpers.editClipUrl(null), '')

  assert.equal(helpers.editRunActive({ status: 'queued' }), true)
  assert.equal(helpers.editRunActive({ status: 'running' }), true)
  assert.equal(helpers.editRunActive({ status: 'succeeded' }), false)
  assert.equal(helpers.editRunActive(null), false)
  assert.equal(helpers.editRunLabel({ status: 'running', phase: 'mix' }), '预览中 · mix')
})

test('a candidate is tied to its line, never to whichever sentence happens to be open', () => {
  assert.equal(helpers.editCandidateMatches(candidate(), { lineId: 'l-b1' }), true)
  assert.equal(helpers.editCandidateMatches(candidate(), { lineId: 'l-b2' }), false)
  assert.equal(helpers.editCandidateMatches(null, { lineId: 'l-b1' }), false)
  assert.equal(helpers.editNumber('', 0.18), 0.18)
  assert.equal(helpers.editNumber('0.4', 0), 0.4)
  assert.equal(helpers.editNumber('no', 2), 2)
})

test('the undo button follows the revision the apply actually wrote', () => {
  assert.equal(helpers.editLiveRevision(7, null), 7)
  assert.equal(helpers.editLiveRevision(7, 8), 8, 'the apply response leads until the page catches up')
  assert.equal(helpers.editLiveRevision(8, 7), 8, 'a stale confirmation never moves the revision backwards')
  assert.equal(helpers.editLiveRevision(null, null), null, 'no known revision stays unknown')

  const updating = helpers.editUndoView({
    undo: { id: 'undo-1', revision: 8 }, revision: 8, updating: true,
  })
  assert.equal(updating.label, '更新中…')
  assert.equal(updating.disabled, true)
  assert.equal(updating.fresh, false, 'an in-flight refresh is not a real expiry')

  const fresh = helpers.editUndoView({ undo: { id: 'undo-1', revision: 8 }, revision: 8 })
  assert.equal(fresh.fresh, true)
  assert.equal(fresh.disabled, false)
  assert.equal(fresh.label, '撤回上一处改稿')

  const expired = helpers.editUndoView({ undo: { id: 'undo-1', revision: 7 }, revision: 8 })
  assert.equal(expired.fresh, false)
  assert.equal(expired.disabled, true)
  assert.equal(expired.label, '撤回已失效')
  assert.match(expired.hint, /当前版本 r8/u)
  assert.doesNotMatch(expired.hint, /r7/u, 'the hint names the revision the server confirmed')

  const blocked = helpers.editUndoView({
    undo: { id: 'undo-1', revision: 8 }, revision: 8, candidate: candidate(),
  })
  assert.equal(blocked.fresh, false)
  assert.equal(blocked.label, '先处理当前候选')
})

test('apply binds the response undo and revision before refreshing the page', () => {
  const apply = source.slice(
    source.indexOf('      const applyNow = async () => {'),
    source.indexOf('      const undoNow = async () => {'),
  )
  assert.ok(apply.length > 0)
  assert.match(apply, /const result = await api\('applyEdit'/u)
  assert.match(apply, /result && result\.episode && result\.episode\.revision/u)
  assert.match(apply, /result && result\.undo/u)
  assert.match(apply, /undo: appliedUndo/u)
  assert.doesNotMatch(apply, /undo: state\.undo/u,
    'the pre-apply undo snapshot must never be published as this apply undo')
  assert.match(apply, /latestRevision > appliedRevision/u, 'a later version is detected from the refreshed episode')
  assert.match(apply, /撤回已被后续版本覆盖/u)
  assert.match(apply, /读取最新改稿状态失败/u, 'a failed follow-up read keeps the bound undo and says so')
  assert.match(source, /'data-edit-updating': 'true'/u)
  assert.match(source, /editUndoView\(\{/u)

  const undo = source.slice(
    source.indexOf('      const undoNow = async () => {'),
    source.indexOf('      const discardNow = async () => {'),
  )
  assert.match(undo, /expectedRevision: liveRevision/u)
  assert.match(undo, /result && result\.episode && result\.episode\.revision/u)
})

test('the staged summary card shows a stale candidate as unapplyable', () => {
  const cardStart = source.indexOf('    function EditStateCard(')
  const cardEnd = source.indexOf('    /* multi-evidence helpers', cardStart)
  assert.ok(cardStart >= 0 && cardEnd > cardStart)
  const h = (type, props, ...children) => ({ type, props: props || {}, children })
  const Chip = (props) => h('span', { className: 'rf-chip' }, props.children)
  const React = { useState: (initial) => [initial, () => {}] }
  const Card = new Function(
    'h', 'React', 'Chip', 'editLineLabel', 'editExcerpt', 'editFresh', 'editUndoAvailable', 'editUndoLabel', 'editCandidateNoop',
    `${source.slice(cardStart, cardEnd)} return EditStateCard;`,
  )(
    h, React, Chip,
    helpers.editLineLabel, helpers.editExcerpt, helpers.editFresh,
    helpers.editUndoAvailable, helpers.editUndoLabel, helpers.editCandidateNoop,
  )

  const textOf = (node) => {
    if (typeof node === 'string') return node
    if (Array.isArray(node)) return node.map(textOf).join('')
    return (node?.children || []).map(textOf).join('')
  }

  const stale = Card({
    plan, episode: { revision: 9 }, candidate: candidate(), undo: null, busy: false,
    onContinue: () => {}, onDiscard: () => {}, onUndo: () => {},
  })
  assert.match(textOf(stale), /已过期/u)
  assert.match(textOf(stale), /不能直接采纳/u)
  assert.match(textOf(stale), /第 02 章「实测」 · 第 1 句/u)

  const current = Card({
    plan, episode: { revision: 7 }, candidate: candidate(),
    undo: { id: 'undo-1', revision: 7, lineId: 'l-b1' }, busy: false,
    onContinue: () => {}, onDiscard: () => {}, onUndo: () => {},
  })
  assert.match(textOf(current), /先处理当前候选/u)
  const undoButton = JSON.stringify(current, (key, value) => (typeof value === 'function' ? undefined : value))
  assert.match(undoButton, /"disabled":true/u, 'undo is disabled while a candidate exists')
})

test('both the script and storyboard expose a per-sentence way into the editor', () => {
  for (const needle of [
    "'data-edit-launcher': 'true'",
    "'data-edit-open': 'true'",
    'SentencePicker',
    "'data-edit-line': row.stableId",
    "'data-edit-shot': shot.index",
    "'data-editing': editingLineId",
    'onEditLine: openEditLine',
    "onClick: () => onEditLine(row.stableId, null)",
    "onClick: () => onEditLine(shot.line, shot.index)",
    '改稿与节奏',
  ]) {
    assert.ok(source.includes(needle), `client should contain ${needle}`)
  }
})

test('opening reads editState and video playback stays visible', () => {
  assert.match(source, /editLoadOpen\(api, episodeId, plan, target\)/u)
  assert.doesNotMatch(source, /const staged = await api\('stageEdit', request\)/u,
    'opening must not stage a baseline candidate')
  assert.doesNotMatch(source, /window\.Audio|h\('audio', \{ controls: true, src: clips/u,
    'preview clips are visible video, not hidden audio')
  assert.match(source, /h\('video', \{\s*\n\s*ref: beforeVideo, controls: true, playsInline: true/u)
  assert.match(source, /'data-edit-clip': 'before'/u)
  assert.match(source, /'data-edit-clip': 'after'/u)

  for (const call of [
    /api\('editState', \{ id: episodeId \}\)/u,
    /api\('stageEdit', payload\)/u,
    /api\('previewEdit', \{ id: episodeId, expectedRevision: revision, candidateId: current\.id \}\)/u,
    /api\('editClip', \{ id: episodeId, candidateId, side \}\)/u,
    /api\('applyEdit', \{ id: episodeId, expectedRevision: revision, candidateId: current\.id \}\)/u,
    /api\('discardEdit', \{ id: episodeId, expectedRevision: revision, candidateId: current\.id \}\)/u,
    /api\('undoEdit', \{ id: episodeId, expectedRevision: liveRevision, undoId: targetUndo\.id \}\)/u,
  ]) assert.match(source, call)
  assert.match(source, /previousCandidateId/u)
  assert.match(source, /reuseVoiceFrom/u)
})

test('a stale candidate cannot be previewed or applied', () => {
  assert.match(source, /if \(!editFresh\(current, revision\)\) \{/u)
  assert.match(source, /这处候选已过期，不能预览；请先刷新本期。/u)
  assert.match(source, /const canApply = Boolean\(editCanApply\(candidate, revision, \{/u)
  assert.match(source, /'data-edit-stale': 'true'/u)
  assert.match(source, /刷新本期并重新开始/u)
})

test('unstaged drafts and staged candidates survive the right transitions', () => {
  assert.match(source, /window\.addEventListener\('beforeunload', warn\)/u)
  assert.match(source, /这句还有没暂存的输入/u)
  assert.match(source, /放弃未暂存改动并离开/u)
  assert.match(source, /每期同时只保留一个候选/u)
  assert.match(source, /已经暂存的候选和已采纳内容会保留/u)
  assert.match(source, /editFormDirty\(form, state\.candidate, baseline\)/u,
    'draft and candidate dirtiness share one guard')
  // The editor has exactly two scoped browser stores: the position the product
  // asks for and a short-lived preview reattach marker. Both keep ids and a
  // revision; neither stores text, WAV data or a path.
  assert.match(source, /EDIT_POSITION_STORAGE_KEY = 'lwb\.review-film\.edit-position\.v1'/u)
  assert.equal((source.match(/localStorage/gu) || []).length, 1,
    'the editor reaches browser storage only through the scoped position helper')
  assert.match(source, /EDIT_PREVIEW_REATTACH_KEY = 'lwb\.review-film\.edit-preview-reattach\.v1'/u)
  assert.equal((source.match(/sessionStorage/gu) || []).length, 1,
    'the preview marker is the only session storage and stays behind its helper')
  assert.doesNotMatch(source, /indexedDB/u)
  assert.match(source, /registry\.byEpisode\[episodeId\] = \{ revision, lineId, shotIndex \}/u)
  assert.doesNotMatch(source, /byEpisode\[episodeId\] = \{[^}]*(scriptText|voiceData|text)/u,
    'draft text and WAV data never enter position storage')
  assert.doesNotMatch(source, /candidateId,[^}]*\b(text|voiceData|path)\b/u,
    'the reattach marker never writes the sentence, WAV or a path')
})

test('the panel states the local-preview cost and the missing-voice rules', () => {
  for (const needle of [
    '本地预览只在本机生成，不调用云端模型，不产生费用。',
    '可自行补录，云端配音费用待确认。',
    '预览用与原句等长的静音占位并标注',
    '旧配音不会顶替新句子',
    '不要假定数值已改',
    '改前（含衔接）',
    '改后（含衔接）',
    '连续播放前后（含衔接）',
  ]) {
    assert.ok(source.includes(needle), `client should contain ${needle}`)
  }
})