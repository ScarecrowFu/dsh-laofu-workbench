import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import ReviewFilmStore from '../store.mjs'
import { encodeWav } from '../engine/timeline.mjs'
import { buildEditCandidate } from '../engine/edit.mjs'
import { planProject } from '../engine/project.mjs'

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
    samples[index] = Math.round(Math.sin(2 * Math.PI * 440 * index / rate) * 4000)
  }
  return encodeWav(samples, rate)
}

async function fixture(t) {
  const root = await mkdtemp(join(tmpdir(), 'rf-edit-store-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const store = await new ReviewFilmStore(root).init()
  const created = await store.create('改稿测试')
  let revision = (await store.readProject(created.id)).episode.revision
  revision = (await store.saveScript(created.id, SCRIPT, revision)).revision
  revision = (await store.saveAssets(created.id, JSON.stringify(ASSETS, null, 2), revision)).revision
  revision = (await store.saveStoryboard(created.id, JSON.stringify(STORYBOARD, null, 2), revision)).revision
  revision = (await store.updateNumbers(created.id, { b: { kind: 'stat', source: '实测' } }, revision)).revision
  await store.updateDelivery(created.id, {
    verifiedAt: '2026-01-01T00:00:00.000Z', revision, pass: true, duration: 12, sha256: 'frozen',
  })
  const dir = store.episodeDir(created.id)
  await mkdir(join(dir, 'voice', 'build'), { recursive: true, mode: 0o700 })
  const oldVoice = tone(0.5)
  await writeFile(join(dir, 'voice', 'b.wav'), oldVoice, { mode: 0o600 })
  await writeFile(join(dir, 'voice', 'words.json'), JSON.stringify({ b: [{ w: '这', t: 0 }, { w: '里', t: 0.1 }] }, null, 2), { mode: 0o600 })
  await writeFile(join(dir, 'voice', 'build', 'timeline.json'), '{}', { mode: 0o600 })
  await mkdir(join(dir, 'out'), { recursive: true, mode: 0o700 })
  await writeFile(join(dir, 'out', '成片.mp4'), 'frozen-cut')
  await mkdir(join(dir, 'build', 'h1', 'film'), { recursive: true, mode: 0o700 })
  await writeFile(join(dir, 'build', 'h1', 'film', 'index.html'), '<html>frozen</html>')
  return { root, store, id: created.id, dir, revision: Number(revision), oldVoice }
}

async function stage(store, id, revision, request, options = undefined) {
  const built = await buildEditCandidate({ project: await store.readProject(id), request })
  const candidate = await store.stageEditCandidate(id, revision, built.candidate, built.voiceBytes, options)
  return { candidate, voiceBytes: built.voiceBytes }
}

async function preview(store, id, candidate, revision) {
  const outputDir = store.editPreviewDir(id, randomUUID())
  await mkdir(outputDir, { recursive: true })
  await writeFile(join(outputDir, 'before.mp4'), Buffer.from(`before-${candidate.id}`))
  await writeFile(join(outputDir, 'after.mp4'), Buffer.from(`after-${candidate.id}`))
  return store.recordEditPreview(id, candidate.id, revision, {
    before: { start: 0.15, duration: 1.2 },
    after: { start: 0.15, duration: 1.2 },
  }, outputDir)
}

test('text edit keeps ids and shot bindings, then removes stale voice and number evidence', async (t) => {
  const { store, id, dir, revision, oldVoice } = await fixture(t)
  const { candidate } = await stage(store, id, revision, {
    lineId: 'b',
    text: '这里给出 43% 的新结论。',
    shotIndex: 2,
    off: 0.7,
    numberDelay: 0.5,
    numberEffect: 'pop',
  })
  assert.equal(candidate.baseRevision, revision)
  assert.equal(candidate.lineId, 'b')
  assert.equal(candidate.chapterIndex, 0)
  assert.equal(candidate.lineIndex, 2)
  assert.equal(candidate.shotIndex, 2)
  assert.deepEqual(candidate.before, { text: '这里给出 42% 的结论。', off: 0.4, numberDelay: 0.18, numberEffect: 'roll' })
  assert.deepEqual(candidate.after, { text: '这里给出 43% 的新结论。', off: 0.7, numberDelay: 0.5, numberEffect: 'pop' })
  assert.equal(candidate.impact.voice, 'missing')
  assert.equal(candidate.impact.subtitle, true)
  assert.equal(candidate.impact.deltaSec, null)
  assert.equal(candidate.impact.numberReview, true)
  assert.deepEqual(candidate.impact.shots, [1, 2])
  assert.deepEqual(candidate.impact.reuseChapters, ['第二章'])
  assert.equal(candidate.preview, null)

  await preview(store, id, candidate, revision)
  const applied = await store.applyEdit(id, revision, candidate.id)
  assert.equal(applied.episode.revision, revision + 1)
  assert.deepEqual(applied.undo, { id: applied.undo.id, revision: revision + 1, lineId: 'b' })

  const project = await store.readProject(id)
  assert.match(project.script, /^\[b\] 这里给出 43% 的新结论。$/mu)
  const lines = project.script.split('\n')
  assert.equal(lines[0], '### 第一章')
  assert.equal(lines[1], '[a] 第一部分先看界面。')
  assert.equal(lines[3], '### 第二章')
  assert.equal(lines[4], '[c] 第二部分给出总结。')
  assert.deepEqual(planProject(project).rows.map((row) => row.stableId), ['a', 'b', 'c'])
  assert.deepEqual(project.storyboard.shots.map((shot) => shot.line), ['a', 'b', 'c'])
  assert.equal(project.storyboard.shots[1].off, 0.7)
  assert.equal(project.storyboard.shots[1].numberDelay, 0.5)
  assert.equal(project.storyboard.shots[1].numberEffect, 'pop')
  assert.equal(project.episode.numbers.b, undefined)

  await assert.rejects(readFile(join(dir, 'voice', 'b.wav')), { code: 'ENOENT' })
  const words = await readFile(join(dir, 'voice', 'words.json'), 'utf8').then(JSON.parse, () => ({}))
  assert.equal(words.b, undefined)
  await assert.rejects(stat(join(dir, 'voice', 'build')), { code: 'ENOENT' })
  assert.equal(await readFile(join(dir, 'out', '成片.mp4'), 'utf8'), 'frozen-cut')
  assert.equal(await readFile(join(dir, 'build', 'h1', 'film', 'index.html'), 'utf8'), '<html>frozen</html>')
  assert.equal(store.entries().find((entry) => entry.id === id).delivery.sha256, 'frozen')
  assert.deepEqual(await store.readEditState(id), { candidate: null, undo: applied.undo })

  const undone = await store.undoEdit(id, revision + 1, applied.undo.id)
  assert.equal(undone.episode.revision, revision + 2)
  const restored = await store.readProject(id)
  assert.equal(restored.script, SCRIPT)
  assert.equal(restored.storyboard.shots[1].off, 0.4)
  assert.equal(restored.storyboard.shots[1].numberDelay, 0.18)
  assert.equal(restored.storyboard.shots[1].numberEffect, 'roll')
  assert.deepEqual(restored.episode.numbers.b, { kind: 'stat', source: '实测' })
  assert.deepEqual(await readFile(join(dir, 'voice', 'b.wav')), oldVoice)
  const restoredWords = JSON.parse(await readFile(join(dir, 'voice', 'words.json'), 'utf8'))
  assert.deepEqual(restoredWords.b, [{ w: '这', t: 0 }, { w: '里', t: 0.1 }])
  assert.deepEqual(await store.readEditState(id), { candidate: null, undo: null })
  assert.equal(await readFile(join(dir, 'out', '成片.mp4'), 'utf8'), 'frozen-cut')
})

test('shot-only edit leaves script, voice and subtitle alone and reuses the other chapter', async (t) => {
  const { store, id, dir, revision, oldVoice } = await fixture(t)
  const { candidate } = await stage(store, id, revision, { lineId: 'b', shotIndex: 2, off: 0.9 })
  assert.equal(candidate.impact.voice, 'unchanged')
  assert.equal(candidate.impact.subtitle, false)
  assert.equal(candidate.impact.deltaSec, 0)
  assert.deepEqual(candidate.impact.shots, [1, 2])
  assert.deepEqual(candidate.impact.reuseChapters, ['第二章'])
  await preview(store, id, candidate, revision)
  await store.applyEdit(id, revision, candidate.id)
  const project = await store.readProject(id)
  assert.equal(project.script, SCRIPT)
  assert.equal(project.storyboard.shots[1].off, 0.9)
  assert.equal(project.storyboard.shots[1].numberDelay, 0.18)
  assert.deepEqual(project.episode.numbers.b, { kind: 'stat', source: '实测' })
  assert.deepEqual(await readFile(join(dir, 'voice', 'b.wav')), oldVoice)
  const words = JSON.parse(await readFile(join(dir, 'voice', 'words.json'), 'utf8'))
  assert.deepEqual(words.b, [{ w: '这', t: 0 }, { w: '里', t: 0.1 }])
})

test('a chapter-first sentence can be edited and only earlier chapters are reused', async (t) => {
  const { store, id, revision } = await fixture(t)
  const { candidate } = await stage(store, id, revision, { lineId: 'c', text: '第二部分给出最终总结。' })
  assert.equal(candidate.chapterIndex, 1)
  assert.equal(candidate.shotIndex, null)
  assert.equal(candidate.impact.voice, 'missing')
  assert.deepEqual(candidate.impact.shots, [3])
  assert.deepEqual(candidate.impact.reuseChapters, ['第一章'])
  await preview(store, id, candidate, revision)
  await store.applyEdit(id, revision, candidate.id)
  const project = await store.readProject(id)
  assert.match(project.script, /^\[c\] 第二部分给出最终总结。$/mu)
  assert.deepEqual(planProject(project).rows.map((row) => row.stableId), ['a', 'b', 'c'])
})

test('edit validation rejects chapter-first offsets, unbound shots and malformed input', async (t) => {
  const { store, id, revision } = await fixture(t)
  const project = await store.readProject(id)
  const build = (request) => buildEditCandidate({ project, request })

  await assert.rejects(build({ lineId: 'a', shotIndex: 1, off: 0.5 }), /章节第一个镜头/)
  await assert.rejects(build({ lineId: 'b', shotIndex: 1, off: 0.2 }), /从这句口播开始/)
  await assert.rejects(build({ lineId: 'missing', text: '新的句子。' }), /不属于当前稿件/)
  await assert.rejects(build({ lineId: 'b', text: '第一行\n第二行' }), /换行/)
  await assert.rejects(build({ lineId: 'b', text: '[x] 带编号的句子' }), /显式句子编号/)
  await assert.rejects(build({ lineId: 'b', text: '新'.repeat(2001) }), /最多 2000/)
  await assert.rejects(build({ lineId: 'b', off: 0.2 }), /先选择一个镜头/)
  await assert.rejects(build({ lineId: 'b', shotIndex: 99, off: 0.2 }), /超出/)
  await assert.rejects(build({ lineId: 'b', shotIndex: 2, off: 99 }), /±30/)
  await assert.rejects(build({ lineId: 'b', shotIndex: 2, numberDelay: -1 }), /0–30/)
  await assert.rejects(build({ lineId: 'b', shotIndex: 2, numberEffect: 'fade' }), /roll 或 pop/)
  const noNumberShot = await build({ lineId: 'a', shotIndex: 1, numberDelay: 0.6 })
  assert.equal(noNumberShot.candidate.after.numberDelay, 0.6)
  assert.equal(noNumberShot.candidate.impact.numberReview, false)
  const unchanged = await build({ lineId: 'b' })
  assert.equal(unchanged.candidate.before.text, '这里给出 42% 的结论。')
  assert.deepEqual(unchanged.candidate.after, unchanged.candidate.before)
  const noShotNumbers = await build({ lineId: 'b', numberDelay: 0.5, numberEffect: 'pop' })
  assert.equal(noShotNumbers.candidate.shotIndex, null)
  assert.deepEqual(noShotNumbers.candidate.after, noShotNumbers.candidate.before)
  await assert.rejects(build({ lineId: 'b', text: '这里给出 43% 的结论。', voiceData: 'not-base64!!' }), /base64|配音数据/)
  const valid = await build({ lineId: 'b', text: '这里给出 43% 的结论。' })
  await assert.rejects(store.stageEditCandidate(id, revision - 1, valid.candidate, null), { code: 'REVISION_CONFLICT' })
  await assert.rejects(store.readEditState('../../escape'), /剧集标识无效/)
})

test('apply requires a preview for the current candidate and rejects a stale revision', async (t) => {
  const { store, id, revision } = await fixture(t)
  const { candidate } = await stage(store, id, revision, { lineId: 'b', text: '这里给出 44% 的结论。' })
  await assert.rejects(store.applyEdit(id, revision, candidate.id), /先预览/)
  await assert.rejects(store.applyEdit(id, revision, '00000000-0000-0000-0000-000000000000'), /没有这份改动候选/)

  await preview(store, id, candidate, revision)
  const next = (await store.saveScript(id, SCRIPT, revision)).revision
  assert.equal(next, revision + 1)
  await assert.rejects(store.applyEdit(id, revision, candidate.id), { code: 'REVISION_CONFLICT' })
  await assert.rejects(store.applyEdit(id, next, candidate.id), /已过期/)
  assert.equal((await store.readProject(id)).episode.revision, next)
})

test('discard removes the candidate and preview without bumping the revision', async (t) => {
  const { store, id, dir, revision } = await fixture(t)
  const { candidate } = await stage(store, id, revision, { lineId: 'b', text: '这里给出 45% 的结论。' })
  await preview(store, id, candidate, revision)
  const result = await store.discardEdit(id, revision, candidate.id)
  assert.equal(result.candidate, null)
  assert.equal(result.undo, null)
  const project = await store.readProject(id)
  assert.equal(project.episode.revision, revision)
  assert.equal(project.script, SCRIPT)
  assert.deepEqual(await store.readEditState(id), { candidate: null, undo: null })
  await assert.rejects(stat(join(store.root, 'edit-previews', id)), { code: 'ENOENT' })
})

test('candidate, preview and undo survive a restart', async (t) => {
  const { root, store, id, revision } = await fixture(t)
  const { candidate } = await stage(store, id, revision, { lineId: 'b', text: '这里给出 46% 的结论。' })
  await preview(store, id, candidate, revision)

  const restarted = await new ReviewFilmStore(root).init()
  const state = await restarted.readEditState(id)
  assert.equal(state.candidate.id, candidate.id)
  assert.deepEqual(state.candidate.preview, { before: { start: 0.15, duration: 1.2 }, after: { start: 0.15, duration: 1.2 } })
  const applied = await restarted.applyEdit(id, revision, candidate.id)
  const afterRestart = await new ReviewFilmStore(root).init()
  const undoState = await afterRestart.readEditState(id)
  assert.deepEqual(undoState.undo, applied.undo)
  assert.equal(undoState.candidate, null)
  const undone = await afterRestart.undoEdit(id, revision + 1, applied.undo.id)
  assert.equal(undone.episode.revision, revision + 2)
  assert.equal((await afterRestart.readProject(id)).script, SCRIPT)
})

test('two applies of the same candidate commit exactly once', async (t) => {
  const { store, id, revision } = await fixture(t)
  const { candidate } = await stage(store, id, revision, { lineId: 'b', text: '这里给出 47% 的结论。' })
  await preview(store, id, candidate, revision)
  const results = await Promise.allSettled([
    store.applyEdit(id, revision, candidate.id),
    store.applyEdit(id, revision, candidate.id),
  ])
  const fulfilled = results.filter((result) => result.status === 'fulfilled')
  const rejected = results.filter((result) => result.status === 'rejected')
  assert.equal(fulfilled.length, 1)
  assert.equal(rejected.length, 1)
  assert.equal((await store.readProject(id)).episode.revision, revision + 1)
  const undo = (await store.readEditState(id)).undo
  assert.equal(undo.revision, revision + 1)
})

test('a crash before the episode commit rolls the script and voice back on restart', async (t) => {
  const { root, store, id, dir, revision } = await fixture(t)
  const { candidate } = await stage(store, id, revision, {
    lineId: 'b', text: '这里给出 48% 的结论。', shotIndex: 2, off: 0.8,
  })
  await preview(store, id, candidate, revision)
  const applied = await store.applyEdit(id, revision, candidate.id)
  assert.equal(applied.episode.revision, revision + 1)

  const undoDir = join(dir, 'edit', 'undo', applied.undo.id)
  const oldRecord = JSON.parse(await readFile(join(undoDir, 'episode.json'), 'utf8'))
  await writeFile(join(dir, 'episode.json'), JSON.stringify(oldRecord, null, 2))
  await writeFile(join(dir, 'edit', 'journal.json'), JSON.stringify({
    mode: 'apply', targetRevision: revision + 1, undoId: applied.undo.id, candidateId: candidate.id,
  }, null, 2))

  const recovered = await new ReviewFilmStore(root).init()
  const project = await recovered.readProject(id)
  assert.equal(project.episode.revision, revision)
  assert.equal(project.script, SCRIPT)
  assert.equal(project.storyboard.shots[1].off, 0.4)
  assert.deepEqual(project.episode.numbers.b, { kind: 'stat', source: '实测' })
  assert.ok((await stat(join(dir, 'voice', 'b.wav'))).isFile())
  await assert.rejects(stat(join(dir, 'edit', 'journal.json')), { code: 'ENOENT' })
  await assert.rejects(stat(undoDir), { code: 'ENOENT' })
  assert.equal((await recovered.readEditState(id)).undo, null)
})

test('a crash after the episode commit keeps the new cut and removes the candidate', async (t) => {
  const { root, store, id, dir, revision } = await fixture(t)
  const { candidate } = await stage(store, id, revision, { lineId: 'b', text: '这里给出 49% 的结论。' })
  await preview(store, id, candidate, revision)
  const staged = (await store.readEditState(id)).candidate
  const applied = await store.applyEdit(id, revision, candidate.id)
  // Recreate the candidate pointer and body as if the process died before cleanup.
  await mkdir(join(dir, 'edit', 'candidates'), { recursive: true })
  await writeFile(join(dir, 'edit', 'candidates', `${staged.id}.json`), JSON.stringify(staged, null, 2))
  await writeFile(join(dir, 'edit', 'current.json'), JSON.stringify({
    candidateId: staged.id, baseRevision: revision, lineId: 'b', voice: null,
  }, null, 2))
  await mkdir(join(store.root, 'edit-previews', id, randomUUID()), { recursive: true })
  await writeFile(join(dir, 'edit', 'journal.json'), JSON.stringify({
    mode: 'apply', targetRevision: revision + 1, undoId: applied.undo.id, candidateId: candidate.id,
  }, null, 2))

  const recovered = await new ReviewFilmStore(root).init()
  assert.equal((await recovered.readProject(id)).episode.revision, revision + 1)
  assert.match((await recovered.readProject(id)).script, /49%/u)
  assert.deepEqual(await recovered.readEditState(id), { candidate: null, undo: applied.undo })
  await assert.rejects(stat(join(dir, 'edit', 'journal.json')), { code: 'ENOENT' })
  await assert.rejects(stat(join(dir, 'edit', 'current.json')), { code: 'ENOENT' })
})

test('an interrupted undo is completed on restart', async (t) => {
  const { root, store, id, dir, revision } = await fixture(t)
  const { candidate } = await stage(store, id, revision, { lineId: 'b', text: '这里给出 50% 的结论。' })
  await preview(store, id, candidate, revision)
  const applied = await store.applyEdit(id, revision, candidate.id)
  await writeFile(join(dir, 'edit', 'journal.json'), JSON.stringify({
    mode: 'undo', targetRevision: revision + 2, undoId: applied.undo.id,
  }, null, 2))

  const recovered = await new ReviewFilmStore(root).init()
  const project = await recovered.readProject(id)
  assert.equal(project.episode.revision, revision + 2)
  assert.equal(project.script, SCRIPT)
  assert.ok((await stat(join(dir, 'voice', 'b.wav'))).isFile())
  assert.deepEqual(await recovered.readEditState(id), { candidate: null, undo: null })
  await assert.rejects(stat(join(dir, 'edit', 'journal.json')), { code: 'ENOENT' })
})

test('damaged edit state is preserved, surfaced as a warning, and does not break the episode', async (t) => {
  const { root, store, id, dir, revision } = await fixture(t)
  await mkdir(join(dir, 'edit'), { recursive: true, mode: 0o700 })
  await writeFile(join(dir, 'edit', 'current.json'), '{not json')
  await writeFile(join(dir, 'edit', 'journal.json'), '{also not json')
  const recovered = await new ReviewFilmStore(root).init()
  const state = await recovered.readEditState(id)
  assert.equal(state.candidate, null)
  assert.equal(state.undo, null)
  assert.equal(state.warning.code, 'EDIT_RECOVERY')
  assert.match(state.warning.backup, /^journal\.corrupt-/u)
  assert.equal((await stat(join(dir, 'edit', state.warning.backup))).isFile(), true)
  await assert.rejects(stat(join(dir, 'edit', 'journal.json')), { code: 'ENOENT' })
  assert.equal((await recovered.readProject(id)).episode.revision, revision)
})

test('a newer candidate may replace the first only when it carries the compare-and-swap id', async (t) => {
  const { store, id, revision } = await fixture(t)
  const first = (await stage(store, id, revision, { lineId: 'b', text: '第一版结论。' })).candidate
  await assert.rejects(
    stage(store, id, revision, { lineId: 'b', text: '第二版结论。' }),
    { code: 'EDIT_CANDIDATE_CONFLICT' },
  )
  await assert.rejects(
    stage(store, id, revision, { lineId: 'b', text: '第二版结论。' }, { previousCandidateId: null }),
    { code: 'EDIT_CANDIDATE_CONFLICT' },
  )
  await assert.rejects(
    stage(store, id, revision, { lineId: 'b', text: '第二版结论。' }, {
      previousCandidateId: '00000000-0000-0000-0000-000000000000',
    }),
    { code: 'EDIT_CANDIDATE_STALE' },
  )
  const second = (await stage(
    store, id, revision, { lineId: 'b', text: '第二版结论。' }, { previousCandidateId: first.id },
  )).candidate
  await assert.rejects(store.recordEditPreview(id, first.id, revision, {
    before: { start: 0.15, duration: 1 }, after: { start: 0.15, duration: 1 },
  }, store.editPreviewDir(id, randomUUID())), /预览期间改动候选已更新/)
  assert.equal((await store.readEditState(id)).candidate.id, second.id)
  assert.equal((await store.readEditState(id)).candidate.preview, null)
})

test('implicit ids keep their identity when duplicate text would shift an occurrence', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'rf-edit-implicit-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const store = await new ReviewFilmStore(root).init()
  const created = await store.create('隐式编号')
  const script = '### 第一章\n同一句。\n同一句。\n### 第二章\n收尾。\n'
  let revision = (await store.readProject(created.id)).episode.revision
  revision = (await store.saveScript(created.id, script, revision)).revision
  revision = (await store.saveAssets(created.id, JSON.stringify(ASSETS, null, 2), revision)).revision
  let plan = planProject(await store.readProject(created.id))
  const originalIds = plan.rows.map((row) => row.stableId)
  assert.equal(new Set(originalIds).size, 3)
  const storyboard = {
    shots: [
      { line: plan.rows[0].stableId, layout: '全屏', sources: [{ id: '素材A' }] },
      { line: plan.rows[2].stableId, layout: '全屏', sources: [{ id: '素材A' }] },
    ],
  }
  revision = (await store.saveStoryboard(created.id, JSON.stringify(storyboard, null, 2), revision)).revision

  const built = await buildEditCandidate({
    project: await store.readProject(created.id),
    request: { lineId: originalIds[0], text: '改过的第一句。' },
  })
  await store.stageEditCandidate(created.id, revision, built.candidate, null)
  const outputDir = store.editPreviewDir(created.id, randomUUID())
  await mkdir(outputDir, { recursive: true })
  await writeFile(join(outputDir, 'before.mp4'), Buffer.from('before'))
  await writeFile(join(outputDir, 'after.mp4'), Buffer.from('after'))
  await store.recordEditPreview(created.id, built.candidate.id, revision, {
    before: { start: 0, duration: 1 }, after: { start: 0, duration: 1 },
  }, outputDir)
  await store.applyEdit(created.id, revision, built.candidate.id)
  plan = planProject(await store.readProject(created.id))
  assert.deepEqual(plan.rows.map((row) => row.stableId), originalIds)
  assert.match((await store.readProject(created.id)).script, /改过的第一句。/u)
})

test('a new text that references an unknown fact is rejected before it is staged', async (t) => {
  const { store, id } = await fixture(t)
  await assert.rejects(buildEditCandidate({
    project: await store.readProject(id),
    request: { lineId: 'b', text: '这里给出 {{nope}} 的结论。' },
  }), /事实未定义/)
})

test('a voice uploaded after staging blocks apply and is preserved instead of overwritten', async (t) => {
  const { store, id, dir, revision } = await fixture(t)
  const { candidate } = await stage(store, id, revision, { lineId: 'b', text: '这里给出 60% 的结论。' })
  await preview(store, id, candidate, revision)
  const lateVoice = tone(0.7)
  await writeFile(join(dir, 'voice', 'b.wav'), lateVoice, { mode: 0o600 })
  await assert.rejects(store.applyEdit(id, revision, candidate.id), { code: 'EDIT_SOURCE_CHANGED' })
  assert.deepEqual(await readFile(join(dir, 'voice', 'b.wav')), lateVoice)
  assert.equal((await store.readProject(id)).script, SCRIPT)
})

test('the store rejects another workspace and unsafe clip identifiers', async (t) => {
  const { root, store, id, revision } = await fixture(t)
  assert.throws(() => store.assertWorkspace({ workspacePath: join(root, 'elsewhere') }), /不属于当前能力包工作区/)
  await assert.rejects(store.readEditClip(id, '../../etc', 'before', 1024), /标识无效/)
  const { candidate } = await stage(store, id, revision, { lineId: 'b', text: '这里给出 61% 的结论。' })
  await assert.rejects(store.readEditClip(id, candidate.id, 'before', 1024), /预览已失效/)
  await assert.rejects(store.recordEditPreview(id, candidate.id, revision, {
    before: { start: 0, duration: 1 }, after: { start: 0, duration: 1 },
  }, '../outside'), /输出目录无效/)
  assert.throws(() => store.editPreviewDir(id, '../escape'), /预览标识无效/)
})