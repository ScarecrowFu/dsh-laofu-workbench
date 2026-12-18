/**
 * Edit-preview content evidence: what may be adopted, and what must be
 * previewed again.
 *
 * Everything here is synthetic and local. The store fixtures carry small real
 * PCM WAV files and opaque video bytes; no HyperFrames, ffmpeg, browser,
 * model, upload or real episode is touched. The gateway tests inject a fake
 * renderer so cancellation can be placed exactly between the renderer
 * finishing and the preview being attached.
 */

import assert from 'node:assert/strict'
import { createHash, randomUUID } from 'node:crypto'
import { mkdir, mkdtemp, readFile, rm, stat, utimes, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import ReviewFilmStore from '../store.mjs'
import ReviewFilmRuns from '../runs.mjs'
import { ReviewFilmGateway } from '../gateway.mjs'
import { encodeWav } from '../engine/timeline.mjs'
import { buildEditCandidate } from '../engine/edit.mjs'
import { buildPreviewProof, decodeEditVoice, recordVoiceEvidence } from '../engine/edit-preview.mjs'
import { attachPreviewProof, previewProofOf } from '../engine/preview-proof.mjs'

const SCRIPT = `### 第一章
[a] 第一部分先看界面。
[b] 这里给出 42% 的结论。
### 第二章
[c] 第二部分给出总结。
`

const STORYBOARD = {
  shots: [
    { line: 'a', sources: [{ id: '素材A' }] },
    { line: 'b', sources: [{ id: '素材B' }], number: '42' },
    { line: 'c', sources: [{ id: '素材A' }] },
  ],
}

const ASSETS = {
  素材A: { file: 'media/a.mp4', title: 'A', marks: {} },
  素材B: { file: 'media/b.mp4', title: 'B', marks: {} },
}

const sha = (buffer) => createHash('sha256').update(buffer).digest('hex')
const shaFile = (path) => readFile(path).then(sha)

function tone(seconds, frequency = 330) {
  const rate = 24_000
  const samples = new Int16Array(Math.round(seconds * rate))
  for (let index = 0; index < samples.length; index += 1) {
    samples[index] = Math.round(Math.sin((2 * Math.PI * frequency * index) / rate) * 4000)
  }
  return encodeWav(samples, rate)
}

/** Write a same-size rewrite and put a fixed, whole-millisecond mtime back. */
async function swapSameSize(path, bytes) {
  const info = await stat(path)
  assert.equal(bytes.length, info.size, 'the fixture rewrite must keep the size')
  const stamp = new Date(Math.floor(info.mtimeMs / 1000) * 1000)
  await writeFile(path, bytes)
  await utimes(path, stamp, stamp)
  const after = await stat(path)
  assert.equal(after.size, info.size)
  assert.equal(after.mtimeMs, stamp.getTime())
}

async function setupStore(t) {
  const root = await mkdtemp(join(tmpdir(), 'rf-preview-proof-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const store = await new ReviewFilmStore(root).init()
  const created = await store.create('预览证据测试')
  let revision = (await store.readProject(created.id)).episode.revision
  revision = (await store.saveScript(created.id, SCRIPT, revision)).revision
  revision = (await store.saveAssets(created.id, JSON.stringify(ASSETS, null, 2), revision)).revision
  revision = (await store.saveStoryboard(created.id, JSON.stringify(STORYBOARD, null, 2), revision)).revision
  const dir = store.episodeDir(created.id)
  await mkdir(join(dir, 'voice'), { recursive: true, mode: 0o700 })
  await mkdir(join(dir, 'media'), { recursive: true, mode: 0o700 })
  const voices = {
    a: tone(0.5, 330),
    b: tone(0.5, 440),
    c: tone(0.5, 550),
  }
  for (const [id, bytes] of Object.entries(voices)) {
    await writeFile(join(dir, 'voice', `${id}.wav`), bytes, { mode: 0o600 })
  }
  const media = {
    a: Buffer.from('media-A-original'),
    b: Buffer.from('media-B-original'),
  }
  await writeFile(join(dir, 'media', 'a.mp4'), media.a)
  await writeFile(join(dir, 'media', 'b.mp4'), media.b)

  const built = await buildEditCandidate({
    project: await store.readProject(created.id),
    request: { lineId: 'b', text: '这里给出 43% 的结论。' },
  })
  const candidate = await store.stageEditCandidate(created.id, revision, built.candidate, built.voiceBytes)
  return {
    root, store, id: created.id, revision: Number(revision), dir, candidate, voices, media,
  }
}

async function currentProof(dir, { assets = ['素材A', '素材B'], voices = ['a', 'b'] } = {}) {
  return {
    version: 1,
    source: 'renderer',
    assets: await Promise.all(assets.map(async (alias) => ({
      alias,
      sha256: await shaFile(join(dir, ASSETS[alias].file)),
    }))),
    voices: await Promise.all(voices.map(async (id) => ({
      id,
      sha256: await shaFile(join(dir, 'voice', `${id}.wav`)),
    }))),
  }
}

async function prepareClipDir(store, id) {
  const outputDir = store.editPreviewDir(id, randomUUID())
  await mkdir(outputDir, { recursive: true, mode: 0o700 })
  await writeFile(join(outputDir, 'before.mp4'), Buffer.from('before-clip'))
  await writeFile(join(outputDir, 'after.mp4'), Buffer.from('after-clip'))
  return outputDir
}

async function recordPreview(store, id, candidate, revision, proof) {
  const outputDir = await prepareClipDir(store, id)
  await store.recordEditPreview(id, candidate.id, revision, {
    before: { start: 0.15, duration: 1.2 },
    after: { start: 0.15, duration: 1.2 },
  }, outputDir, { proof })
  return outputDir
}

/* ------------------------------------------------------------------- store */

test('an unchanged preview is adopted and removes only the edited sentence voice', async (t) => {
  const { store, id, revision, dir, candidate, voices } = await setupStore(t)
  await recordPreview(store, id, candidate, revision, await currentProof(dir))
  const applied = await store.applyEdit(id, revision, candidate.id)
  assert.equal(applied.episode.revision, revision + 1)
  assert.equal(applied.candidate, null)
  const project = await store.readProject(id)
  assert.match(project.script, /^\[b\] 这里给出 43% 的结论。$/mu)
  assert.deepEqual(await readFile(join(dir, 'voice', 'a.wav')), voices.a)
  assert.deepEqual(await readFile(join(dir, 'voice', 'c.wav')), voices.c)
  await assert.rejects(stat(join(dir, 'voice', 'b.wav')), { code: 'ENOENT' })
})

test('a same-size, same-mtime video swap blocks adoption and leaves the draft intact', async (t) => {
  const { store, id, revision, dir, candidate, voices } = await setupStore(t)
  await recordPreview(store, id, candidate, revision, await currentProof(dir))
  const swapped = Buffer.from('media-A-SWAPPED!')
  await swapSameSize(join(dir, 'media', 'a.mp4'), swapped)

  await assert.rejects(store.applyEdit(id, revision, candidate.id), (error) => {
    assert.equal(error.code, 'EDIT_PREVIEW_STALE')
    assert.match(error.message, /素材/u)
    assert.match(error.message, /重新预览/u)
    assert.ok(!error.message.includes(dir), 'the message must not expose a filesystem path')
    return true
  })
  assert.match((await store.readProject(id)).script, /42%/u)
  assert.equal((await store.readEditState(id)).candidate.id, candidate.id)
  assert.ok((await store.readEditState(id)).candidate.preview)
  for (const [id2, bytes] of Object.entries(voices)) {
    assert.deepEqual(await readFile(join(dir, 'voice', `${id2}.wav`)), bytes)
  }
})

test('a same-size, same-mtime neighbour WAV change blocks adoption', async (t) => {
  const { store, id, revision, dir, candidate, voices } = await setupStore(t)
  await recordPreview(store, id, candidate, revision, await currentProof(dir))
  const neighbour = tone(0.5, 660)
  assert.equal(neighbour.length, voices.a.length)
  await swapSameSize(join(dir, 'voice', 'a.wav'), neighbour)

  await assert.rejects(store.applyEdit(id, revision, candidate.id), (error) => {
    assert.equal(error.code, 'EDIT_PREVIEW_STALE')
    assert.match(error.message, /邻句/u)
    assert.match(error.message, /重新预览/u)
    return true
  })
  assert.match((await store.readProject(id)).script, /42%/u)
  assert.deepEqual(await readFile(join(dir, 'voice', 'b.wav')), voices.b)
  assert.deepEqual(await readFile(join(dir, 'voice', 'c.wav')), voices.c)
})

test('a removed preview voice or asset asks for a fresh preview', async (t) => {
  const { store, id, revision, dir, candidate } = await setupStore(t)
  await recordPreview(store, id, candidate, revision, await currentProof(dir))
  await rm(join(dir, 'voice', 'a.wav'))
  await assert.rejects(store.applyEdit(id, revision, candidate.id), (error) => {
    assert.equal(error.code, 'EDIT_PREVIEW_STALE')
    assert.match(error.message, /重新预览/u)
    return true
  })
  assert.match((await store.readProject(id)).script, /42%/u)
})

test('a preview recorded without evidence is refused instead of adopted', async (t) => {
  const { store, id, revision, dir, candidate } = await setupStore(t)
  const outputDir = await recordPreview(store, id, candidate, revision, await currentProof(dir))
  // Simulate a preview written by the previous release: the sidecar has clip
  // digests but no content evidence.
  const sidecarPath = join(dir, 'edit', 'preview.json')
  const sidecar = JSON.parse(await readFile(sidecarPath, 'utf8'))
  delete sidecar.proof
  await writeFile(sidecarPath, JSON.stringify(sidecar, null, 2))

  await assert.rejects(store.applyEdit(id, revision, candidate.id), (error) => {
    assert.equal(error.code, 'EDIT_PREVIEW_UNVERIFIED')
    assert.match(error.message, /重新预览/u)
    return true
  })
  assert.match((await store.readProject(id)).script, /42%/u)
  assert.ok(await stat(outputDir).then((info) => info.isDirectory()))
})

test('evidence resolves registered aliases only and refuses path-like sentence ids', async (t) => {
  const { store, id, revision, dir, candidate } = await setupStore(t)
  const digest = await shaFile(join(dir, 'media', 'a.mp4'))
  const outputDir = await prepareClipDir(store, id)
  // An alias is a lookup key, never a path: a path-like name that is not in
  // the current asset table is simply unprovable and cannot be adopted.
  await assert.rejects(store.recordEditPreview(id, candidate.id, revision, {
    before: { start: 0, duration: 1 }, after: { start: 0, duration: 1 },
  }, outputDir, {
    proof: { version: 1, assets: [{ alias: '../media/a.mp4', sha256: digest }], voices: [] },
  }), (error) => {
    assert.equal(error.code, 'EDIT_PREVIEW_STALE')
    assert.match(error.message, /重新预览/u)
    assert.ok(!error.message.includes(dir))
    return true
  })
  // A sentence id does become a file name, so a path-like id is rejected.
  await assert.rejects(store.recordEditPreview(id, candidate.id, revision, {
    before: { start: 0, duration: 1 }, after: { start: 0, duration: 1 },
  }, outputDir, {
    proof: { version: 1, assets: [], voices: [{ id: '../voice/a.wav', sha256: digest }] },
  }), { code: 'EDIT_PREVIEW_PROOF' })
  assert.match((await store.readProject(id)).script, /42%/u)
})

/* ------------------------------------------------------------------ render */

test('the renderer proof covers both windows only and reuses verified asset digests', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'rf-preview-scope-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const digest = (letter) => letter.repeat(64)
  const assetInfo = {
    A: { sha256: digest('a') },
    B: { sha256: digest('b') },
    C: { sha256: digest('c') },
  }
  const proof = await buildPreviewProof({
    // Nothing exists here: a filesystem read of any asset or voice would throw.
    episodeDir: join(root, 'episode'),
    assetInfo,
    beforeScope: { aliases: new Set(['A', 'B']), voices: new Set(['a', 'b']) },
    afterScope: { aliases: new Set(['B']), voices: new Set(['b', 'd']) },
    voiceOverrides: { d: { buffer: Buffer.from('candidate') } },
    voiceEvidence: new Map([['a', digest('a')], ['b', digest('b')]]),
  })
  assert.deepEqual(proof.assets, [
    { alias: 'A', sha256: digest('a') },
    { alias: 'B', sha256: digest('b') },
  ])
  // The replaced sentence `d` is bound by the candidate WAV, not by a project
  // file, while the original sentence `b` is still heard in the before window.
  assert.deepEqual(proof.voices, [
    { id: 'a', sha256: digest('a') },
    { id: 'b', sha256: digest('b') },
  ])
  assert.equal(proof.source, 'renderer')

  const result = { before: { start: 0, duration: 1 }, after: { start: 0, duration: 1 } }
  attachPreviewProof(result, proof)
  assert.deepEqual(Object.keys(result), ['before', 'after'])
  assert.deepEqual(previewProofOf(result), proof)
  assert.equal(Object.hasOwn(result, 'proof'), true)
  assert.equal(Object.keys(result).includes('proof'), false)

  await assert.rejects(buildPreviewProof({
    episodeDir: join(root, 'episode'),
    assetInfo: { A: assetInfo.A },
    beforeScope: { aliases: new Set(['A', 'B']), voices: new Set() },
    afterScope: { aliases: new Set(), voices: new Set() },
  }), { code: 'EDIT_PREVIEW_ASSET' })
})

test('a cache-hit digest is kept instead of re-reading the voice file', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'rf-preview-evidence-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const dir = join(root, 'episode')
  await mkdir(join(dir, 'voice'), { recursive: true, mode: 0o700 })
  // The file now holds different bytes than the clip the digest belongs to.
  await writeFile(join(dir, 'voice', 'a.wav'), Buffer.from('replaced-after-preview'))
  const captured = sha(Buffer.from('played-when-the-clip-was-made'))
  const proof = await buildPreviewProof({
    episodeDir: dir,
    assetInfo: {},
    beforeScope: { aliases: new Set(), voices: new Set(['a']) },
    afterScope: { aliases: new Set(), voices: new Set() },
    voiceEvidence: new Map([['a', captured]]),
  })
  assert.deepEqual(proof.voices, [{ id: 'a', sha256: captured }])
})

test('two sides reading different bytes for one original recording are refused', () => {
  const evidence = new Map()
  const first = recordVoiceEvidence(evidence, 'a', Buffer.from('voice-side-one'))
  assert.equal(first, sha(Buffer.from('voice-side-one')))
  assert.equal(recordVoiceEvidence(evidence, 'a', Buffer.from('voice-side-one')), first)
  assert.throws(
    () => recordVoiceEvidence(evidence, 'a', Buffer.from('voice-side-two')),
    (error) => {
      assert.equal(error.code, 'EDIT_PREVIEW_VOICE')
      assert.match(error.message, /重新预览/u)
      return true
    },
  )
  // The first side's digest is never overwritten by the later read.
  assert.equal(evidence.get('a'), first)
})

test('a corrupt or oversized sentence WAV is explained before any preview starts', () => {
  assert.throws(() => decodeEditVoice('not-base64!!'), (error) => {
    assert.equal(error.code, 'EDIT_PREVIEW_VOICE')
    assert.match(error.message, /base64/u)
    return true
  })
  const broken = Buffer.concat([Buffer.from('RIFF'), Buffer.alloc(32)]).toString('base64')
  assert.throws(() => decodeEditVoice(broken), (error) => {
    assert.equal(error.code, 'EDIT_PREVIEW_VOICE')
    assert.match(error.message, /损坏/u)
    return true
  })
  // The encoded length crosses the 20 MiB payload limit. The check happens
  // before any decode, so this never allocates the full WAV.
  const limit = Math.ceil((20 * 1024 * 1024 * 4) / 3) + 8
  const oversized = 'A'.repeat(Math.ceil((limit + 1) / 4) * 4)
  assert.throws(() => decodeEditVoice(oversized), (error) => {
    assert.equal(error.code, 'EDIT_PREVIEW_VOICE')
    assert.match(error.message, /20 MiB/u)
    return true
  })
  const valid = encodeWav(new Int16Array(2400), 24_000).toString('base64')
  assert.equal(decodeEditVoice(valid).duration, 0.1)
})

/* --------------------------------------------------------------- gateway */

async function setupGateway(t) {
  const fixture = await setupStore(t)
  const runs = await new ReviewFilmRuns({ workspacePath: fixture.root, background: (promise) => promise }).init()
  const context = { workspacePath: fixture.root }
  const scope = {
    request: (operation) => operation(context),
    context: async () => context,
    signal: undefined,
    fetch: async () => { throw new Error('no network in this test') },
  }
  const gateway = Object.create(ReviewFilmGateway.prototype)
  gateway.ctx = {
    reviewFilmScope: scope,
    reviewFilmStore: fixture.store,
    reviewFilmRuns: runs,
    reviewFilmDoctor: async () => ({}),
  }
  gateway.editPreviewRenderer = async () => async ({ candidate, outputDir }) => {
    await mkdir(outputDir, { recursive: true, mode: 0o700 })
    await writeFile(join(outputDir, 'before.mp4'), Buffer.from('before-clip'))
    await writeFile(join(outputDir, 'after.mp4'), Buffer.from(`after-${candidate.id}`))
    return { before: { start: 0.15, duration: 1.2 }, after: { start: 0.15, duration: 1.2 } }
  }
  return { ...fixture, runs, gateway }
}

async function awaitRun(gateway, runId) {
  for (let attempt = 0; attempt < 400; attempt += 1) {
    const run = await gateway.runStatus({ runId })
    if (!['queued', 'running', 'cancelling'].includes(run.status)) return run
    await new Promise((resolve) => setTimeout(resolve, 5))
  }
  throw new Error('run did not finish')
}

test('the gateway hands renderer evidence to the recorded preview', async (t) => {
  const { gateway, id, revision, candidate, dir, voices } = await setupGateway(t)
  const proof = await currentProof(dir)
  gateway.editPreviewRenderer = async () => async ({ outputDir }) => {
    await mkdir(outputDir, { recursive: true, mode: 0o700 })
    await writeFile(join(outputDir, 'before.mp4'), Buffer.from('before-clip'))
    await writeFile(join(outputDir, 'after.mp4'), Buffer.from('after-clip'))
    return {
      before: { start: 0.15, duration: 1.2 },
      after: { start: 0.15, duration: 1.2 },
      proof,
    }
  }
  const run = await gateway.previewEdit({ id, expectedRevision: revision, candidateId: candidate.id })
  const finished = await awaitRun(gateway, run.id)
  assert.equal(finished.status, 'succeeded', finished.error || '')
  const sidecar = JSON.parse(await readFile(join(dir, 'edit', 'preview.json'), 'utf8'))
  assert.equal(sidecar.proof.source, 'renderer')
  assert.deepEqual(sidecar.proof.assets.map((asset) => asset.alias), ['素材A', '素材B'])
  assert.deepEqual(sidecar.proof.voices.map((voice) => voice.id), ['a', 'b'])

  const neighbour = tone(0.5, 660)
  await swapSameSize(join(dir, 'voice', 'a.wav'), neighbour)
  await assert.rejects(gateway.applyEdit({ id, expectedRevision: revision, candidateId: candidate.id }), {
    code: 'EDIT_PREVIEW_STALE',
  })
  assert.ok((await gateway.editState({ id })).candidate.preview)
  assert.deepEqual(await readFile(join(dir, 'voice', 'b.wav')), voices.b)
})

test('cancelling before the preview is recorded leaves no preview or clips', async (t) => {
  const { store, gateway, id, revision, candidate } = await setupGateway(t)
  const original = store.recordEditPreview.bind(store)
  let enteredResolve
  const entered = new Promise((resolve) => { enteredResolve = resolve })
  let releaseResolve
  const release = new Promise((resolve) => { releaseResolve = resolve })
  let outputDir = null
  store.recordEditPreview = async (...args) => {
    enteredResolve()
    await release
    return original(...args)
  }
  gateway.editPreviewRenderer = async () => async ({ candidate: staged, outputDir: dir }) => {
    outputDir = dir
    await mkdir(dir, { recursive: true, mode: 0o700 })
    await writeFile(join(dir, 'before.mp4'), Buffer.from('before-clip'))
    await writeFile(join(dir, 'after.mp4'), Buffer.from('after-clip'))
    return { before: { start: 0.15, duration: 1.2 }, after: { start: 0.15, duration: 1.2 } }
  }

  const run = await gateway.previewEdit({ id, expectedRevision: revision, candidateId: candidate.id })
  await entered
  assert.equal((await gateway.editState({ id })).candidate.preview, null)
  await gateway.cancelRun({ runId: run.id })
  releaseResolve()
  const finished = await awaitRun(gateway, run.id)
  assert.equal(finished.status, 'cancelled')
  assert.equal((await gateway.editState({ id })).candidate.preview, null)
  await assert.rejects(stat(outputDir), { code: 'ENOENT' })
  await assert.rejects(gateway.applyEdit({ id, expectedRevision: revision, candidateId: candidate.id }), {
    code: 'EDIT_PREVIEW_REQUIRED',
  })
})

test('cancelling while the finished preview is being attached detaches it', async (t) => {
  const { store, gateway, id, revision, candidate } = await setupGateway(t)
  const original = store.recordEditPreview.bind(store)
  let recordedResolve
  const recorded = new Promise((resolve) => { recordedResolve = resolve })
  let releaseResolve
  const release = new Promise((resolve) => { releaseResolve = resolve })
  let outputDir = null
  store.recordEditPreview = async (...args) => {
    const saved = await original(...args)
    recordedResolve()
    await release
    return saved
  }
  gateway.editPreviewRenderer = async () => async ({ outputDir: dir }) => {
    outputDir = dir
    await mkdir(dir, { recursive: true, mode: 0o700 })
    await writeFile(join(dir, 'before.mp4'), Buffer.from('before-clip'))
    await writeFile(join(dir, 'after.mp4'), Buffer.from('after-clip'))
    return { before: { start: 0.15, duration: 1.2 }, after: { start: 0.15, duration: 1.2 } }
  }

  const run = await gateway.previewEdit({ id, expectedRevision: revision, candidateId: candidate.id })
  await recorded
  assert.ok((await gateway.editState({ id })).candidate.preview)
  await gateway.cancelRun({ runId: run.id })
  releaseResolve()
  const finished = await awaitRun(gateway, run.id)
  assert.equal(finished.status, 'cancelled')
  assert.equal((await gateway.editState({ id })).candidate.preview, null)
  await assert.rejects(stat(join(store.root, 'edit-previews', id)), { code: 'ENOENT' })
  await assert.rejects(stat(outputDir), { code: 'ENOENT' })
  await assert.rejects(gateway.applyEdit({ id, expectedRevision: revision, candidateId: candidate.id }), {
    code: 'EDIT_PREVIEW_REQUIRED',
  })
})