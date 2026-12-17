import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { SpokenVideoProjectStore } from '../spoken-video-store.mjs'
import { spokenStudio } from '../studio.mjs'

async function workspace(t) {
  const root = await mkdtemp(join(tmpdir(), 'lwb-spoken-handoff-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  return { root, ctx: { workspacePath: root } }
}

const idea = {
  id: 'brief-1', version: 1, type: 'idea', title: '咖啡的风味', note: '用可见的实验开场',
  profile: { audience: '咖啡爱好者', style: '短句' },
}

test('the studio handoff id is stored on the project and replayed without a second project', async (t) => {
  const { ctx } = await workspace(t)
  const store = new SpokenVideoProjectStore()
  const studio = spokenStudio(store)
  const handoff = { handoffId: 'handoff-spoken-0001', key: '["studio","brief-1",1,"write","write",""]' }

  const first = await studio.actions.write.receive(ctx, idea, '', handoff)
  const second = await studio.actions.write.receive(ctx, idea, '', handoff)
  assert.deepEqual(second, first)
  const rows = await store.list(ctx)
  assert.equal(rows.length, 1)
  assert.equal(rows[0].id, first.id)
  assert.deepEqual(rows[0].sourceHandoff, handoff)

  const detail = await store.get(ctx, { projectId: first.id })
  assert.deepEqual(detail.completedStages, ['signals', 'topic'])
  assert.equal(detail.revision, 3, 'create + signals + topic, with no repeated commits')
  assert.deepEqual(detail.sourceHandoff, handoff)
  assert.equal(detail.artifacts.signals.data.items.length, 1)
  assert.equal(detail.artifacts.signals.data.items[0].text, '用可见的实验开场\n咖啡爱好者\n短句')
  assert.equal(detail.artifacts.topic.data.title, '咖啡的风味')

  await studio.actions.write.receive(ctx, idea, '', handoff)
  assert.equal((await store.get(ctx, { projectId: first.id })).revision, 3)
  assert.equal((await store.list(ctx)).length, 1)
})

test('a project created by an interrupted handoff is completed rather than duplicated', async (t) => {
  const { ctx } = await workspace(t)
  const store = new SpokenVideoProjectStore()
  const studio = spokenStudio(store)
  const handoff = { handoffId: 'handoff-spoken-0002', key: '["studio","brief-2",1,"write","write",""]' }
  const created = await store.create(ctx, { title: '断点项目', sourceHandoff: handoff })
  assert.deepEqual(created.sourceHandoff, handoff)

  const result = await studio.actions.write.receive(ctx, { ...idea, id: 'brief-2', title: '断点项目', note: '从断点继续' }, '', handoff)
  assert.equal(result.id, created.id)
  assert.equal((await store.list(ctx)).length, 1)
  const detail = await store.get(ctx, { projectId: created.id })
  assert.deepEqual(detail.completedStages, ['signals', 'topic'])
  assert.equal(detail.revision, 3)
  assert.equal(detail.artifacts.signals.data.items[0].text, '从断点继续\n咖啡爱好者\n短句')
})

test('projects created without a handoff keep their old shape', async (t) => {
  const { ctx } = await workspace(t)
  const store = new SpokenVideoProjectStore()
  const project = await store.create(ctx, { title: '旧项目' })
  assert.equal('sourceHandoff' in project, false)
  const [row] = await store.list(ctx)
  assert.equal('sourceHandoff' in row, false)
  assert.equal((await store.get(ctx, { projectId: project.id })).sourceHandoff, undefined)
})
