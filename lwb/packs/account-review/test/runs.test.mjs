import assert from 'node:assert/strict'
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'

import { AccountReviewRuns } from '../account-review-runs.mjs'

function fakeScope() {
  const tasks = []
  return { background: (promise) => { tasks.push(promise); return promise }, tasks }
}

test('a run settles and records its log', async () => {
  const workspace = await mkdtemp(join(tmpdir(), 'ar-runs-'))
  try {
    const scope = fakeScope()
    const collect = async (path, chain, { onChunk }) => {
      onChunk('hello\n')
      return { ok: true, code: 0, output: 'hello\n' }
    }
    const runs = await new AccountReviewRuns({ workspacePath: workspace, scope, collect }).init()
    const started = await runs.start('douyin-l0')
    assert.equal(started.status, 'running')
    await scope.tasks[0]
    const settled = runs.get(started.id)
    assert.equal(settled.status, 'succeeded')
    assert.match(runs.public(settled).outputTail, /hello/u)
  } finally {
    await rm(workspace, { recursive: true, force: true })
  }
})

test('only one collection may run at a time', async () => {
  const workspace = await mkdtemp(join(tmpdir(), 'ar-runs-'))
  try {
    const scope = fakeScope()
    let release
    const gate = new Promise((resolve) => { release = resolve })
    const collect = async () => { await gate; return { ok: true, code: 0, output: '' } }
    const runs = await new AccountReviewRuns({ workspacePath: workspace, scope, collect }).init()
    await runs.start('douyin-l0')
    await assert.rejects(() => runs.start('douyin-l0'), /已有采集在运行/u)
    release()
    await scope.tasks[0]
  } finally {
    await rm(workspace, { recursive: true, force: true })
  }
})

test('cancel aborts the collector and marks the run cancelled', async () => {
  const workspace = await mkdtemp(join(tmpdir(), 'ar-runs-'))
  try {
    const scope = fakeScope()
    const collect = (path, chain, { signal }) => new Promise((resolve) => {
      signal.addEventListener('abort', () => resolve({ ok: false, code: null, cancelled: true, output: '' }), { once: true })
    })
    const runs = await new AccountReviewRuns({ workspacePath: workspace, scope, collect }).init()
    const started = await runs.start('douyin-l0')
    runs.cancel(started.id)
    await scope.tasks[0]
    assert.equal(runs.get(started.id).status, 'cancelled')
  } finally {
    await rm(workspace, { recursive: true, force: true })
  }
})

test('a stale running record becomes interrupted on load', async () => {
  const workspace = await mkdtemp(join(tmpdir(), 'ar-runs-'))
  try {
    const dir = join(workspace, 'state', 'runs')
    await mkdir(dir, { recursive: true })
    await writeFile(join(dir, 'old.json'), JSON.stringify({
      id: 'old', chain: 'douyin-l0', label: '抖音 L0 列表', status: 'running',
      startedAt: '2026-12-17T00:00:00.000Z', endedAt: null, exitCode: null, error: null,
    }), 'utf8')
    const runs = await new AccountReviewRuns({ workspacePath: workspace, scope: fakeScope() }).init()
    assert.equal(runs.get('old').status, 'interrupted')
  } finally {
    await rm(workspace, { recursive: true, force: true })
  }
})

test('a guarded collection is partial even when the process exits 0', async () => {
  const workspace = await mkdtemp(join(tmpdir(), 'ar-runs-'))
  try {
    await mkdir(join(workspace, 'project', '数据', 'douyin'), { recursive: true })
    const scope = fakeScope()
    const runs = await new AccountReviewRuns({
      workspacePath: workspace, scope,
      collect: async () => {
        // The state file has to be written after the run starts; a stale guard
        // from an earlier run must not make this run partial.
        await writeFile(join(workspace, 'project', '数据', 'douyin', '采集状态.json'), JSON.stringify({ 被守卫拦下: true }), 'utf8')
        return { ok: false, code: 2, output: '' }
      },
    }).init()
    const started = await runs.start('douyin-l0')
    await scope.tasks[0]
    const record = runs.get(started.id)
    assert.equal(record.status, 'partial')
    assert.equal(record.guarded, true)
    assert.match(record.error, /守卫/u)
  } finally {
    await rm(workspace, { recursive: true, force: true })
  }
})

test('an incomplete L0 is partial instead of a clean success', async () => {
  const workspace = await mkdtemp(join(tmpdir(), 'ar-runs-'))
  try {
    await mkdir(join(workspace, 'project', '数据', 'douyin'), { recursive: true })
    const scope = fakeScope()
    const runs = await new AccountReviewRuns({
      workspacePath: workspace, scope,
      collect: async () => {
        await writeFile(join(workspace, 'project', '数据', 'douyin', '采集状态.json'), JSON.stringify({
          是否取全: false, 声明总数: 10, 实取条数: 3, 警告: ['条数不足 3/10'],
        }), 'utf8')
        return { ok: true, code: 0, output: '' }
      },
    }).init()
    const started = await runs.start('douyin-l0')
    await scope.tasks[0]
    const record = runs.get(started.id)
    assert.equal(record.status, 'partial')
    assert.match(record.error, /3\/10/u)
  } finally {
    await rm(workspace, { recursive: true, force: true })
  }
})
