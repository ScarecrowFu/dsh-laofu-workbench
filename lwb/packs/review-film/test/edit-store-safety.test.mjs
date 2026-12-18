import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import ReviewFilmStore from '../store.mjs'
import ReviewFilmRuns from '../runs.mjs'
import { ReviewFilmGateway } from '../gateway.mjs'
import { encodeWav } from '../engine/timeline.mjs'
import { buildEditCandidate } from '../engine/edit.mjs'

const SCRIPT = `### 第一章
[a] 第一部分先看界面。
[b] 这里给出 42% 的结论。
### 第二章
[c] 第二部分给出总结。
### 第三章
[d] 第三部分收尾。
`

const STORYBOARD = {
  shots: [
    { line: 'a', layout: '全屏', sources: [{ id: '素材A' }] },
    { line: 'b', layout: '全屏', sources: [{ id: '素材B' }], number: '42', off: 0.4, numberDelay: 0.18, numberEffect: 'roll' },
    { line: 'c', layout: '全屏', sources: [{ id: '素材A' }] },
    { line: 'd', layout: '全屏', sources: [{ id: '素材A' }] },
  ],
}

const ASSETS = {
  素材A: { file: 'media/a.mp4', title: 'A', marks: {} },
  素材B: { file: 'media/b.mp4', title: 'B', marks: {} },
}

function tone(seconds, frequency = 440) {
  const rate = 24_000
  const samples = new Int16Array(Math.round(seconds * rate))
  for (let index = 0; index < samples.length; index += 1) {
    samples[index] = Math.round(Math.sin(2 * Math.PI * frequency * index / rate) * 4000)
  }
  return encodeWav(samples, rate)
}

