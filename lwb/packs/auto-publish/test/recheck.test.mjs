import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { AutoPublishRunStore } from '../auto-publish-runs.mjs'
import { RECHECK_PLATFORMS, ReceiptRechecker, parseVerifyOutput, verifyWindowFor } from '../auto-publish-recheck.mjs'
import { defaultAccounts } from '../auto-publish-store.mjs'
import AutoPublishGateway from '../gateway.mjs'

const NOW = new Date('2026-12-18T02:00:00.000Z')

function accounts() {
  const value = defaultAccounts()
  value.profiles.bilibili = 'Default'
  value.identities.bilibili.expected = '老傅'
  value.lastCheck.bilibili = {
    platform: 'bilibili', profileId: 'Default', expected: '老傅', actual: '老傅', accountKey: '446830789',
    status: 'verified', checkedAt: new Date(NOW.getTime() - 60_000).toISOString(), reason: '测试',
    evidence: { source: 'platform-page', url: '', title: '', matchedText: '老傅', candidates: ['老傅'] },
  }
  return value
}

function task(title = '旧标题') {
  const config = {
    enabled: true, schedule: null, scheduleUnresolved: false, title, description: '一段正文。',
    hashtags: ['#AI'], tags: ['AI', '科技'], zone: '人工智能', season: '', goods: '', declare: '内容无需标注',
    cover: '/c43.jpg', timezone: '(UTC+08:00) Beijing, Chongqing, Hong Kong SAR, Urumqi',
  }
  return {
    id: 'task-1', revision: 1, episode: '', video: '', title: '新任务标题', description: '一段正文。',
    tags: ['AI', '科技'], hashtags: ['#AI'], covers: { '4:3': '/c43.jpg' },
    platforms: { bilibili: config },
    authorizationConfig: config,
  }
}

function biliPayload(overrides = {}) {
  return {
    platform: 'bilibili', title: '旧标题', manageUrl: 'https://member.bilibili.com/platform/upload-manager/article',
    card: JSON.stringify({ title: '旧标题', createdAt: '2026年12月18日 09:50:00', statusText: '已发布', workId: 'BV1test', url: 'https://www.bilibili.com/video/BV1test/' }),
    cardInfo: { title: '旧标题', createdAt: '2026年12月18日 09:50:00', statusText: '已发布', workId: 'BV1test', url: 'https://www.bilibili.com/video/BV1test/' },
    cardFresh: true, workId: 'BV1test', url: 'https://www.bilibili.com/video/BV1test/',
    ambiguous: false, unverified: false, verifyOnly: true, matchedBy: 'title-window',
    ...overrides,
  }
}

