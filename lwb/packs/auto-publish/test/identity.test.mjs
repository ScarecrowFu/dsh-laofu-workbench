import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import vm from 'node:vm'
import {
  DEFAULT_MAX_AGE_MS, MANUAL_MAX_AGE_MS, IDENTITY_HOME_URLS,
  expectedOf, resolveExpectedIdentity, identityGate, identityKey, targetKey, sameIdentity,
  identityLabel, describeIdentity, normalizeIdentity, identityTextMatches,
  recordFromProbe, parseIdentityProbeOutput, buildIdentityProbeScript,
  manualIdentityRecord, manualIdentityCheck, formatCheckedAt,
} from '../auto-publish-identity.mjs'

// 北京时间 2026-12-17 20:31；用户示例里的那一声「已核实」。
const T0 = Date.parse('2026-12-17T12:31:00.000Z')
const T0_ISO = new Date(T0).toISOString()
const DAY = 24 * 60 * 60 * 1000

function platformRecord(overrides = {}) {
  return {
    platform: 'douyin',
    profileId: 'profile-a',
    expected: '老傅',
    actual: '老傅',
    accountKey: null,
    status: 'verified',
    reason: '平台页面读到的账号与预期一致。',
    checkedAt: T0_ISO,
    evidence: {
      source: 'platform-page',
      url: 'https://creator.douyin.com/creator-micro/home',
      title: '抖音创作者中心',
      matchedText: '老傅',
      candidates: ['首页', '老傅', '发布视频'],
    },
    ...overrides,
  }
}

function accountsFor(expected = '老傅', record = null) {
  return {
    identities: { douyin: { expected } },
    lastCheck: record ? { douyin: record } : {},
  }
}

function gateOf(overrides = {}) {
  const record = overrides.record === undefined ? platformRecord() : overrides.record
  const expected = overrides.expected === undefined ? '老傅' : overrides.expected
  const args = {
    accounts: accountsFor(expected, record),
    platform: 'douyin',
    profileId: overrides.profileId === undefined ? 'profile-a' : overrides.profileId,
    now: overrides.now === undefined ? T0 + 60_000 : overrides.now,
  }
  if (overrides.maxAgeMs !== undefined) args.maxAgeMs = overrides.maxAgeMs
  return identityGate(args)
}

function probeSnapshot(overrides = {}) {
  return {
    platform: 'douyin',
    profileId: 'profile-a',
    url: 'https://creator.douyin.com/creator-micro/home',
    title: '抖音创作者中心',
    loginRequired: false,
    candidates: ['首页', '老傅', '发布视频'],
    account: null,
    accountKey: null,
    ...overrides,
  }
}

function evidence(overrides = {}) {
  return {
    source: 'platform-page',
    url: 'https://creator.douyin.com/creator-micro/home',
    title: '抖音创作者中心',
    matchedText: null,
    candidates: [],
    ...overrides,
  }
}

test('expectedOf reads accounts.identities[platform].expected and trims it', () => {
  const accounts = {
    identities: { douyin: { expected: '  老傅  ' }, bilibili: {}, xiaohongshu: { expected: '' } },
  }
  assert.equal(expectedOf(accounts, 'douyin'), '老傅')
  assert.equal(resolveExpectedIdentity(accounts, 'douyin'), '老傅')
  assert.equal(expectedOf(accounts, 'bilibili'), '')
  assert.equal(expectedOf(accounts, 'xiaohongshu'), '')
  assert.equal(expectedOf(accounts, 'youtube'), '')
  assert.equal(expectedOf(null, 'douyin'), '')
  assert.equal(expectedOf({ identities: { douyin: '  老傅 ' } }, 'douyin'), '老傅', 'a plain string entry is tolerated')
  assert.equal(expectedOf({}, 'douyin'), '')
})

test('a fresh verified platform check opens the gate', () => {
  const record = platformRecord()
  const gate = gateOf({ record })
  assert.equal(gate.ok, true)
  assert.equal(gate.status, 'verified')
  assert.equal(gate.platform, 'douyin')
  assert.equal(gate.expected, '老傅')
  assert.equal(gate.actual, '老傅')
  assert.equal(gate.accountKey, null)
  assert.equal(gate.profileId, 'profile-a')
  assert.equal(gate.checkedAt, T0_ISO)
  assert.equal(gate.evidence, 'platform')
  assert.equal(gate.label, '已核实：老傅 · 12月17日 20:31')
  assert.equal(gate.record, record)
  assert.equal(gate.key, 'douyin:expected:老傅')
  assert.deepEqual(Object.keys(record), [
    'platform', 'profileId', 'expected', 'actual', 'accountKey', 'status', 'reason', 'checkedAt', 'evidence',
  ])
  assert.deepEqual(Object.keys(record.evidence), ['source', 'url', 'title', 'matchedText', 'candidates'])
})

test('an empty expected identity is always unconfigured, even with a verified record', () => {
  for (const expected of ['', '   ', '@']) {
    const gate = gateOf({ expected })
    assert.equal(gate.ok, false, `expected ${JSON.stringify(expected)} must never pass`)
    assert.equal(gate.status, 'unconfigured')
    assert.equal(gate.label, '尚未设置预期账号')
  }
  const lowLevel = identityGate({
    expected: '', record: platformRecord({ expected: '', actual: '老傅' }), profileId: 'profile-a', now: T0 + 1,
  })
  assert.equal(lowLevel.status, 'unconfigured')
  assert.equal(lowLevel.ok, false)
  const blankAccounts = identityGate({
    accounts: accountsFor('', null), platform: 'douyin', profileId: 'profile-a', now: T0,
  })
  assert.equal(blankAccounts.status, 'unconfigured')
})

