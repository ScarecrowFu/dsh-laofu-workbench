import assert from 'node:assert/strict'
import test from 'node:test'
import {
  MANUAL_RECEIPT_STATES,
  RECEIPT_STATES,
  RECEIPT_STATUSES,
  RECEIPT_TONES,
  applyManualReceipt,
  classifyReceipt,
  describeReceipt,
  receiptFromDriver,
  resultStatus,
} from '../auto-publish-receipts.mjs'

// 2026-12-17 20:00 in Asia/Shanghai
const NOW = Date.UTC(2026, 11, 17, 12, 0, 0)
const PAST = '2026-12-16 19:45'
const PAST_AT = '2026-12-16T19:45'
const FUTURE = '2026-12-25 19:45'
const FUTURE_AT = '2026-12-25T19:45'
const UNKNOWN = 'unknown'

const PLATFORMS = ['youtube', 'douyin', 'bilibili', 'wechat', 'xiaohongshu', 'kuaishou']

function cls(platform, result, extra = {}) {
  return classifyReceipt({ platform, result, now: NOW, ...extra })
}

function planAt(at) {
  return { schedule: { at, date: at.slice(0, 10), time: at.slice(11, 16) } }
}

function makeRun(platform, result, { planned = null, mode = 'now', scheduledFor = null, now = NOW } = {}) {
  const classified = classifyReceipt({ platform, mode, result, planned, now })
  return {
    id: 'run-1',
    taskId: 'task-1',
    taskRevision: 1,
    platform,
    mode,
    status: classified.status,
    result,
    receipt: classified.receipt,
    extras: classified.extras,
    scheduledFor: scheduledFor ?? planned?.schedule?.at ?? null,
    possibleSubmission: mode !== 'rehearsal',
    createdAt: '2026-12-16T00:00:00.000Z',
    updatedAt: '2026-12-16T01:00:00.000Z',
    finishedAt: '2026-12-16T01:00:00.000Z',
    round: { n: 1, spaceId: 5 },
    stage: 'verify',
    task: { id: 'task-1', revision: 1, title: '不可改的标题', platforms: { douyin: { enabled: true } } },
    plan: { digest: 'plan-digest', items: [{ id: platform }] },
  }
}

function pendingRun(target = PAST_AT) {
  return makeRun('douyin', { card: null, unverified: true }, { planned: planAt(target), scheduledFor: target })
}

function extraOf(out, key) {
  return out.extras.find((extra) => extra.key === key)
}

/* ------------------------------------------------------------- rehearsal */

test('预演永远 rehearsed：模式/标志都算，快手 submitted=true 才是真提交', () => {
  const mode = cls('bilibili', { cardInfo: { statusTag: '已发布' }, cardFresh: true, published: true }, { mode: 'rehearsal' })
  assert.equal(mode.status, 'rehearsed')
  assert.equal(mode.receipt.state, 'rehearsed')
  assert.equal(mode.receipt.evidence, 'none')
  assert.equal(mode.receipt.scheduledFor, null)
  assert.equal(mode.needsVerification, false)
  assert.equal(mode.targetPassedUnverified, false)

  for (const result of [{ dryRun: true }, { noSubmit: true }, { published: false }, { submitted: false }]) {
    assert.equal(cls('kuaishou', result).status, 'rehearsed')
  }
  // 快手真提交会把 submitted 置为 true——不要把成功误判成预演。
  const real = cls('kuaishou', { submitted: true, card: { status: '已发布', date: '2026-12-17', total: 3 } })
  assert.equal(real.status, 'succeeded')
  assert.equal(real.receipt.state, 'published')

  // 预演的附加项只显示“未核实”，不能提示去平台补挂。
  const rehearsal = cls('bilibili', { dryRun: true, published: false, goodsAttached: true }, { planned: { goods: '商品A' } })
  const goods = extraOf(rehearsal, 'goods')
  assert.equal(goods.requested, true)
  assert.equal(goods.state, 'unknown')
  assert.equal(goods.canSupplement, false)
  assert.match(goods.detail, /预演/u)

  assert.equal(resultStatus('rehearsal', { published: false }), 'rehearsed')
})

/* ------------------------------------------------------- legacy / generic */

test('旧 resultStatus 断言：只有 goodsAttached:false 不再把主作品降成 unverified', () => {
  assert.equal(resultStatus('rehearsal', { published: false }), 'rehearsed')
  assert.equal(resultStatus('now', { card: null, unverified: true }), 'unverified')
  assert.equal(resultStatus('now', { scheduled: true, scheduledLabel: '平台显示已排期' }), 'scheduled')
  assert.equal(resultStatus('now', { scheduledFor: '2027-01-01' }), 'submitted')
  assert.equal(resultStatus('now', { videoId: 'abc', visibility: 'private' }), 'submitted')
  // 旧断言是 'unverified'；新语义下主作品仍按卡片算已提交，商品只进 extras。
  assert.equal(resultStatus('now', { goodsAttached: false, card: {} }), 'submitted')
})

test('未知平台/通用结果不能 succeeded，安全上限是 submitted / unverified', () => {
  const unknown = cls(UNKNOWN, { published: true, videoId: 'v1', visibility: 'public', card: '已发布' })
  assert.notEqual(unknown.status, 'succeeded')
  assert.equal(unknown.status, 'submitted')
  assert.equal(unknown.receipt.state, 'submitted')

  assert.equal(resultStatus('now', { videoId: 'abc', visibility: 'public' }), 'submitted')
  assert.equal(resultStatus('now', { published: true }), 'submitted')
  assert.equal(resultStatus('now', {}), 'unverified')
  assert.equal(resultStatus('now', null), 'unverified')
  assert.equal(resultStatus('now', { card: '已发布' }, 'youtube'), 'unverified')
})

test('未知/畸形 result 不抛异常，安全落到 unverified', () => {
  const malformed = [null, undefined, 'not-json', 42, [], { raw: '{oops' }, { card: null }, { card: 12 }, { foo: 'bar' }, { unverified: true }]
  for (const platform of [...PLATFORMS, UNKNOWN, null, 7]) {
    for (const result of malformed) {
      const out = classifyReceipt({ platform, result, now: NOW, previous: 7, planned: 'bad' })
      assert.ok(RECEIPT_STATUSES.includes(out.status), `${platform} / ${JSON.stringify(result)} → ${out.status}`)
      assert.ok(RECEIPT_STATES.includes(out.receipt.state))
      assert.ok(['platform', 'target', 'none'].includes(out.receipt.evidence))
      assert.equal(out.receipt.label, out.label)
      assert.equal(typeof out.label, 'string')
      assert.ok(Array.isArray(out.extras))
      assert.equal(typeof out.needsVerification, 'boolean')
      assert.equal(typeof out.targetPassedUnverified, 'boolean')
    }
  }
  assert.equal(classifyReceipt().status, 'unverified')
  assert.doesNotThrow(() => describeReceipt(null, { now: NOW }))
  assert.doesNotThrow(() => describeReceipt({ platform: 'douyin', status: 'failed' }, { now: 'not-a-date' }))
  assert.doesNotThrow(() => applyManualReceipt({ status: 'failed', result: null }, { state: 'published' }, { now: NOW }))
})

test('resultStatus 的 (mode, result, platform) 重载：平台已知时判定更精确', () => {
  assert.equal(resultStatus('now', { videoId: 'v', visibility: 'public' }, 'youtube'), 'succeeded')
  assert.equal(resultStatus('now', { videoId: 'v', visibility: 'private' }, 'youtube'), 'submitted')
  assert.equal(resultStatus('now', { videoId: 'v', visibility: 'scheduled', scheduledFor: FUTURE }, 'youtube'), 'submitted')
  assert.equal(resultStatus('now', { videoId: 'v', visibility: 'scheduled', scheduledLabel: FUTURE, scheduleSource: 'platform' }, 'youtube'), 'scheduled')
  assert.equal(resultStatus('now', { card: '已发布' }, 'douyin'), 'succeeded')
  assert.equal(resultStatus('now', { cardInfo: { statusTag: '已发布' }, cardFresh: true }, 'bilibili'), 'succeeded')
  assert.equal(resultStatus('now', { published: true }, 'bilibili'), 'unverified')
  assert.equal(resultStatus('now', { videoId: 'v', visibility: 'public' }, UNKNOWN), 'submitted')
  assert.equal(resultStatus('now', { scheduled: true, scheduledLabel: '平台显示已排期' }), 'scheduled')
  assert.equal(resultStatus('now', { scheduled: true, scheduledFor: FUTURE }), 'submitted')
})

