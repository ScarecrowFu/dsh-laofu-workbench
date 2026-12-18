import assert from 'node:assert/strict'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import AutoPublishGateway from '../gateway.mjs'
import { AutoPublishStore } from '../auto-publish-store.mjs'
import { AutoPublishRunStore, PublishEngine } from '../auto-publish-runs.mjs'
import { AutoPublishBatchStore } from '../auto-publish-batches.mjs'
import { ReceiptRechecker } from '../auto-publish-recheck.mjs'
import { blankTask, normalizeTask } from '../auto-publish-task.mjs'
import { adaptByRules, mergeAdaptation } from '../auto-publish-adapt.mjs'
import { resolveTarget } from '../auto-publish-plan.mjs'
import { buildDriverInput } from '../auto-publish-drivers.mjs'
import { identityGate } from '../auto-publish-identity.mjs'
import { PLATFORM_ORDER } from '../auto-publish-constraints.mjs'

const PROFILE = { id: 'one', name: '工作号', isDefault: true }

function recordFor(platform, expected, actual = expected) {
  return {
    platform, profileId: PROFILE.id, expected, actual, accountKey: null,
    status: actual === expected ? 'verified' : 'mismatch',
    reason: actual === expected ? '页面读回一致' : '页面读回不一致',
    checkedAt: new Date().toISOString(),
    evidence: { source: 'platform-page', url: 'https://example.test/', title: '创作中心', matchedText: actual, candidates: [actual] },
  }
}

function targetOf() {
  return {
    schema: 1,
    creator: { id: 'creator-1', name: '甲账号' },
    channels: [{ platform: 'douyin', expected: '甲抖音' }],
    origin: { from: 'studio', id: 'brief-1', version: 3 },
    source: { from: 'review-film', id: 'film-1', version: 7 },
  }
}