test('missing record, changed profile, changed expected and expiry all block', () => {
  const missing = gateOf({ record: null })
  assert.equal(missing.status, 'missing')
  assert.equal(missing.ok, false)
  assert.equal(missing.record, null)
  assert.equal(missing.evidence, 'none')
  assert.equal(missing.label, '尚未核实账号')

  const changedProfile = gateOf({ profileId: 'profile-b' })
  assert.equal(changedProfile.status, 'profile_changed')
  assert.equal(changedProfile.ok, false)
  assert.equal(changedProfile.profileId, 'profile-b')
  assert.equal(changedProfile.label, '浏览器身份已变，请重新核实账号')

  const unbound = gateOf({ record: platformRecord({ profileId: null }) })
  assert.equal(unbound.status, 'profile_changed')
  assert.equal(unbound.ok, false)

  const changedExpected = gateOf({ expected: '老傅工作室' })
  assert.equal(changedExpected.status, 'stale')
  assert.equal(changedExpected.ok, false)
  assert.match(changedExpected.reason, /预期账号/)
  assert.equal(changedExpected.evidence, 'platform')

  const missingSnapshot = gateOf({ record: platformRecord({ expected: null }) })
  assert.equal(missingSnapshot.status, 'stale')
  assert.equal(missingSnapshot.ok, false)
})

test('identity freshness uses a strict greater-than boundary', () => {
  assert.equal(gateOf({ now: T0 + DAY }).status, 'verified', 'exactly maxAge is still fresh')
  assert.equal(gateOf({ now: T0 + DAY + 1 }).status, 'stale', 'one millisecond past is stale')
  assert.equal(gateOf({ now: T0 + 1000, maxAgeMs: 1000 }).status, 'verified')
  assert.equal(gateOf({ now: T0 + 1001, maxAgeMs: 1000 }).status, 'stale')
  assert.equal(DEFAULT_MAX_AGE_MS, DAY)
  assert.ok(MANUAL_MAX_AGE_MS < DEFAULT_MAX_AGE_MS)

  const invalidTime = gateOf({ record: platformRecord({ checkedAt: 'not-a-time' }) })
  assert.equal(invalidTime.status, 'stale')
  assert.equal(invalidTime.ok, false)

  const future = gateOf({ now: T0, record: platformRecord({ checkedAt: new Date(T0 + 10 * 60_000).toISOString() }) })
  assert.equal(future.status, 'stale')
  const slightSkew = gateOf({ now: T0, record: platformRecord({ checkedAt: new Date(T0 + 60_000).toISOString() }) })
  assert.equal(slightSkew.status, 'verified', 'small clock skew is tolerated')
})

test('mismatch, login_required and unavailable records stay blocked even when fresh', () => {
  const mismatch = gateOf({ record: platformRecord({ status: 'mismatch', actual: '老王' }) })
  assert.equal(mismatch.status, 'mismatch')
  assert.equal(mismatch.ok, false)
  assert.equal(mismatch.actual, '老王')
  assert.equal(mismatch.label, '账号不一致：预期老傅，实际老王')

  const washed = gateOf({ record: platformRecord({ status: 'mismatch', actual: '老傅' }) })
  assert.equal(washed.status, 'mismatch', 'a mismatch record cannot be relabelled verified')
  assert.equal(washed.ok, false)

  const login = gateOf({
    record: platformRecord({ status: 'login_required', actual: null, evidence: evidence() }),
  })
  assert.equal(login.status, 'login_required')
  assert.equal(login.ok, false)
  assert.equal(login.label, '登录已失效')

  const unavailable = gateOf({
    record: platformRecord({ status: 'unavailable', actual: null, evidence: evidence({ candidates: ['首页'] }) }),
  })
  assert.equal(unavailable.status, 'unavailable')
  assert.equal(unavailable.ok, false)
  assert.equal(unavailable.label, '页面未读到账号')

  const expiredMismatch = gateOf({
    record: platformRecord({ status: 'mismatch', actual: '老王' }), now: T0 + DAY + 1,
  })
  assert.equal(expiredMismatch.status, 'stale', 'expired evidence is stale even if the old result was mismatch')
})

test('a verified record is re-checked against actual, expected and evidence source', () => {
  const wrongActual = gateOf({ record: platformRecord({ actual: '老王' }) })
  assert.equal(wrongActual.status, 'mismatch')
  assert.equal(wrongActual.ok, false)
  assert.equal(wrongActual.actual, '老王')

  const noActual = gateOf({ record: platformRecord({ actual: null }) })
  assert.equal(noActual.status, 'unavailable')
  assert.equal(noActual.ok, false)

  const noEvidence = gateOf({ record: platformRecord({ evidence: evidence({ source: 'default' }) }) })
  assert.equal(noEvidence.status, 'stale')
  assert.equal(noEvidence.ok, false)

  const unknownStatus = gateOf({ record: platformRecord({ status: 'maybe' }) })
  assert.equal(unknownStatus.status, 'stale')
  assert.equal(unknownStatus.ok, false)
})

test('gate priority follows the documented order', () => {
  assert.equal(gateOf({ expected: '', record: null }).status, 'unconfigured')
  assert.equal(gateOf({ profileId: 'profile-b', expected: '另一个人' }).status, 'profile_changed')
  const expectedBeforeExpiry = gateOf({ expected: '另一个人', now: T0 + DAY + 1 })
  assert.equal(expectedBeforeExpiry.status, 'stale')
  assert.match(expectedBeforeExpiry.reason, /预期账号/)
  assert.equal(gateOf({ record: null, now: T0 + DAY + 1 }).status, 'missing')
})

