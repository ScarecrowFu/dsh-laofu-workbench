// Several finished experiments and their explicitly selected recordings become
// ONE review-film episode. The streams are consumed inside the receive call,
// copied into the episode's own media folder, and verified before any evidence
// is written, so a bad file can never leave a half-imported set behind.
import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdtemp, readFile, rm, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Readable } from 'node:stream'
import { promisify } from 'node:util'
import test from 'node:test'
import ReviewFilmStore from '../store.mjs'
import { filmStudio } from '../studio.mjs'
import { analyzeEpisodeAssets } from '../engine/analyze.mjs'

const execFileAsync = promisify(execFile)
const FFMPEG = process.env.LWB_FFMPEG?.trim() || 'ffmpeg'

function digest(bytes) {
  return createHash('sha256').update(bytes).digest('hex')
}

/** A real, tiny H.264 mp4: enough for ffprobe and the existing media engine. */
async function makeMp4(directory, name, color) {
  const path = join(directory, name)
  await execFileAsync(FFMPEG, [
    '-nostdin', '-v', 'error', '-y',
    '-f', 'lavfi', '-i', `color=c=${color}:s=160x90:d=0.8:r=10`,
    '-pix_fmt', 'yuv420p', '-c:v', 'libx264', '-preset', 'ultrafast',
    '-movflags', '+faststart', path,
  ], { timeout: 30_000 })
  return { path, bytes: await readFile(path) }
}

function run({ id, model, firstTokens = null, cumulativeTokens = null, artifacts = [`${id}.mp4`] }) {
  return {
    id,
    model: { model, displayName: model },
    status: 'succeeded',
    first: firstTokens ? { tokens: firstTokens } : null,
    cumulative: cumulativeTokens ? { tokens: cumulativeTokens } : null,
    artifacts,
    answer: `${model} 的答案`,
  }
}

function experiment({ id, version = 'v1', title, runs }) {
  return { id, version, title, question: { title, prompt: `${title}的提示` }, runs }
}

function artifact({ title = '三道测评', experiments, media }) {
  return {
    type: 'experiment-set',
    title,
    experiments,
    media: media ?? [],
  }
}

function streamMedia({ taskId, runId, path, file }) {
  return {
    taskId, runId, path,
    bytes: file.bytes.length,
    sha256: digest(file.bytes),
    open: () => Readable.from([file.bytes]),
  }
}