/* --------------------------------------------------------------- youtube */

test('YouTube：public 已公开，private/unlisted 已提交未公开，缺作品标识待核实', () => {
  const pub = cls('youtube', { videoId: 'abc', url: 'https://youtu.be/abc', visibility: 'public' })
  assert.equal(pub.status, 'succeeded')
  assert.equal(pub.receipt.state, 'published')
  assert.equal(pub.receipt.evidence, 'platform')
  assert.equal(pub.receipt.workId, 'abc')
  assert.equal(pub.receipt.url, 'https://youtu.be/abc')
  assert.equal(pub.receipt.visibility, 'public')
  assert.equal(pub.receipt.observedAt, new Date(NOW).toISOString())
  assert.equal(pub.needsVerification, false)
  assert.equal(pub.label, '已发布')

  const priv = cls('youtube', { videoId: 'abc', url: 'https://youtu.be/abc', visibility: 'private' })
  assert.equal(priv.status, 'submitted')
  assert.equal(priv.receipt.state, 'submitted')
  assert.equal(priv.receipt.visibility, 'private')
  assert.equal(priv.needsVerification, true)
  assert.equal(priv.label, '已提交（私享），未公开')

  const unlisted = cls('youtube', { videoId: 'abc', visibility: 'unlisted' })
  assert.equal(unlisted.status, 'submitted')
  assert.equal(unlisted.receipt.visibility, 'unlisted')

  // 只有 public 字段、没有作品标识，不能声称已公开。
  assert.equal(cls('youtube', { visibility: 'public' }).status, 'unverified')
  assert.equal(cls('youtube', {}).status, 'unverified')
})

test('YouTube 排期只认平台来源标记；scheduledFor 本身可能只是本地目标', () => {
  const onlyTarget = cls('youtube', { videoId: 'abc', visibility: 'scheduled', scheduled: true, scheduledFor: FUTURE }, { planned: planAt(FUTURE_AT) })
  assert.equal(onlyTarget.status, 'submitted')
  assert.equal(onlyTarget.receipt.state, 'submitted')
  assert.equal(onlyTarget.receipt.evidence, 'platform') // videoId 证明作品存在，但不证明排期
  assert.equal(onlyTarget.receipt.scheduledFor, null)
  assert.equal(onlyTarget.receipt.targetScheduledFor, FUTURE_AT)
  assert.equal(onlyTarget.needsVerification, true)
  assert.match(onlyTarget.receipt.note, /本地目标|平台排期/u)

  const labelled = cls('youtube', { videoId: 'abc', visibility: 'scheduled', scheduled: true, scheduledFor: FUTURE, scheduledLabel: FUTURE, scheduleSource: 'platform' }, { planned: planAt('2026-12-20T10:00') })
  assert.equal(labelled.status, 'scheduled')
  assert.equal(labelled.receipt.scheduledFor, FUTURE)
  assert.equal(labelled.receipt.targetScheduledFor, '2026-12-20T10:00')
  assert.equal(labelled.receipt.evidence, 'platform')
  assert.equal(labelled.needsVerification, false)

  const sourceOnly = cls('youtube', { videoId: 'abc', visibility: 'scheduled', scheduledFor: FUTURE, scheduleSource: 'platform' })
  assert.equal(sourceOnly.status, 'scheduled')
  assert.equal(sourceOnly.receipt.scheduledFor, FUTURE)

  const platformScheduled = cls('youtube', { videoId: 'abc', visibility: 'scheduled', platformScheduledFor: FUTURE })
  assert.equal(platformScheduled.status, 'scheduled')
  assert.equal(platformScheduled.receipt.scheduledFor, FUTURE)

  const noId = cls('youtube', { visibility: 'scheduled', scheduledFor: FUTURE })
  assert.equal(noId.status, 'submitted')
  assert.equal(noId.receipt.evidence, 'target')
  assert.equal(noId.receipt.scheduledFor, null)
  assert.equal(noId.receipt.targetScheduledFor, FUTURE)
})

/* ---------------------------------------------------------------- douyin */

test('抖音：unverified/card 文本分类，scheduledFor 绝不单独证明排期', () => {
  const unverified = cls('douyin', {
    card: null, unverified: true, scheduledFor: FUTURE, manageUrl: 'https://creator.douyin.com/content/manage',
  }, { planned: planAt(FUTURE_AT) })
  assert.equal(unverified.status, 'unverified')
  assert.equal(unverified.receipt.state, 'unverified')
  assert.equal(unverified.receipt.evidence, 'none')
  assert.equal(unverified.receipt.scheduledFor, null)
  assert.equal(unverified.receipt.targetScheduledFor, FUTURE_AT)
  assert.equal(unverified.receipt.manageUrl, 'https://creator.douyin.com/content/manage')
  assert.equal(unverified.needsVerification, true)

  assert.equal(cls('douyin', { card: '作品 审核中 请稍后' }).status, 'reviewing')
  assert.equal(cls('douyin', { card: '作品 已发布 公开' }).status, 'succeeded')
  const priv = cls('douyin', { card: '作品 仅自己可见' })
  assert.equal(priv.status, 'submitted')
  assert.equal(priv.receipt.visibility, 'private')

  const sched = cls('douyin', { card: '定时发布 2026-12-25 19:45', scheduledFor: '2026-12-20 10:00' }, { planned: planAt('2026-12-20T10:00') })
  assert.equal(sched.status, 'scheduled')
  assert.equal(sched.receipt.scheduledFor, '2026-12-25 19:45')
  assert.equal(sched.receipt.targetScheduledFor, '2026-12-20T10:00')

  const labelled = cls('douyin', { card: '审核中', scheduled: true, scheduledFor: FUTURE, scheduledLabel: FUTURE, scheduleSource: 'platform' })
  assert.equal(labelled.status, 'scheduled')
  assert.equal(labelled.receipt.scheduledFor, FUTURE)

  const bare = cls('douyin', { card: '定时发布' })
  assert.equal(bare.status, 'scheduled')
  assert.equal(bare.receipt.scheduledFor, null)
  assert.equal(bare.needsVerification, true)

  // “审核中 + 定时发布”但没有具体时间：先按审核中，不拿本地目标冒充排期。
  const reviewAndSchedule = cls('douyin', { card: '审核中 定时发布', scheduled: true, scheduledFor: FUTURE })
  assert.equal(reviewAndSchedule.status, 'reviewing')
  assert.equal(reviewAndSchedule.receipt.scheduledFor, null)
})

/* -------------------------------------------------------------- bilibili */

test('B站：cardInfo 缺失或旧卡片一律待核实；statusTag 映射审核/发布/定时', () => {
  // card 文本（哪怕是 JSON）不能绕过 cardInfo 的要求。
  assert.equal(cls('bilibili', { published: true, card: '{"statusTag":"已发布"}', scheduled: false }).status, 'unverified')
  assert.equal(cls('bilibili', { cardInfo: null, published: true }).status, 'unverified')
  assert.equal(cls('bilibili', { cardInfo: { statusTag: '已发布' }, cardFresh: false, published: true }).status, 'unverified')
  assert.equal(cls('bilibili', { cardInfo: { statusTag: '已发布' }, cardFresh: true, published: true }).status, 'succeeded')

  const reviewing = cls('bilibili', { cardInfo: { statusTag: '审核中' }, cardFresh: true })
  assert.equal(reviewing.status, 'reviewing')
  assert.equal(reviewing.receipt.state, 'reviewing')

  const rejected = cls('bilibili', { cardInfo: { statusTag: '未通过' }, cardFresh: true })
  assert.equal(rejected.status, 'failed')
  assert.equal(rejected.receipt.state, 'rejected')

  const sched = cls('bilibili', { cardInfo: { statusTag: '定时发布', statusText: '2026年12月25日 19:45' }, cardFresh: true, scheduled: true, scheduledFor: FUTURE })
  assert.equal(sched.status, 'scheduled')
  assert.equal(sched.receipt.scheduledFor, '2026年12月25日 19:45')

  const bare = cls('bilibili', { cardInfo: { statusTag: '定时发布' }, cardFresh: true, scheduled: true, scheduledFor: FUTURE }, { planned: planAt(FUTURE_AT) })
  assert.equal(bare.status, 'scheduled')
  assert.equal(bare.receipt.scheduledFor, null)
  assert.equal(bare.receipt.targetScheduledFor, FUTURE_AT)
  assert.equal(bare.needsVerification, true)

  const labelled = cls('bilibili', { cardInfo: { statusTag: '审核中' }, cardFresh: true, scheduled: true, scheduledLabel: FUTURE, scheduleSource: 'platform' })
  assert.equal(labelled.status, 'scheduled')
  assert.equal(labelled.receipt.scheduledFor, FUTURE)
})

