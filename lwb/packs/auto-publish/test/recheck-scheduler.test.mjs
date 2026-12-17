import assert from 'node:assert/strict'
import test from 'node:test'
import { AUTO_RECHECK_DEFAULTS, AutoRecheckScheduler, selectAutoRecheckRuns } from '../auto-publish-recheck-scheduler.mjs'
import { defaultAccounts } from '../auto-publish-store.mjs'

const NOW = Date.parse('2026-12-17T15:00:00.000Z')
const ago = minutes => new Date(NOW - minutes * 60_000).toISOString()
const future = minutes => new Date(NOW + minutes * 60_000).toISOString()

function run(id, platform, state, extra = {}) {
  return {
    id, platform, mode: 'now', status: state === 'published' ? 'succeeded' : state,
    finishedAt: ago(20), updatedAt: ago(20), createdAt: ago(20), possibleSubmission: true,
    receipt: { state, evidence: 'platform', source: 'driver', observedAt: ago(21), extras: [] },
    ...extra,
  }
}

test('background recheck is off by default and selects only old, supported, recheckable runs', () => {
  assert.equal(defaultAccounts().prefs.autoRecheck, false)
  const runs = [
    run('old-unverified', 'bilibili', 'unverified'),
    run('recent-unverified', 'bilibili', 'unverified', { finishedAt: ago(2), lastVerify: null }),
    run('verified-recently', 'douyin', 'unverified', { lastVerify: { at: ago(3), ok: false } }),
    run('old-scheduled-future', 'kuaishou', 'scheduled', { scheduledFor: future(60), finishedAt: ago(100) }),
    run('old-scheduled-due', 'kuaishou', 'scheduled', { scheduledFor: ago(5), finishedAt: ago(100) }),
    run('old-scheduled-recent-verify', 'kuaishou', 'scheduled', { scheduledFor: ago(60), finishedAt: ago(100), lastVerify: { at: ago(5), ok: false } }),
    run('reviewing-old', 'xiaohongshu', 'reviewing'),
    run('published-old', 'bilibili', 'published'),
    run('rehearsal', 'bilibili', 'rehearsed', { mode: 'rehearsal' }),
    run('unsupported', 'wechat', 'unverified'),
    run('active', 'bilibili', 'running'),
    run('attempted-recently', 'bilibili', 'unverified'),
  ]
  const selected = selectAutoRecheckRuns({
    runs, now: NOW, supports: platform => ['bilibili', 'douyin', 'kuaishou', 'xiaohongshu'].includes(platform),
    minAgeMs: 10 * 60_000, maxPerTick: 20, attempts: { 'attempted-recently': ago(2) },
  })
  assert.deepEqual(selected.map(row => row.id), ['old-unverified', 'old-scheduled-due', 'reviewing-old'])
  const limited = selectAutoRecheckRuns({ runs, now: NOW, supports: () => true, minAgeMs: 600_000, maxPerTick: 2 })
  assert.equal(limited.length, 2)
  assert.equal(AUTO_RECHECK_DEFAULTS.maxPerTick, 2)
})

test('tick is opt-in, skips while publishing and checks one eligible run at a time', async () => {
  const calls = []
  const store = { prefs: defaultAccounts().prefs, getAccounts() { return { prefs: this.prefs } } }
  const rechecker = {
    inFlight: new Map(), supports: () => true,
    recheck: async (id) => { calls.push(id); if (id === 'fail') throw new Error('gate'); return { verify: { ok: true, state: 'published' } } },
  }
  const scheduler = new AutoRecheckScheduler({
    runs: { list: async () => [run('good', 'bilibili', 'unverified'), run('fail', 'bilibili', 'unverified')] },
    rechecker, store, engine: { batch: null }, now: () => NOW, config: { maxPerTick: 3 },
  })
  assert.equal((await scheduler.tick()).skipped, 'disabled')
  assert.equal(calls.length, 0)
  store.prefs = { ...store.prefs, autoRecheck: true }
  scheduler.engine.batch = { id: 'batch' }
  assert.equal((await scheduler.tick()).skipped, 'publishing')
  scheduler.engine.batch = null
  rechecker.inFlight.set('x', 1)
  assert.equal((await scheduler.tick()).skipped, 'checking')
  rechecker.inFlight.clear()
  const result = await scheduler.tick()
  assert.equal(result.checked.length, 2)
  assert.equal(result.checked.find(row => row.runId === 'fail').ok, false)
  assert.deepEqual(calls, ['good', 'fail'])
  assert.ok(scheduler.attempts.good)
  assert.equal(scheduler.lastResult.checked.length, 2)
  assert.equal(scheduler.lastResult.at, new Date(NOW).toISOString())
  const again = await scheduler.tick()
  assert.equal(again.checked.length, 0, 'attempts from the previous tick suppress rapid repeats')
})

test('tick skips while a publish is active in the run list', async () => {
  let calls = 0
  const scheduler = new AutoRecheckScheduler({
    runs: { list: async () => [run('active', 'bilibili', 'unverified', { status: 'running' }), run('old', 'bilibili', 'unverified')] },
    rechecker: { supports: () => true, recheck: async () => { calls += 1; return {} }, inFlight: new Map() },
    store: { getAccounts: () => ({ prefs: { autoRecheck: true } }) }, engine: null, now: () => NOW,
  })
  assert.equal((await scheduler.tick()).skipped, 'publishing')
  assert.equal(calls, 0)
})