async function workspace(t) {
  const root = await mkdtemp(join(tmpdir(), 'lwb-review-film-set-'))
  const mediaRoot = await mkdtemp(join(tmpdir(), 'lwb-review-film-set-media-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  t.after(() => rm(mediaRoot, { recursive: true, force: true }))
  const store = await new ReviewFilmStore(root).init()
  return { root, mediaRoot, store, studio: filmStudio(store) }
}

const tokens = (cacheRead = 6, cacheWrite = 1, uncachedInput = 10, output = 2) =>
  ({ cacheRead, cacheWrite, uncachedInput, output })

test('produce accepts experiment-set and imports real videos as usable assets', async (t) => {
  const { root, mediaRoot, store, studio } = await workspace(t)
  assert.ok(studio.actions.produce.accepts.includes('experiment-set'))
  const clip = await makeMp4(mediaRoot, 'demo.mp4', 'navy')
  const experiments = [
    experiment({
      id: 'task-a', title: '第一题：速度',
      runs: [run({ id: 'run-a', model: '模型甲', firstTokens: tokens(), cumulativeTokens: tokens(100, 20, 200, 40) })],
    }),
    experiment({
      id: 'task-b', title: '第二题：准确率',
      runs: [run({ id: 'run-b', model: '模型乙', firstTokens: tokens(3, 0, 7, 5) })],
    }),
  ]
  const selectedPath = 'run-a.mp4'
  const media = [streamMedia({ taskId: 'task-a', runId: 'run-a', path: selectedPath, file: clip })]
  const handoff = { handoffId: 'handoff-set-0001', key: '["model-review","set","v1","review-film","produce",""]' }

  const created = await studio.actions.produce.receive({}, artifact({ experiments, media }), '', handoff)
  assert.equal(created.menu, 'studio')
  const { episode, facts, assets } = await store.readProject(created.id)
  assert.equal(episode.title, '三道测评')
  assert.deepEqual(facts.evidence.experiments, experiments)

  assert.equal(facts.evidence.media.length, 1)
  const evidence = facts.evidence.media[0]
  assert.deepEqual(
    { taskId: evidence.taskId, runId: evidence.runId, path: evidence.path, bytes: evidence.bytes, sha256: evidence.sha256 },
    { taskId: 'task-a', runId: 'run-a', path: selectedPath, bytes: clip.bytes.length, sha256: digest(clip.bytes) },
  )
  const asset = assets[evidence.alias]
  assert.ok(asset)
  assert.match(asset.file, /^media\//u)
  assert.equal(asset.origin.kind, 'experiment-video')
  assert.equal(asset.origin.path, selectedPath)
  const episodeDir = join(root, 'data', 'episodes', episode.id)
  const copied = join(episodeDir, asset.file)
  const info = await stat(copied)
  assert.equal(info.size, clip.bytes.length)
  assert.equal(digest(await readFile(copied)), digest(clip.bytes))

  // It is a normal asset for the existing analyze/storyboard pipeline.
  const analyzed = await analyzeEpisodeAssets({
    episodeDir,
    assets,
  })
  assert.equal(analyzed.media[evidence.alias].kind, 'video')
  assert.ok(analyzed.media[evidence.alias].duration > 0)

  // No absolute path from either side lands in this episode's public files.
  const publicText = JSON.stringify({ facts, assets })
  assert.equal(publicText.includes(root), false)
  assert.equal(publicText.includes(mediaRoot), false)

  // Replaying the same handoff must not add a second episode or restate facts.
  const before = episode.revision
  const replay = await studio.actions.produce.receive({}, artifact({ experiments, media }), '', handoff)
  assert.deepEqual(replay, created)
  assert.equal(store.entries().length, 1)
  assert.equal((await store.readProject(created.id)).episode.revision, before)
})

test('question-order and model keep first-round and cumulative usage apart without filling zero', async (t) => {
  const { store, studio } = await workspace(t)
  const experiments = [
    experiment({
      id: 'q1', title: '第一题',
      runs: [
        run({ id: 'r1', model: '模型甲', firstTokens: tokens(6, 1, 10, 2), cumulativeTokens: tokens(60, 10, 100, 20) }),
        run({ id: 'r2', model: '模型甲', firstTokens: tokens(1, 1, 2, 3), cumulativeTokens: tokens(11, 1, 20, 30) }),
        run({ id: 'r3', model: '模型乙', firstTokens: null, cumulativeTokens: null }),
      ],
    }),
    experiment({
      id: 'q2', title: '第二题',
      runs: [run({ id: 'r4', model: '模型丙', firstTokens: tokens(0, 0, 0, 0), cumulativeTokens: null })],
    }),
  ]
  const handoff = { handoffId: 'handoff-set-usage' }
  const created = await studio.actions.produce.receive({}, artifact({ experiments }), '', handoff)
  const { facts } = await store.readProject(created.id)

  assert.equal(facts.values['第1题·模型甲·首轮用量'], 19)
  assert.equal(facts.values['第1题·模型甲·累计用量'], 190)
  assert.equal(facts.values['第1题·模型甲·第2次·首轮用量'], 7, 'a repeated model gets its own run key')
  assert.equal(facts.values['第1题·模型甲·第2次·累计用量'], 62)
  assert.equal(facts.values['第1题·模型乙·首轮用量'], undefined, 'unknown usage is omitted, not zero')
  assert.equal(facts.values['第1题·模型乙·累计用量'], undefined)
  assert.equal(facts.values['第2题·模型丙·首轮用量'], 0, 'a real all-zero measurement stays zero')
  assert.equal(facts.values['第2题·模型丙·累计用量'], undefined)
  assert.equal(Object.values(facts.values).some((value) => value === undefined), false)
})

test('a bad stream fails the whole set and a replay from the same handoff recovers it', async (t) => {
  const { root, mediaRoot, store, studio } = await workspace(t)
  const good = await makeMp4(mediaRoot, 'good.mp4', 'green')
  const bad = await makeMp4(mediaRoot, 'bad.mp4', 'red')
  const experiments = [
    experiment({
      id: 'task-a', title: '第一题',
      runs: [run({ id: 'run-a', model: '模型甲', firstTokens: tokens(), artifacts: ['good.mp4'] })],
    }),
    experiment({
      id: 'task-b', title: '第二题',
      runs: [run({ id: 'run-b', model: '模型乙', firstTokens: tokens(), artifacts: ['bad.mp4'] })],
    }),
  ]
  const media = [
    streamMedia({ taskId: 'task-a', runId: 'run-a', path: 'good.mp4', file: good }),
    { ...streamMedia({ taskId: 'task-b', runId: 'run-b', path: 'bad.mp4', file: bad }), sha256: '0'.repeat(64) },
  ]
  const handoff = { handoffId: 'handoff-set-bad' }

  await assert.rejects(
    studio.actions.produce.receive({}, artifact({ experiments, media }), '', handoff),
    /摘要与记录不一致/u,
  )
  assert.equal(store.entries().length, 0, 'a bad stream creates no half-imported episode')

  const repaired = media.map((entry, index) => index === 1
    ? { ...entry, sha256: digest(bad.bytes) }
    : entry)
  const created = await studio.actions.produce.receive({}, artifact({ experiments, media: repaired }), '', handoff)
  assert.equal(store.entries().length, 1)
  assert.deepEqual(store.entries()[0].id, created.id)
  const project = await store.readProject(created.id)
  assert.equal(project.facts.evidence.media.length, 2)
  for (const item of project.facts.evidence.media) {
    const asset = project.assets[item.alias]
    assert.ok(asset)
    assert.equal(digest(await readFile(join(root, 'data', 'episodes', created.id, asset.file))), item.sha256)
  }
})

test('non-video bytes, absolute paths and unregistered media are refused before any evidence', async (t) => {
  const { mediaRoot, store, studio } = await workspace(t)
  const fake = { path: join(mediaRoot, 'fake.mp4'), bytes: Buffer.from('this is not a video') }
  const notchosen = await makeMp4(mediaRoot, 'not-chosen.mp4', 'yellow')
  const experiments = [
    experiment({
      id: 'task-a', title: '第一题',
      runs: [run({ id: 'run-a', model: '模型甲', firstTokens: tokens(), artifacts: ['fake.mp4'] })],
    }),
  ]
  const handoff = { handoffId: 'handoff-set-invalid' }

  await assert.rejects(
    studio.actions.produce.receive({}, artifact({
      experiments,
      media: [streamMedia({ taskId: 'task-a', runId: 'run-a', path: 'fake.mp4', file: fake })],
    }), '', handoff),
    /不是可读取的视频/u,
  )
  assert.equal(store.entries().length, 0, 'invalid media never creates an episode')

  await assert.rejects(
    studio.actions.produce.receive({}, artifact({
      experiments,
      media: [streamMedia({
        taskId: 'task-a', runId: 'run-a', path: 'not-chosen.mp4',
        file: notchosen,
      })],
    }), '', { handoffId: 'handoff-set-extra' }),
    /不是本轮已登记的视频产物/u,
  )

  const absolute = experiment({
    id: 'task-b', title: '第二题',
    runs: [run({ id: 'run-b', model: '模型乙', firstTokens: tokens(), artifacts: ['/tmp/secret.mp4'] })],
  })
  await assert.rejects(
    studio.actions.produce.receive({}, artifact({
      experiments: [absolute],
      media: [{
        taskId: 'task-b', runId: 'run-b', path: '/tmp/secret.mp4',
        bytes: notchosen.bytes.length, sha256: digest(notchosen.bytes),
        open: () => Readable.from([notchosen.bytes]),
      }],
    }), '', { handoffId: 'handoff-set-absolute' }),
    /绝对路径/u,
  )
  assert.equal(store.entries().length, 0, 'validation happens before an episode is created')
})

test('a completed replay leaves an edited manuscript alone', async (t) => {
  const { store, studio } = await workspace(t)
  const experiments = [
    experiment({ id: 'task-a', title: '第一题', runs: [run({ id: 'run-a', model: '模型甲', firstTokens: tokens() })] }),
  ]
  const handoff = { handoffId: 'handoff-set-edit' }
  const created = await studio.actions.produce.receive({}, artifact({ experiments }), '', handoff)

  let project = await store.readProject(created.id)
  const edited = '### 我改过的开场\n\n这是创作者自己写的句子。\n'
  await store.saveScript(created.id, edited, project.episode.revision)
  project = await store.readProject(created.id)
  const revision = project.episode.revision

  const replay = await studio.actions.produce.receive({}, artifact({ experiments }), '', handoff)
  assert.equal(replay.id, created.id)
  const after = await store.readProject(created.id)
  assert.equal(after.script, edited)
  assert.equal(after.episode.revision, revision)
})