test('B站：主作品已发布 ≠ 商品已挂上；goodsAttached:false 只让 extras 缺失', () => {
  const planned = { goods: '商品A', season: '' }
  const out = cls('bilibili', {
    cardInfo: { statusTag: '已发布' }, cardFresh: true, published: true,
    goodsAttached: false, goodsVerifyCard: '未找到商品', scheduled: false,
  }, { planned })
  assert.equal(out.status, 'succeeded')
  assert.equal(out.receipt.state, 'published')
  const goods = extraOf(out, 'goods')
  assert.equal(goods.requested, true)
  assert.equal(goods.state, 'missing')
  assert.equal(goods.canSupplement, true)
  assert.match(goods.detail, /补挂/u)
  assert.match(goods.detail, /不要重投/u)
  assert.equal(extraOf(out, 'collection').state, 'not_requested')

  const ok = cls('bilibili', { cardInfo: { statusTag: '已发布' }, cardFresh: true, goodsAttached: true }, { planned: { goods: '商品A' } })
  assert.equal(ok.status, 'succeeded')
  assert.equal(extraOf(ok, 'goods').state, 'ok')
  assert.equal(extraOf(ok, 'goods').canSupplement, false)

  const unknown = cls('bilibili', { cardInfo: { statusTag: '已发布' }, cardFresh: true, goodsAttached: null }, { planned: { goods: '商品A' } })
  assert.equal(unknown.status, 'succeeded')
  assert.equal(extraOf(unknown, 'goods').state, 'unknown')
  assert.equal(extraOf(unknown, 'goods').canSupplement, true)

  // 合集（season）通过 collectionApplied / seasonApplied 等核验字段判断。
  const seasonOk = cls('bilibili', { cardInfo: { statusTag: '已发布' }, cardFresh: true, collectionApplied: true }, { planned: { season: '合集A' } })
  assert.equal(seasonOk.status, 'succeeded')
  assert.equal(extraOf(seasonOk, 'collection').state, 'ok')
  const seasonUnknown = cls('bilibili', { cardInfo: { statusTag: '已发布' }, cardFresh: true, season: '合集A' }, { planned: { season: '合集A' } })
  assert.equal(seasonUnknown.status, 'succeeded')
  assert.equal(extraOf(seasonUnknown, 'collection').state, 'unknown')
  const seasonMissing = cls('bilibili', { cardInfo: { statusTag: '已发布' }, cardFresh: true, collectionApplied: false }, { planned: { season: '合集A' } })
  assert.equal(seasonMissing.status, 'succeeded')
  assert.equal(extraOf(seasonMissing, 'collection').state, 'missing')
})

/* ---------------------------------------------------------------- wechat */

test('视频号：card 缺失待核实；课程 linkInPayloadOk false 是缺失、undefined 是未知', () => {
  assert.equal(cls('wechat', { published: true, scheduled: false }).status, 'unverified')
  assert.equal(cls('wechat', { card: null, unverified: true }).status, 'unverified')

  const planned = { linkCourse: '课程A', album: '', declareOriginal: false }
  const missing = cls('wechat', { card: '已发表', linkInPayloadOk: false, linkInPayload: '别的课程', link: '链接' }, { planned })
  assert.equal(missing.status, 'succeeded')
  assert.equal(missing.receipt.state, 'published')
  const courseMissing = extraOf(missing, 'course')
  assert.equal(courseMissing.requested, true)
  assert.equal(courseMissing.state, 'missing')
  assert.equal(courseMissing.canSupplement, true)
  assert.match(courseMissing.detail, /没挂上|没有挂上/u)

  const unknown = cls('wechat', { card: '已发表' }, { planned })
  assert.equal(unknown.status, 'succeeded')
  const courseUnknown = extraOf(unknown, 'course')
  assert.equal(courseUnknown.state, 'unknown')
  assert.equal(courseUnknown.canSupplement, true)
  assert.match(courseUnknown.detail, /linkInPayloadOk/u)

  const ok = cls('wechat', { card: '已发表', linkInPayload: '课程A', linkInPayloadOk: true }, { planned })
  assert.equal(ok.status, 'succeeded')
  assert.equal(extraOf(ok, 'course').state, 'ok')
  assert.equal(extraOf(ok, 'course').canSupplement, false)

  const reviewing = cls('wechat', { card: '作品审核中' })
  assert.equal(reviewing.status, 'reviewing')
})

test('视频号：只有 scheduledLabel 能证明排期；合集/原创按各自核验字段报告', () => {
  const noLabel = cls('wechat', { card: '作品审核中', scheduled: true, scheduledFor: FUTURE }, { planned: planAt(FUTURE_AT) })
  assert.equal(noLabel.status, 'reviewing')
  assert.equal(noLabel.receipt.scheduledFor, null)
  assert.equal(noLabel.receipt.targetScheduledFor, FUTURE_AT)

  const withLabel = cls('wechat', {
    card: '普通描述文本', scheduled: true, scheduledFor: '2026-12-20 10:00',
    scheduledLabel: '2026年12月25日 19:45', scheduleSource: 'platform',
  }, { planned: planAt('2026-12-20T10:00') })
  assert.equal(withLabel.status, 'scheduled')
  assert.equal(withLabel.receipt.scheduledFor, '2026年12月25日 19:45')
  assert.equal(withLabel.receipt.targetScheduledFor, '2026-12-20T10:00')
  assert.equal(withLabel.receipt.evidence, 'platform')

  const albumOk = cls('wechat', { card: '已发表', albumApplied: true, album: '合集A' }, { planned: { album: '合集A' } })
  assert.equal(albumOk.status, 'succeeded')
  assert.equal(extraOf(albumOk, 'collection').state, 'ok')
  const albumMissing = cls('wechat', { card: '已发表', albumApplied: false }, { planned: { album: '合集A' } })
  assert.equal(extraOf(albumMissing, 'collection').state, 'missing')
  const albumUnknown = cls('wechat', { card: '已发表' }, { planned: { album: '合集A' } })
  assert.equal(extraOf(albumUnknown, 'collection').state, 'unknown')

  const originalOk = cls('wechat', { card: '已发表', declaredOriginal: true }, { planned: { declareOriginal: true } })
  assert.equal(extraOf(originalOk, 'original').state, 'ok')
  const originalMissing = cls('wechat', { card: '已发表', declaredOriginal: false }, { planned: { declareOriginal: true } })
  assert.equal(extraOf(originalMissing, 'original').state, 'missing')
  const originalUnknown = cls('wechat', { card: '已发表' }, { planned: { declareOriginal: true } })
  assert.equal(extraOf(originalUnknown, 'original').state, 'unknown')
})

/* ------------------------------------------------------------ xiaohongshu */

