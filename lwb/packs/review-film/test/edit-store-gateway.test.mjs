import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import ReviewFilmStore from '../store.mjs'
import ReviewFilmRuns from '../runs.mjs'
import { ReviewFilmGateway } from '../gateway.mjs'
import { encodeWav } from '../engine/timeline.mjs'
import { buildEditCandidate } from '../engine/edit.mjs'
import { renderEditPreview } from '../engine/edit-preview.mjs'

const SCRIPT = `### 第一章
[a] 第一部分先看界面。
[b] 这里给出 42% 的结论。
### 第二章
[c] 第二部分给出总结。
`

const STORYBOARD = {
  shots: [
    { line: 'a', layout: '全屏', sources: [{ id: '素材A' }] },
    { line: 'b', layout: '全屏', sources: [{ id: '素材B' }], number: '42', off: 0.4, numberDelay: 0.18, numberEffect: 'roll' },
    { line: 'c', layout: '全屏', sources: [{ id: '素材A' }] },
  ],
}

const ASSETS = {
  素材A: { file: 'media/a.mp4', title: 'A', marks: {} },
  素材B: { file: 'media/b.mp4', title: 'B', marks: {} },
}

function tone(seconds) {
  const rate = 24_000
  const samples = new Int16Array(Math.round(seconds * rate))
  for (let index = 0; index < samples.length; index += 1) {
    samples[index] = Math.round(Math.sin(2 * Math.PI * 330 * index / rate) * 4000)
  }
  return encodeWav(samples, rate)
}

