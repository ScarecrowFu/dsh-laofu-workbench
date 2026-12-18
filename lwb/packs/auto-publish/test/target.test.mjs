import assert from 'node:assert/strict'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import AutoPublishGateway from '../gateway.mjs'
import { AutoPublishStore } from '../auto-publish-store.mjs'
import { AutoPublishRunStore, PublishEngine } from '../auto-publish-runs.mjs'
import { AutoPublishBatchStore } from '../auto-publish-batches.mjs'
import { blankTask, normalizeTask, withTargetSelection } from '../auto-publish-task.mjs'
import { adaptByRules, mergeAdaptation } from '../auto-publish-adapt.mjs'
import { preparePlan, resolveTarget } from '../auto-publish-plan.mjs'
import { buildDriverInput } from '../auto-publish-drivers.mjs'
import { PLATFORM_ORDER } from '../auto-publish-constraints.mjs'
import { publishingStudio } from '../studio.mjs'

const PROFILE = { id: 'one', name: '工作号', isDefault: true }

function recordFor(platform, expected, actual = expected, checkedAt = new Date().toISOString()) {
  return {
    platform, profileId: PROFILE.id, expected, actual, accountKey: null,
    status: actual === expected ? 'verified' : 'mismatch',
    reason: actual === expected ? '页面读回一致' : '页面读回不一致',
    checkedAt,
    evidence: { source: 'platform-page', url: 'https://example.test/', title: '创作中心', matchedText: actual, candidates: [actual] },
  }
}

function targetOf({ id = 'creator-1', name = '甲账号', channels, version = 7, from = 'review-film', sourceId = 'film-1' } = {}) {
  return {
    schema: 1,
    creator: { id, name },
    channels,
    origin: { from: 'studio', id: 'brief-1', version: 3 },
    source: { from, id: sourceId, version },
  }
}

async function setup(t, { target = null, enabled = ['douyin'], accountsExpected = '全局号', actual = null } = {}) {
  const root = await mkdtemp(join(tmpdir(), 'ap-target-'))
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
  for (const platform of enabled) accounts.identities[platform].expected = accountsExpected
  await store.saveAccounts(accounts)

  const base = normalizeTask({
    ...blankTask(),
    video: { path: video, name: 'fixture.mp4', bytes: 0 },
    copy: { title: '新品99元', description: '这是一段用于测试的正文，讲清楚这一期要说的内容。', tags: ['测试'], hashtags: ['#测试'] },
    covers,
    platforms: Object.fromEntries(PLATFORM_ORDER.map(platform => [platform, { enabled: enabled.includes(platform) }])),
    ...(target ? { target } : {}),
  })
  const patch = adaptByRules(base, store.getAccounts())
  const task = await store.createTask(normalizeTask({
    ...mergeAdaptation(base, patch),
    adapt: { at: new Date().toISOString(), source: 'rules', notes: patch.notes },
  }, base))

  const actualByName = { ...(actual || {}) }
  const probeCalls = []
  const probe = async ({ platform, expected, profileId }) => {
    probeCalls.push({ platform, expected, profileId })
    return recordFor(platform, expected, actualByName[platform] ?? expected)
  }
  const jobs = []
  const spawnCalls = []
  let engineStarts = 0
  const engine = new PublishEngine({
    runs, loadTask: async id => (await store.getTask(id)),
    loadAccounts: () => store.getAccounts(),
    sourceFor: async () => 'const INPUT = __INPUT__;\n/* platform:douyin */',
    spawn: async () => { spawnCalls.push('spawn'); return { code: 0, output: 'DONE {}', timedOut: false } },
    maxRounds: 1, roundMs: 1000, sleep: async () => {},
  })
  const originalStart = engine.start.bind(engine)
  engine.start = async input => { engineStarts += 1; return originalStart(input) }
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
  const waitJobs = async () => { await Promise.all(jobs.splice(0)) }
  return {
    root, video, covers, store, runs, batches, task, gateway, engine, scope, probeCalls, spawnCalls,
    actual: actualByName, get engineStarts() { return engineStarts }, waitJobs,
  }
}

