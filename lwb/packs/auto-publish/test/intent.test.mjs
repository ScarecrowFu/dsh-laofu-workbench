import assert from 'node:assert/strict'
import test from 'node:test'
import {
  PLATFORM_ALIASES, PLATFORM_ORDER, TZ_OFFSETS,
  describeIntent, distributionPlan, parseDistributionIntent,
} from '../auto-publish-intent.mjs'

// 2026-12-17T12:31:00Z = 上海 20:31、东京 21:31，与 HANDOVER 的例子一致。
const NOW = new Date('2026-12-17T12:31:00Z')
const ALL = ['youtube', 'douyin', 'bilibili', 'wechat', 'xiaohongshu', 'kuaishou']
const OTHERS = ALL.filter((id) => id !== 'douyin')

function parse(text, options = {}) {
  return parseDistributionIntent(text, { now: NOW, ...options })
}

function enabledOf(intent) {
  return Object.fromEntries(ALL.map((id) => [id, intent.platforms[id].enabled]))
}

function enabledIds(intent) {
  return ALL.filter((id) => intent.platforms[id].enabled === true)
}

function nullIds(intent) {
  return ALL.filter((id) => intent.platforms[id].enabled === null)
}

function issue(intent, code) {
  return intent.unresolved.find((item) => item.code === code)
}

function codes(intent) {
  return intent.unresolved.map((item) => item.code)
}

function schedule(date, time, timezone = 'Asia/Shanghai', utcOffset = '+08:00') {
  return { date, time, at: `${date}T${time}`, timezone, utcOffset }
}

const SHANGHAI_1945 = schedule('2026-12-18', '19:45')

test('一句话：抖音立即，B站明晚 19:45，这次不带货', () => {
  const intent = parse('把刚做好的视频发到抖音和 B 站，抖音立即，B 站明晚 19:45，这次不带货')

  assert.deepEqual(enabledOf(intent), {
    youtube: false, douyin: true, bilibili: true, wechat: false, xiaohongshu: false, kuaishou: false,
  })
  assert.equal(intent.platforms.douyin.schedule, null)
  assert.equal(intent.platforms.douyin.scheduleUnresolved, false)
  assert.deepEqual(intent.platforms.bilibili.schedule, SHANGHAI_1945)
  assert.equal(intent.platforms.bilibili.scheduleUnresolved, false)
  assert.deepEqual(intent.negations, { goods: true, course: null, original: null })
  assert.deepEqual(intent.unresolved, [])
  assert.equal(intent.partial, false)
  assert.ok(intent.notes.some((line) => line.includes('按 Asia/Shanghai 解释')), intent.notes.join('\n'))

  // 「刚做好的视频」只是素材描述，不能把「视频」误当「视频号」。
  for (const id of ['youtube', 'wechat', 'xiaohongshu', 'kuaishou']) {
    assert.equal(intent.platforms[id].mentioned, false, id)
    assert.equal(intent.platforms[id].enabled, false, id)
  }
  assert.equal(intent.platforms.douyin.mentioned, true)
  assert.equal(intent.platforms.bilibili.mentioned, true)
})

test('返回结构与约定一致：platforms 六键、每项四个字段、unresolved 含 code/message', () => {
  const intent = parse('把刚做好的视频发到抖音和 B 站，抖音立即，B 站明晚 19:45，这次不带货')
  assert.deepEqual(Object.keys(intent).sort(), ['negations', 'notes', 'partial', 'platforms', 'unresolved'])
  assert.deepEqual(Object.keys(intent.platforms).sort(), [...ALL].sort())
  for (const id of ALL) {
    assert.deepEqual(Object.keys(intent.platforms[id]).sort(), ['enabled', 'mentioned', 'schedule', 'scheduleUnresolved'], id)
  }
  assert.deepEqual(Object.keys(intent.negations).sort(), ['course', 'goods', 'original'])
  assert.equal(Array.isArray(intent.notes), true)
  assert.equal(typeof intent.partial, 'boolean')

  const ambiguous = parse('不要发抖音')
  assert.equal(ambiguous.partial, true)
  assert.ok(ambiguous.unresolved.length > 0)
  for (const item of ambiguous.unresolved) {
    assert.equal(typeof item.code, 'string')
    assert.equal(typeof item.message, 'string')
  }
})

test('别发抖音，其他都发，明晚 19:45', () => {
  const intent = parse('别发抖音，其他都发，明晚19:45')
  assert.equal(intent.platforms.douyin.enabled, false)
  for (const id of OTHERS) {
    assert.equal(intent.platforms[id].enabled, true, id)
    assert.deepEqual(intent.platforms[id].schedule, SHANGHAI_1945, id)
    assert.equal(intent.platforms[id].scheduleUnresolved, false, id)
  }
  assert.deepEqual(intent.unresolved, [])
  assert.equal(intent.partial, false)
  assert.deepEqual(intent.platforms.douyin.schedule, null)
})