async function setup(t, { enabled = ['douyin', 'xiaohongshu'], actual = {} } = {}) {
  const root = await mkdtemp(join(tmpdir(), 'ap-supplement-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const video = join(root, 'fixture.mp4')
  await writeFile(video, 'video-content')
  const covers = {}
  for (const ratio of ['16:9', '4:3', '3:4']) {
    covers[ratio] = join(root, `cover-${ratio.replace(':', 'x')}.png`)
    await writeFile(covers[ratio], `cover-${ratio}`)
  }
  const store = await new AutoPublishStore(root).init()
  const runs = await new AutoPublishRunStore(root).init()
  const batches = await new AutoPublishBatchStore(root).init()
  const accounts = store.getAccounts()
  for (const platform of enabled) accounts.identities[platform].expected = '全局号'
  await store.saveAccounts(accounts)

  const base = normalizeTask({
    ...blankTask(),
    video: { path: video, name: 'fixture.mp4', bytes: 0 },
    copy: { title: '新品99元', description: '这是一段用于测试的正文，讲清楚这一期要说的内容。', tags: ['测试'], hashtags: ['#测试'] },
    covers,
    platforms: Object.fromEntries(PLATFORM_ORDER.map(platform => [platform, { enabled: enabled.includes(platform) }])),
    target: targetOf(),
  })
  const patch = adaptByRules(base, store.getAccounts())
  const task = await store.createTask(normalizeTask({
    ...mergeAdaptation(base, patch),
    adapt: { at: new Date().toISOString(), source: 'rules', notes: patch.notes },
  }, base))

  const actualByName = { ...actual }
  const probeCalls = []
  const probe = async ({ platform, expected, profileId }) => {
    probeCalls.push({ platform, expected, profileId })
    return recordFor(platform, expected, actualByName[platform] ?? expected)
  }
  const jobs = []
  const spawnCalls = []
  const startInputs = []
  let engineStarts = 0
  const engine = new PublishEngine({
    runs, loadTask: async id => (await store.getTask(id)),
    loadAccounts: () => store.getAccounts(),
    sourceFor: async platform => `const INPUT = __INPUT__;\n/* platform:${platform} */`,
    spawn: async ({ script }) => {
      spawnCalls.push('spawn')
      const output = String(script).includes('platform:douyin')
        ? 'DONE ' + JSON.stringify({ card: '已发布' })
        : 'DONE ' + JSON.stringify({ cardInfo: { statusTag: '已发布' } })
      return { code: 0, output, timedOut: false }
    },
    maxRounds: 1, roundMs: 1000, sleep: async () => {},
  })
  const originalStart = engine.start.bind(engine)
  engine.start = async input => { engineStarts += 1; startInputs.push(input); return originalStart(input) }
  const scope = {
    signal: new AbortController().signal,
    request: operation => operation(),
    background: promise => { jobs.push(promise) },
    browser: { status: async () => ({ ego: { available: true, command: 'fake-ego', profiles: [PROFILE], error: null } }) },
  }
  const gateway = Object.assign(Object.create(AutoPublishGateway.prototype), {
    ctx: {
      autoPublishStore: store, autoPublishRuns: runs, autoPublishBatches: batches,
      autoPublishEngine: engine, autoPublishScope: scope, autoPublishIdentity: { probe },
      autoPublishAdapter: async task => ({ ...adaptByRules(task, store.getAccounts()), source: 'rules' }),
    },
  })
  return {
    root, video, covers, store, runs, batches, task, gateway, engine, scope, probeCalls, spawnCalls, startInputs,
    actual: actualByName, get engineStarts() { return engineStarts },
    waitJobs: async () => { await Promise.all(jobs.splice(0)) },
  }
}

async function supplement(env, platform = 'xiaohongshu', expected = '甲红书', revision = null) {
  return env.gateway.supplementTarget({
    id: env.task.id, platform, expected,
    expectedRevision: revision === null ? (await env.store.getTask(env.task.id)).revision : revision,
  })
}

test('the no-account blocker points at a draft-only supplement instead of the studio', async t => {
  const env = await setup(t)
  const resolved = resolveTarget(env.task, 'xiaohongshu')
  assert.equal(resolved.issue.code, 'TARGET_NO_ACCOUNT')
  assert.match(resolved.issue.message, /没有登记/u)
  assert.match(resolved.issue.message, /补充本次目标/u)
  assert.doesNotMatch(resolved.issue.message, /工作室/u, 'the dead-end studio instruction is gone')

  const plan = await env.gateway.previewTask({ id: env.task.id, revision: env.task.revision, mode: 'now' })
  const blocked = plan.items.find(item => item.id === 'xiaohongshu')
  assert.equal(blocked.targetIssue.code, 'TARGET_NO_ACCOUNT')
  assert.match(blocked.targetIssue.message, /补充本次目标/u)
  assert.equal(plan.ready, false)
})

test('a supplement changes only this draft and never writes the account page or another draft', async t => {
  const env = await setup(t)
  const other = await env.store.createTask(normalizeTask({
    ...blankTask(),
    video: { path: env.video, name: 'fixture.mp4', bytes: 0 },
    copy: { title: '另一条', description: '另一条正文', tags: [], hashtags: [] },
    covers: env.covers,
    target: targetOf(),
  }))
  const accountsBefore = env.store.getAccounts()
  const otherBefore = await env.store.getTask(other.id)

  const result = await supplement(env)
  assert.equal(result.task.revision, env.task.revision + 1)
  assert.deepEqual(result.task.target, env.task.target, 'the frozen creator target is unchanged')
  assert.deepEqual(result.task.targetSupplements, {
    xiaohongshu: { expected: '甲红书', at: result.task.targetSupplements.xiaohongshu.at },
  })
  assert.equal(resolveTarget(result.task, 'xiaohongshu').expected, '甲红书')
  assert.equal(resolveTarget(result.task, 'xiaohongshu').supplemented, true)
  assert.deepEqual(env.store.getAccounts(), accountsBefore, 'no long-term account setting was written')
  assert.deepEqual(await env.store.getTask(other.id), otherBefore, 'another draft was not touched')
  assert.equal(env.probeCalls.length, 0, 'supplementing never probes a platform')
  assert.equal(env.engineStarts, 0, 'supplementing never starts a driver')
  assert.deepEqual(env.spawnCalls, [])

  await assert.rejects(
    supplement(env, 'xiaohongshu', '另一个号', env.task.revision),
    /已经改过了/u,
  )
  await assert.rejects(
    supplement(env, 'douyin', '别的抖音号'),
    /已经有创作账号目标/u,
  )
})

test('only an enabled platform with no candidate and no delivery may be supplemented', async t => {
  const env = await setup(t, { enabled: ['douyin'] })
  await assert.rejects(supplement(env), /还没有勾选发布/u)

  const legacy = await env.store.createTask(normalizeTask({ ...blankTask() }))
  await assert.rejects(
    env.gateway.supplementTarget({ id: legacy.id, platform: 'xiaohongshu', expected: '甲红书', expectedRevision: legacy.revision }),
    /没有创作账号目标/u,
  )
  await assert.rejects(
    env.gateway.removeTargetSupplement({ id: legacy.id, platform: 'xiaohongshu', expectedRevision: legacy.revision }),
    /没有创作账号目标/u,
  )
})

test('a delivery or rehearsal record blocks the correction, but a failed preflight does not', async t => {
  const delivered = await setup(t)
  await delivered.runs.create({
    taskId: delivered.task.id, taskRevision: delivered.task.revision, platform: 'xiaohongshu',
    mode: 'now', status: 'unverified', possibleSubmission: true, finishedAt: new Date().toISOString(),
    receipt: { state: 'unverified' },
  })
  await assert.rejects(supplement(delivered), /投递或预演记录/u)

  const rehearsal = await setup(t)
  await rehearsal.runs.create({
    taskId: rehearsal.task.id, taskRevision: rehearsal.task.revision, platform: 'xiaohongshu',
    mode: 'rehearsal', status: 'rehearsed', possibleSubmission: false, finishedAt: new Date().toISOString(),
  })
  await assert.rejects(supplement(rehearsal), /投递或预演记录/u)

  // The old dead end: a submit attempt stopped before uploading. It must not
  // remove the only correction path.
  const preflight = await setup(t)
  await preflight.runs.create({
    taskId: preflight.task.id, taskRevision: preflight.task.revision, platform: 'xiaohongshu',
    mode: 'now', status: 'failed', possibleSubmission: false, stage: 'identity_check',
    finishedAt: new Date().toISOString(),
    failure: { at: 'identity_check', code: 'IDENTITY_UNVERIFIED', message: '还没有核实', resumable: false },
  })
  const fixed = await supplement(preflight)
  assert.equal(resolveTarget(fixed.task, 'xiaohongshu').expected, '甲红书')
})

test('a live batch blocks the correction', async t => {
  const env = await setup(t)
  await env.batches.create({ taskId: env.task.id, taskRevision: env.task.revision, mode: 'now', digest: 'd', platforms: ['xiaohongshu'] })
  await assert.rejects(supplement(env), /活动的发布批次/u)
})

test('a live run blocks the correction even before any batch is recorded', async t => {
  const env = await setup(t)
  await env.runs.create({
    taskId: env.task.id, taskRevision: env.task.revision, platform: 'xiaohongshu',
    mode: 'now', status: 'running',
  })
  await assert.rejects(supplement(env), /正在发布/u)
})

test('an old delivery is still found past the newest two hundred records', async t => {
  const env = await setup(t)
  // The delivery is the oldest record on purpose: a newest-first page of 200
  // attempts would otherwise hide the one record that closes this path.
  await env.runs.create({
    taskId: env.task.id, taskRevision: env.task.revision, platform: 'xiaohongshu',
    mode: 'now', status: 'unverified', possibleSubmission: true,
    createdAt: '2020-01-01T00:00:00.000Z', finishedAt: '2020-01-01T00:00:00.000Z',
    receipt: { state: 'unverified' },
  })
  for (let index = 0; index < 200; index += 1) {
    await env.runs.create({
      taskId: env.task.id, taskRevision: env.task.revision, platform: 'douyin',
      mode: 'now', status: 'failed', possibleSubmission: false,
      createdAt: new Date(Date.UTC(2026, 0, 1, 0, 0, index)).toISOString(),
      failure: { at: 'upload', code: 'UPLOAD_FAILED', message: '合成失败', resumable: true },
    })
  }
  await assert.rejects(supplement(env), /投递或预演记录/u)
})

test('the engine batch is matched through its stored task, not by batch id equality', async t => {
  const env = await setup(t)
  const batch = await env.batches.create({
    taskId: env.task.id, taskRevision: env.task.revision, mode: 'now', digest: 'd',
    platforms: ['xiaohongshu'],
  })
  env.engine.batch = { id: batch.id, stop: false }
  const scoped = await env.gateway.task({ id: env.task.id })
  assert.equal(scoped.activeBatch, true, 'the batch id is not the task id but still marks this page live')
  await assert.rejects(supplement(env), /正在执行|活动的发布批次/u)
})

test('store target operations require the caller to state the revision it read', async t => {
  const env = await setup(t)
  await assert.rejects(
    env.store.supplementTarget(env.task.id, 'xiaohongshu', '甲红书'),
    /缺少任务版本/u,
  )
  await assert.rejects(
    env.gateway.supplementTarget({ id: env.task.id, platform: 'xiaohongshu', expected: '甲红书' }),
    /缺少任务版本/u,
  )
  const added = await supplement(env)
  await assert.rejects(
    env.store.removeTargetSupplement(env.task.id, 'xiaohongshu'),
    /缺少任务版本/u,
  )
  await assert.rejects(
    env.gateway.removeTargetSupplement({ id: env.task.id, platform: 'xiaohongshu' }),
    /缺少任务版本/u,
  )
  assert.equal((await env.store.getTask(env.task.id)).revision, added.task.revision,
    'a refused operation never writes a revision')
})

test('a supplement that commits first invalidates the confirmation already on screen', async t => {
  const env = await setup(t)
  const oldPlan = await env.gateway.previewTask({
    id: env.task.id, revision: env.task.revision, mode: 'now',
  })
  const originalSupplement = env.store.supplementTarget.bind(env.store)
  let release
  const gate = new Promise((resolve) => { release = resolve })
  let entered
  const enteredPromise = new Promise((resolve) => { entered = resolve })
  env.store.supplementTarget = async (...args) => {
    entered()
    await gate
    return originalSupplement(...args)
  }

  const supplementPromise = supplement(env)
  await enteredPromise
  const startPromise = env.gateway.startTask({
    id: env.task.id, mode: 'now', digest: oldPlan.digest, approved: true,
  })
  // It must reject once the supplement lands; keep it handled until then.
  startPromise.catch(() => {})
  // Give the start a chance to queue behind the target operation's lock.
  await new Promise((resolve) => setTimeout(resolve, 0))
  release()

  const added = await supplementPromise
  assert.equal(added.task.revision, env.task.revision + 1)
  await assert.rejects(startPromise, /重新核对|已经变化/u)
  assert.equal(env.engineStarts, 0, 'the stale confirmation never reached a driver')
  assert.equal((await env.batches.list({ taskId: env.task.id, limit: Infinity })).length, 0)
  await env.waitJobs()
})

test('a revoke waits for a start that already holds the draft lock', async t => {
  const env = await setup(t)
  const added = await supplement(env)
  const plan = await env.gateway.previewTask({
    id: env.task.id, revision: added.task.revision, mode: 'now',
  })
  assert.equal(plan.ready, true)

  // Keep the batch running until the test releases it, so the racing revoke
  // deterministically meets a live batch instead of a finished one.
  const originalStart = env.engine.start.bind(env.engine)
  let releaseLoop
  const loopGate = new Promise((resolve) => { releaseLoop = resolve })
  env.engine.start = async (input) => {
    const started = await originalStart(input)
    return {
      run: started.run,
      driving: (async () => { await loopGate; return started.driving })(),
    }
  }
  const originalCreate = env.batches.create.bind(env.batches)
  let batchCreated
  const createdPromise = new Promise((resolve) => { batchCreated = resolve })
  let releaseBatch
  const batchGate = new Promise((resolve) => { releaseBatch = resolve })
  env.batches.create = async (input) => {
    const batch = await originalCreate(input)
    batchCreated()
    // Hold the start inside its commit: the batch is already persisted and the
    // draft lock is still held, exactly the window a racing revoke must wait on.
    await batchGate
    return batch
  }

  const startPromise = env.gateway.startTask({
    id: env.task.id, mode: 'now', digest: plan.digest, approved: true,
  })
  await createdPromise
  let settled = false
  const revokePromise = env.gateway.removeTargetSupplement({
    id: env.task.id, platform: 'xiaohongshu', expectedRevision: added.task.revision,
  }).then(
    (value) => { settled = true; return value },
    (error) => { settled = true; throw error },
  )
  // Attach a handler now so a rejection that lands during the wait below is not
  // reported as unhandled; assert.rejects reads the same promise afterwards.
  revokePromise.catch(() => {})
  await new Promise((resolve) => setTimeout(resolve, 10))
  assert.equal(settled, false, 'the target operation waits while the start holds the draft')

  releaseBatch()
  await startPromise
  await assert.rejects(revokePromise, /正在执行|活动的发布批次|正在发布/u)
  releaseLoop()
  await env.waitJobs()
  assert.equal((await env.store.getTask(env.task.id)).targetSupplements.xiaohongshu.expected, '甲红书',
    'the running draft is unchanged')
})

test('ordinary saves cannot forge or erase the draft-only supplement', async t => {
  const env = await setup(t)
  const added = await supplement(env)
  const forged = await env.store.saveTask(env.task.id, {
    ...added.task,
    targetSupplements: { douyin: { expected: '伪造的号', at: null } },
    copy: { ...added.task.copy, title: '只改标题' },
  }, added.task.revision)
  assert.deepEqual(forged.targetSupplements, added.task.targetSupplements)
  assert.equal(forged.copy.title, '只改标题')
  assert.equal(resolveTarget(forged, 'douyin').expected, '甲抖音')

  const created = await env.store.createTask(normalizeTask({
    ...blankTask(),
    target: targetOf(),
    targetSupplements: { xiaohongshu: { expected: '伪造的号', at: null } },
  }))
  assert.deepEqual(created.targetSupplements, {}, 'creation cannot inject a supplement')
})

test('preview, pre-submit recheck and the driver guard all use the supplemented account', async t => {
  const env = await setup(t)
  const added = await supplement(env)
  const plan = await env.gateway.previewTask({ id: env.task.id, revision: added.task.revision, mode: 'now' })
  const item = plan.items.find(entry => entry.id === 'xiaohongshu')
  assert.equal(item.target.expected, '甲红书')
  assert.equal(item.target.supplemented, true)
  assert.equal(item.identity.expected, '甲红书')
  assert.equal(item.identity.ok, true)
  assert.equal(item.targetIssue, null)
  assert.deepEqual(plan.target.supplements.xiaohongshu.expected, '甲红书')
  assert.equal(plan.ready, true)
  assert.equal(env.probeCalls.at(-1).expected, '甲红书')
  assert.equal(env.store.getAccounts().identities.xiaohongshu.expected, '全局号',
    'verifying a supplement never rewrites the account page')
  const scoped = await env.gateway.task({ id: env.task.id })
  assert.equal(scoped.checks.xiaohongshu.gate.expected, '甲红书',
    'the per-task read is scoped to the supplemented account')
  const overview = await env.gateway.overview()
  assert.equal(overview.targetChecks[env.task.id].xiaohongshu.gate.expected, '甲红书',
    'the task list check is scoped to the supplemented account too')
  const globalGate = identityGate({
    accounts: env.store.getAccounts(), platform: 'xiaohongshu', profileId: PROFILE.id, now: Date.now(),
  })
  assert.equal(globalGate.ok, false)
  assert.equal(globalGate.status, 'stale',
    'a check for the supplemented account never qualifies the global account')

  await env.gateway.startTask({ id: env.task.id, mode: 'now', digest: plan.digest, approved: true })
  await env.waitJobs()
  assert.equal(env.engineStarts, 2, 'both enabled platforms started')
  const xhsInput = env.startInputs.find(input => input.platform === 'xiaohongshu')
  assert.equal(xhsInput.accounts.identities.xiaohongshu.expected, '甲红书',
    'the driver receives the supplemented account')
  const batch = (await env.batches.list({ taskId: env.task.id, limit: 1 }))[0]
  const authorized = batch.authorization.items.find(entry => entry.platform === 'xiaohongshu')
  assert.equal(authorized.target.expected, '甲红书')
  assert.equal(authorized.target.supplemented, true)

  const guard = buildDriverInput({
    work: added.task, platform: 'xiaohongshu', accounts: env.store.getAccounts(),
    expected: resolveTarget(added.task, 'xiaohongshu').expected,
  })
  assert.equal(guard.expectedIdentity.expected, '甲红书')
})

test('a supplement still has to match the real logged-in account before submission', async t => {
  const env = await setup(t, { actual: { xiaohongshu: '别红书' } })
  const added = await supplement(env)
  const plan = await env.gateway.previewTask({ id: env.task.id, revision: added.task.revision, mode: 'now' })
  const item = plan.items.find(entry => entry.id === 'xiaohongshu')
  assert.equal(item.identity.expected, '甲红书')
  assert.equal(item.identity.actual, '别红书')
  assert.equal(item.identity.status, 'mismatch')
  assert.equal(plan.ready, false)
  await assert.rejects(
    env.gateway.startTask({ id: env.task.id, mode: 'now', digest: plan.digest, approved: true }),
    /不一致|还没有核实/u,
  )
  assert.equal(env.engineStarts, 0)
})

test('a supplement preserves an explicitly locked platform copy and its base', async t => {
  const env = await setup(t)
  const locked = await env.store.saveTask(env.task.id, {
    ...env.task,
    platforms: {
      ...env.task.platforms,
      douyin: { ...env.task.platforms.douyin, locked: true, title: '抖音锁定专稿' },
    },
  }, env.task.revision)
  assert.equal(locked.platforms.douyin.locked, true)
  assert.ok(locked.platforms.douyin.lockBase)
  const lockBase = structuredClone(locked.platforms.douyin.lockBase)

  await supplement(env)
  const stored = await env.store.getTask(env.task.id)
  assert.equal(stored.platforms.douyin.locked, true)
  assert.equal(stored.platforms.douyin.title, '抖音锁定专稿')
  assert.deepEqual(stored.platforms.douyin.lockBase, lockBase)
})

test('a supplement can be revoked, at the right revision, and the old no-account blocker returns', async t => {
  const env = await setup(t)
  const added = await supplement(env)
  await assert.rejects(
    env.gateway.removeTargetSupplement({ id: env.task.id, platform: 'xiaohongshu', expectedRevision: env.task.revision }),
    /已经改过了/u,
  )
  const removed = await env.gateway.removeTargetSupplement({
    id: env.task.id, platform: 'xiaohongshu', expectedRevision: added.task.revision,
  })
  assert.equal(removed.task.revision, added.task.revision + 1)
  assert.deepEqual(removed.task.targetSupplements, {})
  assert.deepEqual(removed.task.target, env.task.target)
  assert.equal(resolveTarget(removed.task, 'xiaohongshu').issue.code, 'TARGET_NO_ACCOUNT')
  await assert.rejects(
    env.gateway.removeTargetSupplement({ id: env.task.id, platform: 'xiaohongshu', expectedRevision: removed.task.revision }),
    /没有为这个平台补充/u,
  )
})

test('a read-only recheck runs under the supplemented account, not the global one', async t => {
  const env = await setup(t)
  const added = await supplement(env)
  await env.store.saveIdentityCheck('xiaohongshu', {
    platform: 'xiaohongshu', profileId: PROFILE.id, expected: '全局号', actual: '全局号',
    status: 'verified', checkedAt: new Date().toISOString(), reason: '账号页的旧核实',
    evidence: { source: 'platform-page', url: '', title: '', matchedText: '全局号', candidates: ['全局号'] },
  })
  const identity = {
    ok: true, status: 'verified', expected: '甲红书', actual: '甲红书',
    accountKey: 'uid-xhs', key: 'account:uid-xhs', targetKey: 'xiaohongshu:account:uid-xhs',
    profileId: PROFILE.id, checkedAt: new Date().toISOString(), evidence: 'platform',
    reason: '', label: '已核实：甲红书',
  }
  const run = await env.runs.create({
    taskId: env.task.id, taskRevision: added.task.revision, platform: 'xiaohongshu',
    mode: 'now', status: 'unverified', possibleSubmission: true, profileId: PROFILE.id,
    submissionStartedAt: new Date(Date.now() - 20 * 60_000).toISOString(),
    finishedAt: new Date(Date.now() - 10 * 60_000).toISOString(),
    authorization: {
      platform: 'xiaohongshu', identity,
      items: [{
        platform: 'xiaohongshu', title: '新品99元', profileId: PROFILE.id,
        identity, target: { expected: '甲红书', selected: '甲红书', supplemented: true },
      }],
    },
    receipt: { state: 'unverified', label: '结果待核实', evidence: 'none', source: 'driver' },
  })
  const calls = []
  const rechecker = new ReceiptRechecker({
    runs: env.runs,
    loadTask: async () => env.store.getTask(env.task.id),
    loadAccounts: () => env.store.getAccounts(),
    sourceFor: async () => 'const INPUT = __INPUT__;\n/* recheck supplement */',
    spawn: async args => {
      calls.push(args)
      return {
        output: 'VERIFY ' + JSON.stringify({
          platform: 'xiaohongshu', cardInfo: { statusTag: '已发布' }, matchedBy: 'title-window',
        }),
        code: 0, timedOut: false,
      }
    },
  })
  const result = await rechecker.recheck(run.id)
  assert.equal(result.verify.ok, true)
  assert.equal(calls.length, 1)
  assert.match(calls[0].script, /"expectedIdentity":\{"platform":"xiaohongshu","expected":"甲红书"/u)
  assert.doesNotMatch(calls[0].script, /"expected":"全局号"/u)
  assert.equal(env.store.getAccounts().identities.xiaohongshu.expected, '全局号',
    'the account page stays untouched')
})