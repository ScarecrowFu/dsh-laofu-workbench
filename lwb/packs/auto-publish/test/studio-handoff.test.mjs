import assert from 'node:assert/strict'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { AutoPublishStore } from '../auto-publish-store.mjs'
import { blankTask, normalizeTask } from '../auto-publish-task.mjs'
import { publishingStudio } from '../studio.mjs'

async function workspace(t) {
  const root = await mkdtemp(join(tmpdir(), 'lwb-auto-publish-handoff-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const store = await new AutoPublishStore(root).init()
  return { root, store, studio: publishingStudio(store, { list: async () => [] }) }
}

function delivery(path) {
  return {
    type: 'video', version: 1, title: '如何用一杯咖啡解释萃取', description: '正文内容',
    path, covers: {}, tags: ['咖啡'],
  }
}

test('the studio handoff id is stored on the task and replayed before any asset freeze', async (t) => {
  const { root, store, studio } = await workspace(t)
  const video = join(root, 'film.mp4')
  await writeFile(video, 'fixture')
  const handoff = { handoffId: 'handoff-auto-0001', key: '["studio","film",1,"auto-publish","prepare",""]' }

  const first = await studio.actions.prepare.receive({}, delivery(video), '发到抖音', handoff)
  const task = await store.getTask(first.id)
  assert.deepEqual(task.sourceHandoff, handoff)
  assert.equal(task.sourceAssets.video.frozenPath, task.video.path)

  // Replaying must find the task before freezeTaskAssets: the source is gone
  // and a second freeze would fail (or create a second task).
  await rm(video)
  const again = await studio.actions.prepare.receive({}, delivery(video), '发到抖音', handoff)
  assert.deepEqual(again, first)
  assert.deepEqual((await store.listTasks()).map(item => item.id), [first.id])
  assert.deepEqual((await store.getTask(first.id)).sourceHandoff, handoff)
})

test('a different handoff id or no handoff still creates a new task', async (t) => {
  const { root, store, studio } = await workspace(t)
  const video = join(root, 'film.mp4')
  await writeFile(video, 'fixture')
  const first = await studio.actions.prepare.receive({}, delivery(video), '发到抖音', { handoffId: 'handoff-auto-0002', key: 'one' })
  const second = await studio.actions.prepare.receive({}, delivery(video), '发到抖音', { handoffId: 'handoff-auto-0003', key: 'two' })
  const legacy = await studio.actions.prepare.receive({}, delivery(video), '发到抖音')
  assert.equal(new Set([first.id, second.id, legacy.id]).size, 3)
  assert.equal((await store.listTasks()).length, 3)
  assert.equal((await store.getTask(legacy.id)).sourceHandoff, undefined)
})

test('normalizeTask keeps sourceHandoff across edits and old records omit it', () => {
  const handoff = { handoffId: 'handoff-auto-0004', key: '["k"]' }
  const base = normalizeTask({ ...blankTask(), copy: { title: '标题' }, sourceHandoff: handoff })
  assert.deepEqual(base.sourceHandoff, handoff)

  const edited = normalizeTask({ ...base, copy: { ...base.copy, title: '新标题' } }, base)
  assert.deepEqual(edited.sourceHandoff, handoff)

  const omitted = normalizeTask({ ...edited, sourceHandoff: undefined }, edited)
  assert.deepEqual(omitted.sourceHandoff, handoff)
  const cleared = normalizeTask({ ...edited, sourceHandoff: null }, edited)
  assert.equal('sourceHandoff' in cleared, false)
  assert.equal('sourceHandoff' in normalizeTask({ copy: { title: '没有交接' } }), false)
  assert.equal(normalizeTask({ sourceHandoff: { handoffId: '   ' } }).sourceHandoff, undefined)
})
