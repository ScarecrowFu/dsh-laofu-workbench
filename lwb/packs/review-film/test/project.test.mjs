import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import ReviewFilmStore, { RevisionConflictError } from '../store.mjs'
import { planProject } from '../engine/project.mjs'

async function workspace(t) {
  const root = await mkdtemp(join(tmpdir(), 'lwb-review-film-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  return new ReviewFilmStore(root).init()
}

async function plan(store, id) {
  return planProject(await store.readProject(id))
}

test('creating episodes numbers them and writes the five files', async (t) => {
  const store = await workspace(t)
  const first = await store.create('第一期的标题')
  assert.equal(first.number, 'EP1')
  assert.equal(first.revision, 0)
  const second = await store.create('')
  assert.equal(second.number, 'EP2')
  assert.equal(second.title, '未命名视频')
  const project = await store.readProject(first.id)
  assert.equal(project.script, '### 开场\n\n')
  assert.deepEqual(project.assets, {})
  assert.deepEqual(project.storyboard, { shots: [] })
  assert.deepEqual(project.facts.prices, [0, 0, 0])
  assert.deepEqual(store.list().map((entry) => entry.number), ['EP2', 'EP1'])
})

test('saving the script bumps the revision and produces stable rows', async (t) => {
  const store = await workspace(t)
  const episode = await store.create('测试')
  const saved = await store.saveScript(episode.id, '### 开场\n[a] 一句。\n### 第一题\n[b] 两句。\n', episode.revision)
  assert.equal(saved.revision, 1)
  const result = await plan(store, episode.id)
  assert.equal(result.rows.length, 2)
  assert.deepEqual(result.rows.map((row) => row.stableId), ['a', 'b'])
  assert.equal(result.chapters.length, 2)
  assert.equal(result.stages.find((stage) => stage.id === 'script').state, 'ready')
  assert.equal(result.summary.stage, 'evidence')
  assert.equal(result.summary.ready, false)
})

test('a stale revision is a conflict rather than the last write winning', async (t) => {
  const store = await workspace(t)
  const episode = await store.create('测试')
  await store.saveScript(episode.id, '### 开场\n一句。\n', 0)
  await assert.rejects(
    () => store.saveScript(episode.id, '### 开场\n另一句。\n', 0),
    (error) => error instanceof RevisionConflictError && error.code === 'REVISION_CONFLICT',
  )
})

test('a broken fact table is reported by plan instead of crashing the page', async (t) => {
  const store = await workspace(t)
  const episode = await store.create('测试')
  await store.saveFacts(episode.id, { prices: [1, 2] }, 0)
  const result = await plan(store, episode.id)
  assert.ok(result.diagnostics.some((item) => item.code === 'FACTS'))
  assert.equal(result.stages.find((stage) => stage.id === 'evidence').state, 'issues')
})

test('a complete editing state is still not deliverable until voice and cut land', async (t) => {
  const store = await workspace(t)
  const episode = await store.create('测试')
  await store.saveScript(episode.id, '### 开场\n[a] 一句。\n### 第一题\n[b] 两句。\n', 0)
  const afterScript = await store.readProject(episode.id)
  await store.saveFacts(episode.id, {
    prices: [0, 0, 0],
    runs: { a: { source: '本期测试', scope: '制作首轮', read: 100, input: 10, output: 5 } },
  }, afterScript.episode.revision)
  const afterFacts = await store.readProject(episode.id)
  await store.saveStoryboard(episode.id, {
    shots: [
      { line: 'a', sources: [{ id: '新' }] },
      { line: 'b', sources: [{ id: '新' }] },
    ],
  }, afterFacts.episode.revision)
  const result = await plan(store, episode.id)
  assert.deepEqual(result.stages.map((stage) => stage.state), ['ready', 'ready', 'ready', 'empty', 'empty'])
  assert.equal(result.summary.ready, false)
  assert.equal(result.summary.stage, 'voice')
  assert.equal(result.shots.length, 2)
  assert.ok(result.diagnostics.some((item) => item.code === 'SHOT_ASSETS_EMPTY'))
})

test('malformed JSON is rejected with a readable message', async (t) => {
  const store = await workspace(t)
  const episode = await store.create('测试')
  await assert.rejects(() => store.saveFacts(episode.id, '{', 0), /不是有效 JSON/u)
})