import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { AutoPublishRunStore } from '../auto-publish-runs.mjs'
import { ReceiptRechecker, recheckTargetFor } from '../auto-publish-recheck.mjs'
import { defaultAccounts } from '../auto-publish-store.mjs'

const NOW = new Date('2026-12-18T02:00:00.000Z')
const PROFILE = 'one'
const TITLE = '同标题作品'
const FROZEN = '甲号'
const OTHER = '乙号'

function config(title = TITLE) {
  return {
    enabled: true, schedule: null, scheduleUnresolved: false, title, description: '一段正文。',
    hashtags: ['#AI'], tags: ['AI'], zone: '人工智能', season: '', goods: '', declare: '内容无需标注',
    cover: '/c43.jpg', timezone: '(UTC+08:00) Beijing, Chongqing, Hong Kong SAR, Urumqi',
  }
}

/** The compact identity the gateway freezes on a run. */
function frozenIdentity(expected = FROZEN, overrides = {}) {
  const key = expected === FROZEN ? 'uid-jia' : 'uid-yi'
  return {
    ok: true, status: 'verified', expected, actual: expected,
    accountKey: key, key: `account:${key}`, targetKey: `bilibili:account:${key}`,
    profileId: PROFILE, checkedAt: new Date(NOW.getTime() - 5 * 60_000).toISOString(),
    evidence: 'platform', reason: '', label: `已核实：${expected}`,
    ...overrides,
  }
}

function accounts({ globalExpected = OTHER, lastExpected = OTHER, checkedAt = new Date(NOW.getTime() - 5 * 60_000) } = {}) {
  const value = defaultAccounts()
  value.profiles.bilibili = PROFILE
  value.identities.bilibili.expected = globalExpected
  const key = lastExpected === FROZEN ? 'uid-jia' : 'uid-yi'
  value.lastCheck.bilibili = {
    platform: 'bilibili', profileId: PROFILE, expected: lastExpected, actual: lastExpected,
    accountKey: key, status: 'verified', checkedAt: checkedAt.toISOString(), reason: '测试',
    evidence: { source: 'platform-page', url: '', title: '', matchedText: lastExpected, candidates: [lastExpected] },
  }
  return value
}

function task({ target = null, selection = {} } = {}) {
  return {
    id: 'task-1', revision: 1, episode: '', video: '', title: TITLE, description: '一段正文。',
    tags: ['AI'], hashtags: ['#AI'], covers: { '4:3': '/c43.jpg' },
    platforms: { bilibili: config() },
    ...(target ? { target, targetSelection: selection } : {}),
  }
}

function frozenTask(selection = FROZEN) {
  return task({
    target: {
      schema: 1,
      creator: { id: 'creator-1', name: '甲账号' },
      channels: [{ platform: 'bilibili', expected: FROZEN }, { platform: 'bilibili', expected: OTHER }],
      origin: { from: 'studio', id: 'brief-1', version: 1 },
      source: { from: 'review-film', id: 'film-1', version: 1 },
    },
    selection: { bilibili: selection },
  })
}

function biliPayload(overrides = {}) {
  const card = JSON.stringify({
    title: TITLE, createdAt: '2026年12月18日 09:50:00', statusText: '已发布',
    workId: 'BV1test', url: 'https://www.bilibili.com/video/BV1test/',
  })
  return {
    platform: 'bilibili', title: TITLE,
    manageUrl: 'https://member.bilibili.com/platform/upload-manager/article',
    card, cardInfo: JSON.parse(card), cardFresh: true, workId: 'BV1test',
    url: 'https://www.bilibili.com/video/BV1test/', ambiguous: false, unverified: false,
    verifyOnly: true, matchedBy: 'title-window',
    ...overrides,
  }
}

/** The driver's live guard abort leaves no VERIFY line, exactly like a real stop. */
const GUARD_ABORT = [
  'IDENTITY_GUARD {"ok":false,"platform":"bilibili","message":"提交前账号不一致：批准的是「甲号」，当前页面读到「乙号」。已停在提交前。"}',
  'FAILED_AT 核对',
  'ERROR 提交前账号不一致：批准的是「甲号」，当前页面读到「乙号」。已停在提交前。',
].join('\n')

function unverifiedReceipt() {
  return {
    state: 'unverified', label: '结果待核实', evidence: 'none', source: 'driver',
    observedAt: new Date(NOW.getTime() - 10 * 60_000).toISOString(),
    targetScheduledFor: null, workId: null, url: null,
    manageUrl: 'https://member.bilibili.com/platform/upload-manager/article', extras: [],
  }
}