test('只发抖音，明晚：有日期没时刻不能变成立即', () => {
  const intent = parse('只发抖音，明晚')
  assert.deepEqual(enabledOf(intent), {
    youtube: false, douyin: true, bilibili: false, wechat: false, xiaohongshu: false, kuaishou: false,
  })
  const p = intent.platforms.douyin
  assert.equal(p.schedule, null)
  assert.equal(p.scheduleUnresolved, true, '不能把没解析出的时间降级成立即发布')
  assert.equal(codes(intent).includes('TIME_MISSING'), true)
  assert.deepEqual(issue(intent, 'TIME_MISSING').platforms, ['douyin'])
  assert.equal(intent.partial, true)
  assert.equal(codes(intent).includes('TIME_PAIRING_AMBIGUOUS'), false)
})

test('产品校准：整条没有时间线索时按立即准备；只要出现线索，未分配的平台仍 TIME_MISSING', () => {
  const noTimeCases = [
    ['发到抖音和B站', ['douyin', 'bilibili']],
    ['只发抖音', ['douyin']],
    ['发到B站，这次不带货', ['bilibili']],
    ['发到抖音和B站，这次不带货', ['douyin', 'bilibili']],
  ]
  for (const [text, expected] of noTimeCases) {
    const intent = parse(text)
    assert.deepEqual(enabledIds(intent), expected, text)
    assert.deepEqual(intent.unresolved, [], text)
    assert.equal(intent.partial, false, text)
    for (const id of expected) {
      assert.equal(intent.platforms[id].schedule, null, text)
      assert.equal(intent.platforms[id].scheduleUnresolved, false, `${text} ${id}`)
    }
    assert.ok(
      intent.notes.some((line) => line.includes('未指定时间，按立即发布准备，确认页会明确显示')),
      `${text} 的 notes 应说明按立即准备`,
    )
  }
  assert.equal(parse('发到B站，这次不带货').negations.goods, true)

  // 只要文本出现过时间线索，没分到时间的平台就不能静默变成立即。
  const explicitNow = parse('发到抖音和B站，抖音立即')
  assert.deepEqual(enabledIds(explicitNow), ['douyin', 'bilibili'])
  assert.equal(explicitNow.platforms.douyin.scheduleUnresolved, false)
  assert.equal(explicitNow.platforms.bilibili.schedule, null)
  assert.equal(explicitNow.platforms.bilibili.scheduleUnresolved, true)
  assert.deepEqual(issue(explicitNow, 'TIME_MISSING').platforms, ['bilibili'])
  assert.equal(explicitNow.partial, true)
  assert.equal(
    explicitNow.notes.some((line) => line.includes('未指定时间，按立即发布准备')),
    false,
    '不能把「有线索但没分配」说成未指定时间',
  )

  const onlyTomorrow = parse('只发抖音，明晚')
  assert.equal(onlyTomorrow.platforms.douyin.schedule, null)
  assert.equal(onlyTomorrow.platforms.douyin.scheduleUnresolved, true)
  assert.deepEqual(issue(onlyTomorrow, 'TIME_MISSING').platforms, ['douyin'])
  assert.equal(onlyTomorrow.partial, true)
})

test('发到抖音和B站，明晚19:45：只选这两个平台，一起定时', () => {
  const intent = parse('发到抖音和B站，明晚19:45')
  assert.deepEqual(enabledIds(intent), ['douyin', 'bilibili'])
  assert.deepEqual(intent.platforms.douyin.schedule, SHANGHAI_1945)
  assert.deepEqual(intent.platforms.bilibili.schedule, SHANGHAI_1945)
  for (const id of ['youtube', 'wechat', 'xiaohongshu', 'kuaishou']) {
    assert.equal(intent.platforms[id].enabled, false, id)
  }
  assert.deepEqual(intent.unresolved, [])
  assert.deepEqual(intent.negations, { goods: null, course: null, original: null })
})

test('不要发抖音：只排除，不替用户全选其余平台', () => {
  const intent = parse('不要发抖音')
  assert.equal(intent.platforms.douyin.enabled, false)
  assert.deepEqual(nullIds(intent), ['youtube', 'bilibili', 'wechat', 'xiaohongshu', 'kuaishou'])
  for (const id of nullIds(intent)) assert.equal(intent.platforms[id].enabled, null, id)

  const ambiguous = issue(intent, 'PLATFORM_AMBIGUOUS')
  assert.ok(ambiguous, '应当有 PLATFORM_AMBIGUOUS')
  assert.match(ambiguous.message, /只排除了抖音/)
  assert.match(ambiguous.message, /其余/)
  assert.deepEqual(ambiguous.platforms, nullIds(intent))
  assert.equal(intent.partial, true)
})