test('小红书：审核中 + 定时发布须读具体时间；cardInfo 缺失待核实', () => {
  assert.equal(cls('xiaohongshu', { published: true, card: '{"statusTag":"已发布"}' }).status, 'unverified')
  assert.equal(cls('xiaohongshu', { cardInfo: null, published: true }).status, 'unverified')
  assert.equal(cls('xiaohongshu', { cardInfo: { statusTag: '已发布' }, cardFresh: false }).status, 'unverified')

  const reviewing = cls('xiaohongshu', { cardInfo: { statusTag: '审核中', statusText: '定时发布' }, scheduled: true, scheduledFor: FUTURE }, { planned: planAt(FUTURE_AT) })
  assert.equal(reviewing.status, 'reviewing')
  assert.equal(reviewing.receipt.scheduledFor, null)
  assert.equal(reviewing.receipt.targetScheduledFor, FUTURE_AT)

  const scheduled = cls('xiaohongshu', { cardInfo: { statusTag: '审核中', statusText: '定时发布 2026-12-25 19:45' }, scheduled: true, scheduledFor: FUTURE }, { planned: planAt(FUTURE_AT) })
  assert.equal(scheduled.status, 'scheduled')
  assert.equal(scheduled.receipt.scheduledFor, '2026-12-25 19:45')

  // 具体时间也可能在卡片原始行里（statusText 只取到“定时发布”）。
  const fromRaw = cls('xiaohongshu', { cardInfo: { statusTag: '审核中', statusText: '定时发布', raw: ['审核中', '标题', '定时发布', '2026-12-25 19:45'] }, scheduled: true })
  assert.equal(fromRaw.status, 'scheduled')
  assert.equal(fromRaw.receipt.scheduledFor, '2026-12-25 19:45')

  const labelled = cls('xiaohongshu', { cardInfo: { statusTag: '审核中', statusText: '定时发布' }, scheduledLabel: FUTURE, scheduleSource: 'platform' })
  assert.equal(labelled.status, 'scheduled')
  assert.equal(labelled.receipt.scheduledFor, FUTURE)

  assert.equal(cls('xiaohongshu', { cardInfo: { statusTag: '已发布' } }).status, 'succeeded')
  const rejected = cls('xiaohongshu', { cardInfo: { statusTag: '未通过' } })
  assert.equal(rejected.status, 'failed')
  assert.equal(rejected.receipt.state, 'rejected')
})

test('小红书：合集/原创附加项与主作品分开', () => {
  const plan = { collection: '合集A', declareOriginal: true }
  const base = { cardInfo: { statusTag: '已发布' } }
  const missing = cls('xiaohongshu', { ...base, collectionApplied: false, original: false, originalReason: 'disabled' }, { planned: plan })
  assert.equal(missing.status, 'succeeded')
  assert.equal(extraOf(missing, 'collection').state, 'missing')
  assert.equal(extraOf(missing, 'original').state, 'missing')
  assert.equal(extraOf(missing, 'collection').canSupplement, true)

  const unknown = cls('xiaohongshu', { ...base, collection: '合集A' }, { planned: plan })
  assert.equal(unknown.status, 'succeeded')
  assert.equal(extraOf(unknown, 'collection').state, 'unknown')
  assert.equal(extraOf(unknown, 'original').state, 'unknown')

  const ok = cls('xiaohongshu', { ...base, collectionApplied: true, collection: '合集A', original: true }, { planned: plan })
  assert.equal(ok.status, 'succeeded')
  assert.equal(extraOf(ok, 'collection').state, 'ok')
  assert.equal(extraOf(ok, 'original').state, 'ok')
})

/* -------------------------------------------------------------- kuaishou */

test('快手：submitted=true 才进入提交结果；status 和 date 映射审核/发布/定时', () => {
  assert.equal(cls('kuaishou', { submitted: true, card: null, unverified: true }).status, 'unverified')
  assert.equal(cls('kuaishou', { submitted: true, card: { status: '审核中' } }).status, 'reviewing')
  assert.equal(cls('kuaishou', { submitted: true, card: { status: '已发布', date: '2026-12-17' } }).status, 'succeeded')

  const sched = cls('kuaishou', { submitted: true, card: { status: '定时发布', date: '2026-12-25 19:45' }, schedule: { date: '2026-12-20', time: '10:00' } })
  assert.equal(sched.status, 'scheduled')
  assert.equal(sched.receipt.scheduledFor, '2026-12-25 19:45')
  assert.equal(sched.receipt.targetScheduledFor, '2026-12-20 10:00')

  const bare = cls('kuaishou', { submitted: true, card: { status: '定时发布' } })
  assert.equal(bare.status, 'scheduled')
  assert.equal(bare.receipt.scheduledFor, null)
  assert.equal(bare.needsVerification, true)

  const rejected = cls('kuaishou', { submitted: true, card: { status: '未通过审核' } })
  assert.equal(rejected.status, 'failed')
  assert.equal(rejected.receipt.state, 'rejected')

  const labelled = cls('kuaishou', { submitted: true, card: { status: '定时发布', date: '2026-12-25 19:45' }, scheduledLabel: '2026-12-25 19:45', scheduleSource: 'platform' })
  assert.equal(labelled.status, 'scheduled')
  assert.equal(labelled.receipt.scheduledFor, '2026-12-25 19:45')
})

test('快手合集：collectionApplied 决定 ok/missing，旧 payload 的 collection 是页面回读', () => {
  const plan = { collection: '合集A' }
  const missing = cls('kuaishou', { submitted: true, card: { status: '已发布' }, collection: null, collectionApplied: false }, { planned: plan })
  assert.equal(missing.status, 'succeeded')
  assert.equal(extraOf(missing, 'collection').state, 'missing')
  const ok = cls('kuaishou', { submitted: true, card: { status: '已发布' }, collection: '合集A', collectionApplied: true }, { planned: plan })
  assert.equal(ok.status, 'succeeded')
  assert.equal(extraOf(ok, 'collection').state, 'ok')
  const echo = cls('kuaishou', { submitted: true, card: { status: '已发布' }, collection: '合集A' }, { planned: plan })
  assert.equal(echo.status, 'succeeded')
  assert.equal(extraOf(echo, 'collection').state, 'ok')
})

test('主作品状态不受附加项影响；canSupplement 只提示补挂而不是重投', () => {
  const bili = cls('bilibili', { cardInfo: { statusTag: '已发布' }, cardFresh: true, goodsAttached: false }, { planned: { goods: '商品A' } })
  assert.equal(bili.status, 'succeeded')
  assert.equal(extraOf(bili, 'goods').canSupplement, true)

  const wechat = cls('wechat', { card: '已发表', linkInPayloadOk: false }, { planned: { linkCourse: '课程A' } })
  assert.equal(wechat.status, 'succeeded')
  assert.equal(extraOf(wechat, 'course').canSupplement, true)

  const xhs = cls('xiaohongshu', { cardInfo: { statusTag: '已发布' }, collectionApplied: false }, { planned: { collection: '合集A' } })
  assert.equal(xhs.status, 'succeeded')
  assert.equal(extraOf(xhs, 'collection').canSupplement, true)

  const douyin = cls('douyin', { card: '已发布', collectionApplied: false }, { planned: { collection: '合集A' } })
  assert.equal(douyin.status, 'succeeded')
  assert.equal(extraOf(douyin, 'collection').state, 'missing')
  // 抖音的 collection 只是请求回显，不当成落库核验。
  const douyinEcho = cls('douyin', { card: '已发布', collection: '合集A' }, { planned: { collection: '合集A' } })
  assert.equal(extraOf(douyinEcho, 'collection').state, 'unknown')

  for (const extra of cls('bilibili', { cardInfo: { statusTag: '已发布' }, cardFresh: true }).extras) {
    assert.equal(extra.requested, false)
    assert.equal(extra.state, 'not_requested')
    assert.equal(extra.canSupplement, false)
  }
})

/* ----------------------------------------------------------- time parsing */