async function setup(t) {
  const root = await mkdtemp(join(tmpdir(), 'rf-edit-safety-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const store = await new ReviewFilmStore(root).init()
  const created = await store.create('改稿安全测试')
  let revision = (await store.readProject(created.id)).episode.revision
  revision = (await store.saveScript(created.id, SCRIPT, revision)).revision
  revision = (await store.saveAssets(created.id, JSON.stringify(ASSETS, null, 2), revision)).revision
  revision = (await store.saveStoryboard(created.id, JSON.stringify(STORYBOARD, null, 2), revision)).revision
  revision = (await store.updateNumbers(created.id, { b: { kind: 'stat', source: '实测' } }, revision)).revision
  const dir = store.episodeDir(created.id)
  await mkdir(join(dir, 'voice'), { recursive: true, mode: 0o700 })
  const oldVoice = tone(0.5, 330)
  await writeFile(join(dir, 'voice', 'b.wav'), oldVoice, { mode: 0o600 })
  await writeFile(join(dir, 'voice', 'words.json'), JSON.stringify({ b: [{ w: '这', t: 0 }] }), { mode: 0o600 })

  const runs = await new ReviewFilmRuns({ workspacePath: root, background: (promise) => promise }).init()
  const context = { workspacePath: root }
  const scope = {
    request: (operation) => operation(context),
    context: async () => context,
    signal: undefined,
    fetch: async () => { throw new Error('no network in this test') },
  }
  const gateway = Object.create(ReviewFilmGateway.prototype)
  gateway.ctx = {
    reviewFilmScope: scope,
    reviewFilmStore: store,
    reviewFilmRuns: runs,
    reviewFilmDoctor: async () => ({}),
  }
  gateway.editPreviewRenderer = async () => async ({ candidate, outputDir }) => {
    await mkdir(outputDir, { recursive: true })
    await writeFile(join(outputDir, 'before.mp4'), Buffer.from('before'))
    await writeFile(join(outputDir, 'after.mp4'), Buffer.from(`after-${candidate.id}`))
    return { before: { start: 0, duration: 1 }, after: { start: 0, duration: 1 } }
  }
  return { root, store, gateway, id: created.id, revision: Number(revision), dir, oldVoice }
}

async function stage(store, id, revision, request, options) {
  const built = await buildEditCandidate({ project: await store.readProject(id), request })
  const candidate = await store.stageEditCandidate(id, revision, built.candidate, built.voiceBytes, options)
  return candidate
}

async function previewAndWait(gateway, id, revision, candidateId) {
  const run = await gateway.previewEdit({ id, expectedRevision: revision, candidateId })
  for (let attempt = 0; attempt < 200; attempt += 1) {
    const status = await gateway.runStatus({ runId: run.id })
    if (!['queued', 'running', 'cancelling'].includes(status.status)) {
      assert.equal(status.status, 'succeeded', status.error || '')
      return status
    }
    await new Promise((resolve) => setTimeout(resolve, 5))
  }
  throw new Error('preview did not finish')
}

test('impact lists only this chapter\'s shots and every untouched chapter can be reused', async (t) => {
  const { store, id, dir, revision } = await setup(t)
  await writeFile(join(dir, 'voice', 'a.wav'), tone(0.5))
  const byText = await buildEditCandidate({
    project: await store.readProject(id),
    request: { lineId: 'b', text: '这里给出 42% 的新结论。', voiceData: tone(0.8).toString('base64') },
  })
  assert.deepEqual(byText.candidate.impact.shots, [2])
  assert.deepEqual(byText.candidate.impact.reuseChapters, ['第二章', '第三章'])

  const noVoice = await buildEditCandidate({
    project: await store.readProject(id),
    request: { lineId: 'a', text: '改过的第一句。' },
  })
  assert.deepEqual(noVoice.candidate.impact.shots, [1, 2], 'an unknown new duration shifts later sentences in the chapter')

  const sameDuration = await buildEditCandidate({
    project: await store.readProject(id),
    request: { lineId: 'a', text: '改过的第一句。', voiceData: tone(0.5).toString('base64') },
  })
  assert.equal(sameDuration.candidate.impact.deltaSec, 0)
  assert.deepEqual(sameDuration.candidate.impact.shots, [1], 'an equal duration only re-renders the edited sentence')

  const byOff = await buildEditCandidate({
    project: await store.readProject(id),
    request: { lineId: 'b', shotIndex: 2, off: 0.9 },
  })
  assert.deepEqual(byOff.candidate.impact.shots, [1, 2], 'moving a shot start also changes the previous shot end')
  assert.deepEqual(byOff.candidate.impact.reuseChapters, ['第二章', '第三章'])

  const byNumber = await buildEditCandidate({
    project: await store.readProject(id),
    request: { lineId: 'b', shotIndex: 2, numberDelay: 0.5 },
  })
  assert.deepEqual(byNumber.candidate.impact.shots, [2], 'a pure number change redraws only the selected shot')
  assert.equal(byNumber.candidate.impact.subtitle, false)
  assert.deepEqual(byNumber.candidate.impact.reuseChapters, ['第二章', '第三章'])
})

test('preview progress mentions the silence placeholder only for a text change without a new WAV', async (t) => {
  const { gateway, id, revision } = await setup(t)
  const shotOnly = await gateway.stageEdit({
    id, expectedRevision: revision, lineId: 'b', shotIndex: 2, off: 0.7,
  })
  const shotRun = await previewAndWait(gateway, id, revision, shotOnly.candidate.id)
  const shotLabels = shotRun.progress.map((item) => item.label ?? '').join(' ')
  assert.doesNotMatch(shotLabels, /静音|补配/u)

  const textOnly = await gateway.stageEdit({
    id,
    expectedRevision: revision,
    lineId: 'b',
    text: '这里给出 55% 的结论。',
    previousCandidateId: shotOnly.candidate.id,
  })
  const textRun = await previewAndWait(gateway, id, revision, textOnly.candidate.id)
  const textLabels = textRun.progress.map((item) => item.label ?? '').join(' ')
  assert.match(textLabels, /静音/u)
  assert.match(textLabels, /补配/u)
})

test('a voice upload between the editor baseline and staging rejects the stage', async (t) => {
  const { store, id, dir, revision } = await setup(t)
  const baseline = await store.readEditSource(id, 'b')
  const uploaded = tone(0.7, 520)
  await store.saveVoice(id, 'b', uploaded)
  const built = await buildEditCandidate({
    project: await store.readProject(id),
    request: { lineId: 'b', text: '这里给出 52% 的结论。' },
  })
  await assert.rejects(
    store.stageEditCandidate(id, revision, built.candidate, null, { expectedSource: baseline }),
    { code: 'EDIT_SOURCE_CHANGED' },
  )
  assert.deepEqual(await readFile(join(dir, 'voice', 'b.wav')), uploaded)
  assert.equal((await store.readEditState(id)).candidate, null)
})

test('a corrupt word-timing file stops staging instead of being silently emptied', async (t) => {
  const { store, id, dir, revision } = await setup(t)
  await writeFile(join(dir, 'voice', 'words.json'), '{broken')
  const built = await buildEditCandidate({
    project: await store.readProject(id),
    request: { lineId: 'b', text: '这里给出 51% 的结论。' },
  })
  await assert.rejects(
    store.stageEditCandidate(id, revision, built.candidate, null),
    { code: 'EDIT_SOURCE_CORRUPT' },
  )
  assert.equal(await readFile(join(dir, 'voice', 'words.json'), 'utf8'), '{broken')
})

test('staging refuses to replace a candidate unless the compare-and-swap id matches', async (t) => {
  const { store, id, revision } = await setup(t)
  const first = await stage(store, id, revision, { lineId: 'b', text: '第一版结论。' })
  await assert.rejects(
    stage(store, id, revision, { lineId: 'b', text: '第二版结论。' }),
    { code: 'EDIT_CANDIDATE_CONFLICT' },
  )
  await assert.rejects(
    stage(store, id, revision, { lineId: 'b', text: '第二版结论。' }, { previousCandidateId: randomUUID() }),
    { code: 'EDIT_CANDIDATE_STALE' },
  )
  const second = await stage(
    store, id, revision, { lineId: 'b', text: '第二版结论。' }, { previousCandidateId: first.id },
  )
  assert.equal(second.id, (await store.readEditState(id)).candidate.id)
  await store.discardEdit(id, revision, second.id)
  const fresh = await stage(
    store, id, revision, { lineId: 'b', text: '第三版结论。' }, { previousCandidateId: null },
  )
  assert.equal(fresh.id, (await store.readEditState(id)).candidate.id)
})

test('a staged candidate and its WAV are bound by an atomic pointer', async (t) => {
  const { store, id, dir, revision } = await setup(t)
  const newVoice = tone(0.8)
  const candidate = await stage(store, id, revision, {
    lineId: 'b', text: '这里给出 42% 的新结论。', voiceData: newVoice.toString('base64'),
  })
  assert.deepEqual(await store.readCandidateVoice(id), newVoice)

  // A crash can leave an unreferenced candidate body or WAV behind. Neither
  // may be picked up when the pointer does not name them.
  const orphan = randomUUID()
  await mkdir(join(dir, 'edit', 'candidates'), { recursive: true })
  await writeFile(join(dir, 'edit', 'candidates', `${orphan}.json`), JSON.stringify({ ...candidate, id: orphan }))
  await mkdir(join(dir, 'edit', 'voice'), { recursive: true })
  await writeFile(join(dir, 'edit', 'voice', `${orphan}.wav`), tone(0.2))
  assert.deepEqual(await store.readCandidateVoice(id), newVoice)

  // If the referenced WAV no longer matches its digest, fail rather than fall
  // back to whichever file happens to be there.
  await writeFile(join(dir, 'edit', 'voice', `${candidate.id}.wav`), Buffer.from('not the staged wav'))
  await assert.rejects(store.readCandidateVoice(id), { code: 'EDIT_VOICE_CORRUPT' })
})

test('apply refuses a preview whose clip changed after it was recorded', async (t) => {
  const { store, id, revision, dir } = await setup(t)
  const candidate = await stage(store, id, revision, { lineId: 'b', text: '这里给出 43% 的结论。' })
  const outputDir = store.editPreviewDir(id, randomUUID())
  await mkdir(outputDir, { recursive: true })
  await writeFile(join(outputDir, 'before.mp4'), Buffer.from('before'))
  await writeFile(join(outputDir, 'after.mp4'), Buffer.from('after'))
  await store.recordEditPreview(id, candidate.id, revision, {
    before: { start: 0, duration: 1 }, after: { start: 0, duration: 1 },
  }, outputDir)
  await writeFile(join(outputDir, 'after.mp4'), Buffer.from('tampered'))
  await assert.rejects(store.applyEdit(id, revision, candidate.id), { code: 'EDIT_PREVIEW_STALE' })
  assert.equal((await store.readProject(id)).script, SCRIPT)
  assert.equal((await store.readEditState(id)).candidate.id, candidate.id)
})

test('undo refuses to overwrite a voice uploaded after apply', async (t) => {
  const { store, id, dir, revision } = await setup(t)
  const candidate = await stage(store, id, revision, {
    lineId: 'b', text: '这里给出 44% 的结论。', voiceData: tone(0.8).toString('base64'),
  })
  const outputDir = store.editPreviewDir(id, randomUUID())
  await mkdir(outputDir, { recursive: true })
  await writeFile(join(outputDir, 'before.mp4'), Buffer.from('before'))
  await writeFile(join(outputDir, 'after.mp4'), Buffer.from('after'))
  await store.recordEditPreview(id, candidate.id, revision, {
    before: { start: 0, duration: 1 }, after: { start: 0, duration: 1 },
  }, outputDir)
  const applied = await store.applyEdit(id, revision, candidate.id)

  const laterVoice = tone(0.9, 660)
  await writeFile(join(dir, 'voice', 'b.wav'), laterVoice, { mode: 0o600 })
  await assert.rejects(store.undoEdit(id, revision + 1, applied.undo.id), { code: 'EDIT_UNDO_STALE' })
  assert.deepEqual(await readFile(join(dir, 'voice', 'b.wav')), laterVoice)
  assert.match((await store.readProject(id)).script, /44%/u)
})

test('voice upload and delete are refused while a candidate is staged', async (t) => {
  const { store, gateway, id, revision } = await setup(t)
  await stage(store, id, revision, { lineId: 'b', text: '这里给出 45% 的结论。' })
  await assert.rejects(store.saveVoice(id, 'b', tone(0.6)), { code: 'EDIT_VOICE_LOCKED' })
  await assert.rejects(store.removeVoice(id, 'b'), { code: 'EDIT_VOICE_LOCKED' })
  await assert.rejects(gateway.uploadVoice({
    id, stableId: 'b', data: tone(0.6).toString('base64'),
  }), { code: 'EDIT_VOICE_LOCKED' })
  await assert.rejects(gateway.deleteVoice({ id, stableId: 'b' }), { code: 'EDIT_VOICE_LOCKED' })
})

test('every edit mutation requires the revision it saw', async (t) => {
  const { store, gateway, id, revision } = await setup(t)
  await assert.rejects(gateway.stageEdit({ id, lineId: 'b', text: '无版本改动。' }), {
    code: 'EDIT_REVISION_REQUIRED',
  })
  const candidate = await stage(store, id, revision, { lineId: 'b', text: '这里给出 46% 的结论。' })
  await assert.rejects(store.applyEdit(id, undefined, candidate.id), { code: 'EDIT_REVISION_REQUIRED' })
  await assert.rejects(store.discardEdit(id, undefined, candidate.id), { code: 'EDIT_REVISION_REQUIRED' })
  await assert.rejects(store.undoEdit(id, undefined, randomUUID()), { code: 'EDIT_REVISION_REQUIRED' })
})

test('gateway can reuse the previous candidate WAV for the same text, but not after a text change', async (t) => {
  const { store, gateway, id, dir, revision } = await setup(t)
  const newVoice = tone(0.8)
  const first = await gateway.stageEdit({
    id, expectedRevision: revision, lineId: 'b', text: '这里给出 47% 的结论。',
    voiceData: newVoice.toString('base64'),
  })
  assert.equal(first.candidate.impact.voice, 'replaced')
  await previewAndWait(gateway, id, revision, first.candidate.id)

  await assert.rejects(gateway.stageEdit({
    id,
    expectedRevision: revision,
    lineId: 'b',
    text: '这里给出 61% 的新结论。',
    previousCandidateId: first.candidate.id,
    reuseVoiceFrom: first.candidate.id,
  }), { code: 'EDIT_VOICE_REUSE' })
  assert.equal((await store.readEditState(id)).candidate.id, first.candidate.id)

  const second = await gateway.stageEdit({
    id,
    expectedRevision: revision,
    lineId: 'b',
    text: '这里给出 47% 的结论。',
    shotIndex: 2,
    off: 0.7,
    previousCandidateId: first.candidate.id,
    reuseVoiceFrom: first.candidate.id,
  })
  assert.equal(second.candidate.impact.voice, 'replaced')
  assert.deepEqual(await store.readCandidateVoice(id), newVoice)
  await previewAndWait(gateway, id, revision, second.candidate.id)
  await gateway.applyEdit({ id, expectedRevision: revision, candidateId: second.candidate.id })
  assert.deepEqual(await readFile(join(dir, 'voice', 'b.wav')), newVoice)

  await assert.rejects(gateway.stageEdit({
    id,
    expectedRevision: revision + 1,
    lineId: 'b',
    text: '这里给出 48% 的结论。',
    previousCandidateId: null,
    reuseVoiceFrom: first.candidate.id,
  }), { code: 'EDIT_CANDIDATE_STALE' })
})

test('cleanup never follows a preview or undo path out of its own directory', async (t) => {
  const { root, store, id, revision } = await setup(t)
  const candidate = await stage(store, id, revision, { lineId: 'b', text: '这里给出 49% 的结论。' })
  const outputDir = store.editPreviewDir(id, randomUUID())
  await mkdir(outputDir, { recursive: true })
  await writeFile(join(outputDir, 'before.mp4'), Buffer.from('before'))
  await writeFile(join(outputDir, 'after.mp4'), Buffer.from('after'))
  await store.recordEditPreview(id, candidate.id, revision, {
    before: { start: 0, duration: 1 }, after: { start: 0, duration: 1 },
  }, outputDir)

  const keepRoot = join(root, 'keep.txt')
  const keepData = join(store.root, 'keep.txt')
  await writeFile(keepRoot, 'root')
  await writeFile(keepData, 'data')
  // Point the sidecar and the undo pointer outside their own directories.
  const sidecar = JSON.parse(await readFile(join(store.episodeDir(id), 'edit', 'preview.json'), 'utf8'))
  await writeFile(join(store.episodeDir(id), 'edit', 'preview.json'), JSON.stringify({ ...sidecar, dir: '../..' }))
  await writeFile(join(store.episodeDir(id), 'edit', 'undo.json'), JSON.stringify({
    id: '../../escape', revision, lineId: 'b',
  }))

  const restarted = await new ReviewFilmStore(root).init()
  assert.equal(await readFile(keepRoot, 'utf8'), 'root')
  assert.equal(await readFile(keepData, 'utf8'), 'data')
  const state = await restarted.readEditState(id)
  assert.equal(state.undo, null)
  await assert.rejects(stat(join(store.root, 'edit-previews', id)), { code: 'ENOENT' })
  await assert.rejects(stat(join(store.episodeDir(id), 'edit', 'undo.json')), { code: 'ENOENT' })
})

test('a corrupt undo pointer keeps its backup across repeated restarts', async (t) => {
  const { root, store, id, revision } = await setup(t)
  const candidate = await stage(store, id, revision, { lineId: 'b', text: '这里给出 53% 的结论。' })
  const outputDir = store.editPreviewDir(id, randomUUID())
  await mkdir(outputDir, { recursive: true })
  await writeFile(join(outputDir, 'before.mp4'), Buffer.from('before'))
  await writeFile(join(outputDir, 'after.mp4'), Buffer.from('after'))
  await store.recordEditPreview(id, candidate.id, revision, {
    before: { start: 0, duration: 1 }, after: { start: 0, duration: 1 },
  }, outputDir)
  const applied = await store.applyEdit(id, revision, candidate.id)
  await writeFile(join(store.episodeDir(id), 'edit', 'undo.json'), '{broken')
  const undoDir = join(store.episodeDir(id), 'edit', 'undo', applied.undo.id)

  const first = await new ReviewFilmStore(root).init()
  assert.equal((await first.readEditState(id)).warning.code, 'EDIT_UNDO_CORRUPT')
  assert.equal((await stat(join(undoDir, 'episode.json'))).isFile(), true)
  const second = await new ReviewFilmStore(root).init()
  assert.equal((await second.readEditState(id)).warning.code, 'EDIT_UNDO_CORRUPT')
  assert.equal((await stat(join(undoDir, 'episode.json'))).isFile(), true)
})

test('a corrupt undo backup is preserved and reported instead of deleted', async (t) => {
  const { root, store, id, revision } = await setup(t)
  const candidate = await stage(store, id, revision, { lineId: 'b', text: '这里给出 50% 的结论。' })
  const outputDir = store.editPreviewDir(id, randomUUID())
  await mkdir(outputDir, { recursive: true })
  await writeFile(join(outputDir, 'before.mp4'), Buffer.from('before'))
  await writeFile(join(outputDir, 'after.mp4'), Buffer.from('after'))
  await store.recordEditPreview(id, candidate.id, revision, {
    before: { start: 0, duration: 1 }, after: { start: 0, duration: 1 },
  }, outputDir)
  const applied = await store.applyEdit(id, revision, candidate.id)
  const undoDir = join(store.episodeDir(id), 'edit', 'undo', applied.undo.id)
  await writeFile(join(undoDir, 'meta.json'), '{broken')

  const restarted = await new ReviewFilmStore(root).init()
  const state = await restarted.readEditState(id)
  assert.equal(state.undo, null)
  assert.equal(state.warning.code, 'EDIT_UNDO_CORRUPT')
  assert.equal((await stat(join(undoDir, 'episode.json'))).isFile(), true)
})