test('抖音明晚19:45，B站立即：分平台时间各归各的', () => {
  const intent = parse('抖音明晚19:45，B站立即')
  assert.deepEqual(enabledIds(intent), ['douyin', 'bilibili'])
  assert.deepEqual(intent.platforms.douyin.schedule, SHANGHAI_1945)
  assert.equal(intent.platforms.douyin.scheduleUnresolved, false)
  assert.equal(intent.platforms.bilibili.schedule, null)
  assert.equal(intent.platforms.bilibili.scheduleUnresolved, false)
  for (const id of ['youtube', 'wechat', 'xiaohongshu', 'kuaishou']) {
    assert.equal(intent.platforms[id].enabled, false, id)
  }
  assert.deepEqual(intent.unresolved, [])
  assert.equal(intent.partial, false)
})

test('全平台发到2026-12-20 19:45：六个平台同一定时', () => {
  const intent = parse('全平台发到2026-12-20 19:45')
  assert.deepEqual(enabledIds(intent), ALL)
  for (const id of ALL) {
    assert.deepEqual(intent.platforms[id].schedule, schedule('2026-12-20', '19:45'), id)
    assert.equal(intent.platforms[id].scheduleUnresolved, false, id)
    assert.equal(intent.platforms[id].mentioned, true, id)
  }
  assert.deepEqual(intent.unresolved, [])
  assert.equal(intent.partial, false)
})

test('明天下午3点发到抖音和视频号：下午 3 点是 15:00', () => {
  const intent = parse('明天下午3点发到抖音和视频号')
  assert.deepEqual(enabledIds(intent), ['douyin', 'wechat'])
  assert.deepEqual(intent.platforms.douyin.schedule, schedule('2026-12-18', '15:00'))
  assert.deepEqual(intent.platforms.wechat.schedule, schedule('2026-12-18', '15:00'))
  for (const id of ['youtube', 'bilibili', 'xiaohongshu', 'kuaishou']) {
    assert.equal(intent.platforms[id].enabled, false, id)
  }
  assert.deepEqual(intent.unresolved, [])
})

test('发到抖音，19:45：只有时刻没有日期，不能默认今天或立即', () => {
  const intent = parse('发到抖音，19:45')
  assert.equal(intent.platforms.douyin.enabled, true)
  assert.equal(intent.platforms.douyin.schedule, null)
  assert.equal(intent.platforms.douyin.scheduleUnresolved, true)
  assert.deepEqual(enabledIds(intent), ['douyin'])
  const missing = issue(intent, 'DATE_MISSING')
  assert.ok(missing)
  assert.deepEqual(missing.platforms, ['douyin'])
  assert.equal(intent.partial, true)
})

test('今天下午发抖音：只有日期和时段没有时刻，TIME_MISSING 而非当前时间', () => {
  const intent = parse('今天下午发抖音')
  assert.equal(intent.platforms.douyin.enabled, true)
  assert.equal(intent.platforms.douyin.schedule, null)
  assert.equal(intent.platforms.douyin.scheduleUnresolved, true)
  assert.ok(issue(intent, 'TIME_MISSING'))
  assert.deepEqual(issue(intent, 'TIME_MISSING').platforms, ['douyin'])
  assert.equal(codes(intent).includes('DATE_MISSING'), false)
  assert.equal(intent.partial, true)
})

test('否定开关：不带货、不带课/不挂课程、不声明原创；未提及为 null', () => {
  const goods = parse('发到B站，这次不带货')
  assert.deepEqual(goods.negations, { goods: true, course: null, original: null })
  assert.deepEqual(enabledIds(goods), ['bilibili'], '「带货」不能被当成平台')
  assert.equal(goods.platforms.douyin.enabled, false)

  assert.equal(parse('发到B站，这次不带课').negations.course, true)
  assert.equal(parse('发到B站，不挂课程').negations.course, true)
  assert.equal(parse('发到B站，不带课程').negations.course, true)
  assert.equal(parse('发到B站，不挂课程链接').negations.course, true)
  assert.equal(parse('发到B站，别带商品').negations.goods, true)
  assert.equal(parse('发到B站，不挂小黄车').negations.goods, true)
  assert.equal(parse('发抖音，不声明原创').negations.original, true)

  const plain = parse('发到B站，明晚19:45')
  assert.deepEqual(plain.negations, { goods: null, course: null, original: null })

  // 明确说要，则 negations 是 false（不是「未提及」）。
  assert.equal(parse('发到抖音，这次要带货').negations.goods, false)
  assert.equal(parse('发到抖音，这次要声明原创').negations.original, false)
  assert.equal(parse('发到抖音，这次要挂课程').negations.course, false)
})