test('目标时间按平台时区解析；本地目标与平台排期分离', () => {
  // NOW = 2026-12-17 20:00 Asia/Shanghai = 12:00 UTC
  const cstPast = cls('douyin', { card: null, unverified: true }, { planned: { schedule: { at: '2026-12-17T19:45', timezone: 'Asia/Shanghai' } } })
  assert.equal(cstPast.targetPassedUnverified, true)
  const cstFuture = cls('douyin', { card: null, unverified: true }, { planned: { schedule: { at: '2026-12-17T20:30', timezone: 'Asia/Shanghai' } } })
  assert.equal(cstFuture.targetPassedUnverified, false)

  const utcPast = cls('douyin', { card: null, unverified: true }, { planned: { schedule: { at: '2026-12-17T11:45', timezone: 'UTC' } } })
  assert.equal(utcPast.targetPassedUnverified, true)
  const utcFuture = cls('douyin', { card: null, unverified: true }, { planned: { schedule: { at: '2026-12-17T12:30', timezone: 'UTC' } } })
  assert.equal(utcFuture.targetPassedUnverified, false)

  const biliTz = '(UTC+08:00) Beijing, Chongqing, Hong Kong SAR, Urumqi'
  const biliFuture = cls('bilibili', { cardInfo: { statusTag: '审核中' }, cardFresh: true, timezone: biliTz }, { planned: { schedule: { at: '2026-12-17T20:30', timezone: biliTz } } })
  assert.equal(biliFuture.targetPassedUnverified, false)

  const explicit = cls('wechat', {
    card: '描述', scheduledLabel: '2026年12月25日 19:45', scheduleSource: 'platform', timezone: 'Asia/Shanghai',
  }, { planned: { schedule: { at: '2026-12-25T19:45', date: '2026-12-25', time: '19:45', timezone: 'Asia/Shanghai' } } })
  assert.equal(explicit.receipt.scheduledFor, '2026年12月25日 19:45')
  assert.equal(explicit.receipt.targetScheduledFor, '2026-12-25T19:45')
})

/* -------------------------------------------------------- describeReceipt */

test('describeReceipt：目标已过但未公开 → targetPassedUnverified；已公开/审核中/已排期不标', () => {
  const unverified = describeReceipt(pendingRun(PAST_AT), { now: NOW })
  assert.equal(unverified.status, 'unverified')
  assert.equal(unverified.state, 'unverified')
  assert.equal(unverified.targetPassedUnverified, true)
  assert.equal(unverified.tone, 'warm')
  assert.match(unverified.label, /已过目标时间/u)
  assert.equal(unverified.needsVerification, true)
  assert.equal(unverified.canRetry, false)
  assert.equal(unverified.canVerify, true)

  const future = describeReceipt(pendingRun(FUTURE_AT), { now: NOW })
  assert.equal(future.targetPassedUnverified, false)
  assert.equal(future.label, '结果待核实（请勿重发）')

  const submitted = describeReceipt(makeRun('youtube', { videoId: 'v', visibility: 'private' }, { planned: planAt(PAST_AT), scheduledFor: PAST_AT }), { now: NOW })
  assert.equal(submitted.status, 'submitted')
  assert.equal(submitted.targetPassedUnverified, true)
  assert.equal(submitted.tone, 'warm')
  assert.equal(submitted.label, '已过目标时间，作品仍未公开')
  assert.equal(submitted.needsVerification, true)

  const reviewing = describeReceipt(makeRun('bilibili', { cardInfo: { statusTag: '审核中' }, cardFresh: true }, { planned: planAt(PAST_AT), scheduledFor: PAST_AT }), { now: NOW })
  assert.equal(reviewing.status, 'reviewing')
  assert.equal(reviewing.targetPassedUnverified, false)
  assert.equal(reviewing.tone, 'live')
  assert.equal(reviewing.label, '目标时间已到，平台仍在审核')
  assert.match(reviewing.detail, /审核中不等于失败/u)

  const scheduledRun = makeRun('wechat', { card: '普通描述', scheduled: true, scheduledLabel: FUTURE, scheduleSource: 'platform' }, { planned: planAt(FUTURE_AT), scheduledFor: FUTURE_AT })
  const scheduled = describeReceipt(scheduledRun, { now: NOW })
  assert.equal(scheduled.status, 'scheduled')
  assert.equal(scheduled.tone, 'ok')
  assert.equal(scheduled.label, '平台已确认排期')
  assert.equal(scheduled.targetPassedUnverified, false)
  assert.equal(scheduled.scheduleDue, false)
  assert.equal(scheduled.needsVerification, false)

  const due = describeReceipt(scheduledRun, { now: Date.UTC(2026, 11, 26, 0) })
  assert.equal(due.status, 'scheduled')
  assert.equal(due.targetPassedUnverified, false)
  assert.equal(due.tone, 'warm')
  assert.equal(due.label, '已到平台排期时间，请复查是否已公开')
  assert.equal(due.scheduleDue, true)
  assert.match(due.detail, /已到平台排期时间，请复查是否已公开/u)

  const published = describeReceipt(makeRun('youtube', { videoId: 'v', visibility: 'public' }, { planned: planAt(PAST_AT), scheduledFor: PAST_AT }), { now: NOW })
  assert.equal(published.status, 'succeeded')
  assert.equal(published.tone, 'ok')
  assert.equal(published.label, '已发布')
  assert.equal(published.targetPassedUnverified, false)
  assert.equal(published.needsVerification, false)

  const rehearsal = describeReceipt(makeRun('bilibili', { dryRun: true, published: false }, { mode: 'rehearsal', planned: planAt(PAST_AT), scheduledFor: PAST_AT }), { now: NOW })
  assert.equal(rehearsal.status, 'rehearsed')
  assert.equal(rehearsal.tone, 'muted')
  assert.equal(rehearsal.label, '预演完成，未提交')
  assert.equal(rehearsal.targetPassedUnverified, false)
})

test('describeReceipt：canRetry/canVerify 只允许安全的重试入口', () => {
  const unverified = describeReceipt(pendingRun(PAST_AT), { now: NOW })
  assert.equal(unverified.canRetry, false)
  assert.equal(unverified.canVerify, true)

  const published = describeReceipt(makeRun('youtube', { videoId: 'v', visibility: 'public' }), { now: NOW })
  assert.equal(published.canRetry, false)
  assert.equal(published.canVerify, false)

  const rejected = describeReceipt(makeRun('bilibili', { cardInfo: { statusTag: '未通过' }, cardFresh: true }), { now: NOW })
  assert.equal(rejected.status, 'failed')
  assert.equal(rejected.canRetry, true)
  assert.equal(rejected.canVerify, true)

  const notFoundRun = applyManualReceipt(pendingRun(PAST_AT), { state: 'not_found', confirmed: true, note: '没有找到' }, { now: NOW })
  const notFound = describeReceipt(notFoundRun, { now: NOW })
  assert.equal(notFound.canRetry, true)
  assert.equal(notFound.canVerify, true)

  const rehearsal = describeReceipt(makeRun('bilibili', { dryRun: true }, { mode: 'rehearsal' }), { now: NOW })
  assert.equal(rehearsal.canRetry, true)
  assert.equal(rehearsal.canVerify, false)
})