async function setup(t, {
  authorization: authorizationOverride,
  task: taskOverride,
  accounts: accountsOverride,
  output,
  receipt,
  runStatus = 'unverified',
} = {}) {
  const root = await mkdtemp(join(tmpdir(), 'ap-recheck-target-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const runs = await new AutoPublishRunStore(root).init()
  const authorization = authorizationOverride !== undefined ? authorizationOverride : {
    platform: 'bilibili',
    identity: frozenIdentity(),
    items: [{
      platform: 'bilibili', title: TITLE, config: config(), profileId: PROFILE,
      identity: frozenIdentity(), target: { expected: FROZEN, selected: FROZEN },
    }],
  }
  const run = await runs.create({
    id: 'run-1', taskId: 'task-1', taskRevision: 1, platform: 'bilibili', mode: 'now',
    status: runStatus, possibleSubmission: true, profileId: PROFILE, scheduledFor: null,
    submissionStartedAt: new Date(NOW.getTime() - 20 * 60_000).toISOString(),
    finishedAt: new Date(NOW.getTime() - 10 * 60_000).toISOString(),
    result: { platform: 'bilibili', title: TITLE, unverified: true },
    authorization,
    receipt: receipt || unverifiedReceipt(),
    extras: [],
  })
  const state = {
    calls: [],
    output: output || 'VERIFY ' + JSON.stringify(biliPayload()),
    task: taskOverride || task(),
    accounts: accountsOverride || accounts(),
  }
  const rechecker = new ReceiptRechecker({
    runs, loadTask: async () => state.task, loadAccounts: () => state.accounts,
    sourceFor: async () => 'const INPUT = __INPUT__;\n/* recheck-target-test */',
    spawn: async (args) => {
      state.calls.push(args)
      return { output: state.output, code: 0, timedOut: false }
    },
    now: () => NOW,
  })
  return { root, runs, run, rechecker, state }
}

test('the verified target carries the frozen account, stable key and profile', () => {
  assert.deepEqual(recheckTargetFor({ platform: 'bilibili', authorization: null }), {
    legacy: true, item: null, expected: '', profileId: null, accountKey: null,
  })

  const target = recheckTargetFor({
    platform: 'bilibili', profileId: PROFILE,
    authorization: {
      platform: 'bilibili', identity: frozenIdentity(),
      items: [{
        platform: 'bilibili', profileId: PROFILE, identity: frozenIdentity(),
        target: { expected: FROZEN, selected: FROZEN },
      }],
    },
  })
  assert.equal(target.legacy, false)
  assert.equal(target.expected, FROZEN)
  assert.equal(target.accountKey, 'uid-jia')
  assert.equal(target.profileId, PROFILE)

  // A legacy authorization keeps the old global-account path.
  assert.equal(recheckTargetFor({
    platform: 'bilibili',
    authorization: { items: [{ platform: 'bilibili', title: TITLE, config: config() }] },
  }).legacy, true)
})

test('the list readback runs under the approved account, not the global one', async t => {
  // The account page still points at 乙号; this run was approved for 甲号.
  const env = await setup(t, { task: frozenTask(FROZEN) })
  const result = await env.rechecker.recheck(env.run.id)

  assert.equal(env.state.calls.length, 1)
  const script = env.state.calls[0].script
  assert.match(script, /"verifyOnly":true/u)
  assert.match(script, /"expectedIdentity":\{"platform":"bilibili","expected":"甲号","accountKey":"uid-jia"/u)
  assert.match(script, /"profileId":"one"/u)
  assert.doesNotMatch(script, /"expected":"乙号"/u, 'never falls back to the global account')

  const saved = await env.runs.get(env.run.id, { refresh: true })
  assert.equal(saved.receipt.state, 'published')
  assert.equal(saved.lastVerify.ok, true)
  assert.equal(result.verify.ok, true)
  // Building the verify input never rewrites the account page.
  assert.equal(env.state.accounts.identities.bilibili.expected, OTHER)
  assert.equal(env.state.accounts.lastCheck.bilibili.expected, OTHER)
})

test('a same-titled work on another account is refused instead of becoming this receipt', async t => {
  // The live guard stops before the manage list when the browser is on 乙号;
  // there is no VERIFY line, so the original receipt must stay untouched.
  const env = await setup(t, { output: GUARD_ABORT })
  await assert.rejects(env.rechecker.recheck(env.run.id), /没有拿到平台结果|账号不一致/u)

  const script = env.state.calls[0].script
  assert.match(script, /"expected":"甲号"/u, 'the guard compares against the approved account')
  assert.match(script, /"accountKey":"uid-jia"/u, 'the approved stable key is used')

  const saved = await env.runs.get(env.run.id, { refresh: true })
  assert.equal(saved.status, 'unverified')
  assert.equal(saved.receipt.state, 'unverified')
  assert.equal(saved.receipt.workId, null)
  assert.equal(saved.lastVerify.ok, false)
  assert.match(saved.lastVerify.message, /没有拿到平台结果|账号不一致/u)
})

test('a task switched to another account stops before the platform is opened', async t => {
  const env = await setup(t, { task: frozenTask(OTHER) })
  await assert.rejects(env.rechecker.recheck(env.run.id), /已切换|不能把新账号的作品当成原回执/u)
  assert.equal(env.state.calls.length, 0)
  const saved = await env.runs.get(env.run.id, { refresh: true })
  assert.equal(saved.receipt.state, 'unverified')
})

test('inconsistent frozen records stop instead of guessing an account', async t => {
  // identity says 甲号, the approved item says 乙号.
  const mixed = await setup(t, {
    authorization: {
      platform: 'bilibili',
      identity: frozenIdentity(FROZEN),
      items: [{
        platform: 'bilibili', profileId: PROFILE, identity: frozenIdentity(OTHER),
        target: { expected: FROZEN, selected: FROZEN },
      }],
    },
  })
  await assert.rejects(mixed.rechecker.recheck(mixed.run.id), /账号前后不一致/u)
  assert.equal(mixed.state.calls.length, 0)

  // Different browser profiles for the same approved run.
  const profiles = await setup(t, {
    authorization: {
      platform: 'bilibili',
      identity: frozenIdentity(FROZEN, { profileId: 'another' }),
      items: [{
        platform: 'bilibili', profileId: PROFILE, identity: frozenIdentity(),
        target: { expected: FROZEN, selected: FROZEN },
      }],
    },
  })
  await assert.rejects(profiles.rechecker.recheck(profiles.run.id), /浏览器档案前后不一致/u)
  assert.equal(profiles.state.calls.length, 0)
})

test('a frozen record with no usable account basis stops instead of using the global account', async t => {
  const noExpected = await setup(t, {
    authorization: {
      platform: 'bilibili',
      identity: frozenIdentity(FROZEN, { expected: '' }),
      items: [{
        platform: 'bilibili', profileId: PROFILE,
        identity: { ok: true, status: 'verified', expected: '' },
        target: { expected: '' },
      }],
    },
  })
  await assert.rejects(noExpected.rechecker.recheck(noExpected.run.id), /没有保存批准时的发布账号/u)
  assert.equal(noExpected.state.calls.length, 0)

  const notVerified = await setup(t, {
    authorization: {
      platform: 'bilibili',
      identity: frozenIdentity(FROZEN, { status: 'stale', ok: false }),
      items: [{
        platform: 'bilibili', profileId: PROFILE, identity: frozenIdentity(FROZEN, { status: 'stale', ok: false }),
        target: { expected: FROZEN, selected: FROZEN },
      }],
    },
  })
  await assert.rejects(notVerified.rechecker.recheck(notVerified.run.id), /没有保存已核实的账号依据/u)
  assert.equal(notVerified.state.calls.length, 0)

  // A frozen authorization that cannot name this platform's item.
  const missingItem = await setup(t, {
    authorization: {
      platform: 'bilibili',
      identity: frozenIdentity(),
      items: [{ platform: 'douyin', profileId: PROFILE, identity: frozenIdentity() }],
    },
  })
  await assert.rejects(missingItem.rechecker.recheck(missingItem.run.id), /平台条目已经找不到/u)
  assert.equal(missingItem.state.calls.length, 0)

  // The authorization belongs to a different platform.
  const wrongPlatform = await setup(t, {
    authorization: {
      platform: 'douyin',
      identity: frozenIdentity(),
      items: [{ platform: 'bilibili', profileId: PROFILE, identity: frozenIdentity() }],
    },
  })
  await assert.rejects(wrongPlatform.rechecker.recheck(wrongPlatform.run.id), /授权平台是 douyin/u)
  assert.equal(wrongPlatform.state.calls.length, 0)
})

test('a stale local check still verifies against the approved account and key', async t => {
  const env = await setup(t, {
    accounts: accounts({
      globalExpected: OTHER,
      lastExpected: FROZEN,
      checkedAt: new Date(NOW.getTime() - 48 * 3600_000),
    }),
  })
  const result = await env.rechecker.recheck(env.run.id)
  assert.equal(result.verify.ok, true)
  const script = env.state.calls[0].script
  assert.match(script, /"expectedIdentity":\{"platform":"bilibili","expected":"甲号","accountKey":"uid-jia"/u)
  assert.doesNotMatch(script, /"expected":"乙号"/u)
})

test('a legacy record without frozen identity keeps the previous global guard', async t => {
  const env = await setup(t, {
    authorization: { items: [{ platform: 'bilibili', title: TITLE, config: config() }] },
  })
  const result = await env.rechecker.recheck(env.run.id)
  assert.equal(result.verify.ok, true)
  assert.match(env.state.calls[0].script, /"expectedIdentity":\{"platform":"bilibili","expected":"乙号"/u)
})