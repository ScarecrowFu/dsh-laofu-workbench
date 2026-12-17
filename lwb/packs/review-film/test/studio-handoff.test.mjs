import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import ReviewFilmStore from '../store.mjs'
import { filmStudio } from '../studio.mjs'

async function workspace(t) {
  const root = await mkdtemp(join(tmpdir(), 'lwb-review-film-handoff-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const store = await new ReviewFilmStore(root).init()
  return { root, store, studio: filmStudio(store) }
}

const material = {
  id: 'task', type: 'experiment', version: 'v1', title: '一次测评', updatedAt: 'v1',
  runs: [{
    id: 'run', model: { model: 'test' }, status: 'succeeded',
    first: { tokens: { uncachedInput: 10, output: 2, cacheRead: 6, cacheWrite: 1 } },
    cumulative: { tokens: { output: 600 } },
  }],
}

test('the studio handoff id is stored on the episode and replayed without a second episode', async (t) => {
  const { store, studio } = await workspace(t)
  const handoff = { handoffId: 'handoff-film-0001', key: '["model","task","v1","film","produce",""]' }

  const first = await studio.actions.produce.receive({}, material, '', handoff)
  const second = await studio.actions.produce.receive({}, material, '', handoff)
  assert.deepEqual(second, first)
  const entries = store.entries()
  assert.equal(entries.length, 1)
  assert.equal(entries[0].id, first.id)
  assert.deepEqual(entries[0].sourceHandoff, handoff)

  const { episode, facts } = await store.readProject(first.id)
  assert.deepEqual(episode.sourceHandoff, handoff)
  assert.equal(facts.values['实验1首轮用量'], 19)
  assert.equal(facts.evidence.task, 'task')
  assert.equal(episode.revision, 1, 'create + saveFacts, with no repeated write on replay')
})

test('an episode created before its facts were saved is completed on replay', async (t) => {
  const { store, studio } = await workspace(t)
  const handoff = { handoffId: 'handoff-film-0002', key: '["model","task","v1","film","produce",""]' }
  const created = await store.create('一次测评', { sourceHandoff: handoff })
  assert.deepEqual(created.sourceHandoff, handoff)

  const result = await studio.actions.produce.receive({}, material, '', handoff)
  assert.equal(result.id, created.id)
  assert.equal(store.entries().length, 1)
  const { episode, facts } = await store.readProject(created.id)
  assert.equal(facts.values['实验1首轮用量'], 19)
  assert.equal(episode.revision, 1)

  await studio.actions.produce.receive({}, material, '', handoff)
  assert.equal((await store.readProject(created.id)).episode.revision, 1)
})

test('episodes without a handoff omit it and a reopened store still finds the recorded one', async (t) => {
  const { root, store, studio } = await workspace(t)
  const legacy = await store.create('旧片')
  assert.equal('sourceHandoff' in legacy, false)
  assert.equal('sourceHandoff' in store.entries().find(entry => entry.id === legacy.id), false)

  const handoff = { handoffId: 'handoff-film-0003', key: '["idea","brief","1","film","produce",""]' }
  const created = await studio.actions.produce.receive({}, { ...material, type: 'idea', id: 'brief', note: '想法' }, '', handoff)
  const reopened = await new ReviewFilmStore(root).init()
  assert.deepEqual(reopened.entries().find(entry => entry.id === created.id).sourceHandoff, handoff)
  assert.deepEqual((await reopened.readProject(created.id)).episode.sourceHandoff, handoff)
})
