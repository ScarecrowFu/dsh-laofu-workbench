// A long local render can outlive the page that started it. When the host
// remounts the editor, the panel must reconnect to the pack's own run instead
// of silently dropping back to the summary and letting the creator start a
// second preview. These tests cover the recovery rule and the copy that tells
// the creator what a reused chapter and a missing voice actually mean.
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'

const source = await readFile(new URL('../client.js', import.meta.url), 'utf8')

const helperStart = source.indexOf('    /* sentence edit helpers: pure, no React or DOM. */')
const helperEnd = source.indexOf('    function EditStateCard(', helperStart)
assert.ok(helperStart >= 0 && helperEnd > helperStart, 'the pure edit helpers must stay extractable')

const helpers = new Function(`${source.slice(helperStart, helperEnd)}
  return {
    editRunActive, editCandidateMatches, editResumeFor, editImpactRows,
    editPreviewNotice, editApplyNotice,
    editPreviewReattachStorage, editPreviewReattachRecord, editPreviewReattachWrite,
    editPreviewReattachRead, editPreviewReattachClear, editPreviewReattachFor,
    EDIT_PREVIEW_REATTACH_KEY, EDIT_PREVIEW_REATTACH_TTL_MS,
  };`)()

const lineId = 'l-b1'
const episodeId = 'ep-01'
const revision = 7
const candidate = {
  id: '22222222-2222-4222-8222-222222222222',
  baseRevision: revision,
  lineId,
  shotIndex: 3,
  before: { text: '旧句。' },
  after: { text: '新句。' },
  impact: { voice: 'missing', subtitle: true, shots: [], reuseChapters: ['01'], deltaSec: null, numberReview: true },
  preview: null,
}

function run(overrides = {}) {
  return {
    id: 'run-1',
    kind: 'edit-preview',
    episodeId,
    status: 'running',
    phase: 'preview',
    createdAt: '2026-12-18T02:00:00.000Z',
    ...overrides,
  }
}

function createStorage() {
  const values = new Map()
  return {
    getItem(key) { return values.has(key) ? values.get(key) : null },
    setItem(key, value) { values.set(key, String(value)) },
    removeItem(key) { values.delete(key) },
  }
}

function record(overrides = {}) {
  return helpers.editPreviewReattachRecord({
    episodeId,
    revision,
    candidate,
    runId: 'run-1',
    at: 1_000,
    ...overrides,
  })
}

test('an active preview is reattached to its current candidate, not restarted', () => {
  const found = helpers.editResumeFor({
    runs: [run()],
    state: { candidate },
    episodeId,
    revision,
  })
  assert.ok(found)
  assert.equal(found.run.id, 'run-1')
  assert.equal(found.run.candidateId, candidate.id, 'the page must poll the candidate it belongs to')
  assert.equal(found.candidate.lineId, lineId)
  assert.equal(helpers.editRunActive(found.run), true)
})

test('queued, cancelling and newest runs qualify; other tasks never do', () => {
  for (const status of ['queued', 'running', 'cancelling']) {
    const found = helpers.editResumeFor({
      runs: [run({ status })], state: { candidate }, episodeId, revision,
    })
    assert.ok(found, `${status} preview should be recovered`)
  }
  for (const status of ['succeeded', 'failed', 'cancelled']) {
    assert.equal(helpers.editResumeFor({
      runs: [run({ status })], state: { candidate }, episodeId, revision,
    }), null, `${status} is not an in-flight render`)
  }
  assert.equal(helpers.editResumeFor({
    runs: [run({ kind: 'produce' }), run({ kind: 'preview' })],
    state: { candidate }, episodeId, revision,
  }), null)
})

test('another episode or an older revision cannot reopen this sentence', () => {
  assert.equal(helpers.editResumeFor({
    runs: [run({ episodeId: 'ep-02' })], state: { candidate }, episodeId, revision,
  }), null)
  assert.equal(helpers.editResumeFor({
    runs: [run()], state: { candidate: { ...candidate, baseRevision: revision - 1 } }, episodeId, revision,
  }), null)
  assert.equal(helpers.editResumeFor({
    runs: [run()], state: { candidate: null }, episodeId, revision,
  }), null)
})

