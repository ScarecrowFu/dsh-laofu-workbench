import assert from 'node:assert/strict'
import { copyFile, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import AutoPublishGateway from '../gateway.mjs'
import { AutoPublishStore, defaultAccounts } from '../auto-publish-store.mjs'
import { AutoPublishRunStore, PublishEngine } from '../auto-publish-runs.mjs'
import { AutoPublishBatchStore } from '../auto-publish-batches.mjs'
import { blankTask, contractOf, normalizeTask } from '../auto-publish-task.mjs'
import { adaptByRules, mergeAdaptation } from '../auto-publish-adapt.mjs'
import { PLATFORM_ORDER } from '../auto-publish-constraints.mjs'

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

function successPayload(platform, title = '新品99元') {
  if (platform === 'douyin') {
    return { platform, title, card: `已发布 ${title}。 2026-12-17`, manageUrl: 'https://creator.douyin.com/content/manage', collectionApplied: true }
  }
  if (platform === 'xiaohongshu') {
    return { platform, title, published: true, card: 'card', cardInfo: { title, statusTag: '已发布', statusText: '已发布' }, totalCount: 1, collectionApplied: true }
  }
  if (platform === 'kuaishou') {
    return { platform, title, submitted: true, card: { status: '已发布', date: '2026-12-17', total: '1' }, collectionApplied: true }
  }
  if (platform === 'bilibili') {
    return { platform, title, published: true, card: 'card', cardInfo: { title, statusTag: '已发布', statusText: '已发布' }, cardFresh: true, totalCount: 1, collectionApplied: true }
  }
  if (platform === 'wechat') {
    return { platform, title, published: true, card: '已发表', shortTitle: '一句短标题', totalCount: 1, albumApplied: true }
  }
  return { platform, title, published: true, videoId: 'abc', url: 'https://youtu.be/abc', visibility: 'public' }
}

async function makeTask(root, store, { enabled, title = '新品99元', video = null, covers = {}, copy = {}, adapt = true } = {}) {
  const base = normalizeTask({
    ...blankTask(),
    video: { path: video, name: video ? video.split('/').pop() : '', bytes: 0 },
    copy: { title, description: '这是一段用于测试的正文，讲清楚这一期要说的内容。', tags: ['测试'], hashtags: ['#测试'], ...copy },
    covers,
    platforms: Object.fromEntries(PLATFORM_ORDER.map(platform => [platform, { enabled: enabled.includes(platform) }])),
  })
  let task = base
  if (adapt) {
    const patch = adaptByRules(task, store.getAccounts())
    task = normalizeTask({ ...mergeAdaptation(task, patch), adapt: { at: new Date().toISOString(), source: 'rules', notes: patch.notes } }, task)
  }
  return store.createTask(task)
}

async function setup(t, { enabled = ['douyin'], title = '新品99元', videoText = 'video-content-1', seedIdentity = true, mutateAccounts = null } = {}) {
  const root = await mkdtemp(join(tmpdir(), 'ap-gateway-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const video = join(root, 'fixture.mp4')
  await writeFile(video, videoText)
  const covers = {}
  for (const ratio of ['16:9', '4:3', '3:4']) {
    covers[ratio] = join(root, `cover-${ratio.replace(':', 'x')}.png`)
    await writeFile(covers[ratio], `cover-${ratio}`)
  }
  const store = await new AutoPublishStore(root).init()
  const runs = await new AutoPublishRunStore(root).init()
  const batches = await new AutoPublishBatchStore(root).init()
  const accounts = store.getAccounts()
  for (const platform of enabled) {
    accounts.identities[platform].expected = '老傅'
    if (seedIdentity) accounts.lastCheck[platform] = recordFor(platform, '老傅')
  }
  if (mutateAccounts) mutateAccounts(accounts)
  await store.saveAccounts(accounts)
  const task = await makeTask(root, store, { enabled, title, video, covers })
  const actual = Object.fromEntries(enabled.map(platform => [platform, '老傅']))
  const probeCalls = []
  const probe = async ({ platform, expected, profileId }) => {
    probeCalls.push({ platform, expected, profileId })
    return recordFor(platform, expected, actual[platform] ?? expected)
  }
  const scope = {
    signal: new AbortController().signal, request: operation => operation(), background: promise => { jobs.push(promise) },
    browser: { status: async () => ({ ego: { available: true, command: 'fake-ego', profiles: [PROFILE], error: null } }) },
  }
  const jobs = []
  const spawnCalls = []
  const behaviors = []
  const engine = new PublishEngine({
    runs, loadTask: async id => contractOf(await store.getTask(id)), loadAccounts: () => store.getAccounts(),
    sourceFor: async platform => `const INPUT = __INPUT__;\n/* platform:${platform} */`,
    spawn: async ({ script, onLine }) => {
      const platform = /\/\* platform:(\w+) \*\//u.exec(script)?.[1]
      spawnCalls.push(platform)
      const behavior = behaviors.shift() || 'success'
      if (behavior === 'fail') {
        const lines = ['STAGE upload_video', 'FAILED_AT 设置封面失败']
        lines.forEach(onLine)
        return { code: 0, output: lines.join('\n'), timedOut: false }
      }
      const done = successPayload(platform, title)
      const lines = ['{"spaceId":42,"page":"p1"}', 'STAGE upload_video', 'STAGE submit', 'DONE ' + JSON.stringify(done)]
      lines.forEach(onLine)
      return { code: 0, output: lines.join('\n'), timedOut: false }
    },
    maxRounds: 1, roundMs: 1000, sleep: async () => {},
  })
  const ctx = {
    autoPublishStore: store, autoPublishRuns: runs, autoPublishBatches: batches,
    autoPublishEngine: engine, autoPublishScope: scope, autoPublishIdentity: { probe },
    autoPublishAdapter: async task => ({ ...adaptByRules(task, store.getAccounts()), source: 'rules' }),
  }
  const gateway = Object.assign(Object.create(AutoPublishGateway.prototype), { ctx })
  const waitJobs = async () => { await Promise.all(jobs.splice(0)) }
  return { root, video, covers, store, runs, batches, task, gateway, engine, scope, jobs, probeCalls, spawnCalls, behaviors, actual, waitJobs }
}

async function copyTask(t, env, { title = '同一成片的新一条', videoName = 'copy.mp4', videoText = null } = {}) {
  const copy = join(env.root, videoName)
  if (videoText === null) await copyFile(env.video, copy)
  else await writeFile(copy, videoText)
  const task = await makeTask(env.root, env.store, { enabled: Object.keys(env.task.platforms).filter(p => env.task.platforms[p].enabled), title, video: copy, covers: env.covers })
  return task
}

test('preview reads the real account, and a switch before submission stops the old authorization', async t => {
  const env = await setup(t, { seedIdentity: false })
  const plan = await env.gateway.previewTask({ id: env.task.id, revision: env.task.revision, mode: 'now' })
  assert.equal(plan.ready, true)
  assert.equal(plan.items[0].identity.ok, true)
  assert.equal(plan.items[0].identity.actual, '老傅')
  assert.ok(plan.items[0].identity.checkedAt)
  assert.equal(env.probeCalls.length, 1)

  env.actual.douyin = '乙'
  await env.gateway.startTask({ id: env.task.id, mode: 'now', digest: plan.digest, approved: true })
  await env.waitJobs()
  assert.deepEqual(env.spawnCalls, [], 'the browser driver must not start after the account changed')
  const runs = await env.runs.list({ taskId: env.task.id })
  assert.equal(runs[0].failure.code, 'IDENTITY_MISMATCH')
  assert.equal(runs[0].failure.at, 'identity_check')
  assert.equal(runs[0].possibleSubmission, false)
  assert.equal((await env.batches.latest(env.task.id)).state, 'attention')
})

test('a copied video in a new task is blocked until an explicit, reason-bearing repost is confirmed', async t => {
  const env = await setup(t)
  const firstPlan = await env.gateway.previewTask({ id: env.task.id, revision: env.task.revision, mode: 'now' })
  await env.gateway.startTask({ id: env.task.id, digest: firstPlan.digest, mode: 'now', approved: true })
  await env.waitJobs()
  assert.deepEqual(env.spawnCalls, ['douyin'])
  const firstRuns = await env.runs.list({ taskId: env.task.id })
  assert.equal(firstRuns[0].status, 'succeeded')
  assert.equal(firstRuns[0].receipt.state, 'published')

  const second = await copyTask(t, env)
  const plan = await env.gateway.previewTask({ id: second.id, revision: second.revision, mode: 'now' })
  assert.equal(plan.items[0].prior.length, 1)
  assert.equal(plan.items[0].prior[0].taskId, env.task.id)
  assert.equal(plan.items[0].prior[0].requiresVerification, false)
  await assert.rejects(env.gateway.startTask({ id: second.id, digest: plan.digest, mode: 'now', approved: true }), /重发|再发/u)

  const repost = { douyin: { confirmed: true, reason: '修正版重发', priorRunIds: [firstRuns[0].id] } }
  await env.gateway.startTask({ id: second.id, digest: plan.digest, mode: 'now', approved: true, repost })
  await env.waitJobs()
  assert.deepEqual(env.spawnCalls, ['douyin', 'douyin'])
  const runs = await env.runs.list({ taskId: second.id })
  assert.equal(runs[0].authorization.repost.reason, '修正版重发')
  assert.equal(runs[0].authorization.repost.priorRunIds[0], firstRuns[0].id)
})

test('an unverified prior must be verified on the platform before retry, and different accounts are allowed', async t => {
  const env = await setup(t)
  const firstPlan = await env.gateway.previewTask({ id: env.task.id, revision: env.task.revision, mode: 'now' })
  const uncertain = await env.runs.create({
    taskId: env.task.id, taskRevision: env.task.revision, platform: 'douyin', mode: 'now',
    status: 'unverified', possibleSubmission: true, contentSha256: firstPlan.contentSha256,
    authorization: { contentSha256: firstPlan.contentSha256, identity: {
      ok: true, status: 'verified', expected: '老傅', actual: '老傅', accountKey: null, key: 'expected:老傅', profileId: 'one',
    } },
  })
  const second = await copyTask(t, env)
  const plan = await env.gateway.previewTask({ id: second.id, revision: second.revision, mode: 'now' })
  assert.equal(plan.items[0].prior[0].requiresVerification, true)
  await assert.rejects(env.gateway.startTask({
    id: second.id, digest: plan.digest, mode: 'now', approved: true,
    repost: { douyin: { confirmed: true, reason: '重发', priorRunIds: [uncertain.id] } },
  }), /核实/u)

  const updated = await env.gateway.recordReceipt({ runId: uncertain.id, state: 'not_found', confirmed: true, note: '创作者后台没有找到这条作品' })
  assert.equal(updated.run.status, 'failed')
  assert.equal(updated.run.receipt.state, 'not_found')
  assert.equal(updated.run.receipt.source, 'manual')
  const after = await env.gateway.previewTask({ id: second.id, revision: second.revision, mode: 'now' })
  assert.equal(after.items[0].prior.length, 0)

  // A different platform account is a different destination, not a duplicate.
  env.actual.douyin = '另一个号'
  const accounts = env.store.getAccounts()
  accounts.identities.douyin.expected = '另一个号'
  accounts.lastCheck.douyin = recordFor('douyin', '另一个号')
  await env.store.saveAccounts(accounts)
  const third = await copyTask(t, env, { title: '另一个号的一条', videoName: 'third.mp4' })
  const other = await env.gateway.previewTask({ id: third.id, revision: third.revision, mode: 'now' })
  assert.equal(other.items[0].identity.actual, '另一个号')
  assert.equal(other.items[0].prior.length, 0)
})

test('a failed destination stops the rest of the batch and leaves queued destinations unstarted', async t => {
  const env = await setup(t, { enabled: ['douyin', 'xiaohongshu', 'kuaishou'] })
  env.behaviors.push('success', 'fail')
  const plan = await env.gateway.previewTask({ id: env.task.id, revision: env.task.revision, mode: 'now' })
  await env.gateway.startTask({ id: env.task.id, digest: plan.digest, mode: 'now', approved: true })
  await env.waitJobs()
  assert.deepEqual(env.spawnCalls, ['douyin', 'xiaohongshu'])
  const batch = await env.batches.latest(env.task.id)
  assert.equal(batch.state, 'attention')
  assert.deepEqual(batch.items.map(item => item.status), ['succeeded', 'failed', 'queued'])
  assert.equal(batch.items[2].runId, null)
  const runs = await env.runs.list({ taskId: env.task.id })
  assert.equal(runs.length, 2)
  assert.equal(runs.some(run => run.platform === 'kuaishou'), false)
})

test('manual receipt update refuses a downgrade from published and records the source', async t => {
  const env = await setup(t)
  const plan = await env.gateway.previewTask({ id: env.task.id, revision: env.task.revision, mode: 'now' })
  await env.gateway.startTask({ id: env.task.id, digest: plan.digest, mode: 'now', approved: true })
  await env.waitJobs()
  const [run] = await env.runs.list({ taskId: env.task.id })
  assert.equal(run.status, 'succeeded')
  await assert.rejects(env.gateway.recordReceipt({ runId: run.id, state: 'submitted' }), /已公开/u)
  const updated = await env.gateway.recordReceipt({ runId: run.id, state: 'published', note: '已到平台页面复核', url: 'https://example.test/work/1' })
  assert.equal(updated.run.receipt.source, 'manual')
  assert.equal(updated.run.receipt.state, 'published')
  assert.equal(updated.run.receiptView.source, 'manual')
  assert.equal(updated.run.receiptView.targetPassedUnverified, false)
})

test('a locked platform copy with a changed base price is shown and must be acknowledged before start', async t => {
  const env = await setup(t)
  const first = await env.store.getTask(env.task.id)
  const locked = await env.store.saveTask(env.task.id, {
    ...first, platforms: { ...first.platforms, douyin: { ...first.platforms.douyin, locked: true, title: '已确认专稿' } },
  }, first.revision)
  const changed = await env.store.saveTask(env.task.id, { ...locked, copy: { ...locked.copy, title: '新品199元' } }, locked.revision)
  await env.gateway.adaptTask({ id: changed.id })
  const plan = await env.gateway.previewTask({ id: env.task.id, revision: changed.revision + 1, mode: 'now' })
  assert.equal(plan.items[0].title, '已确认专稿')
  assert.ok(plan.items[0].lockedConflict)
  assert.equal(plan.items[0].lockedConflict.changed.some(change => change.field === 'title'), true)
  await assert.rejects(env.gateway.startTask({ id: env.task.id, digest: plan.digest, mode: 'now', approved: true }), /锁定专稿/u)
  await env.gateway.startTask({
    id: env.task.id, digest: plan.digest, mode: 'now', approved: true,
    locks: { douyin: plan.items[0].lockedConflict.digest },
  })
  await env.waitJobs()
  assert.deepEqual(env.spawnCalls, ['douyin'])
  const [run] = await env.runs.list({ taskId: env.task.id })
  assert.equal(run.authorization.items[0].lockedConflict.digest, plan.items[0].lockedConflict.digest)
  assert.equal(run.status, 'succeeded')
})
