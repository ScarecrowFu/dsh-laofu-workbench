import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'

import { AccountReviewWeekly, WEEKLY_PHASES } from '../account-review-weekly.mjs'
import { CHAINS } from '../account-review-collect.mjs'

function fakeScope() {
  const tasks = []
  return { tasks, background: (promise) => { tasks.push(promise); return promise } }
}

function fakeRuns(statusFor = () => 'succeeded') {
  const started = []
  let n = 0
  return {
    started,
    activeRun: null,
    start: async (chain) => {
      started.push(chain)
      const id = `run-${++n}`
      return { id, chain, status: 'running' }
    },
    waitFor: async (id) => {
      const chain = started[id.split('-')[1] - 1]
      return { id, chain, status: statusFor(chain), seconds: 1, error: null, warnings: [] }
    },
    cancel: () => {},
  }
}

test('the weekly phases cover all nine chains exactly once', () => {
  const chains = WEEKLY_PHASES.flatMap((phase) => phase.chains)
  assert.equal(chains.length, 9)
  assert.deepEqual([...chains].sort(), Object.keys(CHAINS).sort())
  // L0 must run before details and comments read it.
  assert.deepEqual(WEEKLY_PHASES[0].chains, ['douyin-l0', 'bili-l0'])
  assert.equal(WEEKLY_PHASES.at(-1).id, 'report')
})

test('a successful weekly run ends succeeded and builds every report', async () => {
  const workspace = await mkdtemp(join(tmpdir(), 'ar-weekly-'))
  try {
    const scope = fakeScope()
    const counts = { builds: 0, kinds: null, archived: 0 }
    const weekly = await new AccountReviewWeekly({
      workspacePath: workspace, scope,
      runs: fakeRuns(),
      buildReport: async (path, kinds) => { counts.builds += 1; counts.kinds = kinds; return { ok: true, code: 0, seconds: 0.2, output: 'ok' } },
      archiveReports: async () => { counts.archived += 1; return 'stamp' },
    }).init()
    const record = await weekly.start()
    await scope.tasks[0]
    const done = weekly.get(record.id)
    assert.equal(done.status, 'succeeded')
    assert.equal(done.phases.length, 5)
    assert.equal(counts.builds, 1)
    assert.equal(counts.archived, 1)
    assert.equal(counts.kinds.length, 6)
  } finally {
    await rm(workspace, { recursive: true, force: true })
  }
})

test('a guarded chain still lets later phases run and marks the weekly partial', async () => {
  const workspace = await mkdtemp(join(tmpdir(), 'ar-weekly-'))
  try {
    const scope = fakeScope()
    const weekly = await new AccountReviewWeekly({
      workspacePath: workspace, scope,
      runs: fakeRuns((chain) => chain === 'douyin-l0' ? 'partial' : 'succeeded'),
      buildReport: async () => ({ ok: true, code: 0, seconds: 0.1, output: '' }),
      archiveReports: async () => null,
    }).init()
    const record = await weekly.start()
    await scope.tasks[0]
    const done = weekly.get(record.id)
    assert.equal(done.status, 'partial')
    assert.equal(done.phases[0].chains[0].status, 'partial')
    assert.equal(done.phases.at(-1).status, 'succeeded')
  } finally {
    await rm(workspace, { recursive: true, force: true })
  }
})

test('a failed report build marks the weekly partial, not succeeded', async () => {
  const workspace = await mkdtemp(join(tmpdir(), 'ar-weekly-'))
  try {
    const scope = fakeScope()
    const weekly = await new AccountReviewWeekly({
      workspacePath: workspace, scope,
      runs: fakeRuns(),
      buildReport: async () => ({ ok: false, code: 2, seconds: 0.1, output: 'boom' }),
      archiveReports: async () => null,
    }).init()
    const record = await weekly.start()
    await scope.tasks[0]
    assert.equal(weekly.get(record.id).status, 'partial')
  } finally {
    await rm(workspace, { recursive: true, force: true })
  }
})

test('cancel reports cancelling immediately and settles cancelled', async () => {
  const workspace = await mkdtemp(join(tmpdir(), 'ar-weekly-'))
  try {
    const scope = fakeScope()
    let resolveRun
    const runs = {
      activeRun: null,
      start: async () => { runs.activeRun = { id: 'r1' }; return { id: 'r1' } },
      waitFor: () => new Promise((resolve) => { resolveRun = resolve }),
      cancel: () => resolveRun({ id: 'r1', chain: 'douyin-l0', status: 'cancelled', seconds: 1, error: null, warnings: [] }),
    }
    const weekly = await new AccountReviewWeekly({
      workspacePath: workspace, scope, runs,
      buildReport: async () => ({ ok: true, code: 0, seconds: 0.1, output: '' }),
      archiveReports: async () => null,
    }).init()
    const record = await weekly.start()
    await new Promise((resolve) => setTimeout(resolve, 20))
    const cancelling = weekly.cancel()
    assert.equal(cancelling.status, 'cancelling')
    await scope.tasks[0]
    const done = weekly.get(record.id)
    assert.equal(done.status, 'cancelled')
    assert.equal(done.phases[0].status, 'cancelled')
  } finally {
    await rm(workspace, { recursive: true, force: true })
  }
})