function delivery(path, target) {
  return {
    type: 'video', version: 1, title: '把概念讲成一条成片', description: '正文', tags: [],
    path, covers: {}, ...(target ? { target } : {}),
  }
}

test('a handoff freezes the creator target; an ordinary save cannot rewrite it', async t => {
  const { root, store } = await setup(t)
  const tasksBefore = (await store.listTasks()).length
  const video = join(root, 'handoff.mp4')
  await writeFile(video, 'handoff-video')
  const studio = publishingStudio(store, { list: async () => [] })
  const frozen = targetOf({
    channels: [{ platform: 'douyin', expected: '甲抖音' }, { platform: 'xiaohongshu', expected: '甲红书' }],
  })
  const handoff = { handoffId: 'handoff-target-1', key: 'base-key' }

  const first = await studio.actions.prepare.receive({}, delivery(video, frozen), '发到抖音', handoff)
  const task = await store.getTask(first.id)
  assert.deepEqual(task.target, normalizeTask({ ...blankTask(), target: frozen }).target)
  assert.deepEqual(task.target.creator, { id: 'creator-1', name: '甲账号' })
  assert.deepEqual(task.target.channels, [
    { platform: 'douyin', expected: '甲抖音' },
    { platform: 'xiaohongshu', expected: '甲红书' },
  ])
  assert.deepEqual(task.target.source, { from: 'review-film', id: 'film-1', version: 7 })
  assert.deepEqual(task.target.origin, { from: 'studio', id: 'brief-1', version: 3 })
  assert.deepEqual(task.targetSelection, {})

  // Replaying the handoff returns the same task before freezing again.
  const again = await studio.actions.prepare.receive({}, delivery(video, frozen), '发到抖音', handoff)
  assert.deepEqual(again, first)
  assert.equal((await store.listTasks()).length, tasksBefore + 1)

  // A normal save that tries to rewrite the target or pick an account is
  // ignored; the frozen snapshot is still the old one.
  const rewritten = await store.saveTask(first.id, {
    ...task,
    target: targetOf({ id: 'other', name: '别人', channels: [{ platform: 'douyin', expected: '别人的号' }] }),
    targetSelection: { douyin: '别人的号' },
    copy: { ...task.copy, title: '只改标题' },
  }, task.revision)
  assert.deepEqual(rewritten.target, task.target)
  assert.deepEqual(rewritten.targetSelection, {})
  assert.equal(rewritten.copy.title, '只改标题')

  // Only the dedicated operation may select a candidate, and only one that is
  // actually in the snapshot.
  await assert.rejects(
    store.selectTarget(first.id, 'douyin', '别人的号', rewritten.revision),
    /不在该作品创作账号的目标里/u,
  )
  const selected = await store.selectTarget(first.id, 'xiaohongshu', '甲红书', rewritten.revision)
  assert.deepEqual(selected.targetSelection, { xiaohongshu: '甲红书' })
  assert.equal(selected.revision, rewritten.revision + 1)
  assert.deepEqual(selected.target, task.target)

  // A legacy handoff without a target stays a legacy draft.
  const legacy = await studio.actions.prepare.receive({}, delivery(video), '', { handoffId: 'handoff-target-2' })
  assert.equal((await store.getTask(legacy.id)).target, null)
})