async function setup(t, { runPatch = {}, mode = 'now', status = 'unverified', previous = null } = {}) {
  const root = await mkdtemp(join(tmpdir(), 'ap-recheck-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const runs = await new AutoPublishRunStore(root).init()
  const config = task().authorizationConfig
  const run = await runs.create({
    id: 'run-1', taskId: 'task-1', taskRevision: 1, platform: 'bilibili', mode, status,
    possibleSubmission: true, profileId: 'Default', scheduledFor: null,
    submissionStartedAt: new Date(NOW.getTime() - 20 * 60_000).toISOString(),
    finishedAt: new Date(NOW.getTime() - 10 * 60_000).toISOString(),
    result: { platform: 'bilibili', title: '旧标题', unverified: true },
    authorization: { items: [{ platform: 'bilibili', title: '旧标题', config }] },
    receipt: previous || {
      state: 'unverified', label: '结果待核实', evidence: 'none', source: 'driver', observedAt: new Date(NOW.getTime() - 10 * 60_000).toISOString(),
      targetScheduledFor: null, workId: null, url: null, manageUrl: 'https://member.bilibili.com/platform/upload-manager/article', extras: [],
    },
    extras: [],
    ...runPatch,
  })
  const calls = []
  const state = { output: 'VERIFY ' + JSON.stringify(biliPayload()), spawnThrows: null, task: task(), accounts: accounts() }
  const rechecker = new ReceiptRechecker({
    runs, loadTask: async () => state.task, loadAccounts: () => state.accounts,
    sourceFor: async () => 'const INPUT = __INPUT__;\n/* verify-only-test */',
    spawn: async (args) => {
      calls.push(args)
      if (state.spawnThrows) throw state.spawnThrows
      return { output: state.output, code: 0, timedOut: false }
    },
    now: () => NOW,
  })
  return { root, runs, run, rechecker, calls, state }
}

test('parseVerifyOutput reads the last VERIFY line and ignores ordinary logs', () => {
  assert.deepEqual(parseVerifyOutput('hello\nVERIFY {"ok":true}\nbye'), { ok: true })
  assert.equal(parseVerifyOutput('VERIFY not-json'), null)
  assert.deepEqual(parseVerifyOutput('VERIFY {"a":1}\nVERIFY {"a":2}'), { a: 2 })
})

test('verifyWindowFor anchors to the approved run rather than the current task', () => {
  const window = verifyWindowFor({ submissionStartedAt: '2026-12-18T01:40:00.000Z', finishedAt: '2026-12-18T01:50:00.000Z' }, NOW.getTime())
  assert.equal(window.fromMs, Date.parse('2026-12-17T23:40:00.000Z'))
  assert.ok(window.toMs >= NOW.getTime())
})

test('a read-only list hit upgrades unverified to published and records the BV evidence', async t => {
  const env = await setup(t)
  const result = await env.rechecker.recheck(env.run.id)
  assert.equal(env.calls.length, 1)
  const script = env.calls[0].script
  assert.match(script, /"verifyOnly":true/)
  assert.match(script, /"title":"旧标题"/, 'uses the run title, not the edited task title')
  assert.match(script, /__lwbGuardIdentity/u, 'the live identity guard is armed')
  assert.match(script, /"expectedIdentity":\{"platform":"bilibili"/)
  assert.doesNotMatch(script, /STAGE submit/)
  const saved = await env.runs.get(env.run.id, { refresh: true })
  assert.equal(saved.status, 'succeeded')
  assert.equal(saved.receipt.state, 'published')
  assert.equal(saved.receipt.workId, 'BV1test')
  assert.equal(saved.receipt.evidence, 'platform')
  assert.equal(saved.lastVerify.ok, true)
  assert.equal(saved.lastVerify.matchedBy, 'title-window')
  assert.equal(result.verify.ok, true)
})

test('a manual published receipt is not downgraded by a weak recheck', async t => {
  const previous = {
    state: 'published', label: '已公开', evidence: 'manual', source: 'manual', observedAt: new Date(NOW.getTime() - 30 * 60_000).toISOString(),
    targetScheduledFor: null, workId: 'manual-1', url: 'https://example.test/work', extras: [], note: '人工已核实',
  }
  const env = await setup(t, { previous, runPatch: { status: 'succeeded' } })
  env.state.output = 'VERIFY ' + JSON.stringify(biliPayload({ card: null, cardInfo: null, cardFresh: false, workId: null, url: null, unverified: true, matchedBy: null }))
  const result = await env.rechecker.recheck(env.run.id)
  const saved = await env.runs.get(env.run.id, { refresh: true })
  assert.equal(saved.receipt.state, 'published')
  assert.equal(saved.receipt.source, 'manual')
  assert.equal(saved.status, 'succeeded')
  assert.equal(saved.lastVerify.ok, false)
  assert.equal(result.verify.ok, false)
})

test('a missing card stays unverified and never invents a receipt', async t => {
  const env = await setup(t)
  env.state.output = 'VERIFY ' + JSON.stringify(biliPayload({ card: null, cardInfo: null, cardFresh: false, workId: null, url: null, unverified: true, matchedBy: null }))
  const result = await env.rechecker.recheck(env.run.id)
  const saved = await env.runs.get(env.run.id, { refresh: true })
  assert.equal(saved.status, 'unverified')
  assert.equal(saved.receipt.state, 'unverified')
  assert.equal(saved.lastVerify.ok, false)
  assert.equal(result.verify.ok, false)
})

test('a failed verification preserves the previous receipt and records the attempt', async t => {
  const env = await setup(t)
  env.state.output = 'STAGE verify\nFAILED_AT 核对\nERROR 内容管理页没有加载'
  await assert.rejects(env.rechecker.recheck(env.run.id), /没有拿到平台结果/u)
  const saved = await env.runs.get(env.run.id, { refresh: true })
  assert.equal(saved.receipt.state, 'unverified')
  assert.equal(saved.lastVerify.ok, false)
  assert.match(saved.lastVerify.message, /没有拿到平台结果/u)
})

test('an account mismatch or a changed browser profile blocks before opening the platform', async t => {
  const bad = await setup(t)
  bad.state.accounts.lastCheck.bilibili.actual = '别人'
  await assert.rejects(bad.rechecker.recheck(bad.run.id), /账号核对没有通过/u)
  assert.equal(bad.calls.length, 0)

  const moved = await setup(t)
  moved.state.accounts.lastCheck.bilibili.profileId = '另一个档案'
  await assert.rejects(moved.rechecker.recheck(moved.run.id), /浏览器档案/u)
  assert.equal(moved.calls.length, 0)
})

test('a stale identity record is allowed because the verify driver runs the live guard', async t => {
  const env = await setup(t)
  env.state.accounts.lastCheck.bilibili.checkedAt = new Date(NOW.getTime() - 48 * 3600_000).toISOString()
  await env.rechecker.recheck(env.run.id)
  assert.equal(env.calls.length, 1)
  assert.match(env.calls[0].script, /__lwbGuardIdentity/u)
})

test('only calibrated platforms, submitted-looking runs and non-rehearsals can be rechecked', async t => {
  assert.deepEqual([...RECHECK_PLATFORMS], ['bilibili', 'douyin', 'kuaishou', 'xiaohongshu', 'wechat', 'youtube'])
  const env = await setup(t)
  await assert.rejects(env.rechecker.recheck('missing'), /ENOENT|no such file|not found/i)
  assert.equal(env.calls.length, 0)

  const other = await env.runs.create({
    id: 'run-weibo', taskId: 'task-1', taskRevision: 1, platform: 'weibo', mode: 'now',
    status: 'unverified', possibleSubmission: true, result: { title: '旧标题' }, receipt: null,
  })
  await assert.rejects(env.rechecker.recheck(other.id), /自动复查尚未接通/u)
  assert.equal(env.calls.length, 0)

  const decided = await env.runs.create({
    id: 'run-decided', taskId: 'task-1', taskRevision: 1, platform: 'bilibili', mode: 'now',
    status: 'failed', possibleSubmission: true, result: { title: '旧标题' },
    receipt: { state: 'not_found', evidence: 'manual', source: 'manual', observedAt: NOW.toISOString(), extras: [] },
  })
  await assert.rejects(env.rechecker.recheck(decided.id), /人工确认未找到/u)
  assert.equal(env.calls.length, 0)

  const rehearsal = await setup(t, { mode: 'rehearsal', status: 'rehearsed', runPatch: { receipt: { state: 'rehearsed', evidence: 'none', source: 'driver', observedAt: NOW.toISOString(), extras: [] } } })
  await assert.rejects(rehearsal.rechecker.recheck(rehearsal.run.id), /预演/u)
  assert.equal(rehearsal.calls.length, 0)
})

test('the recheckReceipt RPC calls the rechecker and wraps the saved run in a receipt view', async () => {
  const calls = []
  const run = {
    id: 'run-1', platform: 'bilibili', status: 'succeeded', mode: 'now', possibleSubmission: true,
    receipt: { state: 'published', evidence: 'platform', source: 'driver', observedAt: NOW.toISOString(), extras: [] },
    result: { title: '旧标题' }, extras: [],
  }
  const gateway = Object.assign(Object.create(AutoPublishGateway.prototype), {
    ctx: {
      autoPublishScope: { request: (operation) => operation() },
      autoPublishRecheck: { recheck: async (id) => { calls.push(id); return { run, verify: { ok: true, state: 'published' } } } },
    },
  })
  const value = await gateway.recheckReceipt({ runId: 'run-1' })
  assert.deepEqual(calls, ['run-1'])
  assert.equal(value.run.receiptView.state, 'published')
  assert.equal(value.verify.ok, true)
  await assert.rejects(gateway.recheckReceipt({}), /记录标识不能为空/u)
})

test('a second recheck of the same run is refused while the first one is reading', async t => {
  const env = await setup(t)
  const original = env.rechecker.spawn
  let release
  const gate = new Promise(resolve => { release = resolve })
  env.rechecker.spawn = async (args) => { await gate; return original(args) }
  const first = env.rechecker.recheck(env.run.id)
  await assert.rejects(env.rechecker.recheck(env.run.id), /正在复查/u)
  release()
  assert.equal((await first).verify.ok, true)
  await env.rechecker.recheck(env.run.id)
  assert.equal(env.calls.length, 2)
})

test('recheckPending checks only eligible task runs, one at a time, and continues after a failure', async () => {
  const now = new Date().toISOString()
  const base = (id, platform, extra = {}) => ({
    id, taskId: 'task-1', platform, status: 'unverified', mode: 'now', possibleSubmission: true,
    createdAt: now, updatedAt: now, result: { title: '旧标题' }, extras: [], authorization: {},
    receipt: { state: 'unverified', evidence: 'none', source: 'driver', observedAt: now, extras: [] },
    ...extra,
  })
  const runs = [
    base('r1', 'bilibili'),
    base('r2', 'douyin', { status: 'running', receipt: null }),
    base('r3', 'kuaishou', { status: 'succeeded', receipt: { state: 'published', evidence: 'platform', source: 'driver', observedAt: now, extras: [] } }),
    base('r4', 'xiaohongshu'),
    base('r5', 'wechat'),
    base('r6', 'douyin'),
  ]
  const calls = []
  const gateway = Object.assign(Object.create(AutoPublishGateway.prototype), {
    ctx: {
      autoPublishScope: { request: (operation) => operation() },
      autoPublishRuns: { list: async () => runs },
      autoPublishRecheck: {
        supports: platform => ['bilibili', 'douyin', 'kuaishou', 'xiaohongshu'].includes(platform),
        recheck: async (id) => {
          calls.push(id)
          if (id === 'r4') throw new Error('复查失败')
          return { verify: { ok: true, state: 'submitted', label: '已提交，未公开', message: 'ok' } }
        },
      },
    },
  })
  const result = await gateway.recheckPending({ taskId: 'task-1' })
  assert.deepEqual(calls, ['r1', 'r4', 'r6'])
  assert.equal(result.tried, 3)
  assert.equal(result.failed, 1)
  assert.equal(result.remaining, 0)
  assert.equal(result.checked.find(item => item.runId === 'r4').ok, false)
  assert.equal(result.checked.find(item => item.runId === 'r1').state, 'submitted')
})

test('YouTube verifyOnly uses the submission window and refuses same-title ambiguity', async () => {
  const { readDriverSource } = await import('../auto-publish-drivers.mjs')
  const source = await readDriverSource('youtube')
  assert.match(source, /verifyManagedYoutube\(page, INPUT\.title, \{ window: INPUT\.verifyWindow/)
  assert.match(source, /title-window-ambiguous/u)
  assert.match(source, /title-stale/u)
  assert.match(source, /sameTitleCount/u)
  assert.match(source, /cardFresh: info\.matchedBy === "title-window"/u)
})

test('WeChat verifyOnly applies the submit window and refuses ambiguous title matches', async () => {
  const { readDriverSource } = await import('../auto-publish-drivers.mjs')
  const source = await readDriverSource('wechat')
  assert.match(source, /verifyManage\(page, keys, \{ window: INPUT\.verifyWindow/)
  assert.match(source, /title-window-ambiguous/u)
  assert.match(source, /title-stale/u)
  assert.match(source, /sameTitleCount/u)
  assert.match(source, /cardFresh: verify\.matchedBy === "title-window"/u)
})