test('B站和抖音，一个立即一个明晚19:45：不猜配对，不静默全部立即', () => {
  const intent = parse('B站和抖音，一个立即一个明晚19:45')
  assert.equal(intent.platforms.douyin.enabled, true)
  assert.equal(intent.platforms.bilibili.enabled, true)
  for (const id of ['youtube', 'wechat', 'xiaohongshu', 'kuaishou']) {
    assert.equal(intent.platforms[id].enabled, false, id)
  }
  for (const id of ['douyin', 'bilibili']) {
    assert.equal(intent.platforms[id].schedule, null, id)
    assert.equal(intent.platforms[id].scheduleUnresolved, true, id)
  }
  const ambiguous = issue(intent, 'TIME_PAIRING_AMBIGUOUS')
  assert.ok(ambiguous)
  assert.deepEqual(ambiguous.platforms, ['douyin', 'bilibili'])
  assert.equal(intent.partial, true)
  // 没猜成「都立即」。
  assert.equal(intent.platforms.douyin.scheduleUnresolved, true)
  assert.equal(intent.platforms.bilibili.scheduleUnresolved, true)
})

test('平台别名：抖音、B站/哔哩哔哩/bilibili、YouTube/油管、视频号、小红书、快手', () => {
  const cases = [
    ['抖音', 'douyin'], ['B站', 'bilibili'], ['B 站', 'bilibili'], ['哔哩哔哩', 'bilibili'],
    ['bilibili', 'bilibili'], ['YouTube', 'youtube'], ['youtube', 'youtube'], ['油管', 'youtube'],
    ['视频号', 'wechat'], ['微信视频号', 'wechat'], ['小红书', 'xiaohongshu'], ['快手', 'kuaishou'],
  ]
  for (const [alias, expected] of cases) {
    const intent = parse(`发到${alias}，明晚19:45`)
    assert.deepEqual(enabledIds(intent), [expected], alias)
    assert.deepEqual(intent.platforms[expected].schedule, SHANGHAI_1945, alias)
    assert.deepEqual(intent.unresolved, [], alias)
  }

  const all = parse('发到抖音、哔哩哔哩、YouTube、视频号、小红书、快手，明晚七点四十五')
  assert.deepEqual(enabledIds(all), ALL)
  for (const id of ALL) assert.deepEqual(all.platforms[id].schedule, SHANGHAI_1945, id)
  assert.deepEqual(all.unresolved, [])
})

test('所有平台 / 全部平台 / 六个平台 / 全平台都覆盖六个平台', () => {
  for (const group of ['所有平台', '全部平台', '六个平台', '全平台']) {
    const intent = parse(`${group}明晚19:45`)
    assert.deepEqual(enabledIds(intent), ALL, group)
    for (const id of ALL) {
      assert.deepEqual(intent.platforms[id].schedule, SHANGHAI_1945, `${group} ${id}`)
      assert.equal(intent.platforms[id].mentioned, true, `${group} ${id}`)
    }
    assert.deepEqual(intent.unresolved, [], group)
  }
})

test('其他平台 / 其余平台 / 别的平台：相对已点名平台取补集', () => {
  for (const word of ['其他平台', '其余平台', '别的平台']) {
    const intent = parse(`抖音立即，${word}明晚19:45`)
    assert.deepEqual(enabledIds(intent), ALL, word)
    assert.equal(intent.platforms.douyin.schedule, null, word)
    assert.equal(intent.platforms.douyin.scheduleUnresolved, false, word)
    for (const id of OTHERS) {
      assert.deepEqual(intent.platforms[id].schedule, SHANGHAI_1945, `${word} ${id}`)
    }
    assert.deepEqual(intent.unresolved, [], word)
  }

  // 没有参照物时不能乱选。
  const bare = parse('其他平台')
  assert.deepEqual(nullIds(bare), ALL)
  assert.ok(issue(bare, 'PLATFORM_AMBIGUOUS'))
  assert.equal(bare.partial, true)
})

test('除了抖音都发 / 除了抖音以外：排除抖音，其余五个平台照常发布', () => {
  for (const text of [
    '除了抖音都发，明晚19:45',
    '除了抖音以外，明晚19:45',
    '除了抖音以外都发，明晚19:45',
    '除抖音外都发，明晚19:45',
    '除了抖音之外都发，明晚19:45',
    '所有平台除了抖音，明晚19:45',
  ]) {
    const intent = parse(text)
    assert.equal(intent.platforms.douyin.enabled, false, text)
    assert.deepEqual(enabledIds(intent), OTHERS, text)
    for (const id of OTHERS) assert.deepEqual(intent.platforms[id].schedule, SHANGHAI_1945, `${text} ${id}`)
    assert.deepEqual(intent.unresolved, [], text)
  }
})