test('identityGate accepts the low-level expected + record form', () => {
  const record = platformRecord()
  const low = identityGate({ expected: ' 老傅 ', record, profileId: 'profile-a', now: T0 + 60_000 })
  assert.equal(low.ok, true)
  assert.equal(low.expected, '老傅')
  assert.equal(low.platform, null)
  assert.equal(low.key, 'expected:老傅')

  const scoped = identityGate({ platform: 'douyin', expected: '老傅', record, profileId: 'profile-a', now: T0 + 60_000 })
  assert.equal(scoped.key, 'douyin:expected:老傅')

  const missing = identityGate({ expected: '老傅', record: null, profileId: 'profile-a', now: T0 })
  assert.equal(missing.status, 'missing')
})

test('a record from another platform cannot stand in for this platform', () => {
  const record = platformRecord({ platform: 'bilibili' })
  const gate = gateOf({ record })
  assert.equal(gate.status, 'missing')
  assert.equal(gate.ok, false)
  assert.equal(gate.record, null)
  assert.equal(gate.evidence, 'none')
})

test('recordFromProbe verifies a matching candidate and never invents an accountKey', () => {
  const record = recordFromProbe({
    platform: 'douyin', profileId: 'profile-a', expected: '老傅', checkedAt: T0_ISO,
    snapshot: probeSnapshot({ candidates: ['首页', '发布视频', '老傅', '数据中心'] }),
  })
  assert.equal(record.status, 'verified')
  assert.equal(record.actual, '老傅')
  assert.equal(record.evidence.matchedText, '老傅')
  assert.equal(record.accountKey, null)
  assert.equal(record.evidence.source, 'platform-page')
  assert.equal(record.checkedAt, T0_ISO)
  assert.equal(record.profileId, 'profile-a')
  assert.deepEqual(record.evidence.candidates, ['首页', '发布视频', '老傅', '数据中心'])
  assert.deepEqual(Object.keys(record), [
    'platform', 'profileId', 'expected', 'actual', 'accountKey', 'status', 'reason', 'checkedAt', 'evidence',
  ])
})

test('recordFromProbe matches @, case, full-width and whitespace differences', () => {
  const cases = [
    ['Laofu', '  @laofu  '],
    ['laofu', 'ＬＡＯＦＵ'],
    ['老傅', '  老　傅  '],
    ['老傅', '@老傅的创作空间'],
    ['老傅', '老傅'],
  ]
  for (const [expected, candidate] of cases) {
    const record = recordFromProbe({
      platform: 'douyin', profileId: 'profile-a', expected, checkedAt: T0_ISO,
      snapshot: probeSnapshot({ candidates: ['首页', candidate, '发布视频'] }),
    })
    assert.equal(record.status, 'verified', `${expected} should match ${candidate}`)
    assert.equal(identityTextMatches(expected, record.actual), true)
  }
  assert.equal(identityTextMatches('老傅', '@老傅'), true)
  assert.equal(identityTextMatches('老傅', '老王'), false)
  assert.equal(identityTextMatches('傅', '老傅'), false, 'a one-character expected is never a contains match')
  const oneChar = recordFromProbe({
    platform: 'douyin', profileId: 'profile-a', expected: '傅', checkedAt: T0_ISO,
    snapshot: probeSnapshot({ candidates: ['老傅'] }),
  })
  assert.equal(oneChar.status, 'unavailable')
})

test('recordFromProbe reports mismatch only when the snapshot names a different account', () => {
  const explicit = recordFromProbe({
    platform: 'douyin', profileId: 'profile-a', expected: '老傅', checkedAt: T0_ISO,
    snapshot: probeSnapshot({ account: '老王', candidates: ['首页', '老傅', '老王'] }),
  })
  assert.equal(explicit.status, 'mismatch')
  assert.equal(explicit.actual, '老王')
  assert.equal(explicit.evidence.matchedText, null)
  assert.ok(explicit.evidence.candidates.includes('老王'))

  const structured = recordFromProbe({
    platform: 'douyin', profileId: 'profile-a', expected: '老傅', checkedAt: T0_ISO,
    snapshot: probeSnapshot({ candidates: [{ text: '老王', accountLike: true }, '首页'] }),
  })
  assert.equal(structured.status, 'mismatch')
  assert.equal(structured.actual, '老王')

  const explicitWins = recordFromProbe({
    platform: 'douyin', profileId: 'profile-a', expected: '老傅', checkedAt: T0_ISO,
    snapshot: probeSnapshot({ account: '老王', candidates: ['老傅', '老王'] }),
  })
  assert.equal(explicitWins.status, 'mismatch', 'an explicit current account overrides a stray matching candidate')
  assert.equal(explicitWins.actual, '老王')
})

test('recordFromProbe does not turn random page text or missing candidates into a verified account', () => {
  const random = recordFromProbe({
    platform: 'douyin', profileId: 'profile-a', expected: '老傅', checkedAt: T0_ISO,
    snapshot: probeSnapshot({ candidates: ['首页', '发布视频', '我的主页', '创作中心', '数据中心'] }),
  })
  assert.equal(random.status, 'unavailable')
  assert.equal(random.ok, undefined)
  assert.equal(random.actual, null)
  assert.equal(random.evidence.matchedText, null)
  assert.deepEqual(random.evidence.candidates, ['首页', '发布视频', '我的主页', '创作中心', '数据中心'])
  assert.match(random.reason, /没有命中预期账号/)

  const noCandidates = recordFromProbe({
    platform: 'douyin', profileId: 'profile-a', expected: '老傅', checkedAt: T0_ISO,
    snapshot: { url: 'https://creator.douyin.com/creator-micro/home', title: '抖音创作者中心' },
  })
  assert.equal(noCandidates.status, 'unavailable')
  assert.equal(noCandidates.actual, null)
  assert.match(noCandidates.reason, /没有读到账号候选/)

  const emptyCandidates = recordFromProbe({
    platform: 'douyin', profileId: 'profile-a', expected: '老傅', checkedAt: T0_ISO,
    snapshot: probeSnapshot({ candidates: [] }),
  })
  assert.equal(emptyCandidates.status, 'unavailable')
})

