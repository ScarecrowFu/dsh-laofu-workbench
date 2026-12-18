import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { SpokenVideoProjectStore } from '../spoken-video-store.mjs'
import { spokenVideoDataPath } from '../spoken-video-paths.mjs'
import { spokenStudio } from '../studio.mjs'

async function setup(t) {
  const root = await mkdtemp(join(tmpdir(), 'lwb-spoken-script-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  return { root, ctx: { workspacePath: root }, store: new SpokenVideoProjectStore() }
}

const body = '\n第一段完整的稿子。\n\n第二段保留换行与首尾空白。\n'
const handoff = { handoffId: 'handoff-spoken-script-0001', key: '["studio","brief-script",1,"voiceover","voiceover",""]' }

test('the voiceover handoff imports, approves and replays one script project', async (t) => {
  const { root, ctx, store } = await setup(t)
  const studio = spokenStudio(store)
  const artifact = { id: 'brief-script', version: 1, type: 'script', title: '已有稿', scriptText: body }

  const first = await studio.actions.voiceover.receive(ctx, artifact, '', handoff)
  const second = await studio.actions.voiceover.receive(ctx, artifact, '', handoff)
  assert.deepEqual(second, first)
  assert.deepEqual(first, { id: first.id, menu: 'audio-captions', title: '已有稿' })
  const rows = await store.list(ctx)
  assert.equal(rows.length, 1)
  assert.deepEqual(rows[0].sourceHandoff, handoff)
  const detail = await store.get(ctx, { projectId: first.id })
  assert.equal(detail.completedStages.join(','), 'topic,script')
  assert.equal(detail.revision, 3)
  assert.equal(detail.stage, 'script')
  assert.equal(detail.artifacts.script.data.body, body)
  assert.equal(detail.scriptApproval?.current, true)
  const projectFile = JSON.parse(await readFile(join(spokenVideoDataPath(root), 'projects', first.id, 'project.json'), 'utf8'))
  assert.deepEqual(projectFile.receipts.map(receipt => receipt.operation), ['topic:studio-script-topic', 'script:studio-script-body'])
})

test('a project created before an interrupted handoff is completed instead of duplicated', async (t) => {
  const { ctx, store } = await setup(t)
  const studio = spokenStudio(store)
  const created = await store.create(ctx, { title: '断点稿', sourceHandoff: handoff })
  await store.commit(ctx, {
    projectId: created.id, expectedRevision: created.revision, stage: 'topic',
    idempotencyKey: 'existing-topic', payload: { title: '断点稿' },
  })

  const result = await studio.actions.voiceover.receive(ctx, { id: 'brief-script', version: 1, title: '断点稿', scriptText: body }, '', handoff)
  assert.deepEqual(result, { id: created.id, menu: 'audio-captions', title: '断点稿' })
  assert.equal((await store.list(ctx)).length, 1)
  const detail = await store.get(ctx, { projectId: created.id })
  assert.equal(detail.completedStages.join(','), 'topic,script')
  assert.equal(detail.artifacts.script.data.body, body)
  assert.equal(detail.scriptApproval?.current, true)
})

test('an over-limit or empty script is refused before a project is created', async (t) => {
  const { ctx, store } = await setup(t)
  const studio = spokenStudio(store)
  await assert.rejects(
    studio.actions.voiceover.receive(ctx, { title: '太长', scriptText: 'x'.repeat(30001) }, '', handoff),
    /30000.*不会截断/u,
  )
  await assert.rejects(
    studio.actions.voiceover.receive(ctx, { title: '空稿', scriptText: ' \n ' }, '', handoff),
    /正文为空/u,
  )
  assert.deepEqual(await store.list(ctx), [])
})

test('a replay never overwrites a differing saved script', async (t) => {
  const { ctx, store } = await setup(t)
  const studio = spokenStudio(store)
  const artifact = { id: 'brief-script', version: 1, title: '已有稿', scriptText: body }
  const first = await studio.actions.voiceover.receive(ctx, artifact, '', handoff)

  await assert.rejects(
    studio.actions.voiceover.receive(ctx, { ...artifact, scriptText: '另一份稿子' }, '', handoff),
    /已有不同稿件/u,
  )
  const detail = await store.get(ctx, { projectId: first.id })
  assert.equal(detail.artifacts.script.data.body, body)
})