test('a finished preview stays on the candidate and is reopened without a new run', () => {
  const done = { ...candidate, preview: { before: { start: 1, duration: 2 }, after: { start: 1, duration: 2.2 } } }
  assert.equal(helpers.editResumeFor({
    runs: [run({ status: 'succeeded' })], state: { candidate: done }, episodeId, revision,
  }), null, 'a finished run is not polled again')
  assert.ok(source.includes("api('listRuns', { id: episodeId })"), 'recovery reads this episode runs')
  assert.ok(source.includes('editResumeFor({ runs, state, episodeId, revision: detail.episode.revision })'),
    'recovery joins runs with the current edit state and revision')
  assert.ok(source.includes("if (restored && restored.preview)"), 'opening a finished candidate loads its clips')
  assert.match(source, /else if \(restored && !resumeRun\)/u,
    'a panel-only remount can look up its own episode runs')
  assert.match(source, /const runs = await api\('listRuns', \{ id: episodeId \}\)\.catch\(\(\) => \[\]\)/u)
  assert.match(source, /editResumeFor\(\{ runs, state: \{ candidate: restored \}, episodeId, revision \}\)/u,
    'the panel rechecks the candidate and revision before reattaching')
  assert.ok(source.includes('resumeRun: editResume && editResume.episodeId === episodeId'),
    'only the current episode may hand a run to the panel')
  assert.ok(source.includes('setEditResume(null)'), 'switching episodes clears the reattached run')
  assert.ok(source.includes('editPreviewReattachFor({'),
    'the page reconnect uses the explicit preview intent, including a finished run')
  assert.ok(source.includes('editPreviewReattachRead(storage)'),
    'the page reads only the short-lived preview marker')

  const recovery = source.slice(
    source.indexOf('// A preview is a page-level intent'),
    source.indexOf('}, [api, episodeId, detail, editTarget]);'),
  )
  assert.ok(recovery.length > 0)
  assert.doesNotMatch(recovery, /previewEdit|stageEdit|applyEdit/u,
    'recovery is read-only: it never starts or commits a preview')
})

test('the preview marker is metadata only and expires quickly', () => {
  const stored = record({ candidate: { ...candidate, after: { text: '不要写入浏览器的正文。' } } })
  assert.deepEqual(stored, {
    v: 1,
    episodeId,
    candidateId: candidate.id,
    lineId,
    shotIndex: 3,
    baseRevision: revision,
    runId: 'run-1',
    at: 1_000,
  })
  assert.equal(JSON.stringify(stored).includes('不要写入浏览器的正文。'), false)
  assert.equal(JSON.stringify(stored).includes('path'), false)

  const storage = createStorage()
  assert.equal(helpers.editPreviewReattachWrite(storage, stored), true)
  assert.deepEqual(helpers.editPreviewReattachRead(storage, 2_000), stored)
  assert.equal(helpers.editPreviewReattachRead(storage, 2_000 + helpers.EDIT_PREVIEW_REATTACH_TTL_MS + 1), null)
  assert.equal(storage.getItem(helpers.EDIT_PREVIEW_REATTACH_KEY), null, 'an expired record is removed')

  assert.equal(helpers.editPreviewReattachRead(createStorage(), 1_000), null, 'no marker means no reconnect')
})

test('only the same current candidate and revision may reopen the preview', () => {
  const done = { ...candidate, preview: { before: { start: 1, duration: 2 }, after: { start: 1, duration: 2.2 } } }
  const stored = record()
  assert.deepEqual(helpers.editPreviewReattachFor({
    record: stored, state: { candidate: done }, runs: [run({ status: 'succeeded' })], episodeId, revision,
  }), {
    candidate: done, run: null, lineId, shotIndex: 3,
  }, 'a run that already finished still reopens and loads stored clips')

  assert.equal(helpers.editPreviewReattachFor({
    record: null, state: { candidate: done }, runs: [run()], episodeId, revision,
  }), null, 'an ordinary staged edit has no intent and never auto-expands')
  assert.equal(helpers.editPreviewReattachFor({
    record: stored, state: { candidate: done }, runs: [run()], episodeId: 'ep-02', revision,
  }), null, 'another episode never reopens')
  assert.equal(helpers.editPreviewReattachFor({
    record: stored, state: { candidate: { ...done, id: 'other' } }, runs: [run()], episodeId, revision,
  }), null, 'a replaced candidate never reopens')
  assert.equal(helpers.editPreviewReattachFor({
    record: stored, state: { candidate: { ...done, baseRevision: revision - 1 } }, runs: [run()], episodeId, revision,
  }), null, 'an expired candidate never reopens')
})