test('recordFromProbe records login_required without inventing an account', () => {
  const record = recordFromProbe({
    platform: 'douyin', profileId: 'profile-a', expected: '老傅', checkedAt: T0_ISO,
    snapshot: probeSnapshot({
      url: 'https://passport.douyin.com/login',
      title: '登录 - 抖音',
      loginRequired: true,
      loginReason: '页面提示：扫码登录',
      candidates: ['扫码登录'],
    }),
  })
  assert.equal(record.status, 'login_required')
  assert.equal(record.actual, null)
  assert.equal(record.accountKey, null)
  assert.equal(record.evidence.matchedText, null)
  assert.match(record.reason, /扫码登录/)
  const gate = identityGate({ expected: '老傅', record, profileId: 'profile-a', now: T0 + 1 })
  assert.equal(gate.ok, false)
  assert.equal(gate.status, 'login_required')
})

test('recordFromProbe never verifies without expected and reports a probe failure as unavailable', () => {
  const noExpected = recordFromProbe({
    platform: 'douyin', profileId: 'profile-a', expected: '', checkedAt: T0_ISO,
    snapshot: probeSnapshot({ candidates: ['首页', '老傅'] }),
  })
  assert.equal(noExpected.status, 'unavailable')
  assert.equal(noExpected.actual, null)
  assert.deepEqual(noExpected.evidence.candidates, ['首页', '老傅'])
  assert.match(noExpected.reason, /尚未设置预期账号/)

  const blankExpected = recordFromProbe({
    platform: 'douyin', profileId: 'profile-a', expected: '   ', checkedAt: T0_ISO,
    snapshot: probeSnapshot({ account: '老傅', candidates: ['老傅'] }),
  })
  assert.equal(blankExpected.status, 'unavailable')
  assert.notEqual(blankExpected.status, 'verified')

  const failed = recordFromProbe({
    platform: 'douyin', profileId: 'profile-a', expected: '老傅', checkedAt: T0_ISO,
    snapshot: probeSnapshot({ probeError: 'page.goto timeout', candidates: [] }),
  })
  assert.equal(failed.status, 'unavailable')
  assert.match(failed.reason, /探测失败/)
  assert.match(failed.reason, /timeout/)

  assert.throws(() => recordFromProbe({ platform: 'douyin', expected: '老傅' }), /snapshot/)
  assert.throws(() => recordFromProbe({ expected: '老傅', snapshot: {} }), /platform/)
})

test('recordFromProbe keeps accountKey only when the snapshot supplies a stable id', () => {
  const withChannel = recordFromProbe({
    platform: 'youtube', profileId: 'profile-a', expected: '老傅', checkedAt: T0_ISO,
    snapshot: probeSnapshot({ platform: 'youtube', candidates: ['老傅'], channelId: 'UC1234567890' }),
  })
  assert.equal(withChannel.accountKey, 'UC1234567890')
  assert.equal(withChannel.status, 'verified')

  const withId = recordFromProbe({
    platform: 'douyin', profileId: 'profile-a', expected: '老傅', checkedAt: T0_ISO,
    snapshot: probeSnapshot({ candidates: ['老傅'], id: 'uid-7' }),
  })
  assert.equal(withId.accountKey, 'uid-7')

  const withoutKey = recordFromProbe({
    platform: 'douyin', profileId: 'profile-a', expected: '老傅', checkedAt: T0_ISO,
    snapshot: probeSnapshot({ candidates: ['@老傅'] }),
  })
  assert.equal(withoutKey.accountKey, null, 'expected never becomes an accountKey')

  const blankKey = recordFromProbe({
    platform: 'douyin', profileId: 'profile-a', expected: '老傅', checkedAt: T0_ISO,
    snapshot: probeSnapshot({ candidates: ['老傅'], accountKey: '   ' }),
  })
  assert.equal(blankKey.accountKey, null)
})

test('parseIdentityProbeOutput finds the IDENTITY line in mixed stdout/stderr noise', () => {
  const snapshot = probeSnapshot({ candidates: ['首页', '老傅'], account: null, accountKey: null })
  const output = [
    '[stdout] booting probe',
    'warn: something harmless',
    'IDENTITY ' + JSON.stringify(snapshot),
    '[stderr] cleanup ok',
  ].join('\r\n')
  const record = parseIdentityProbeOutput(output, {
    platform: 'douyin', profileId: 'profile-a', expected: '老傅', checkedAt: T0_ISO,
  })
  assert.equal(record.status, 'verified')
  assert.equal(record.actual, '老傅')
  assert.equal(record.checkedAt, T0_ISO)
  assert.equal(record.profileId, 'profile-a')
})

test('parseIdentityProbeOutput handles Chinese and quotes inside JSON', () => {
  const snapshot = {
    platform: 'xiaohongshu',
    profileId: 'profile-a',
    url: 'https://creator.xiaohongshu.com/new/home',
    title: '小红书 "创作" 中心',
    loginRequired: false,
    candidates: ['首页', '老傅 "官方" 账号'],
    account: null,
    accountKey: null,
  }
  const output = 'log: {not json}\nIDENTITY ' + JSON.stringify(snapshot) + '\nend'
  const record = parseIdentityProbeOutput(output, { expected: '老傅 "官方"', checkedAt: T0_ISO })
  assert.equal(record.platform, 'xiaohongshu')
  assert.equal(record.profileId, 'profile-a')
  assert.equal(record.status, 'verified')
  assert.equal(record.actual, '老傅 "官方" 账号')
  assert.equal(record.evidence.title, '小红书 "创作" 中心')
})