test('常见时刻表达：19:45 / 19：45 / 19点45 / 晚上7点45 / 下午3点 / 中午12点 / 上午10点 / 凌晨1点', () => {
  const rows = [
    ['明天19:45发到抖音', '2026-12-18', '19:45'],
    ['明天19：45发到抖音', '2026-12-18', '19:45'],
    ['明天19点45发到抖音', '2026-12-18', '19:45'],
    ['明天19点45分发到抖音', '2026-12-18', '19:45'],
    ['明天晚上7点45发到抖音', '2026-12-18', '19:45'],
    ['明天下午3点发到抖音', '2026-12-18', '15:00'],
    ['明天中午12点发到抖音', '2026-12-18', '12:00'],
    ['明天上午10点发到抖音', '2026-12-18', '10:00'],
    ['明天凌晨1点发到抖音', '2026-12-18', '01:00'],
    ['明晚七点四十五发到抖音', '2026-12-18', '19:45'],
    ['明天下午三点发到抖音', '2026-12-18', '15:00'],
    ['明天十点半发到抖音', '2026-12-18', '10:30'],
  ]
  for (const [text, date, time] of rows) {
    const intent = parse(text)
    assert.deepEqual(enabledIds(intent), ['douyin'], text)
    assert.deepEqual(intent.platforms.douyin.schedule, schedule(date, time), text)
    assert.deepEqual(intent.unresolved, [], text)
  }
})

test('相对日期：今天 / 今晚 / 明天 / 明晚 / 后天', () => {
  assert.deepEqual(parse('今天19:45发到抖音').platforms.douyin.schedule, schedule('2026-12-17', '19:45'))
  assert.deepEqual(parse('今晚19:45发到抖音').platforms.douyin.schedule, schedule('2026-12-17', '19:45'))
  assert.deepEqual(parse('明天19:45发到抖音').platforms.douyin.schedule, schedule('2026-12-18', '19:45'))
  assert.deepEqual(parse('明晚19:45发到抖音').platforms.douyin.schedule, schedule('2026-12-18', '19:45'))
  assert.deepEqual(parse('后天19:45发到抖音').platforms.douyin.schedule, schedule('2026-12-19', '19:45'))
})

test('日期格式：YYYY-MM-DD、M月D日取未来最近一次、非法日期拒绝', () => {
  assert.deepEqual(parse('2026-12-20 19:45 发到抖音').platforms.douyin.schedule, schedule('2026-12-20', '19:45'))
  assert.deepEqual(parse('2026年12月20日19:45发到抖音').platforms.douyin.schedule, schedule('2026-12-20', '19:45'))
  assert.deepEqual(parse('12月20日19:45发到抖音').platforms.douyin.schedule, schedule('2026-12-20', '19:45'))
  assert.deepEqual(parse('12月20号19:45发到抖音').platforms.douyin.schedule, schedule('2026-12-20', '19:45'))
  // 已过的 1 月 5 日取明年；同一天里还没到的时刻取今天，已经过的取明年。
  assert.deepEqual(parse('1月5日19:45发到抖音').platforms.douyin.schedule, schedule('2027-01-05', '19:45'))
  assert.deepEqual(parse('12月17日 20:45 发到抖音').platforms.douyin.schedule, schedule('2026-12-17', '20:45'))
  assert.deepEqual(parse('12月17日 19:45 发到抖音').platforms.douyin.schedule, schedule('2027-12-17', '19:45'))
  assert.deepEqual(parse('2月29日19:45发到抖音').platforms.douyin.schedule, schedule('2028-02-29', '19:45'))

  for (const text of ['2月30日19:45发到抖音', '2026-02-30 19:45 发到抖音']) {
    const intent = parse(text)
    assert.equal(intent.platforms.douyin.schedule, null, text)
    assert.equal(intent.platforms.douyin.scheduleUnresolved, true, text)
    assert.ok(issue(intent, 'DATE_INVALID'), text)
    assert.deepEqual(issue(intent, 'DATE_INVALID').platforms, ['douyin'], text)
    assert.equal(intent.partial, true, text)
  }

  const badClock = parse('明天25点发到抖音')
  assert.equal(badClock.platforms.douyin.schedule, null)
  assert.equal(badClock.platforms.douyin.scheduleUnresolved, true)
  assert.ok(issue(badClock, 'TIME_UNRECOGNIZED'))
})

test('星期表达（下周一 / 周三）按最近一次解释', () => {
  assert.deepEqual(parse('下周一19:45发到抖音').platforms.douyin.schedule, schedule('2026-12-21', '19:45'))
  assert.deepEqual(parse('周三19:45发到抖音').platforms.douyin.schedule, schedule('2026-12-23', '19:45'))
})