test('describeReceipt：进行中、取消、提交前失败与提交后中断各自可读', () => {
  const queued = describeReceipt({ platform: 'douyin', status: 'queued', createdAt: '2026-12-17T00:00:00.000Z' }, { now: NOW })
  assert.equal(queued.status, 'queued')
  assert.equal(queued.label, '排队中')
  assert.equal(queued.tone, 'muted')
  assert.equal(queued.state, null)
  assert.equal(queued.canRetry, false)
  assert.equal(queued.canVerify, false)

  const running = describeReceipt({ platform: 'douyin', status: 'running', stage: 'upload_video', updatedAt: '2026-12-17T00:00:00.000Z' }, { now: NOW })
  assert.equal(running.status, 'running')
  assert.equal(running.label, '正在发布')
  assert.equal(running.tone, 'live')
  assert.match(running.detail, /upload video/u)

  const cancelled = describeReceipt({ platform: 'douyin', status: 'cancelled', possibleSubmission: false, updatedAt: '2026-12-17T00:00:00.000Z' }, { now: NOW })
  assert.equal(cancelled.status, 'cancelled')
  assert.equal(cancelled.label, '已取消，未提交')
  assert.equal(cancelled.tone, 'muted')
  assert.equal(cancelled.state, null)
  assert.equal(cancelled.canRetry, true)
  assert.equal(cancelled.canVerify, false)
  assert.equal(cancelled.needsVerification, false)

  const cancelledDuringSubmit = describeReceipt({ platform: 'douyin', status: 'cancelled', possibleSubmission: true, scheduledFor: PAST_AT, updatedAt: '2026-12-17T00:00:00.000Z' }, { now: NOW })
  assert.equal(cancelledDuringSubmit.status, 'unverified')
  assert.equal(cancelledDuringSubmit.state, 'unverified')
  assert.match(cancelledDuringSubmit.label, /可能已提交/u)
  assert.equal(cancelledDuringSubmit.tone, 'warm')
  assert.equal(cancelledDuringSubmit.needsVerification, true)
  assert.equal(cancelledDuringSubmit.canRetry, false)
  assert.equal(cancelledDuringSubmit.canVerify, true)
  assert.equal(cancelledDuringSubmit.targetPassedUnverified, true)

  const preflight = describeReceipt({ platform: 'douyin', status: 'failed', result: null, failure: { code: 'PREFLIGHT', message: '素材不存在', resumable: false }, updatedAt: '2026-12-17T00:00:00.000Z' }, { now: NOW })
  assert.equal(preflight.status, 'failed')
  assert.equal(preflight.tone, 'bad')
  assert.equal(preflight.state, null)
  assert.equal(preflight.canRetry, true)
  assert.equal(preflight.canVerify, false)
  assert.equal(preflight.needsVerification, false)
  assert.match(preflight.label, /尚未提交/u)
  assert.match(preflight.detail, /素材不存在/u)

  const interrupted = describeReceipt({ platform: 'douyin', status: 'failed', result: null, possibleSubmission: true, scheduledFor: PAST_AT, failure: { code: 'ENGINE_ERROR', message: '浏览器断了' }, updatedAt: '2026-12-17T00:00:00.000Z' }, { now: NOW })
  assert.equal(interrupted.status, 'unverified')
  assert.equal(interrupted.state, 'unverified')
  assert.equal(interrupted.tone, 'warm')
  assert.equal(interrupted.needsVerification, true)
  assert.equal(interrupted.canRetry, false)
  assert.equal(interrupted.canVerify, true)
  assert.equal(interrupted.targetPassedUnverified, true)
  assert.match(interrupted.label, /请勿重发/u)
})

test('describeReceipt：没有 receipt 的旧 run 从 result 推导；extras 优先读已保存结论', () => {
  const legacy = describeReceipt({ platform: 'youtube', status: 'succeeded', mode: 'now', result: { videoId: 'v1', url: 'https://youtu.be/v1', visibility: 'private' } }, { now: NOW })
  assert.equal(legacy.status, 'submitted')
  assert.equal(legacy.state, 'submitted')
  assert.equal(legacy.source, 'driver')
  assert.equal(legacy.label, '已提交（私享），未公开')

  const missingId = describeReceipt({ platform: 'douyin', status: 'unverified', result: { card: null, unverified: true }, scheduledFor: PAST_AT }, { now: NOW })
  assert.equal(missingId.status, 'unverified')
  assert.equal(missingId.targetPassedUnverified, true)
  assert.equal(missingId.targetScheduledFor, PAST_AT)

  const classified = cls('bilibili', { cardInfo: { statusTag: '已发布' }, cardFresh: true, goodsAttached: false }, { planned: { goods: '商品A' } })
  const run = { platform: 'bilibili', status: classified.status, result: { cardInfo: { statusTag: '已发布' }, cardFresh: true, goodsAttached: false }, receipt: classified.receipt }
  const view = describeReceipt(run, { now: NOW })
  assert.equal(view.status, 'succeeded')
  assert.equal(view.extras.find((extra) => extra.key === 'goods').state, 'missing')
  assert.equal(view.canRetry, false)

  // 已保存的 extras 优先于按 result 重算。
  const storedExtras = [{ key: 'goods', label: 'B站商品', requested: true, state: 'unknown', detail: '存的', canSupplement: true }]
  const saved = describeReceipt({ ...run, extras: storedExtras }, { now: NOW })
  assert.equal(saved.extras, storedExtras)
})

/* --------------------------------------------------------- previous merge */

test('classifyReceipt 的 previous：只升不降，保留已公开/排期/审核/提交证据', () => {
  const published = cls('youtube', { videoId: 'v', visibility: 'public' })
  const keptPublished = cls('youtube', { unverified: true }, { previous: published.receipt })
  assert.equal(keptPublished.status, 'succeeded')
  assert.equal(keptPublished.receipt.state, 'published')
  assert.equal(keptPublished.receipt.observedAt, published.receipt.observedAt)

  const scheduled = cls('wechat', { card: '描述文本', scheduledLabel: FUTURE, scheduleSource: 'platform' })
  const keptScheduled = cls('wechat', { card: '描述文本' }, { previous: scheduled.receipt })
  assert.equal(keptScheduled.status, 'scheduled')
  assert.equal(keptScheduled.receipt.scheduledFor, FUTURE)

  const reviewing = cls('bilibili', { cardInfo: { statusTag: '审核中' }, cardFresh: true })
  assert.equal(cls('bilibili', { cardInfo: null }, { previous: reviewing.receipt }).status, 'reviewing')

  const submitted = cls('douyin', { card: '仅自己可见' })
  assert.equal(cls('douyin', { card: null }, { previous: submitted.receipt }).status, 'submitted')

  // 平台后来明确未通过：可以取代审核中/已提交，但不能动已公开/已排期。
  const afterReject = cls('bilibili', { cardInfo: { statusTag: '未通过' }, cardFresh: true }, { previous: reviewing.receipt })
  assert.equal(afterReject.status, 'failed')
  assert.equal(afterReject.receipt.state, 'rejected')
  assert.equal(cls('wechat', { card: '未通过' }, { previous: scheduled.receipt }).status, 'scheduled')
  assert.equal(cls('youtube', { videoId: 'v', visibility: 'public' }, { previous: submitted.receipt }).status, 'succeeded')

  // 已公开不会被后续待核实/未通过降级。
  assert.equal(cls('youtube', { unverified: true }, { previous: published.receipt }).receipt.state, 'published')
  assert.equal(cls('douyin', { card: '未通过' }, { previous: cls('douyin', { card: '已发布' }).receipt }).status, 'succeeded')

  // previous 也可以是一条 run。
  const runLike = { platform: 'youtube', status: 'succeeded', result: { videoId: 'v', visibility: 'public' }, receipt: published.receipt }
  assert.equal(cls('youtube', { unverified: true }, { previous: runLike }).status, 'succeeded')

  // 没传 planned 时，上一次的附加项结论不能凭空丢失。
  const previousExtras = [{ key: 'goods', label: 'B站商品', requested: true, state: 'missing', detail: '之前缺失', canSupplement: true }]
  const withExtras = { ...reviewing.receipt, extras: previousExtras }
  const carried = cls('bilibili', { cardInfo: { statusTag: '已发布' }, cardFresh: true }, { previous: withExtras })
  assert.equal(carried.status, 'succeeded')
  assert.equal(extraOf(carried, 'goods').state, 'missing')
})

/* ---------------------------------------------------------- manual receipt */

test('人工回执 published：升级状态、保留来源与历史，不改 result/task/plan', () => {
  const run = pendingRun(PAST_AT)
  assert.equal(run.receipt.state, 'unverified')
  const snapshot = structuredClone(run)
  const updated = applyManualReceipt(run, {
    state: 'published', url: 'https://v.douyin.com/abc', workId: 'aweme-1', note: '在作品列表确认已公开',
  }, { now: NOW + 1000 })

  assert.notEqual(updated, run)
  assert.deepEqual(run, snapshot) // 纯函数：原 run 不变
  assert.equal(updated.status, 'succeeded')
  assert.equal(updated.receipt.state, 'published')
  assert.equal(updated.receipt.source, 'manual')
  assert.equal(updated.receipt.sourceLabel, '人工核实')
  assert.equal(updated.receipt.evidence, 'platform')
  assert.equal(updated.receipt.observedAt, new Date(NOW + 1000).toISOString())
  assert.equal(updated.receipt.url, 'https://v.douyin.com/abc')
  assert.equal(updated.receipt.workId, 'aweme-1')
  assert.equal(updated.receipt.targetScheduledFor, PAST_AT)
  assert.equal(updated.receipt.label, '人工核实：已公开')
  assert.equal(updated.receiptHistory.length, 1)
  assert.equal(updated.receiptHistory[0].state, 'unverified')
  assert.equal(updated.receiptHistory[0].source, 'driver')
  assert.equal(updated.result.card, null) // 平台驱动原始证据仍在
  assert.deepEqual(updated.task, run.task)
  assert.deepEqual(updated.plan, run.plan)
  assert.equal(updated.possibleSubmission, true)
  assert.equal(updated.failure, null)
  assert.equal(updated.updatedAt, new Date(NOW + 1000).toISOString())
  assert.equal(updated.finishedAt, new Date(NOW + 1000).toISOString())

  const view = describeReceipt(updated, { now: NOW + 1000 })
  assert.equal(view.status, 'succeeded')
  assert.equal(view.state, 'published')
  assert.equal(view.label, '人工核实：已公开')
  assert.equal(view.tone, 'ok')
  assert.equal(view.source, 'manual')
  assert.equal(view.sourceLabel, '人工核实')
  assert.equal(view.needsVerification, false)
  assert.equal(view.targetPassedUnverified, false)
  assert.equal(view.canRetry, false)
  assert.equal(view.canVerify, false)
  assert.match(view.detail, /人工核实/u)
  assert.equal(view.observedAt, new Date(NOW + 1000).toISOString())
})