test('an active run still reattaches, but a dead run without clips does not', () => {
  const active = helpers.editResumeFor({
    runs: [run()], state: { candidate }, episodeId, revision,
  })
  const stored = record()
  const reattached = helpers.editPreviewReattachFor({
    record: stored, found: active, state: { candidate }, runs: [run()], episodeId, revision,
  })
  assert.equal(reattached.run.id, 'run-1')
  assert.equal(reattached.run.candidateId, candidate.id)
  assert.equal(reattached.candidate.lineId, lineId)

  assert.equal(helpers.editPreviewReattachFor({
    record: stored, state: { candidate }, runs: [run({ status: 'succeeded' })], episodeId, revision,
  }), null, 'a finished run without stored clips cannot reopen')
  for (const status of ['failed', 'cancelled']) {
    assert.equal(helpers.editPreviewReattachFor({
      record: stored, state: { candidate }, runs: [run({ status })], episodeId, revision,
    }), null, `${status} previews are dismissed, not reopened`)
  }
})

test('malformed or hostile intent records are ignored and removed', () => {
  const storage = createStorage()
  storage.setItem(helpers.EDIT_PREVIEW_REATTACH_KEY, JSON.stringify({
    v: 1,
    episodeId: '__proto__',
    candidateId: candidate.id,
    lineId,
    shotIndex: 3,
    baseRevision: revision,
    runId: 'run-1',
    at: 1_000,
    text: '不能写入的正文',
    path: '/tmp/cannot-store',
  }))
  assert.equal(helpers.editPreviewReattachRead(storage, 2_000), null)
  assert.equal(storage.getItem(helpers.EDIT_PREVIEW_REATTACH_KEY), null)

  storage.setItem(helpers.EDIT_PREVIEW_REATTACH_KEY, JSON.stringify({ v: 2 }))
  assert.equal(helpers.editPreviewReattachRead(storage, 2_000), null)

  storage.setItem(helpers.EDIT_PREVIEW_REATTACH_KEY, '{not-json')
  assert.equal(helpers.editPreviewReattachRead(storage, 2_000), null)
})

test('manual close, episode switch and a new candidate clear the intent', () => {
  const storage = createStorage()
  helpers.editPreviewReattachWrite(storage, record())
  assert.ok(helpers.editPreviewReattachRead(storage, 2_000))
  assert.equal(helpers.editPreviewReattachClear(storage), true)
  assert.equal(helpers.editPreviewReattachRead(storage, 2_000), null)

  assert.match(source, /onClose: \(\) => \{[\s\S]*?editPreviewReattachClear\(editPreviewReattachStorage\(\)\)/u,
    'closing the editor retires the reconnect intent')
  assert.match(source, /editPreviewReattachClear\(editPreviewReattachStorage\(\)\);\s*setEditTarget\(null\);/u,
    'switching episode or page retires the reconnect intent')
})

test('reuse, missing-voice and number wording stays conditional', () => {
  const rows = helpers.editImpactRows(candidate.impact)
  const reuse = rows.find((row) => row.key === 'reuse')
  assert.match(reuse.value, /预计可复用/u)
  assert.match(reuse.value, /出片时核对缓存/u)
  const number = rows.find((row) => row.key === 'number')
  assert.match(number.value, /重新核对来源/u)
  assert.doesNotMatch(number.value, /有变化/u, 'the UI must not assume a numeric value changed')

  const missing = helpers.editPreviewNotice({ voice: 'missing' })
  assert.match(missing, /可自行补录/u)
  assert.match(missing, /云端配音费用待确认/u)
  assert.doesNotMatch(missing, /会产生费用|必须补配/u)

  const applied = helpers.editApplyNotice({ ...candidate, impact: candidate.impact })
  assert.match(applied, /可自行补录/u)
  assert.match(applied, /云端配音费用待确认/u)
  assert.match(applied, /重新核对来源/u)
  assert.doesNotMatch(applied, /会产生费用|必须补配/u)
})