test('preview and identity checks use the frozen account, not the global expected account', async t => {
  const target = targetOf({ channels: [{ platform: 'douyin', expected: '甲抖音' }] })
  const env = await setup(t, { target })
  const before = env.store.getAccounts()

  const plan = await env.gateway.previewTask({ id: env.task.id, revision: env.task.revision, mode: 'now' })
  assert.equal(plan.items[0].identity.expected, '甲抖音')
  assert.equal(plan.items[0].identity.ok, true)
  assert.equal(plan.items[0].target.expected, '甲抖音')
  assert.equal(plan.target.creator.name, '甲账号')
  assert.deepEqual(plan.target.source, { from: 'review-film', id: 'film-1', version: 7 })
  assert.equal(env.probeCalls.at(-1).expected, '甲抖音', 'the probe asks for the frozen target')
  assert.equal(env.store.getAccounts().identities.douyin.expected, before.identities.douyin.expected,
    'checking a target never rewrites the account page')

  const scoped = await env.gateway.task({ id: env.task.id })
  assert.equal(scoped.checks.douyin.gate.expected, '甲抖音')
  assert.equal(scoped.checks.douyin.gate.ok, true)

  const checked = await env.gateway.checkIdentity({ platform: 'douyin', taskId: env.task.id })
  assert.equal(checked.gate.expected, '甲抖音')
  assert.equal(env.probeCalls.at(-1).expected, '甲抖音')
  assert.equal(env.store.getAccounts().identities.douyin.expected, before.identities.douyin.expected)

  // The driver's last-line guard receives the same target expectation.
  const input = buildDriverInput({
    work: env.task, platform: 'douyin', accounts: env.store.getAccounts(), expected: '甲抖音',
  })
  assert.equal(input.expectedIdentity.expected, '甲抖音')

  // Restart: the frozen target and the verified read-back survive on disk.
  const reopened = await new AutoPublishStore(env.root).init()
  const persisted = await reopened.getTask(env.task.id)
  assert.deepEqual(persisted.target, env.task.target)
})

test('two expected accounts on one platform need an explicit choice before confirmation', async t => {
  const target = targetOf({
    channels: [{ platform: 'douyin', expected: '甲抖音' }, { platform: 'douyin', expected: '乙抖音' }],
  })
  const env = await setup(t, { target })

  let plan = await env.gateway.previewTask({ id: env.task.id, revision: env.task.revision, mode: 'now' })
  const ambiguous = plan
  assert.equal(plan.items[0].targetIssue.code, 'TARGET_AMBIGUOUS')
  assert.equal(plan.items[0].identity.ok, false)
  assert.equal(plan.ready, false)
  assert.equal(resolveTarget(env.task, 'douyin').issue.code, 'TARGET_AMBIGUOUS')
  await assert.rejects(
    env.gateway.startTask({ id: env.task.id, mode: 'now', digest: plan.digest, approved: true }),
    /明确选择/u,
  )
  assert.equal(env.engineStarts, 0)
  assert.equal((await env.runs.list({ taskId: env.task.id })).some(run => run.failure?.at === 'identity_check'), true)

  const chosen = await env.gateway.selectTarget({
    id: env.task.id, platform: 'douyin', expected: '乙抖音', expectedRevision: env.task.revision,
  })
  assert.deepEqual(chosen.task.targetSelection, { douyin: '乙抖音' })
  const afterChoice = await env.store.getTask(env.task.id)
  plan = await env.gateway.previewTask({ id: env.task.id, revision: afterChoice.revision, mode: 'now' })
  assert.equal(plan.items[0].identity.expected, '乙抖音')
  assert.equal(plan.items[0].targetIssue, null)
  assert.equal(plan.ready, true)
  assert.notEqual(plan.digest, ambiguous.digest, 'selecting an account changes the confirmation binding')

  // The page reports the real account, and a different logged-in account is a
  // mismatch; it is not silently replaced by the selected one.
  env.actual.douyin = '甲抖音'
  await env.gateway.checkIdentity({ platform: 'douyin', taskId: env.task.id })
  const wrong = await env.gateway.previewTask({ id: env.task.id, revision: afterChoice.revision, mode: 'now' })
  assert.equal(wrong.items[0].identity.status, 'mismatch')
  assert.equal(wrong.ready, false)
  await assert.rejects(
    env.gateway.startTask({ id: env.task.id, mode: 'now', digest: wrong.digest, approved: true }),
    /还没有核实|不一致/u,
  )
  assert.equal(env.engineStarts, 0)

  // Choosing the account that is really logged in makes it ready again.
  const switched = await env.gateway.selectTarget({
    id: env.task.id, platform: 'douyin', expected: '甲抖音', expectedRevision: afterChoice.revision,
  })
  env.actual.douyin = '甲抖音'
  const ready = await env.gateway.previewTask({ id: env.task.id, revision: switched.task.revision, mode: 'now' })
  assert.equal(ready.items[0].identity.ok, true)
  assert.equal(ready.items[0].identity.actual, '甲抖音')
  assert.equal(ready.ready, true)
})

