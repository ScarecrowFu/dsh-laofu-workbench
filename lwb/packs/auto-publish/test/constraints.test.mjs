import assert from 'node:assert/strict'
import test from 'node:test'
import {
  PLATFORMS, PLATFORM_ORDER, platformTitle, platformDescription, platformHashtags,
  kuaishouDescriptionLength, scheduleEpoch, checkWork, blockingIssues, platformRules,
} from '../auto-publish-constraints.mjs'

const NOW = Date.parse('2026-12-17T10:00:00+08:00')

function work(overrides = {}) {
  return {
    title: '一条合规的标题',
    description: '这是一段足够短的正文。',
    hashtags: ['#AI', '#科技'],
    tags: ['AI', '科技'],
    covers: { '16:9': '/c169.png', '4:3': '/c43.png', '3:4': '/c34.png' },
    video: '/video.mp4',
    platforms: {
      youtube: { playlist: '列表', visibility: 'private', channelUrl: 'https://studio.youtube.com/channel/UC1' },
      douyin: { hashtags: ['#AI', '#科技', '#视频', '#知识', '#干货'], collection: '合集', visibility: 'public' },
      bilibili: { tags: ['AI', '科技'], zone: '人工智能', season: '合集', declare: '内容无需标注' },
      wechat: { hashtags: ['#AI', '#科技'], shortTitle: '一句短标题啊', album: '合集' },
      xiaohongshu: { hashtags: ['#AI', '#科技'], collection: '合集' },
      kuaishou: { hashtags: ['#AI', '#科技'], collection: '合集' },
    },
    ...overrides,
  }
}

test('the six platforms are reported in their menu order with their limits', () => {
  assert.deepEqual(PLATFORM_ORDER, ['youtube', 'douyin', 'bilibili', 'wechat', 'xiaohongshu', 'kuaishou'])
  const rules = platformRules()
  assert.equal(rules.length, 6)
  assert.equal(PLATFORMS.douyin.titleMax, 30)
  assert.equal(PLATFORMS.bilibili.schedule.granularityMinutes, 5)
  assert.deepEqual(PLATFORMS.wechat.covers.map((cover) => cover.ratio), ['3:4', '4:3'])
  assert.equal(PLATFORMS.kuaishou.titleMax, null, '快手没有独立标题框')
})

test('a good work has no blocker', () => {
  const issues = checkWork(work(), { now: NOW })
  const blockers = blockingIssues(issues)
  assert.deepEqual(blockers, [], JSON.stringify(blockers, null, 2))
})

test('a per-platform title override wins over the base title', () => {
  const w = work({ platforms: { ...work().platforms, douyin: { ...work().platforms.douyin, title: '抖音专稿' } } })
  assert.equal(platformTitle(w, 'douyin'), '抖音专稿')
  assert.equal(platformTitle(w, 'bilibili'), '一条合规的标题')
  assert.equal(platformTitle(w, 'wechat'), '', '视频号没有标题框')
})

test('a 34-char title blocks douyin but not youtube', () => {
  const w = work()
  w.platforms.douyin.title = '这'.repeat(34)
  const issues = checkWork(w, { now: NOW })
  const douyinTitle = issues.find((issue) => issue.platform === 'douyin' && issue.code === 'TITLE_TOO_LONG')
  assert.ok(douyinTitle)
  assert.equal(douyinTitle.severity, 'blocker')
  assert.equal(issues.find((issue) => issue.platform === 'youtube' && issue.code === 'TITLE_TOO_LONG'), undefined)
})

test('a 34-char title blocks xiaohongshu and bilibili at their own numbers', () => {
  const w = work()
  w.platforms.xiaohongshu.title = '这'.repeat(21)
  w.platforms.bilibili.title = '这'.repeat(81)
  const issues = checkWork(w, { now: NOW }).filter((issue) => issue.code === 'TITLE_TOO_LONG')
  assert.deepEqual(issues.map((issue) => issue.platform).sort(), ['bilibili', 'xiaohongshu'])
})

test('missing cover ratios are blockers for exactly the platforms that need them', () => {
  const w = work({ covers: { '16:9': '/a.png' } })
  const missing = checkWork(w, { now: NOW }).filter((issue) => issue.code === 'COVER_MISSING')
  const owners = new Set(missing.map((issue) => issue.platform))
  assert.ok(owners.has('douyin') && owners.has('bilibili') && owners.has('wechat') && owners.has('xiaohongshu') && owners.has('kuaishou'))
  assert.ok(!owners.has('youtube'))
})