test('人工回执 reviewing/submitted：状态、tone 与后续升级', () => {
  const future = pendingRun(FUTURE_AT)
  const reviewing = applyManualReceipt(future, { state: 'reviewing', statusText: '平台显示审核中', note: '审核中' }, { now: NOW })
  assert.equal(reviewing.status, 'reviewing')
  assert.equal(reviewing.receipt.state, 'reviewing')
  assert.equal(reviewing.receipt.source, 'manual')
  assert.equal(reviewing.receipt.sourceLabel, '人工核实')
  assert.equal(reviewing.possibleSubmission, true)
  assert.equal(reviewing.receiptHistory.length, 1)
  const reviewView = describeReceipt(reviewing, { now: NOW })
  assert.equal(reviewView.status, 'reviewing')
  assert.equal(reviewView.tone, 'live')
  assert.equal(reviewView.label, '平台审核中')
  assert.equal(reviewView.needsVerification, false)
  assert.equal(reviewView.targetPassedUnverified, false)
  assert.equal(reviewView.canRetry, false)
  assert.equal(reviewView.canVerify, true)

  const past = pendingRun(PAST_AT)
  const submitted = applyManualReceipt(past, { state: 'submitted', note: '仅自己可见' }, { now: NOW })
  assert.equal(submitted.status, 'submitted')
  assert.equal(submitted.receipt.state, 'submitted')
  assert.equal(submitted.receipt.source, 'manual')
  assert.equal(submitted.possibleSubmission, true)
  const submitView = describeReceipt(submitted, { now: NOW })
  assert.equal(submitView.status, 'submitted')
  assert.equal(submitView.tone, 'warm')
  assert.equal(submitView.label, '已过目标时间，作品仍未公开')
  assert.equal(submitView.targetPassedUnverified, true)
  assert.equal(submitView.needsVerification, true)

  const upgraded = applyManualReceipt(reviewing, { state: 'published', note: '已公开' }, { now: NOW + 1000 })
  assert.equal(upgraded.status, 'succeeded')
  assert.deepEqual(upgraded.receiptHistory.map((receipt) => receipt.state), ['unverified', 'reviewing'])
  assert.equal(upgraded.receiptHistory[1].source, 'manual')
})

test('人工回执 scheduled 必须给具体平台时间，且不能覆盖为低等级', () => {
  const run = pendingRun(PAST_AT)
  assert.throws(() => applyManualReceipt(run, { state: 'scheduled' }, { now: NOW }), /排期/u)
  assert.throws(() => applyManualReceipt(run, { state: 'scheduled', scheduledFor: '2026-12-25' }, { now: NOW }), /具体/u)
  assert.throws(() => applyManualReceipt(run, { state: 'scheduled', scheduledLabel: '平台显示已排期' }, { now: NOW }), /具体/u)

  const sched = applyManualReceipt(run, { state: 'scheduled', scheduledFor: '2026-12-25 19:45', note: '后台显示定时' }, { now: NOW })
  assert.equal(sched.status, 'scheduled')
  assert.equal(sched.receipt.state, 'scheduled')
  assert.equal(sched.receipt.scheduledFor, '2026-12-25 19:45')
  // 本地批准的过去目标仍在，和平台排期分开。
  assert.equal(sched.receipt.targetScheduledFor, PAST_AT)
  assert.equal(sched.receipt.source, 'manual')
  assert.equal(sched.receipt.evidence, 'platform')
  assert.equal(sched.possibleSubmission, true)
  assert.equal(sched.receiptHistory.length, 1)

  const view = describeReceipt(sched, { now: NOW })
  assert.equal(view.status, 'scheduled')
  assert.equal(view.tone, 'ok')
  assert.equal(view.label, '平台已确认排期')
  assert.equal(view.targetPassedUnverified, false)
  assert.equal(view.scheduleDue, false)

  const later = describeReceipt(sched, { now: Date.UTC(2026, 11, 26, 0) })
  assert.equal(later.status, 'scheduled')
  assert.equal(later.tone, 'warm')
  assert.equal(later.label, '已到平台排期时间，请复查是否已公开')
  assert.equal(later.scheduleDue, true)
  assert.equal(later.targetPassedUnverified, false)
  assert.match(later.detail, /已到平台排期时间，请复查是否已公开/u)

  const labelled = applyManualReceipt(run, { state: 'scheduled', scheduledLabel: '2026年12月25日 19:45' }, { now: NOW })
  assert.equal(labelled.receipt.scheduledFor, '2026年12月25日 19:45')

  // 已有平台排期，不能降级成更低状态；可以升级为已公开。
  assert.throws(() => applyManualReceipt(sched, { state: 'submitted' }, { now: NOW }), /排期/u)
  assert.throws(() => applyManualReceipt(sched, { state: 'reviewing' }, { now: NOW }), /排期/u)
  assert.throws(() => applyManualReceipt(sched, { state: 'not_found', confirmed: true, note: '找不到' }, { now: NOW }), /排期/u)
  const promoted = applyManualReceipt(sched, { state: 'published', note: '已公开' }, { now: NOW + 1000 })
  assert.equal(promoted.status, 'succeeded')
  assert.deepEqual(promoted.receiptHistory.map((receipt) => receipt.state), ['unverified', 'scheduled'])
})

test('人工回执 not_found：必须 confirmed + note，设置 VERIFIED_NOT_PUBLISHED 并允许重试', () => {
  const run = pendingRun(PAST_AT)
  assert.throws(() => applyManualReceipt(run, { state: 'not_found', note: '没找到' }, { now: NOW }), /确认/u)
  assert.throws(() => applyManualReceipt(run, { state: 'not_found', confirmed: true }, { now: NOW }), /说明|note/u)
  assert.throws(() => applyManualReceipt(run, { state: 'not_found', confirmed: true, note: '   ' }, { now: NOW }), /说明|note/u)
  assert.throws(() => applyManualReceipt(run, { state: 'not_found', confirmed: 'true', note: '没找到' }, { now: NOW }), /确认/u)

  const out = applyManualReceipt(run, { state: 'not_found', confirmed: true, note: '作品列表和搜索都没有这条' }, { now: NOW })
  assert.equal(out.status, 'failed')
  assert.equal(out.receipt.state, 'not_found')
  assert.equal(out.receipt.source, 'manual')
  assert.equal(out.receipt.sourceLabel, '人工核实')
  assert.equal(out.receipt.evidence, 'platform')
  assert.equal(out.receipt.note, '作品列表和搜索都没有这条')
  assert.equal(out.possibleSubmission, false)
  assert.equal(out.failure.code, 'VERIFIED_NOT_PUBLISHED')
  assert.equal(out.failure.message, '作品列表和搜索都没有这条')
  assert.equal(out.receiptHistory.length, 1)
  assert.equal(out.receiptHistory[0].state, 'unverified')
  assert.equal(out.result.card, null)
  assert.equal(out.updatedAt, new Date(NOW).toISOString())
  assert.equal(out.finishedAt, new Date(NOW).toISOString())

  const view = describeReceipt(out, { now: NOW })
  assert.equal(view.status, 'failed')
  assert.equal(view.state, 'not_found')
  assert.equal(view.tone, 'bad')
  assert.match(view.label, /人工已确认/u)
  assert.equal(view.needsVerification, false)
  assert.equal(view.targetPassedUnverified, false)
  assert.equal(view.canRetry, true)
  assert.equal(view.canVerify, true)
})