test('parseIdentityProbeOutput is not confused by IDENTITY text inside a JSON string', () => {
  const candidate = 'IDENTITY {"evil":true}'
  const snapshot = probeSnapshot({ candidates: ['首页', candidate] })
  const record = parseIdentityProbeOutput('noise\nIDENTITY ' + JSON.stringify(snapshot), {
    expected: '老傅', checkedAt: T0_ISO,
  })
  assert.equal(record.status, 'unavailable')
  assert.equal(record.actual, null)
  assert.deepEqual(record.evidence.candidates, ['首页', candidate])
})

test('parseIdentityProbeOutput falls back to the last JSON line', () => {
  const snapshot = probeSnapshot({
    platform: 'bilibili', url: 'https://member.bilibili.com/platform/home', title: 'B站创作中心',
    candidates: ['首页', '老傅'],
  })
  const output = 'noise line 1\nnoise line 2\n' + JSON.stringify(snapshot) + '\n'
  const record = parseIdentityProbeOutput(output, { expected: '老傅', checkedAt: T0_ISO })
  assert.equal(record.platform, 'bilibili')
  assert.equal(record.status, 'verified')
  assert.equal(record.actual, '老傅')
})

test('parseIdentityProbeOutput falls back to a JSON line even when a candidate mentions IDENTITY {', () => {
  const candidate = 'IDENTITY {"evil":true}'
  const snapshot = probeSnapshot({ candidates: ['老傅', candidate] })
  const record = parseIdentityProbeOutput('noise\n' + JSON.stringify(snapshot) + '\n', {
    expected: '老傅', checkedAt: T0_ISO,
  })
  assert.equal(record.status, 'verified')
  assert.equal(record.actual, '老傅')
  assert.deepEqual(record.evidence.candidates, ['老傅', candidate])
})

test('parseIdentityProbeOutput rejects empty, truncated and malformed outputs clearly', () => {
  assert.throws(() => parseIdentityProbeOutput('', { expected: '老傅' }), /没有输出|找不到/)
  assert.throws(
    () => parseIdentityProbeOutput('just a log line, no json', { expected: '老傅', platform: 'douyin' }),
    /没有找到身份探测输出/,
  )
  assert.throws(
    () => parseIdentityProbeOutput('IDENTITY {"platform":"douyin",', { expected: '老傅', platform: 'douyin' }),
    /IDENTITY JSON 无法解析/,
  )
  assert.throws(
    () => parseIdentityProbeOutput('IDENTITY "not-an-object"', { expected: '老傅', platform: 'douyin' }),
    /没有找到|不是 JSON|不是身份探测/,
  )
  assert.throws(
    () => parseIdentityProbeOutput('{"foo":1}', { expected: '老傅', platform: 'douyin' }),
    /不是身份探测快照/,
  )
  assert.throws(
    () => parseIdentityProbeOutput('IDENTITY ' + JSON.stringify(['not', 'a', 'snapshot']), { expected: '老傅', platform: 'douyin' }),
    /没有找到|不是|JSON/,
  )
})

test('parseIdentityProbeOutput turns a probe error into an unavailable record and defaults checkedAt to now', () => {
  const failed = parseIdentityProbeOutput(
    'IDENTITY ' + JSON.stringify({ platform: 'douyin', profileId: 'p', expected: '老傅', probeError: 'navigation failed', candidates: [] }),
    { expected: '老傅', checkedAt: T0_ISO },
  )
  assert.equal(failed.status, 'unavailable')
  assert.match(failed.reason, /探测失败/)

  const before = Date.now()
  const fresh = parseIdentityProbeOutput(
    'IDENTITY ' + JSON.stringify(probeSnapshot({ candidates: ['老傅'] })),
    { expected: '老傅' },
  )
  const after = Date.now()
  assert.equal(fresh.status, 'verified')
  assert.ok(Date.parse(fresh.checkedAt) >= before - 1000 && Date.parse(fresh.checkedAt) <= after + 1000)
  assert.throws(
    () => parseIdentityProbeOutput('IDENTITY ' + JSON.stringify({ candidates: ['老傅'] }), { expected: '老傅' }),
    /platform/,
  )
})

test('identityKey prefers accountKey and falls back to expected only for verified or mismatch', () => {
  assert.equal(identityKey(platformRecord({ accountKey: 'UC123' })), 'account:UC123')
  assert.equal(identityKey({ status: 'verified', expected: ' 老 傅 ', accountKey: '' }), 'expected:老傅')
  assert.equal(identityKey({ status: 'mismatch', expected: '甲' }), 'expected:甲')
  assert.equal(identityKey({ status: 'stale', expected: '老傅' }), null)
  assert.equal(identityKey({ status: 'login_required', expected: '老傅' }), null)
  assert.equal(identityKey({ status: 'missing', expected: '老傅' }), null)
  assert.equal(identityKey({ status: 'unavailable', expected: '老傅', profileId: 'profile-a' }), null)
  assert.equal(identityKey({ status: 'verified', expected: '', profileId: 'profile-a' }), null)
  assert.equal(identityKey(null), null)
  assert.equal(identityKey({ status: 'verified', expected: '老傅', profileId: 'profile-a' }).includes('profile-a'), false)
})