test('douyin hashtags are capped at five and never borrowed from the base list', () => {
  const w = work()
  w.platforms.douyin.hashtags = ['#1', '#2', '#3', '#4', '#5', '#6']
  assert.ok(checkWork(w, { now: NOW }).some((issue) => issue.platform === 'douyin' && issue.code === 'HASHTAGS_TOO_MANY'))
  assert.equal(platformHashtags(w, 'douyin').length, 6)
})

test('bilibili tags come from platforms.bilibili.tags, not the base hashtags', () => {
  const w = work()
  delete w.platforms.bilibili.tags
  w.tags = ['a', 'b', 'c']
  assert.deepEqual(platformHashtags(w, 'bilibili'), ['a', 'b', 'c'])
})

test('kuaishou counts title + body + hashtags in one 500-char budget', () => {
  const w = work()
  w.title = '标题'
  w.description = `${'正'.repeat(300)}\n\n#AI #科技`
  w.platforms.kuaishou.hashtags = ['#AI', '#科技']
  const total = kuaishouDescriptionLength(w)
  // title + 300 + '#AI #科技' (7) + 4 separators
  assert.equal(total, 2 + 300 + 7 + 4)
  assert.ok(total < 500)
})

test('bilibili zone must be one of its 30 first-level zones', () => {
  const w = work()
  w.platforms.bilibili.zone = '不存在的分区'
  assert.ok(checkWork(w, { now: NOW }).some((issue) => issue.code === 'ZONE_UNKNOWN'))
  w.platforms.bilibili.zone = '人工智能'
  assert.ok(!checkWork(w, { now: NOW }).some((issue) => issue.code === 'ZONE_UNKNOWN'))
})

test('schedule windows: douyin needs 2h and 14 days, bilibili snaps to 5 minutes', () => {
  const tooSoon = work()
  tooSoon.platforms.douyin.schedule = { date: '2026-12-17', time: '11:00', timezone: 'Asia/Shanghai' }
  assert.ok(checkWork(tooSoon, { now: NOW }).some((issue) => issue.code === 'SCHEDULE_TOO_SOON'))

  const tooFar = work()
  tooFar.platforms.douyin.schedule = { date: '2027-01-10', time: '19:30', timezone: 'Asia/Shanghai' }
  assert.ok(checkWork(tooFar, { now: NOW }).some((issue) => issue.code === 'SCHEDULE_TOO_FAR'))

  const notSnapped = work()
  notSnapped.platforms.bilibili.schedule = { date: '2026-12-18', time: '19:42', timezone: 'Asia/Shanghai' }
  assert.ok(checkWork(notSnapped, { now: NOW }).some((issue) => issue.code === 'SCHEDULE_GRANULARITY'))
})

test('scheduleEpoch reads the wall clock in the stated timezone', () => {
  assert.equal(scheduleEpoch({ date: '2026-12-18', time: '19:30', timezone: 'Asia/Shanghai' }),
    Date.parse('2026-12-18T19:30:00+08:00'))
  assert.equal(scheduleEpoch({ date: '2026-12-18', time: '19:30', timezone: 'Asia/Tokyo' }),
    Date.parse('2026-12-18T19:30:00+09:00'))
  assert.equal(scheduleEpoch({ date: 'bad', time: '19:30' }), null)
})

test('missing playlist and missing collection are warns, not blockers', () => {
  const w = work()
  w.platforms.youtube.playlist = ''
  w.platforms.douyin.collection = ''
  const issues = checkWork(w, { now: NOW })
  assert.ok(issues.some((issue) => issue.code === 'PLAYLIST_EMPTY' && issue.severity === 'warn'))
  assert.ok(issues.some((issue) => issue.code === 'COLLECTION_EMPTY' && issue.severity === 'warn'))
  assert.equal(blockingIssues(issues).length, 0)
})

test('wechat short title rules: missing is warn, too long is blocker', () => {
  const w = work()
  w.platforms.wechat.shortTitle = ''
  assert.ok(checkWork(w, { now: NOW }).some((issue) => issue.code === 'SHORT_TITLE_MISSING'))
  w.platforms.wechat.shortTitle = '这是一个超过十个字的短标题啊'
  assert.ok(checkWork(w, { now: NOW }).some((issue) => issue.code === 'SHORT_TITLE_TOO_LONG'))
})
