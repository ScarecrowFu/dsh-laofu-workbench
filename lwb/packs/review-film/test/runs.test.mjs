import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import ReviewFilmRuns from '../runs.mjs'

async function wait(runs, id, timeout = 2000) {
  const deadline = Date.now() + timeout
  for (;;) {
    const run = runs.get(id)
    if (run && !['queued', 'running', 'cancelling'].includes(run.status)) {
      // The terminal status is published before the last record write lands;
      // give it a beat so a test's cleanup does not race the write.
      await new Promise((resolve) => setTimeout(resolve, 40))
      return run
    }
    if (Date.now() > deadline) throw new Error(`run ${id} did not settle: ${JSON.stringify(run)}`)
    await new Promise((resolve) => setTimeout(resolve, 10))
  }
}

async function manager(t) {
  const root = await mkdtemp(join(tmpdir(), 'rf-runs-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  return new ReviewFilmRuns({ workspacePath: root, background: (promise) => promise }).init()
}

test('a job reports progress and its result', async (t) => {
  const runs = await manager(t)
  const started = runs.start('produce', 'ep-1', async ({ progress }) => {
    progress({ phase: 'render', chapter: 'h1' })
    return { pass: true, frames: 30 }
  })
  assert.ok(['queued', 'running'].includes(started.status))
  const run = await wait(runs, started.id)
  assert.equal(run.status, 'succeeded')
  assert.equal(run.phase, 'completed')
  assert.deepEqual(run.result, { pass: true, frames: 30 })
  assert.equal(run.progress.at(-1).chapter, 'h1')
  assert.equal(runs.list('ep-1').length, 1)
})

test('a failure keeps the message and never pretends to succeed', async (t) => {
  const runs = await manager(t)
  const started = runs.start('produce', 'ep-1', async () => { throw new Error('渲染失败') })
  const run = await wait(runs, started.id)
  assert.equal(run.status, 'failed')
  assert.match(run.error, /渲染失败/u)
})

test('cancelling ends the run as cancelled, not failed', async (t) => {
  const runs = await manager(t)
  const started = runs.start('preview', 'ep-1', async ({ signal }) => {
    await new Promise((resolve, reject) => {
      signal.addEventListener('abort', () => reject(new Error('aborted')), { once: true })
    })
  })
  await new Promise((resolve) => setTimeout(resolve, 20))
  runs.cancel(started.id)
  const run = await wait(runs, started.id)
  assert.equal(run.status, 'cancelled')
  assert.equal(run.error, null)
})

test('one episode is busy while a job is queued or running', async (t) => {
  const runs = await manager(t)
  const started = runs.start('produce', 'ep-1', async () => {
    await new Promise((resolve) => setTimeout(resolve, 50))
    return {}
  })
  assert.equal(runs.active('ep-1'), true)
  await wait(runs, started.id)
  assert.equal(runs.active('ep-1'), false)
})