test('identityKey and sameIdentity distinguish different expected accounts and platforms', () => {
  const gateA = identityGate({
    accounts: accountsFor('甲', platformRecord({ expected: '甲', actual: '甲' })),
    platform: 'douyin', profileId: 'profile-a', now: T0 + 60_000,
  })
  const gateB = identityGate({
    accounts: accountsFor('乙', platformRecord({ expected: '乙', actual: '乙' })),
    platform: 'douyin', profileId: 'profile-a', now: T0 + 60_000,
  })
  assert.equal(identityKey(gateA), 'expected:甲')
  assert.equal(identityKey(gateB), 'expected:乙')
  assert.notEqual(identityKey(gateA), identityKey(gateB))
  assert.notEqual(gateA.key, gateB.key)

  assert.equal(sameIdentity(gateA, gateB), false)
  assert.equal(sameIdentity(gateA, { status: 'verified', expected: '甲', platform: 'douyin' }), true)
  assert.equal(sameIdentity(gateA, { status: 'verified', expected: '甲', platform: 'bilibili' }), false)
  assert.equal(sameIdentity(gateA, { status: 'stale', expected: '甲' }), false)
  assert.equal(sameIdentity(null, gateA), false)

  assert.equal(targetKey('douyin', gateA), 'douyin:expected:甲')
  assert.notEqual(targetKey('douyin', gateA), targetKey('bilibili', gateA))
  assert.equal(targetKey('', gateA), null)
  assert.equal(targetKey('douyin', { status: 'missing', expected: '甲' }), null)
  assert.equal(targetKey('YouTube', { status: 'verified', expected: '甲', accountKey: 'UC9' }), 'youtube:account:UC9')
  assert.notEqual(
    identityKey({ status: 'verified', expected: '甲', accountKey: 'UC9' }),
    identityKey({ status: 'verified', expected: '甲', accountKey: 'UC10' }),
  )
})

test('identityLabel renders the user-facing Chinese states and describeIdentity agrees', () => {
  const mismatch = identityGate({
    expected: '甲',
    record: platformRecord({ expected: '甲', actual: '乙', status: 'mismatch' }),
    profileId: 'profile-a', now: T0 + 1,
  })
  assert.equal(mismatch.label, '账号不一致：预期甲，实际乙')

  const states = new Map([
    ['verified', gateOf()],
    ['unconfigured', gateOf({ expected: '' })],
    ['missing', gateOf({ record: null })],
    ['stale', gateOf({ now: T0 + DAY + 1 })],
    ['profile_changed', gateOf({ profileId: 'profile-b' })],
    ['mismatch', mismatch],
    ['login_required', gateOf({ record: platformRecord({ status: 'login_required', actual: null, evidence: evidence() }) })],
    ['unavailable', gateOf({ record: platformRecord({ status: 'unavailable', actual: null, evidence: evidence() }) })],
  ])
  for (const [status, gate] of states) {
    assert.equal(gate.status, status)
    assert.equal(describeIdentity(gate), identityLabel(gate))
    assert.ok(identityLabel(gate).length > 0)
  }
  assert.equal(states.get('verified').label, '已核实：老傅 · 12月17日 20:31')
  assert.equal(states.get('unconfigured').label, '尚未设置预期账号')
  assert.equal(states.get('login_required').label, '登录已失效')
  assert.equal(states.get('unavailable').label, '页面未读到账号')
  assert.equal(formatCheckedAt(T0_ISO), '12月17日 20:31')
  assert.equal(formatCheckedAt('not-a-time'), '')
})

test('manual identity records carry manual evidence and pass the same gate', () => {
  const record = manualIdentityRecord({
    platform: 'douyin', profileId: 'profile-a', expected: '老傅', actual: '老傅', checkedAt: T0_ISO,
  })
  assert.equal(record.status, 'verified')
  assert.equal(record.evidence.source, 'manual')
  assert.equal(record.actual, '老傅')
  assert.equal(record.accountKey, null)
  assert.equal(record.evidence.matchedText, '老傅')
  assert.equal(record.checkedAt, T0_ISO)

  const gate = identityGate({ accounts: accountsFor('老傅', record), platform: 'douyin', profileId: 'profile-a', now: T0 + 60_000 })
  assert.equal(gate.ok, true)
  assert.equal(gate.evidence, 'manual')
  assert.equal(gate.label, '已核实：老傅 · 12月17日 20:31')
  assert.equal(gate.key, 'douyin:expected:老傅')
})

test('manual evidence uses the shorter default freshness unless maxAgeMs is explicit', () => {
  const record = manualIdentityRecord({
    platform: 'douyin', profileId: 'profile-a', expected: '老傅', actual: '老傅', checkedAt: T0_ISO,
  })
  assert.equal(identityGate({ expected: '老傅', record, profileId: 'profile-a', now: T0 + MANUAL_MAX_AGE_MS }).status, 'verified')
  assert.equal(identityGate({ expected: '老傅', record, profileId: 'profile-a', now: T0 + MANUAL_MAX_AGE_MS + 1 }).status, 'stale')
  assert.equal(identityGate({ expected: '老傅', record, profileId: 'profile-a', now: T0 + 3 * 3600_000 }).status, 'stale')
  assert.equal(identityGate({
    expected: '老傅', record, profileId: 'profile-a', now: T0 + 3 * 3600_000, maxAgeMs: DAY,
  }).status, 'verified')
})