test('时区线索：北京时间/上海时间/UTC/东京时间按指定时区，不假装另一种时区', () => {
  const beijing = parse('北京时间明晚19:45发到抖音')
  assert.deepEqual(beijing.platforms.douyin.schedule, schedule('2026-12-18', '19:45', 'Asia/Shanghai', '+08:00'))
  assert.ok(beijing.notes.some((line) => line.includes('Asia/Shanghai')))

  const shanghai = parse('上海时间明天19:45发到抖音')
  assert.deepEqual(shanghai.platforms.douyin.schedule, schedule('2026-12-18', '19:45', 'Asia/Shanghai', '+08:00'))

  const utc = parse('UTC 2026-12-18 19:45 发到抖音')
  assert.deepEqual(utc.platforms.douyin.schedule, schedule('2026-12-18', '19:45', 'UTC', '+00:00'))
  assert.ok(utc.notes.some((line) => line.includes('UTC')))

  const tokyo = parse('东京时间明晚19:45发到抖音')
  assert.deepEqual(tokyo.platforms.douyin.schedule, schedule('2026-12-18', '19:45', 'Asia/Tokyo', '+09:00'))
  assert.ok(tokyo.notes.some((line) => line.includes('Asia/Tokyo')))

  const ny = parse('纽约时间明晚19:45发到抖音')
  assert.deepEqual(ny.platforms.douyin.schedule, schedule('2026-12-18', '19:45', 'America/New_York', '-05:00'))
})

test('未说明时区时按 Asia/Shanghai（或传入 timezone）并在 notes 说明假设', () => {
  const assumed = parse('明天19:45发到抖音')
  assert.deepEqual(assumed.platforms.douyin.schedule, SHANGHAI_1945)
  assert.ok(assumed.notes.some((line) => line.includes('按 Asia/Shanghai 解释')), assumed.notes.join('\n'))

  const tokyo = parse('明天19:45发到抖音', { timezone: 'Asia/Tokyo' })
  assert.deepEqual(tokyo.platforms.douyin.schedule, schedule('2026-12-18', '19:45', 'Asia/Tokyo', '+09:00'))
  assert.ok(tokyo.notes.some((line) => line.includes('按 Asia/Tokyo 解释')), tokyo.notes.join('\n'))
})

test('不认识的时区（美东时间）与冲突时区输出 TIMEZONE_UNRESOLVED，不按默认时区硬解', () => {
  for (const text of ['美东时间明晚19:45发到抖音', '火星时间明晚19:45发到抖音']) {
    const intent = parse(text)
    assert.equal(intent.platforms.douyin.enabled, true, text)
    assert.equal(intent.platforms.douyin.schedule, null, text)
    assert.equal(intent.platforms.douyin.scheduleUnresolved, true, text)
    const tzIssue = issue(intent, 'TIMEZONE_UNRESOLVED')
    assert.ok(tzIssue, text)
    assert.match(tzIssue.message, /时区/, text)
    assert.equal(intent.partial, true, text)
    assert.equal(intent.notes.some((line) => line.includes('按 Asia/Shanghai 解释')), false, text)
  }

  const conflict = parse('北京时间还是东京时间明晚19:45发到抖音')
  assert.equal(conflict.platforms.douyin.schedule, null)
  assert.ok(issue(conflict, 'TIMEZONE_UNRESOLVED'))
  assert.equal(conflict.partial, true)

  const badOption = parse('明天19:45发到抖音', { timezone: 'Europe/Paris' })
  assert.equal(badOption.platforms.douyin.schedule, null)
  assert.ok(issue(badOption, 'TIMEZONE_UNRESOLVED'))
})

test('否定词不能误伤平台：价格/日期类否定、分别/特别、不只是抖音', () => {
  for (const text of [
    '不要写价格，发到抖音和B站，明晚19:45',
    '不要改日期，发到抖音和B站，明晚19:45',
    '价格不要超过99元，发到抖音和B站，明晚19:45',
    '不要把价格写错，发到抖音和B站，明晚19:45',
  ]) {
    const intent = parse(text)
    assert.deepEqual(enabledIds(intent), ['douyin', 'bilibili'], text)
    assert.deepEqual(intent.platforms.douyin.schedule, SHANGHAI_1945, text)
    assert.deepEqual(intent.platforms.bilibili.schedule, SHANGHAI_1945, text)
    assert.deepEqual(intent.unresolved, [], text)
  }

  const notOnly = parse('不只是抖音')
  assert.notEqual(notOnly.platforms.douyin.enabled, false, '「不只是抖音」不能把抖音排除')
  assert.equal(notOnly.platforms.douyin.enabled, true)
  for (const id of OTHERS) assert.equal(notOnly.platforms[id].enabled, null, id)
  assert.ok(issue(notOnly, 'PLATFORM_AMBIGUOUS'))
  assert.equal(notOnly.partial, true)

  const notOnlyAll = parse('不只是抖音，所有平台都发，明晚19:45')
  assert.deepEqual(enabledIds(notOnlyAll), ALL)
  for (const id of ALL) assert.deepEqual(notOnlyAll.platforms[id].schedule, SHANGHAI_1945, id)
  assert.deepEqual(notOnlyAll.unresolved, [])

  const separated = parse('分别发抖音和B站，明晚19:45')
  assert.deepEqual(enabledIds(separated), ['douyin', 'bilibili'])
  assert.deepEqual(separated.unresolved, [])
})