async function setup(t) {
  const root = await mkdtemp(join(tmpdir(), 'rf-edit-gw-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const store = await new ReviewFilmStore(root).init()
  const created = await store.create('改稿网关测试')
  let revision = (await store.readProject(created.id)).episode.revision
  revision = (await store.saveScript(created.id, SCRIPT, revision)).revision
  revision = (await store.saveAssets(created.id, JSON.stringify(ASSETS, null, 2), revision)).revision
  revision = (await store.saveStoryboard(created.id, JSON.stringify(STORYBOARD, null, 2), revision)).revision
  revision = (await store.updateNumbers(created.id, { b: { kind: 'stat', source: '实测' } }, revision)).revision
  const dir = store.episodeDir(created.id)
  await mkdir(join(dir, 'voice'), { recursive: true, mode: 0o700 })
  const oldVoice = tone(0.5)
  await writeFile(join(dir, 'voice', 'b.wav'), oldVoice, { mode: 0o600 })
  await writeFile(join(dir, 'voice', 'words.json'), JSON.stringify({ b: [{ w: '这', t: 0 }] }), { mode: 0o600 })

  const runs = await new ReviewFilmRuns({ workspacePath: root, background: (promise) => promise }).init()
  const context = { workspacePath: root }
  const scope = {
    request: (operation) => operation(context),
    context: async () => context,
    signal: undefined,
    account: { status: async () => ({ authenticated: false }), open: async () => null },
    fetch: async () => { throw new Error('no network in this test') },
  }
  const gateway = Object.create(ReviewFilmGateway.prototype)
  gateway.ctx = {
    reviewFilmScope: scope,
    reviewFilmStore: store,
    reviewFilmRuns: runs,
    reviewFilmDoctor: async () => ({}),
  }
  return { root, store, runs, gateway, id: created.id, revision: Number(revision), dir, oldVoice }
}

function fakeRenderer(record = {}) {
  return async ({ before, after, candidate, outputDir, voiceData, progress }) => {
    record.calls = (record.calls ?? 0) + 1
    record.before = before
    record.after = after
    record.candidate = candidate
    record.outputDir = outputDir
    record.voiceData = voiceData
    assert.equal(after.dir, before.dir)
    assert.equal(after.script.includes(candidate.after.text), true)
    await writeFile(join(outputDir, 'before.mp4'), Buffer.from('before-clip'))
    await writeFile(join(outputDir, 'after.mp4'), Buffer.from(`after-${candidate.id}`))
    progress?.({ phase: 'preview', label: 'fake preview' })
    return { before: { start: 0.15, duration: 1.1 }, after: { start: 0.15, duration: 1.3 } }
  }
}

async function awaitRun(gateway, runId) {
  for (let attempt = 0; attempt < 200; attempt += 1) {
    const run = await gateway.runStatus({ runId })
    if (!['queued', 'running', 'cancelling'].includes(run.status)) return run
    await new Promise((resolve) => setTimeout(resolve, 5))
  }
  throw new Error('run did not finish')
}

test('the preview renderer comes from the engine and never reads the restricted ctx', async (t) => {
  const { gateway } = await setup(t)
  const injected = new Set(Object.keys(gateway.ctx))
  gateway.ctx = new Proxy(gateway.ctx, {
    get(target, key, receiver) {
      if (typeof key === 'symbol' || injected.has(key)) return Reflect.get(target, key, receiver)
      throw new Error(`cannot get property "${String(key)}" without inject`)
    },
  })
  assert.throws(() => gateway.ctx.reviewFilmEditPreview, /without inject/u)
  assert.equal(await gateway.editPreviewRenderer(), renderEditPreview)
})

test('gateway stages, previews, clips, applies and undoes without touching the unmodified chapters', async (t) => {
  const { store, gateway, id, revision, dir } = await setup(t)
  const record = {}
  gateway.editPreviewRenderer = async () => fakeRenderer(record)

  const staged = await gateway.stageEdit({
    id,
    expectedRevision: revision,
    lineId: 'b',
    text: '这里给出 51% 的结论。',
    shotIndex: 2,
    off: 0.6,
  })
  assert.equal(staged.candidate.impact.voice, 'missing')
  assert.deepEqual(staged.undo, null)
  assert.equal((await store.readProject(id)).episode.revision, revision)
  assert.equal((await store.readProject(id)).script, SCRIPT)

  const run = await gateway.previewEdit({
    id,
    expectedRevision: revision,
    candidateId: staged.candidate.id,
  })
  assert.equal(run.kind, 'edit-preview')
  assert.equal(run.episodeId, id)
  const finished = await awaitRun(gateway, run.id)
  assert.equal(finished.status, 'succeeded', finished.error || '')
  assert.equal(record.voiceData, null)
  assert.equal(record.outputDir.startsWith(join(store.root, 'edit-previews', id)), true)
  assert.equal(record.outputDir.startsWith(store.episodeDir(id)), false)
  assert.equal((await stat(record.outputDir)).isDirectory(), true)
  assert.match(record.after.script, /51%/u)
  assert.deepEqual(record.candidate.impact.reuseChapters, ['第二章'])

  const previewState = await gateway.editState({ id })
  assert.deepEqual(previewState.candidate.preview, {
    before: { start: 0.15, duration: 1.1 },
    after: { start: 0.15, duration: 1.3 },
  })
  assert.equal((await store.readProject(id)).episode.revision, revision)

  const clip = await gateway.editClip({ id, candidateId: staged.candidate.id, side: 'after' })
  assert.equal(clip.mediaType, 'video/mp4')
  assert.equal(Buffer.from(clip.data, 'base64').toString(), `after-${staged.candidate.id}`)
  await assert.rejects(gateway.editClip({ id, candidateId: staged.candidate.id, side: 'sideways' }), /预览片段无效/)

  const applied = await gateway.applyEdit({
    id,
    expectedRevision: revision,
    candidateId: staged.candidate.id,
  })
  assert.equal(applied.episode.revision, revision + 1)
  assert.ok(applied.undo)
  assert.deepEqual(applied.plan.rows.map((row) => row.stableId), ['a', 'b', 'c'])
  assert.equal((await gateway.editState({ id })).undo.id, applied.undo.id)

  const undone = await gateway.undoEdit({
    id,
    expectedRevision: revision + 1,
    undoId: applied.undo.id,
  })
  assert.equal(undone.episode.revision, revision + 2)
  assert.equal(undone.undo, null)
  const restored = await store.readProject(id)
  assert.equal(restored.script, SCRIPT)
  assert.equal(restored.storyboard.shots[1].off, 0.4)
  assert.ok((await stat(join(dir, 'voice', 'b.wav'))).isFile())
})

test('a supplied single-sentence WAV is previewed, applied and restored by undo', async (t) => {
  const { store, gateway, id, revision, dir, oldVoice } = await setup(t)
  const record = {}
  gateway.editPreviewRenderer = async () => fakeRenderer(record)
  const newVoice = tone(0.8)

  const staged = await gateway.stageEdit({
    id,
    expectedRevision: revision,
    lineId: 'b',
    text: '这里给出 52% 的结论。',
    voiceData: newVoice.toString('base64'),
  })
  assert.equal(staged.candidate.impact.voice, 'replaced')
  assert.ok(Math.abs(staged.candidate.impact.deltaSec - 0.3) < 0.001)
  const run = await gateway.previewEdit({ id, expectedRevision: revision, candidateId: staged.candidate.id })
  const finished = await awaitRun(gateway, run.id)
  assert.equal(finished.status, 'succeeded', finished.error || '')
  assert.equal(record.voiceData, newVoice.toString('base64'))
  assert.equal(Buffer.from(record.voiceData, 'base64').length, newVoice.length)

  const applied = await gateway.applyEdit({ id, expectedRevision: revision, candidateId: staged.candidate.id })
  assert.equal(applied.episode.revision, revision + 1)
  assert.deepEqual(await readFile(join(dir, 'voice', 'b.wav')), newVoice)
  const words = await readFile(join(dir, 'voice', 'words.json'), 'utf8').then(JSON.parse, () => ({}))
  assert.equal(words.b, undefined)

  await gateway.undoEdit({ id, expectedRevision: revision + 1, undoId: applied.undo.id })
  assert.deepEqual(await readFile(join(dir, 'voice', 'b.wav')), oldVoice)
  const restoredWords = JSON.parse(await readFile(join(dir, 'voice', 'words.json'), 'utf8'))
  assert.deepEqual(restoredWords.b, [{ w: '这', t: 0 }])
})

test('apply needs a successful preview for the current candidate', async (t) => {
  const { gateway, id, revision } = await setup(t)
  gateway.editPreviewRenderer = async () => fakeRenderer()
  const staged = await gateway.stageEdit({ id, expectedRevision: revision, lineId: 'b', text: '这里给出 53% 的结论。' })
  await assert.rejects(gateway.applyEdit({
    id, expectedRevision: revision, candidateId: staged.candidate.id,
  }), { code: 'EDIT_PREVIEW_REQUIRED' })
})

test('the editor can open on a sentence before anything is changed, but cannot apply a no-op', async (t) => {
  const { gateway, id, revision } = await setup(t)
  gateway.editPreviewRenderer = async () => fakeRenderer()
  const staged = await gateway.stageEdit({ id, expectedRevision: revision, lineId: 'b', shotIndex: 2 })
  assert.equal(staged.candidate.after.text, staged.candidate.before.text)
  assert.equal(staged.candidate.impact.voice, 'unchanged')
  const run = await gateway.previewEdit({ id, expectedRevision: revision, candidateId: staged.candidate.id })
  const finished = await awaitRun(gateway, run.id)
  assert.equal(finished.status, 'succeeded', finished.error || '')
  await assert.rejects(gateway.applyEdit({
    id, expectedRevision: revision, candidateId: staged.candidate.id,
  }), { code: 'EDIT_EMPTY' })
})

test('a failed preview leaves the candidate without a preview and removes its output', async (t) => {
  const { store, gateway, id, revision } = await setup(t)
  let outputDir = null
  gateway.editPreviewRenderer = async () => async ({ outputDir: dir }) => {
    outputDir = dir
    throw new Error('renderer is down')
  }
  const staged = await gateway.stageEdit({ id, expectedRevision: revision, lineId: 'b', text: '这里给出 54% 的结论。' })
  const run = await gateway.previewEdit({ id, expectedRevision: revision, candidateId: staged.candidate.id })
  const finished = await awaitRun(gateway, run.id)
  assert.equal(finished.status, 'failed')
  assert.match(finished.error, /renderer is down/u)
  assert.equal((await gateway.editState({ id })).candidate.preview, null)
  await assert.rejects(stat(outputDir), { code: 'ENOENT' })
})

test('a stale revision or stale candidate cannot be previewed', async (t) => {
  const { store, gateway, id, revision } = await setup(t)
  gateway.editPreviewRenderer = async () => fakeRenderer()
  const staged = await gateway.stageEdit({ id, expectedRevision: revision, lineId: 'b', text: '这里给出 55% 的结论。' })
  await store.saveScript(id, SCRIPT, revision)
  await assert.rejects(gateway.previewEdit({
    id, expectedRevision: revision, candidateId: staged.candidate.id,
  }), { code: 'REVISION_CONFLICT' })
  await assert.rejects(gateway.previewEdit({
    id, expectedRevision: revision + 1, candidateId: staged.candidate.id,
  }), /已过期/)
})

test('edits are refused while another run owns the episode, and a running preview blocks apply', async (t) => {
  const { runs, gateway, id, revision } = await setup(t)
  let release = null
  const gate = new Promise((resolve) => { release = resolve })
  gateway.editPreviewRenderer = async () => async ({ outputDir, candidate }) => {
    await gate
    await writeFile(join(outputDir, 'before.mp4'), Buffer.from('before'))
    await writeFile(join(outputDir, 'after.mp4'), Buffer.from('after'))
    return { before: { start: 0.15, duration: 1 }, after: { start: 0.15, duration: 1 } }
  }
  const staged = await gateway.stageEdit({ id, expectedRevision: revision, lineId: 'b', text: '这里给出 56% 的结论。' })
  const run = await gateway.previewEdit({ id, expectedRevision: revision, candidateId: staged.candidate.id })
  await assert.rejects(gateway.stageEdit({
    id, expectedRevision: revision, lineId: 'b', text: '这里给出 57% 的结论。',
  }), { code: 'EDIT_BUSY' })
  await assert.rejects(gateway.applyEdit({
    id, expectedRevision: revision, candidateId: staged.candidate.id,
  }), { code: 'EDIT_BUSY' })
  release()
  const finished = await awaitRun(gateway, run.id)
  assert.equal(finished.status, 'succeeded', finished.error || '')

  let releaseOther = null
  const otherGate = new Promise((resolve) => { releaseOther = resolve })
  runs.start('produce', id, async ({ signal }) => {
    await otherGate
    signal.throwIfAborted?.()
  })
  await assert.rejects(gateway.undoEdit({ id, expectedRevision: revision, undoId: '00000000-0000-0000-0000-000000000000' }), { code: 'EDIT_BUSY' })
  releaseOther()
  for (let attempt = 0; attempt < 200 && runs.active(id); attempt += 1) {
    await new Promise((resolve) => setTimeout(resolve, 5))
  }
  assert.equal(runs.active(id), false)
})

test('undo is invalidated by a later revision change', async (t) => {
  const { store, gateway, id, revision } = await setup(t)
  gateway.editPreviewRenderer = async () => fakeRenderer()
  const staged = await gateway.stageEdit({ id, expectedRevision: revision, lineId: 'b', text: '这里给出 58% 的结论。' })
  const run = await gateway.previewEdit({ id, expectedRevision: revision, candidateId: staged.candidate.id })
  await awaitRun(gateway, run.id)
  const applied = await gateway.applyEdit({ id, expectedRevision: revision, candidateId: staged.candidate.id })
  const current = (await store.readProject(id)).episode.revision
  await store.saveScript(id, '### 第一章\n[a] 换了标题。\n### 第二章\n[c] 第二部分给出总结。\n', current)
  await assert.rejects(gateway.undoEdit({
    id, expectedRevision: current + 1, undoId: applied.undo.id,
  }), { code: 'EDIT_UNDO_STALE' })
  assert.deepEqual(await gateway.editState({ id }), { candidate: null, undo: null })
})

test('staging a second candidate replaces the first and its preview', async (t) => {
  const { store, gateway, id, revision, dir } = await setup(t)
  gateway.editPreviewRenderer = async () => fakeRenderer()
  const first = await gateway.stageEdit({ id, expectedRevision: revision, lineId: 'b', text: '第一版结论。' })
  const run = await gateway.previewEdit({ id, expectedRevision: revision, candidateId: first.candidate.id })
  await awaitRun(gateway, run.id)
  const second = await gateway.stageEdit({
    id, expectedRevision: revision, lineId: 'b', text: '第二版结论。',
    previousCandidateId: first.candidate.id,
  })
  const state = await gateway.editState({ id })
  assert.equal(state.candidate.id, second.candidate.id)
  assert.equal(state.candidate.preview, null)
  await assert.rejects(stat(join(store.root, 'edit-previews', id)), { code: 'ENOENT' })
  await assert.rejects(gateway.editClip({ id, candidateId: first.candidate.id, side: 'before' }), /预览已失效/)
})

test('engine-side staging is still the only way to build a candidate, and it ignores a stale project', async (t) => {
  const { store, id, revision } = await setup(t)
  const project = await store.readProject(id)
  const built = await buildEditCandidate({ project, request: { lineId: 'b', text: '这里给出 59% 的结论。' } })
  assert.equal(built.candidate.baseRevision, revision)
  await store.saveScript(id, SCRIPT, revision)
  await assert.rejects(store.stageEditCandidate(id, revision + 1, built.candidate, null), /已过期/)
})