test('manual records still fail on mismatch, profile change and expected change', () => {
  const wrong = manualIdentityRecord({
    platform: 'douyin', profileId: 'profile-a', expected: '老傅', actual: '老王', checkedAt: T0_ISO,
  })
  assert.equal(wrong.status, 'mismatch')
  const gate = identityGate({ expected: '老傅', record: wrong, profileId: 'profile-a', now: T0 + 1 })
  assert.equal(gate.ok, false)
  assert.equal(gate.status, 'mismatch')
  assert.equal(gate.label, '账号不一致：预期老傅，实际老王')
  assert.equal(gate.evidence, 'manual')

  const good = manualIdentityRecord({
    platform: 'douyin', profileId: 'profile-a', expected: '老傅', actual: '老傅', checkedAt: T0_ISO,
  })
  assert.equal(identityGate({ expected: '老傅', record: good, profileId: 'profile-b', now: T0 + 1 }).status, 'profile_changed')
  assert.equal(identityGate({ expected: '新人', record: good, profileId: 'profile-a', now: T0 + 1 }).status, 'stale')
})

test('manual identity records require expected, actual and a real checkedAt', () => {
  assert.throws(
    () => manualIdentityRecord({ platform: 'douyin', profileId: 'p', expected: '', actual: '老傅', checkedAt: T0_ISO }),
    /预期账号/,
  )
  assert.throws(
    () => manualIdentityRecord({ platform: 'douyin', profileId: 'p', expected: '老傅', actual: '  ', checkedAt: T0_ISO }),
    /实际账号/,
  )
  assert.throws(
    () => manualIdentityRecord({ platform: 'douyin', profileId: 'p', expected: '老傅', actual: '老傅' }),
    /checkedAt|核对时间/,
  )
  assert.throws(
    () => manualIdentityRecord({ platform: 'douyin', profileId: 'p', expected: '@', actual: '老傅', checkedAt: T0_ISO }),
    /预期账号/,
  )
  assert.throws(
    () => manualIdentityRecord({ platform: 'douyin', profileId: 'p', expected: '老傅', actual: '老傅', checkedAt: 'nope' }),
    /有效时间/,
  )
  assert.throws(
    () => manualIdentityRecord({ profileId: 'p', expected: '老傅', actual: '老傅', checkedAt: T0_ISO }),
    /platform/,
  )
})

test('manualIdentityCheck fills checkedAt only for the convenience path', () => {
  const before = Date.now()
  const record = manualIdentityCheck({ platform: 'douyin', profileId: 'profile-a', expected: '老傅', actual: '老傅' })
  const after = Date.now()
  assert.equal(record.evidence.source, 'manual')
  assert.equal(record.status, 'verified')
  assert.ok(Date.parse(record.checkedAt) >= before - 1000 && Date.parse(record.checkedAt) <= after + 1000)
  assert.throws(() => manualIdentityCheck({ platform: 'douyin', profileId: 'p', expected: '老傅' }), /实际账号/)
  const fixed = manualIdentityCheck({
    platform: 'douyin', profileId: 'profile-a', expected: '老傅', actual: '老傅', checkedAt: T0_ISO,
  })
  assert.equal(fixed.checkedAt, T0_ISO)
})

test('accounts.identities and accounts.lastCheck drive the gate end to end', () => {
  const accounts = { identities: { douyin: { expected: '老傅' } }, lastCheck: {} }
  assert.equal(identityGate({ accounts, platform: 'douyin', profileId: 'profile-a', now: T0 }).status, 'missing')

  const record = recordFromProbe({
    platform: 'douyin', profileId: 'profile-a', expected: '老傅', checkedAt: T0_ISO,
    snapshot: probeSnapshot({ candidates: ['首页', '老傅'] }),
  })
  accounts.lastCheck.douyin = record
  const gate = identityGate({ accounts, platform: 'douyin', profileId: 'profile-a', now: T0 + 1000 })
  assert.equal(gate.ok, true)
  assert.equal(gate.status, 'verified')

  accounts.identities.douyin.expected = '新人'
  assert.equal(identityGate({ accounts, platform: 'douyin', profileId: 'profile-a', now: T0 + 1000 }).status, 'stale')
})