test('中文标点、全角空格与「以及/跟/与/加」连接', () => {
  const variants = [
    '发到抖音以及B站，明晚19:45',
    '发到抖音跟B站，明晚19:45',
    '发到抖音与B站，明晚19:45',
    '发到抖音加B站，明晚19:45',
    '发到抖音、B站，明晚19：45',
    '发到抖音　B站　明晚19:45',
    '发到抖音和B站；明晚19:45',
    '抖音, B站, 明晚19:45',
    '发到抖音和 B 站 明晚 19:45',
  ]
  for (const text of variants) {
    const intent = parse(text)
    assert.deepEqual(enabledIds(intent), ['douyin', 'bilibili'], text)
    assert.deepEqual(intent.platforms.douyin.schedule, SHANGHAI_1945, text)
    assert.deepEqual(intent.platforms.bilibili.schedule, SHANGHAI_1945, text)
    assert.deepEqual(intent.unresolved, [], text)
  }
})

test('未知平台（微博）输出 PLATFORM_UNKNOWN，不把它当已知平台，也不静默全选', () => {
  const onlyUnknown = parse('发到微博')
  assert.deepEqual(enabledOf(onlyUnknown), Object.fromEntries(ALL.map((id) => [id, null])))
  const unknown = issue(onlyUnknown, 'PLATFORM_UNKNOWN')
  assert.ok(unknown)
  assert.match(unknown.message, /微博/)
  assert.equal(onlyUnknown.partial, true)

  const mixed = parse('发到微博和抖音，明晚19:45')
  assert.deepEqual(enabledIds(mixed), ['douyin'])
  assert.deepEqual(mixed.platforms.douyin.schedule, SHANGHAI_1945)
  assert.ok(issue(mixed, 'PLATFORM_UNKNOWN'))
  for (const id of ['youtube', 'bilibili', 'wechat', 'xiaohongshu', 'kuaishou']) {
    assert.equal(mixed.platforms[id].enabled, false, id)
  }
})

test('具体平台的时间覆盖全平台/全局时间，但不替没指定时间的平台猜立即', () => {
  // 抖音被单独点名立即：其余五个仍是全平台的 19:45。
  const override = parse('全平台明晚19:45，抖音立即')
  assert.equal(override.platforms.douyin.enabled, true)
  assert.equal(override.platforms.douyin.schedule, null)
  assert.equal(override.platforms.douyin.scheduleUnresolved, false)
  for (const id of OTHERS) {
    assert.deepEqual(override.platforms[id].schedule, SHANGHAI_1945, id)
  }
  assert.deepEqual(override.unresolved, [])

  // 只给抖音时间，B站必须报 TIME_MISSING，而不是跟着立即。
  const partial = parse('发到抖音和B站，抖音立即')
  assert.deepEqual(enabledIds(partial), ['douyin', 'bilibili'])
  assert.equal(partial.platforms.douyin.schedule, null)
  assert.equal(partial.platforms.douyin.scheduleUnresolved, false)
  assert.equal(partial.platforms.bilibili.schedule, null)
  assert.equal(partial.platforms.bilibili.scheduleUnresolved, true)
  assert.ok(issue(partial, 'TIME_MISSING'))
  assert.deepEqual(issue(partial, 'TIME_MISSING').platforms, ['bilibili'])
  assert.equal(partial.partial, true)

  const both = parse('发到抖音和B站，抖音立即，B站明晚19:45')
  assert.equal(both.platforms.douyin.scheduleUnresolved, false)
  assert.deepEqual(both.platforms.bilibili.schedule, SHANGHAI_1945)
  assert.deepEqual(both.unresolved, [])
})

test('日期和时刻被标点分开时也能合并（明天，发到抖音，19:45）', () => {
  for (const text of ['明天，发到抖音，19:45', '明天发抖音，19:45', '明天，19:45发抖音']) {
    const intent = parse(text)
    assert.deepEqual(enabledIds(intent), ['douyin'], text)
    assert.deepEqual(intent.platforms.douyin.schedule, SHANGHAI_1945, text)
    assert.deepEqual(intent.unresolved, [], text)
  }
})

