import assert from 'node:assert/strict'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { AutoPublishBatchStore } from '../auto-publish-batches.mjs'

async function workspace(t) {
  const root = await mkdtemp(join(tmpdir(), 'ap-batches-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  return root
}

function request(overrides = {}) {
  return {
    taskId: 'task-1', taskRevision: 3, mode: 'now', digest: 'sha',
    platforms: ['douyin', 'bilibili', 'xiaohongshu'],
    authorization: { contentSha256: 'abc', identityKey: 'douyin:laofu' },
    ...overrides,
  }
}

test('the approved order is durable and one batch runs at a time', async t => {
  const root = await workspace(t)
  const store = await new AutoPublishBatchStore(root).init()
  const batch = await store.create(request())
  assert.equal(batch.state, 'running')
  assert.deepEqual(batch.items.map(item => item.status), ['queued', 'queued', 'queued'])
  assert.equal((await store.active()).id, batch.id)
  await assert.rejects(store.create(request({ taskId: 'task-2' })), /一批发布/)
  const afterRestart = await new AutoPublishBatchStore(root).init()
  assert.equal((await afterRestart.get(batch.id)).state, 'interrupted')
  assert.equal(await afterRestart.active(), null)
})

test('settled receipts are kept, in-flight item is interrupted, queued items are not started', async t => {
  const root = await workspace(t)
  const store = await new AutoPublishBatchStore(root).init()
  const batch = await store.create(request())
  await store.startItem(batch.id, 'douyin', 'run-a')
  await store.settleItem(batch.id, 'douyin', { runId: 'run-a', status: 'succeeded' })
  await store.startItem(batch.id, 'bilibili', 'run-b')
  const restarted = await new AutoPublishBatchStore(root).init()
  const view = await restarted.get(batch.id)
  assert.equal(view.state, 'interrupted')
  assert.equal(view.items[0].status, 'succeeded')
  assert.equal(view.items[1].status, 'interrupted')
  assert.equal(view.items[2].status, 'queued')
  assert.equal(view.items[2].runId, null)
  assert.equal(await restarted.active(), null)
})

test('an explicit stop survives a restart and is not mistaken for a rollback', async t => {
  const root = await workspace(t)
  const store = await new AutoPublishBatchStore(root).init()
  const batch = await store.create(request())
  await store.startItem(batch.id, 'douyin', 'run-a')
  await store.settleItem(batch.id, 'douyin', { runId: 'run-a', status: 'succeeded' })
  await store.requestStop(batch.id)
  const restarted = await new AutoPublishBatchStore(root).init()
  const view = await restarted.get(batch.id)
  assert.equal(view.state, 'stopped')
  assert.equal(view.stopRequested, true)
  assert.equal(view.items[0].status, 'succeeded')
  assert.equal(view.items[1].status, 'queued')
})

test('finishing a batch persists completed and attention states', async t => {
  const root = await workspace(t)
  const store = await new AutoPublishBatchStore(root).init()
  const first = await store.create(request())
  await store.settleItem(first.id, 'douyin', { runId: 'r1', status: 'succeeded' })
  await store.finish(first.id, 'attention')
  assert.equal((await store.get(first.id)).state, 'attention')
  const second = await store.create(request({ taskId: 'task-2' }))
  await store.finish(second.id, 'completed')
  assert.equal((await store.latest('task-2')).state, 'completed')
  assert.deepEqual((await store.list({ taskId: 'task-1', limit: 1 }))[0].id, first.id)
})

test('a crash after every destination settled recovers as completed, not interrupted', async t => {
  const root = await workspace(t)
  const store = await new AutoPublishBatchStore(root).init()
  const batch = await store.create(request({ platforms: ['douyin'] }))
  await store.settleItem(batch.id, 'douyin', { runId: 'r1', status: 'succeeded' })
  const restarted = await new AutoPublishBatchStore(root).init()
  assert.equal((await restarted.get(batch.id)).state, 'completed')
})

test('unknown or corrupt state cannot silently become a runnable batch', async t => {
  const root = await workspace(t)
  const store = await new AutoPublishBatchStore(root).init()
  await assert.rejects(store.finish('missing', 'completed'), /找不到/)
  const batch = await store.create(request())
  await assert.rejects(store.finish(batch.id, 'running'), /结束状态/)
  await assert.rejects(store.startItem(batch.id, 'youtube', 'r'), /不含/)
  await writeFile(join(root, 'data', 'batches.json'), '{bad json')
  const broken = new AutoPublishBatchStore(root)
  await assert.rejects(broken.init(), SyntaxError)
})