test('人工回执不能删除已公开/已排期回执，且保留 receiptHistory', () => {
  const published = applyManualReceipt(pendingRun(PAST_AT), { state: 'published', note: '已公开' }, { now: NOW })
  for (const input of [
    { state: 'not_found', confirmed: true, note: '误报' },
    { state: 'reviewing' },
    { state: 'scheduled', scheduledFor: '2026-12-25 19:45' },
    { state: 'submitted' },
  ]) {
    assert.throws(() => applyManualReceipt(published, input, { now: NOW }), /已公开/u)
  }
  // 已公开后仍可重申已公开（note/url 可补充），历史照常追加。
  const again = applyManualReceipt(published, { state: 'published', note: '再次确认' }, { now: NOW + 1 })
  assert.equal(again.receiptHistory.length, 2)
  assert.equal(again.receiptHistory[0].state, 'unverified')
  assert.equal(again.receiptHistory[1].state, 'published')
  assert.equal(again.receipt.state, 'published')

  // 就算没有 receipt 对象，旧 run 的 status=succeeded 也不允许被 not_found 覆盖。
  const legacy = { platform: 'youtube', status: 'succeeded', result: { videoId: 'v', visibility: 'public' } }
  assert.throws(() => applyManualReceipt(legacy, { state: 'not_found', confirmed: true, note: '找不到' }, { now: NOW }), /已公开/u)
  const legacyScheduled = { platform: 'youtube', status: 'scheduled', result: { videoId: 'v', visibility: 'scheduled' } }
  assert.throws(() => applyManualReceipt(legacyScheduled, { state: 'submitted' }, { now: NOW }), /排期/u)

  // 审核中 → 已公开 允许，历史保留。
  const reviewing = applyManualReceipt(pendingRun(FUTURE_AT), { state: 'reviewing' }, { now: NOW })
  const promoted = applyManualReceipt(reviewing, { state: 'published' }, { now: NOW + 10 })
  assert.equal(promoted.status, 'succeeded')
  assert.deepEqual(promoted.receiptHistory.map((receipt) => receipt.state), ['unverified', 'reviewing'])
  assert.equal(promoted.receiptHistory[1].source, 'manual')

  // not_found 之后人工更正为已公开也允许，但旧失败回执留在历史里。
  const notFound = applyManualReceipt(pendingRun(PAST_AT), { state: 'not_found', confirmed: true, note: '没找到' }, { now: NOW })
  const corrected = applyManualReceipt(notFound, { state: 'published', note: '后来找到了' }, { now: NOW + 10 })
  assert.equal(corrected.status, 'succeeded')
  assert.deepEqual(corrected.receiptHistory.map((receipt) => receipt.state), ['unverified', 'not_found'])
})

test('人工回执不抹掉驱动原始证据与附加项结论', () => {
  const run = makeRun('bilibili', { cardInfo: null, goodsAttached: false, goodsVerifyCard: '未挂上' }, { planned: { goods: '商品A' } })
  assert.equal(run.status, 'unverified')
  assert.equal(extraOf(run, 'goods').state, 'missing')

  const out = applyManualReceipt(run, { state: 'published', note: '已公开，但商品确实没挂' }, { now: NOW })
  assert.equal(out.status, 'succeeded')
  assert.equal(out.result.cardInfo, null) // 驱动原始字段原样保留
  assert.equal(out.result.goodsAttached, false)
  assert.equal(out.receiptHistory[0].state, 'unverified')
  assert.equal(out.receiptHistory[0].evidence, 'none')
  assert.equal(extraOf(out, 'goods').state, 'missing')
  assert.equal(extraOf(out, 'goods').canSupplement, true)

  const view = describeReceipt(out, { now: NOW })
  assert.equal(view.status, 'succeeded')
  assert.equal(view.extras.find((extra) => extra.key === 'goods').state, 'missing')
  assert.equal(view.canRetry, false)
})

/* ------------------------------------------------------------- public API */

test('classifyReceipt 返回完整回执结构；receiptFromDriver 是 now 模式辅助', () => {
  const out = receiptFromDriver('youtube', { videoId: 'v', url: 'https://youtu.be/v', visibility: 'public' }, { planned: { schedule: null }, now: NOW })
  for (const key of ['status', 'receipt', 'extras', 'needsVerification', 'targetPassedUnverified', 'label']) assert.ok(key in out)
  for (const key of ['state', 'label', 'evidence', 'source', 'sourceLabel', 'observedAt', 'workId', 'url', 'visibility', 'scheduledFor', 'targetScheduledFor', 'statusText', 'note']) {
    assert.ok(key in out.receipt, `receipt.${key}`)
  }
  assert.equal(out.status, 'succeeded')
  assert.equal(out.receipt.state, 'published')
  assert.equal(out.receipt.source, 'driver')
  assert.equal(out.receipt.sourceLabel, '平台驱动回执')
  assert.equal(out.receipt.observedAt, new Date(NOW).toISOString())
  assert.ok(RECEIPT_STATUSES.includes(out.status))
  assert.ok(RECEIPT_STATES.includes(out.receipt.state))
  assert.ok(MANUAL_RECEIPT_STATES.includes('not_found'))

  const view = describeReceipt({ platform: 'youtube', status: out.status, result: { videoId: 'v', visibility: 'public' }, receipt: out.receipt }, { now: NOW })
  assert.ok(RECEIPT_TONES.includes(view.tone))
  assert.equal(view.tone, 'ok')
})

test('xhs 的日期时间 statusText（无“定时”二字）就是平台排期；年月省略的标签也可识别', () => {
  const xhs = cls('xiaohongshu', { cardInfo: { statusTag: '审核中', statusText: '2026-12-25 19:45' }, scheduled: true, scheduledFor: FUTURE })
  assert.equal(xhs.status, 'scheduled')
  assert.equal(xhs.receipt.scheduledFor, '2026-12-25 19:45')

  const kuaishou = cls('kuaishou', {
    submitted: true, card: { status: '定时发布', date: '12-25 19:45' },
    scheduledLabel: '12-25 19:45', scheduleSource: 'platform',
  }, { planned: planAt(FUTURE_AT) })
  assert.equal(kuaishou.status, 'scheduled')
  assert.equal(kuaishou.receipt.scheduledFor, '12-25 19:45')
  assert.equal(kuaishou.receipt.targetScheduledFor, FUTURE_AT)

  const bili = cls('bilibili', {
    cardInfo: { statusTag: '定时发布', statusText: '12月25日 19:45' }, cardFresh: true,
    scheduledLabel: '12月25日 19:45', scheduleSource: 'platform',
  })
  assert.equal(bili.status, 'scheduled')
  assert.equal(bili.receipt.scheduledFor, '12月25日 19:45')
})

test('describeReceipt 只靠已保存 receipt 也能出视图；人工更新也写 run.observedAt', () => {
  const classified = cls('bilibili', { cardInfo: { statusTag: '已发布' }, cardFresh: true, goodsAttached: false }, { planned: { goods: '商品A' } })
  const view = describeReceipt({ platform: 'bilibili', status: classified.status, receipt: classified.receipt }, { now: NOW })
  assert.equal(view.status, 'succeeded')
  assert.equal(view.state, 'published')
  assert.equal(view.label, '已发布')
  assert.equal(view.tone, 'ok')
  assert.ok(extraOf(view, 'goods'))
  assert.equal(extraOf(view, 'goods').state, 'missing')

  const updated = applyManualReceipt(pendingRun(PAST_AT), { state: 'published' }, { now: NOW })
  assert.equal(updated.observedAt, new Date(NOW).toISOString())
  assert.equal(updated.receipt.observedAt, new Date(NOW).toISOString())
})