test('模糊时间（晚点/尽快/左右/每天/晚一点）是 TIME_UNRECOGNIZED，不是立即或 1 点', () => {
  for (const text of [
    '发到抖音，晚点',
    '抖音尽快发',
    '抖音19:45左右发',
    '明天晚一点发到抖音',
    '提前一点发到抖音',
  ]) {
    const intent = parse(text)
    assert.equal(intent.platforms.douyin.enabled, true, text)
    assert.equal(intent.platforms.douyin.schedule, null, text)
    assert.equal(intent.platforms.douyin.scheduleUnresolved, true, text)
    assert.ok(issue(intent, 'TIME_UNRECOGNIZED'), text)
    assert.equal(intent.partial, true, text)
  }

  const recurring = parse('全平台每天19:45发')
  assert.deepEqual(enabledIds(recurring), ALL)
  for (const id of ALL) {
    assert.equal(recurring.platforms[id].schedule, null, id)
    assert.equal(recurring.platforms[id].scheduleUnresolved, true, id)
  }
  assert.ok(issue(recurring, 'TIME_UNRECOGNIZED'))
})

test('全平台都不发 / 全平台都别发：全部 enabled:false，不误报', () => {
  for (const text of ['所有平台都不发', '全平台都别发', '所有平台都不要发']) {
    const intent = parse(text)
    assert.deepEqual(enabledOf(intent), Object.fromEntries(ALL.map((id) => [id, false])), text)
    assert.deepEqual(intent.unresolved, [], text)
    assert.equal(intent.partial, false, text)
  }
})

test('distributionPlan 兼容旧调用：只返回 enabled/schedule，null 收敛为 false', () => {
  const plan = distributionPlan('发到抖音和B站，明晚19:45', NOW.getTime())
  assert.deepEqual(Object.keys(plan), ALL)
  assert.deepEqual(plan, {
    youtube: { enabled: false, schedule: null },
    douyin: { enabled: true, schedule: SHANGHAI_1945 },
    bilibili: { enabled: true, schedule: SHANGHAI_1945 },
    wechat: { enabled: false, schedule: null },
    xiaohongshu: { enabled: false, schedule: null },
    kuaishou: { enabled: false, schedule: null },
  })

  // 新版产品校准：整条没提时间时默认立即（schedule:null），不再整片关掉。
  const immediate = distributionPlan('发到抖音和B站', NOW.getTime())
  assert.deepEqual(immediate.douyin, { enabled: true, schedule: null })
  assert.deepEqual(immediate.bilibili, { enabled: true, schedule: null })
  assert.equal(immediate.youtube.enabled, false)
  assert.equal(immediate.wechat.enabled, false)

  const only = distributionPlan('只发抖音，明晚', NOW.getTime())
  assert.deepEqual(only.douyin, { enabled: true, schedule: null })
  for (const id of OTHERS) assert.deepEqual(only[id], { enabled: false, schedule: null }, id)

  const excluded = distributionPlan('不要发抖音', NOW.getTime())
  for (const id of ALL) assert.deepEqual(excluded[id], { enabled: false, schedule: null }, id)

  // timezone 可以传对象或字符串。
  const tokyoObject = distributionPlan('明天19:45发到抖音', NOW.getTime(), { timezone: 'Asia/Tokyo' })
  const tokyoString = distributionPlan('明天19:45发到抖音', NOW.getTime(), 'Asia/Tokyo')
  assert.deepEqual(tokyoObject, tokyoString)
  assert.deepEqual(tokyoObject.douyin.schedule, schedule('2026-12-18', '19:45', 'Asia/Tokyo', '+09:00'))

  // 也接受 Date 作为 now。
  const withDate = distributionPlan('发到抖音和B站，明晚19:45', NOW)
  assert.deepEqual(withDate, plan)
})

test('导出别名与 describeIntent 摘要', () => {
  assert.deepEqual(Object.keys(PLATFORM_ALIASES), ALL)
  assert.equal(PLATFORM_ALIASES.bilibili.includes('哔哩哔哩'), true)
  assert.equal(PLATFORM_ALIASES.youtube.includes('油管'), true)
  assert.deepEqual(PLATFORM_ORDER, ALL)
  assert.equal(TZ_OFFSETS['Asia/Shanghai'], 480)

  const intent = parse('把刚做好的视频发到抖音和 B 站，抖音立即，B 站明晚 19:45，这次不带货')
  const summary = describeIntent(intent)
  assert.equal(typeof summary, 'string')
  assert.match(summary, /抖音/)
  assert.match(summary, /立即/)
  assert.match(summary, /B站/)
  assert.match(summary, /19:45/)
  assert.match(summary, /不带货/)
  assert.equal(describeIntent(null), '')
})