test('a platform with no expected account in the creator snapshot blocks instead of using the global account', async t => {
  const target = targetOf({ channels: [{ platform: 'douyin', expected: '甲抖音' }] })
  const env = await setup(t, { target, enabled: ['douyin', 'xiaohongshu'] })

  const plan = await env.gateway.previewTask({ id: env.task.id, revision: env.task.revision, mode: 'now' })
  const blocked = plan.items.find(item => item.id === 'xiaohongshu')
  assert.equal(blocked.targetIssue.code, 'TARGET_NO_ACCOUNT')
  assert.equal(blocked.identity.ok, false)
  assert.equal(plan.ready, false)
  await assert.rejects(
    env.gateway.startTask({ id: env.task.id, mode: 'now', digest: plan.digest, approved: true }),
    /没有登记/u,
  )
  assert.equal(env.engineStarts, 0)
  const scoped = await env.gateway.task({ id: env.task.id })
  assert.equal(scoped.checks.xiaohongshu.issue.code, 'TARGET_NO_ACCOUNT')
})

test('a different logged-in platform account is stopped at pre-submit even when preview passed', async t => {
  const target = targetOf({ channels: [{ platform: 'douyin', expected: '甲抖音' }] })
  const env = await setup(t, { target })

  const plan = await env.gateway.previewTask({ id: env.task.id, revision: env.task.revision, mode: 'now' })
  assert.equal(plan.ready, true)
  env.actual.douyin = '乙抖音'
  await env.gateway.startTask({ id: env.task.id, mode: 'now', digest: plan.digest, approved: true })
  await env.waitJobs()
  assert.equal(env.engineStarts, 0, 'the browser driver never starts for a wrong destination')
  assert.deepEqual(env.spawnCalls, [])
  const runs = await env.runs.list({ taskId: env.task.id })
  assert.equal(runs[0].failure.code, 'IDENTITY_MISMATCH')
  assert.equal(runs[0].failure.at, 'identity_check')
  assert.equal(runs[0].possibleSubmission, false)
  assert.equal(runs[0].authorization.identity.expected, '甲抖音')
})

test('the plan digest binds the frozen source version and selected account', async t => {
  const target = targetOf({ channels: [{ platform: 'douyin', expected: '甲抖音' }] })
  const env = await setup(t, { target })
  const browser = { ego: { available: true, profiles: [PROFILE] } }
  const accounts = env.store.getAccounts()
  const first = await preparePlan(env.task, accounts, browser, 'now')
  const newer = structuredClone(env.task)
  newer.target.source.version = 8
  const second = await preparePlan(newer, accounts, browser, 'now')
  assert.notEqual(second.digest, first.digest, 'the frozen source version is part of the confirmation')

  // An ordinary save cannot write that version; only the original handoff could.
  const stored = await env.store.saveTask(env.task.id, {
    ...env.task,
    target: { ...env.task.target, source: { from: 'review-film', id: 'film-1', version: 8 } },
  }, env.task.revision)
  assert.equal(stored.target.source.version, 7)

  const selected = withTargetSelection(stored, 'douyin', '甲抖音')
  assert.deepEqual(selected.targetSelection, { douyin: '甲抖音' })
  assert.throws(() => withTargetSelection(stored, 'douyin', '乙抖音'), /不在该作品创作账号的目标里/u)
})