test('buildIdentityProbeScript opens each platform home with the read-only ego API', () => {
  for (const [platform, url] of Object.entries(IDENTITY_HOME_URLS)) {
    if (platform === 'youtube') continue
    const script = buildIdentityProbeScript({ platform, expected: '老傅', profileId: 'profile-a' })
    assert.ok(script.includes(url), `${platform} should open ${url}`)
    assert.ok(script.includes('listTaskSpaces'))
    assert.ok(script.includes('taskSpace('))
    assert.ok(script.includes('claimTaskSpace'))
    assert.ok(script.includes('takeOverTaskSpace'))
    assert.ok(script.includes('task.finish({ keep: [] })'))
    assert.ok(script.includes('page.evaluate'))
    assert.ok(script.includes('console.log("IDENTITY " + JSON.stringify('))
    assert.ok(script.includes('document.title'))
    assert.ok(script.includes('location.href'))
    assert.ok(script.includes('loginRequired'))
    assert.ok(script.includes('header, nav'))
    assert.match(script, /只读/)
    assert.doesNotMatch(script, /\.click\s*\(|XMLHttpRequest|setInputFiles|page\.keyboard|\.type\s*\(|\bPOST\b/)
    const fetchLines = script.split('\n').filter(line => line.includes('fetch('))
    assert.deepEqual(fetchLines.map(line => line.trim()), [
      'const response = await fetch("https://api.bilibili.com/x/web-interface/nav", { credentials: "include" });',
    ])
  }
  const wechat = buildIdentityProbeScript({ platform: 'wechat', expected: '老傅' })
  assert.ok(wechat.includes('account-info'), 'WeChat account footer selector must be in the probe')
  const youtube = buildIdentityProbeScript({
    platform: 'youtube', expected: '老傅', channelUrl: 'https://studio.youtube.com/channel/UC1234567890',
  })
  assert.ok(youtube.includes('https://studio.youtube.com/channel/UC1234567890'))
  assert.ok(youtube.includes('entity-label-container'), 'YouTube channel label selector must be in the probe')
  assert.throws(() => buildIdentityProbeScript({ platform: 'youtube', expected: '老傅' }), /channelUrl/)
  assert.throws(() => buildIdentityProbeScript({ platform: 'weibo', expected: '老傅' }), /没有/)
  assert.throws(
    () => buildIdentityProbeScript({ platform: 'douyin', expected: '老傅', homeUrl: 'javascript:alert(1)' }),
    /http/,
  )
  assert.throws(
    () => buildIdentityProbeScript({ platform: 'douyin', expected: '老傅', homeUrl: 'not a url' }),
    /地址无效/,
  )
})

test('buildIdentityProbeScript injects expected as data and all six scripts pass node --check', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'ap-identity-probe-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const scripts = []
  for (const platform of Object.keys(IDENTITY_HOME_URLS)) {
    scripts.push([platform, buildIdentityProbeScript({
      platform, expected: '老傅" </script>',
      ...(platform === 'youtube' ? { channelUrl: 'https://studio.youtube.com/channel/UC1234567890' } : {}),
    })])
  }
  for (const [platform, script] of scripts) {
    const file = join(dir, platform + '.mjs')
    await writeFile(file, script)
    assert.equal(execFileSync(process.execPath, ['--check', file], { encoding: 'utf8', stdio: 'pipe' }), '')
    assert.equal(script.includes('</script>'), false, `${platform} must not contain raw closing script tags`)
  }
})

test('expected with quotes, newlines, U+2028 and template syntax is inert data in the probe', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'ap-identity-probe-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const evil = '老傅" );globalThis.__pwned=true;//</script>\n\u2028\u2029\\\'` ${process.exit(1)}'
  const script = buildIdentityProbeScript({
    platform: 'douyin', expected: evil, profileId: 'profile-a', spaceId: 'space-9',
  })
  assert.equal(script.includes('</script>'), false)
  assert.equal(script.includes('\u2028'), false)
  assert.equal(script.includes('\u2029'), false)

  const inputLine = script.split('\n').find((line) => line.startsWith('const INPUT = '))
  assert.ok(inputLine)
  const input = JSON.parse(inputLine.slice('const INPUT = '.length).replace(/;$/, ''))
  assert.equal(input.expected, evil)
  assert.equal(input.profileId, 'profile-a')
  assert.equal(input.spaceId, 'space-9')

  const file = join(dir, 'probe.mjs')
  await writeFile(file, script)
  execFileSync(process.execPath, ['--check', file], { encoding: 'utf8', stdio: 'pipe' })

  // Run the generated script in a JS sandbox with a fake ego page. If the
  // expected string were executable, __pwned or process.exit would escape.
  const logs = []
  let finished = null
  let visited = null
  const fakePage = {
    async goto(url) { visited = url },
    async evaluate(fn) {
      if (String(fn).includes('readyState')) return { ready: 'complete', length: 100 }
      return {
        url: 'https://creator.douyin.com/creator-micro/home',
        title: '抖音创作者中心',
        candidates: ['首页', evil],
        account: null,
        accountKey: null,
        loginRequired: false,
        loginReason: null,
      }
    },
  }
  const fakeTask = {
    spaceId: 'space-9',
    async pages() { return [fakePage] },
    async finish(options) { finished = options; return { closedSpace: true } },
  }
  const sandbox = {
    console: { log: (...args) => logs.push(args.map(String).join(' ')) },
    setTimeout: (resolve) => { resolve(); return 0 },
    listTaskSpaces: async () => [],
    taskSpace: async () => fakeTask,
    claimTaskSpace: async () => fakeTask,
    takeOverTaskSpace: async () => fakeTask,
  }
  await vm.runInNewContext(script, sandbox)
  assert.equal(visited, 'https://creator.douyin.com/creator-micro/home')
  assert.ok(finished, 'task.finish was called')
  assert.deepEqual(Object.keys(finished), ['keep'])
  assert.equal(finished.keep.length, 0)
  assert.equal(sandbox.__pwned, undefined)
  const protocol = logs.find((line) => line.startsWith('IDENTITY '))
  assert.ok(protocol)
  const record = parseIdentityProbeOutput(logs.join('\n'), { expected: evil, checkedAt: T0_ISO })
  assert.equal(record.status, 'verified')
  assert.ok(record.actual.includes('__pwned'), 'the payload stays text evidence')
})

test('the probe script contains no submit, upload, form-fill or network write operations', () => {
  const script = buildIdentityProbeScript({ platform: 'bilibili', expected: '老傅', profileId: 'profile-a' })
  assert.doesNotMatch(script, /\.click\s*\(|XMLHttpRequest|setInputFiles|page\.keyboard|\.type\s*\(|\bPOST\b/)
  assert.doesNotMatch(script, /(?:^|\n)\s*(?:await\s+)?(?:fetch|axios|request)\b/)
  assert.doesNotMatch(script, /upload\s*\(|submit\s*\(|fill\s*\(|setInputValue|insertText/i)
  // The one HTTP read is Bilibili's own login/account status endpoint; it is a
  // credential-including GET, never a write or a user-supplied URL.
  const fetches = script.split('\n').filter(line => line.includes('fetch('))
  assert.deepEqual(fetches.map(line => line.trim()), [
    'const response = await fetch("https://api.bilibili.com/x/web-interface/nav", { credentials: "include" });',
  ])
  assert.match(script, /page\.goto\(INPUT\.homeUrl/)
  assert.match(script, /page\.evaluate\(/)
  assert.match(script, /task\.finish\(\{ keep: \[\] \}\)/)
})
