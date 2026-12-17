import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { AutoPublishRunStore, PublishEngine } from '../auto-publish-runs.mjs'
import { defaultAccounts } from '../auto-publish-store.mjs'
import { blankTask, contractOf, normalizeTask } from '../auto-publish-task.mjs'

function makeWork(overrides = {}) {
  const base = normalizeTask({
    ...blankTask(),
    video: { path: '/v.mp4', bytes: 100, name: 'v.mp4' },
    copy: { title: '测试标题？', description: '一段正文。', tags: ['AI'], hashtags: ['#AI'] },
    covers: { '16:9': '/169.png', '4:3': '/43.png', '3:4': '/34.png' },
    platforms: {
      youtube: { playlist: '列表', channelUrl: 'https://studio.youtube.com/channel/UC1', visibility: 'private', enabled: false },
      douyin: { hashtags: ['#AI'], collection: '合集' },
      bilibili: { tags: ['AI'], zone: '人工智能', season: '合集', enabled: false },
      wechat: { hashtags: ['#AI'], shortTitle: '一句短标题啊', album: '合集', enabled: false },
      xiaohongshu: { hashtags: ['#AI'], collection: '合集', enabled: false },
      kuaishou: { hashtags: ['#AI'], collection: '合集', enabled: false },
    },
  })
  base.id = '11111111-1111-4111-8111-111111111111'
  base.revision = 1
  return contractOf(Object.assign(base, overrides))
}

async function engineWith(t, spawn, { maxRounds = 3 } = {}) {
  const dir = await mkdtemp(join(tmpdir(), 'ap-boundary-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const runs = await new AutoPublishRunStore(dir).init()
  const work = makeWork()
  const engine = new PublishEngine({
    runs, loadTask: async () => work, loadAccounts: () => defaultAccounts(),
    sourceFor: async () => 'const INPUT = __INPUT__;\n/*fake*/', spawn, maxRounds,
    roundMs: 1000, sleep: async () => {},
  })
  return { engine, runs, dir, work }
}

test('the submit stage is durable before the browser round returns', async t => {
  let sawBoundary = false
  const spawn = async ({ onLine, signal }) => {
    onLine('{"spaceId":12,"page":"p1"}')
    onLine('STAGE submit')
    while (!spawn.runId) await new Promise(resolve => setTimeout(resolve, 1))
    const record = JSON.parse(await readFile(join(spawn.dir, 'data', 'runs', `${spawn.runId}.json`), 'utf8'))
    assert.equal(record.possibleSubmission, true)
    assert.ok(record.submissionStartedAt)
    assert.equal(record.stage, 'submit')
    sawBoundary = true
    return new Promise(resolve => signal.addEventListener('abort', () => resolve({ code: null, output: 'STAGE submit', timedOut: false }), { once: true }))
  }
  const { engine, runs, dir } = await engineWith(t, spawn)
  spawn.dir = dir
  const { run, driving } = await engine.start({
    task: makeWork(), platform: 'douyin',
    authorization: { contentSha256: 'a'.repeat(64), identityKey: 'key:uid-1', digest: 'd' },
  })
  spawn.runId = run.id
  for (let i = 0; i < 100 && !sawBoundary; i += 1) await new Promise(resolve => setTimeout(resolve, 5))
  assert.equal(sawBoundary, true)
  // After the boundary a stop is an uncertain submission, never a clean cancellation.
  engine.cancel(run.id)
  const finished = await driving
  assert.equal(finished.status, 'unverified')
  assert.equal(finished.possibleSubmission, true)
  const stored = await runs.get(run.id, { refresh: true })
  assert.equal(stored.authorization.contentSha256, 'a'.repeat(64))
})

test('restart turns a pre-submit interruption into a resumable safe checkpoint', async t => {
  const root = await mkdtemp(join(tmpdir(), 'ap-restart-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const runs = await new AutoPublishRunStore(root).init()
  const run = await runs.create({
    taskId: '11111111-1111-4111-8111-111111111111', taskRevision: 1, platform: 'douyin', mode: 'now',
    status: 'running', stage: 'wait_upload', round: { n: 2, spaceId: 88, startedAt: '2026-12-17T10:00:00.000Z', deadlineHit: true },
    fingerprint: 'fp', possibleSubmission: false,
  })
  const recovered = await new AutoPublishRunStore(root).init()
  const record = await recovered.get(run.id, { refresh: true })
  assert.equal(record.status, 'failed')
  assert.equal(record.failure.code, 'INTERRUPTED_SAFE')
  assert.equal(record.failure.resumable, true)
  assert.equal(record.possibleSubmission, false)
  assert.equal(record.round.spaceId, 88)
})

test('restart turns a post-submit interruption into unverified, never a retryable failure', async t => {
  const root = await mkdtemp(join(tmpdir(), 'ap-restart-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const runs = await new AutoPublishRunStore(root).init()
  const run = await runs.create({
    taskId: '11111111-1111-4111-8111-111111111111', taskRevision: 1, platform: 'douyin', mode: 'now',
    status: 'running', stage: 'submit', possibleSubmission: true, round: { n: 2, spaceId: 88 },
    fingerprint: 'fp',
  })
  const recovered = await new AutoPublishRunStore(root).init()
  const record = await recovered.get(run.id, { refresh: true })
  assert.equal(record.status, 'unverified')
  assert.equal(record.possibleSubmission, true)
  assert.equal(record.failure.code, 'INTERRUPTED')
  assert.equal(record.failure.resumable, false)
})

test('a restart in a rehearsal records cancellation, not a possible submission', async t => {
  const root = await mkdtemp(join(tmpdir(), 'ap-restart-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const runs = await new AutoPublishRunStore(root).init()
  const run = await runs.create({
    taskId: '11111111-1111-4111-8111-111111111111', taskRevision: 1, platform: 'bilibili', mode: 'rehearsal',
    status: 'running', stage: 'submit', possibleSubmission: false,
  })
  const recovered = await new AutoPublishRunStore(root).init()
  const record = await recovered.get(run.id, { refresh: true })
  assert.equal(record.status, 'cancelled')
  assert.equal(record.possibleSubmission, false)
})

test('cancelling after the submit boundary records unverified, not cancelled', async t => {
  const spawn = ({ signal, onLine }) => new Promise(resolve => {
    onLine('{"spaceId":7,"page":"p1"}')
    onLine('STAGE submit')
    if (signal.aborted) { resolve({ code: null, output: '', timedOut: false }); return }
    signal.addEventListener('abort', () => resolve({ code: null, output: 'STAGE submit', timedOut: false }), { once: true })
  })
  const { engine } = await engineWith(t, spawn)
  const { run, driving } = await engine.start({ task: makeWork(), platform: 'douyin' })
  await new Promise(resolve => setTimeout(resolve, 15))
  engine.cancel(run.id)
  const finished = await driving
  assert.equal(finished.possibleSubmission, true)
  assert.equal(finished.status, 'unverified')
  assert.equal(finished.failure.code, 'VERIFY_FIRST')
})
