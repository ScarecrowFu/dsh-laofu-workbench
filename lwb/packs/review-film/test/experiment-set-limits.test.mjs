// The receiving store caps facts.json and assets.json at 1 MiB. A large set must
// be refused before an episode exists or a stream is opened: otherwise twenty
// long answers fail only at the last write and leave an empty project behind.
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdtemp, readdir, rm, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Readable } from 'node:stream'
import test from 'node:test'
import ReviewFilmStore, { JSON_LIMIT } from '../store.mjs'
import { filmStudio } from '../studio.mjs'

function digest(bytes) {
  return createHash('sha256').update(bytes).digest('hex')
}

function run({ id, model, artifacts = [], answer = '回答' }) {
  return {
    id,
    model: { model, displayName: model },
    status: 'succeeded',
    first: null,
    cumulative: null,
    artifacts,
    answer,
  }
}

function experiment({ id, title, runs }) {
  return { id, version: 'v1', title, question: { title, prompt: `${title}的提示` }, runs }
}

function artifact({ title, experiments, media = [] }) {
  return { type: 'experiment-set', title, experiments, media }
}

function streamMedia({ taskId, runId, path, content, opened }) {
  return {
    taskId,
    runId,
    path,
    bytes: content.length,
    sha256: digest(content),
    open: () => {
      opened.count += 1
      return Readable.from([content])
    },
  }
}

async function workspace(t) {
  const root = await mkdtemp(join(tmpdir(), 'lwb-review-film-limits-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const store = await new ReviewFilmStore(root).init()
  return { root, store, studio: filmStudio(store) }
}

test('twenty long answers are refused before a project is created or a stream opened', async (t) => {
  assert.equal(JSON_LIMIT, 1024 * 1024)
  const { root, store, studio } = await workspace(t)
  const experiments = Array.from({ length: 20 }, (_, index) => experiment({
    id: `task-${index}`,
    title: `第 ${index + 1} 题`,
    runs: [run({
      id: `run-${index}`,
      model: '模型甲',
      artifacts: ['clip.mp4'],
      // 20 × 60 KB of answers alone is well past the 1 MiB facts budget.
      answer: 'x'.repeat(60_000),
    })],
  }))
  const opened = { count: 0 }
  const media = [streamMedia({
    taskId: 'task-0', runId: 'run-0', path: 'clip.mp4',
    content: Buffer.from('video'), opened,
  })]

  await assert.rejects(
    () => studio.actions.produce.receive({}, artifact({ title: '二十道长回答', experiments, media }), '', { handoffId: 'too-large-facts' }),
    /事实表.*减少题目|减少题目.*重新选择/u,
  )

  assert.equal(opened.count, 0, 'no stream was opened')
  assert.equal(store.entries().length, 0, 'no episode was created')
  assert.deepEqual(await readdir(join(root, 'data', 'episodes')), [], 'no empty project was left behind')
  assert.equal(await stat(join(root, 'data', '.intake')).catch(() => null), null, 'no staging folder was left behind')
})

test('the same twenty questions fit when the answers are short', async (t) => {
  const { store, studio } = await workspace(t)
  const experiments = Array.from({ length: 20 }, (_, index) => experiment({
    id: `task-${index}`,
    title: `第 ${index + 1} 题`,
    runs: [run({ id: `run-${index}`, model: '模型甲', answer: 'x'.repeat(500) })],
  }))
  const created = await studio.actions.produce.receive({}, artifact({ title: '二十道短回答', experiments }), '', { handoffId: 'fits-facts' })
  const project = await store.readProject(created.id)
  assert.equal(project.facts.evidence.experiments.length, 20)
  assert.equal(project.facts.evidence.media.length, 0)
})

test('an assets table that would cross 1 MiB is refused before the new media is opened', async (t) => {
  const { root, store, studio } = await workspace(t)
  const handoff = { handoffId: 'too-large-assets' }
  const existing = await store.create('已有工程', { sourceHandoff: handoff })
  // Just under the store's own limit; one more media entry pushes it over.
  const big = JSON.stringify({ big: 'x'.repeat(1_047_800) }, null, 2)
  assert.ok(Buffer.byteLength(big, 'utf8') <= JSON_LIMIT)
  await store.saveAssets(existing.id, big, existing.revision)

  const path = `${'a'.repeat(1_000)}.mp4`
  const experiments = [experiment({
    id: 'task-a', title: '素材上限',
    runs: [run({ id: 'run-a', model: '模型甲', artifacts: [path] })],
  })]
  const opened = { count: 0 }
  const media = [streamMedia({ taskId: 'task-a', runId: 'run-a', path, content: Buffer.from('video'), opened })]

  await assert.rejects(
    () => studio.actions.produce.receive({}, artifact({ title: '素材上限', experiments, media }), '', handoff),
    /素材表.*减少题目|减少题目.*重新选择/u,
  )

  assert.equal(opened.count, 0, 'no stream was opened')
  const project = await store.readProject(existing.id)
  assert.equal(project.facts.evidence, undefined, 'facts were not written')
  assert.equal(project.assets.big.length, 1_047_800, 'the existing assets were not replaced')
  assert.equal(project.episode.revision, 1, 'assets were not half-imported')
  assert.equal(store.entries().length, 1)
  assert.equal(await stat(join(root, 'data', '.intake')).catch(() => null), null, 'no staging folder was left behind')
})

test('AVI is refused as a media type before its stream is consumed', async (t) => {
  const { store, studio } = await workspace(t)
  const experiments = [experiment({
    id: 'task-a', title: '格式',
    runs: [run({ id: 'run-a', model: '模型甲', artifacts: ['clip.avi'] })],
  })]
  const opened = { count: 0 }
  const media = [streamMedia({
    taskId: 'task-a', runId: 'run-a', path: 'clip.avi',
    content: Buffer.from('AVI?'), opened,
  })]

  await assert.rejects(
    () => studio.actions.produce.receive({}, artifact({ title: '格式', experiments, media }), '', { handoffId: 'avi' }),
    /只接收已有引擎支持的视频格式/u,
  )
  assert.equal(opened.count, 0, 'the unsupported stream was never opened')
  assert.equal(store.entries().length, 0)
})