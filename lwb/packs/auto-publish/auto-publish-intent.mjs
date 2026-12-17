/**
 * Natural-language publishing intent, parsed into a reviewable draft.
 *
 * One sentence such as
 *   「把刚做好的视频发到抖音和 B 站，抖音立即，B 站明晚 19:45，这次不带货」
 * has to become a per-platform plan the user can check before anything runs.
 * This module is pure: no filesystem, no network, no model. It only understands
 * the words people actually use for platforms, times and a few one-off switches.
 *
 * Three rules drive every conservative choice here:
 *   1. A time that was said but not understood is NEVER treated as "now".
 *   2. A platform that was not selected is NEVER silently treated as selected.
 *   3. If the WHOLE instruction carries no time clue at all, selected platforms
 *      keep the original Skill's「没说时间=默认立即」habit: schedule null,
 *      scheduleUnresolved false, and notes say so explicitly for the confirm
 *      page. As soon as ANY time clue is present (even one that only covers
 *      another platform), a selected platform without an assigned time stays
 *      unresolved instead — it must not quietly fall back to immediate.
 * Anything still unclear goes to `unresolved` (with a Chinese message the UI can
 * show directly) and `partial` is true.
 *
 * The schedule shape matches `auto-publish-task.mjs` / `auto-publish-constraints.mjs`
 * (`{ date, time, at, timezone, utcOffset }`), and timezone offsets come from the
 * same `TZ_OFFSETS` table used by `scheduleEpoch`.
 */
import { DEFAULT_TIMEZONE, PLATFORM_ORDER, PLATFORMS, TZ_OFFSETS } from './auto-publish-constraints.mjs'

const ALL_IDS = PLATFORM_ORDER
const PLATFORM_NAMES = Object.fromEntries(PLATFORM_ORDER.map((id) => [id, PLATFORMS[id].name]))

/**
 * Aliases shown to callers. Matching also accepts spacing/case variants, e.g.
 * 「B 站」「bilibili」「YouTube」「油管」 and 「微信视频号」.
 */
export const PLATFORM_ALIASES = Object.freeze({
  youtube: Object.freeze(['YouTube', '油管']),
  douyin: Object.freeze(['抖音', 'douyin']),
  bilibili: Object.freeze(['B站', '哔哩哔哩', 'bilibili']),
  wechat: Object.freeze(['视频号', '微信视频号']),
  xiaohongshu: Object.freeze(['小红书', 'xiaohongshu', 'xhs']),
  kuaishou: Object.freeze(['快手', 'kuaishou']),
})

/** Per-platform matching sources; longer alternatives win so 「微信视频号」 is not split. */
const PLATFORM_MATCH_SOURCES = {
  youtube: ['you\\s*tube', '油管'],
  douyin: ['抖音', 'douyin'],
  bilibili: ['bili\\s*bili', '哔哩哔哩', '哔哩', 'b\\s*站', 'bili'],
  wechat: ['微信\\s*视频号', '视频号', 'wechat'],
  xiaohongshu: ['xiaohongshu', '小红书', 'rednote', 'xhs'],
  kuaishou: ['快手', 'kuaishou'],
}

/** Words that mean "all six platforms" without naming them. */
const ALL_GROUP_SRC = String.raw`(?:所有|全部|一切|各个|每个|任何|全)\s*(?:的)?\s*(?:平台|渠道)|六\s*(?:个|大)?\s*(?:平台|渠道)|6\s*个?\s*(?:平台|渠道)`

/** Words that mean "the rest of the platforms". Bare 「其他都发」 is covered too. */
const OTHER_GROUP_SRC = [
  String.raw`(?:其他|其它|其余|剩余|剩下|别的|另外)\s*(?:的)?\s*(?:平台|渠道)`,
  String.raw`(?:其他|其它|其余|剩下|别的)\s*(?:的)?\s*(?:都|全|均|也|同样|一起|一并|全都|全部|通通|统统){1,2}\s*(?:发|发布|投稿|上传|同步|推送|转发|投|推|安排)?`,
  String.raw`(?:其他|其它|其余|剩下|别的)\s*(?:的)?\s*(?:发|发布|投稿|上传|同步|推送|转发|投|推|安排)`,
  String.raw`(?:其他|其它|其余|剩下|别的)\s*(?:的)?\s*(?:都|全|均|也|同样|一起|一并|全都|全部|通通|统统){1,2}`,
  String.raw`(?:其他|其它|其余|剩下|别的)(?=\s*(?:的)?\s*(?:都|全|均|也)?\s*(?:不|别|不要|不用|无需))`,
].join('|')

const ALL_GROUP_RE = new RegExp(ALL_GROUP_SRC, 'giu')
const OTHER_GROUP_RE = new RegExp(OTHER_GROUP_SRC, 'giu')

/** Cues that mean "do not publish to the thing that follows". */
const EXCLUDE_PREFIX_RE = /(?:暂时不要|暂时不|暂时别|暂缓|暂不|先不要|先不|先别|不愿意|不需要|不考虑|不打算|不准备|没打算|没准备|不要|不想|不愿|不用|无需|(?<![分特区别类个级性差告识离])别|(?<!是)不是|并非|取消|去掉|排除|剔除|跳过|略过|不再|勿发|勿|免发|不发布|不投稿|不推送|不上传|不同步|不更新|不发|不投|不推|不传|不放|不送|不在|不往)\s*(?:再|先|去|往|在|把|将|给|对|要)?\s*(?:发(?:布|送|出|到|往|给|视频)?|投(?:稿|放)?|推(?:送|发)?|上传(?:到)?|同步(?:到)?|分享(?:到)?|更新(?:到)?|传到|放到|送到|在|到)?\s*(?:到|至|给|在|往)?\s*$/u

/** Cues after a platform, e.g. 「抖音不发」「B 站先别发」「视频号除外」. */
const EXCLUDE_SUFFIX_RE = /^(?:\s*(?:就|先|暂|暂时|还是|也|都|均|全|全都|全部|一律|一起|先别|暂时别|暂时先|那么|那))*\s*(?:不要|别|不用|无需|不需要|先不|暂不|暂缓|取消|去掉|排除|剔除|跳过|略过|不再|不发布|不投稿|不推送|不传|不上传|不同步|不更新|不发|不投|不推|不放|不送|免了|算了|除外|以外|之外)(?:\s*(?:再)?\s*(?:发(?:布|送|出|到|往|给)?|投(?:稿|放)?|推(?:送|发)?|上传(?:到)?|同步(?:到)?|分享(?:到)?|更新(?:到)?))?\s*(?:了|啦|吧|的|平台|频道|账号)?\s*(?=$|[，,；;。.、!！?？\n\r]|和|与|及|以及|跟|或者|或|然后|接着|还有)/u

/** Pure connectors between platform names — used only for propagation of a negation. */
const PURE_CONNECTOR_RE = /^[\s、,，和与及跟以及还有或者或加+＆&/]*$/u

/** Words that look like a timezone but are ordinary phrases, not a place. */
const NON_TZ_TIME_STEMS = [
  '发布', '定时', '排期', '上传', '视频', '直播', '剪辑', '制作', '审核', '等待', '提前',
  '开始', '结束', '持续', '运行', '处理', '保存', '提交', '执行', '操作', '完成', '准备',
  '需要', '所需', '剩余', '工作', '休息', '空闲', '方便', '合适', '具体', '指定', '当前',
  '现在', '目前', '今天', '明天', '后天', '今晚', '明晚', '昨天', '昨晚', '这个', '那个',
  '哪个', '什么', '多少', '大概', '大约', '预计', '预定', '计划', '希望', '适合', '最佳',
  '黄金', '正常', '平时', '日常', '一般', '第一', '第二', '第三', '几点', '多久', '有些',
  '所有', '上线', '更新', '播放', '观看', '停留', '加载', '响应', '服务', '系统', '修改',
  '调整', '设置', '选择', '确认', '核对', '检查', '安排', '通知', '提醒', '记录', '统计',
  '汇总', '测试', '验证', '下载', '导出', '导入', '转换', '压缩', '渲染', '编码', '合成',
  '有', '没', '没有', '花', '一段', '很长', '多长', '不少', '很多', '一点', '一点点',
  '同样的', '我的', '你的', '他的', '她的', '它的', '我们的', '你们的', '他们的', '自己的',
  '早上', '上午', '中午', '下午', '晚上', '凌晨', '傍晚', '夜里', '周末', '本周', '下周',
  '上周', '按时', '准时', '及时', '临时', '随时', '有时', '有时候', '时候', '睡觉', '吃饭',
  '上班', '下班', '开会', '起床', '运动', '学习', '目标', '本地', '东八', '东九',
]

/** Common unsupported platform names. Anything here yields PLATFORM_UNKNOWN. */
const UNKNOWN_PLATFORMS = [
  '新浪微博', '微信公众号', '今日头条', '西瓜视频', '腾讯视频',
  '微博', '公众号', '微信', '头条号', '头条', '百家号', '知乎', '豆瓣', '优酷', '爱奇艺',
  '搜狐号', '大鱼号', '企鹅号', 'TikTok', 'Twitter', '推特', 'Instagram', 'Facebook',
]

const UNKNOWN_PLATFORM_RE = new RegExp(
  [...new Set(UNKNOWN_PLATFORMS)].sort((a, b) => b.length - a.length)
    .map((name) => (/^[A-Za-z]+$/.test(name) ? `(?<![A-Za-z])${name}(?![A-Za-z])` : name))
    .join('|'),
  'giu',
)

// ---------------------------------------------------------------------------
// Small helpers
// ---------------------------------------------------------------------------

const pad2 = (value) => String(value).padStart(2, '0')

function namesOf(ids) {
  return ALL_IDS.filter((id) => ids.includes(id)).map((id) => PLATFORM_NAMES[id]).join('、')
}

function offsetLabel(minutes) {
  const sign = minutes < 0 ? '-' : '+'
  const abs = Math.abs(minutes)
  return `${sign}${pad2(Math.floor(abs / 60))}:${pad2(abs % 60)}`
}

function normalizeText(input) {
  return String(input ?? '')
    .replace(/[０-９]/gu, (char) => String.fromCharCode(char.charCodeAt(0) - 0xfee0))
    .replace(/：/gu, ':')
    .replace(/[－—]/gu, '-')
    .replace(/／/gu, '/')
    .replace(/[．]/gu, '.')
    .replace(/[\u200b\u200c\u200d\ufeff]/gu, ' ')
}

function splitClauses(norm) {
  const out = []
  const splitRe = /[，,；;。.!！?？\n\r]+|然后|接着|随后/gu
  let cursor = 0
  const push = (from, to) => {
    let start = from
    let end = to
    while (start < end && /\s/u.test(norm[start])) start += 1
    while (end > start && /\s/u.test(norm[end - 1])) end -= 1
    if (end > start) out.push({ start, end, text: norm.slice(start, end) })
  }
  for (const match of norm.matchAll(splitRe)) {
    push(cursor, match.index)
    cursor = match.index + match[0].length
  }
  push(cursor, norm.length)
  return out
}

function clauseIndexOf(clauses, index) {
  for (let i = 0; i < clauses.length; i += 1) {
    if (index >= clauses[i].start && index < clauses[i].end) return i
  }
  return -1
}

function localDate(nowMs, offset) {
  const d = new Date(nowMs + offset * 60_000)
  return {
    year: d.getUTCFullYear(), month: d.getUTCMonth() + 1, day: d.getUTCDate(),
    weekday: d.getUTCDay(), hour: d.getUTCHours(), minute: d.getUTCMinutes(),
  }
}

function daysInMonth(year, month) {
  return new Date(Date.UTC(year, month, 0)).getUTCDate()
}

function isValidDate(year, month, day) {
  return Number.isInteger(year) && Number.isInteger(month) && Number.isInteger(day)
    && month >= 1 && month <= 12 && day >= 1 && day <= daysInMonth(year, month)
}

function dateString(year, month, day) {
  return `${String(year).padStart(4, '0')}-${pad2(month)}-${pad2(day)}`
}

function shiftDate(date, days) {
  const d = new Date(Date.UTC(date.year, date.month - 1, date.day + days))
  return { year: d.getUTCFullYear(), month: d.getUTCMonth() + 1, day: d.getUTCDate() }
}

function dateEpoch(date, hour, minute, offset) {
  return Date.UTC(date.year, date.month - 1, date.day, hour, minute, 0, 0) - offset * 60_000
}

// ---------------------------------------------------------------------------
// Timezone clues
// ---------------------------------------------------------------------------

const KNOWN_TZ_SOURCES = [
  ['Asia/Shanghai', '北京时间|上海时间|中国时间|中国标准时间|北京时区|上海时区|中国时区|东八区'],
  ['Asia/Hong_Kong', '香港时间|香港时区'],
  ['Asia/Taipei', '台北时间|台北时区|台湾时间'],
  ['Asia/Tokyo', '东京时间|东京时区|日本时间|日本标准时间|东九区'],
  ['Asia/Seoul', '首尔时间|首尔时区|韩国时间|韩国标准时间'],
  ['Asia/Singapore', '新加坡时间|新加坡时区'],
  ['UTC', '协调世界时|世界标准时间|格林尼治时间|格林威治时间|格林尼治标准时间|格林威治标准时间'],
  ['Europe/London', '伦敦时间|伦敦时区|英国时间'],
  ['America/New_York', '纽约时间|纽约时区'],
  ['America/Los_Angeles', '洛杉矶时间|洛杉矶时区'],
]

const UNKNOWN_TZ_ABBREVIATIONS = /(?<![A-Za-z])(?:EST|EDT|CST|PST|PDT|CET|CEST|BST|AEST|IST)(?![A-Za-z])/giu
const UNKNOWN_TZ_IANA = /(?<![A-Za-z0-9_])(?:Africa|America|Antarctica|Arctic|Asia|Atlantic|Australia|Europe|Indian|Pacific|Etc|US|Canada)\/[A-Za-z0-9_+\-]+(?:\/[A-Za-z0-9_+\-]+)?/gu
const UNKNOWN_TZ_OFFSET = /(?:UTC|GMT)\s*[+-]\s*\d{1,2}(?::?\d{2})?/giu
const UNKNOWN_TZ_CHINESE = /([\u4e00-\u9fff]{1,6}?)(?:标准)?(?:时间|时区)/gu

function stripTzLead(label) {
  let out = label.trim()
  const leads = ['按照', '根据', '使用', '采用', '换成', '改为', '改成', '调成', '调为', '设为', '设置成', '请按', '请用', '帮我', '给我', '请', '把', '将', '按', '在', '以', '照', '依', '用', '走', '看']
  let changed = true
  while (changed) {
    changed = false
    for (const lead of leads) {
      if (out.startsWith(lead) && out.length > lead.length + 1) {
        out = out.slice(lead.length)
        changed = true
      }
    }
  }
  return out
}

function resolveTimezone(norm, timezoneOption) {
  const spans = []

  const addMatches = (re, timezone) => {
    for (const match of norm.matchAll(re)) spans.push({ start: match.index, end: match.index + match[0].length, timezone })
  }

  for (const [timezone, source] of KNOWN_TZ_SOURCES) addMatches(new RegExp(source, 'gu'), timezone)
  addMatches(/(?<![A-Za-z])UTC(?![A-Za-z])(?!\s*[+-]\s*\d)/giu, 'UTC')
  addMatches(/(?<![A-Za-z])GMT(?![A-Za-z])(?!\s*[+-]\s*\d)/giu, 'UTC')
  addMatches(/(?<![A-Za-z])JST(?![A-Za-z])/giu, 'Asia/Tokyo')
  addMatches(/(?<![A-Za-z])KST(?![A-Za-z])/giu, 'Asia/Seoul')
  for (const key of Object.keys(TZ_OFFSETS)) {
    if (key === 'UTC') continue
    addMatches(new RegExp(key.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&'), 'giu'), key)
  }

  spans.sort((a, b) => a.start - b.start || (b.end - b.start) - (a.end - a.start))
  const accepted = []
  for (const span of spans) {
    if (accepted.some((item) => span.start < item.end && item.start < span.end)) continue
    accepted.push(span)
  }

  // Mask known timezones before looking for unrecognised ones, so 「纽约时间」 is
  // not also reported as an unknown 「XX时间」 phrase.
  const maskedChars = [...norm]
  for (const span of accepted) {
    for (let i = span.start; i < span.end; i += 1) maskedChars[i] = ' '
  }
  const masked = maskedChars.join('')

  const unknown = []
  const unknownSpans = []
  const addUnknown = (label, span) => {
    unknown.push(label)
    unknownSpans.push(span)
  }
  for (const match of masked.matchAll(UNKNOWN_TZ_OFFSET)) addUnknown(match[0].replace(/\s+/gu, ''), { start: match.index, end: match.index + match[0].length })
  for (const match of masked.matchAll(UNKNOWN_TZ_IANA)) addUnknown(match[0], { start: match.index, end: match.index + match[0].length })
  for (const match of masked.matchAll(UNKNOWN_TZ_ABBREVIATIONS)) addUnknown(match[0], { start: match.index, end: match.index + match[0].length })

  const maskedChars2 = [...masked]
  for (const span of unknownSpans) {
    for (let i = span.start; i < span.end; i += 1) maskedChars2[i] = ' '
  }
  for (const match of maskedChars2.join('').matchAll(UNKNOWN_TZ_CHINESE)) {
    const stem = match[1]
    if (!stem) continue
    if (NON_TZ_TIME_STEMS.some((word) => stem.endsWith(word))) continue
    const label = stripTzLead(match[0])
    if (!label || label === '时间' || label === '时区') continue
    addUnknown(label, { start: match.index, end: match.index + match[0].length })
  }

  const keys = [...new Set(accepted.map((item) => item.timezone))]
  const unknownLabels = [...new Set(unknown)]

  if (unknownLabels.length > 0) {
    const labelText = unknownLabels.join('、')
    return {
      resolved: false,
      timezone: DEFAULT_TIMEZONE,
      offset: TZ_OFFSETS[DEFAULT_TIMEZONE],
      explicit: false,
      reason: 'unknown',
      detail: labelText,
      note: `文本提到的时区未识别：${labelText}；没有按默认时区强行解释。`,
      unresolvedMessage: `时区未识别（${labelText}），没有按默认时区强行解释；请改用北京时间、UTC 等已支持的时区。`,
    }
  }
  if (keys.length > 1) {
    return {
      resolved: false,
      timezone: DEFAULT_TIMEZONE,
      offset: TZ_OFFSETS[DEFAULT_TIMEZONE],
      explicit: false,
      reason: 'conflict',
      detail: keys.join('、'),
      note: `文本提到多个时区（${keys.join('、')}），没有按默认时区强行解释。`,
      unresolvedMessage: `文本里出现了多个时区（${keys.join('、')}），无法确定按哪个解释；请只保留一个时区。`,
    }
  }
  if (keys.length === 1) {
    const timezone = keys[0]
    const offset = TZ_OFFSETS[timezone]
    return {
      resolved: true,
      timezone,
      offset,
      explicit: true,
      reason: 'text',
      detail: timezone,
      note: `按文本中的 ${timezone} 时区解释（UTC${offsetLabel(offset)}）。`,
    }
  }

  const given = typeof timezoneOption === 'string' && timezoneOption.trim() ? timezoneOption.trim() : DEFAULT_TIMEZONE
  if (Number.isInteger(TZ_OFFSETS[given])) {
    const offset = TZ_OFFSETS[given]
    return {
      resolved: true,
      timezone: given,
      offset,
      explicit: false,
      reason: 'assumed',
      detail: given,
      note: `未说明时区，按 ${given} 解释（UTC${offsetLabel(offset)}）。`,
    }
  }
  return {
    resolved: false,
    timezone: DEFAULT_TIMEZONE,
    offset: TZ_OFFSETS[DEFAULT_TIMEZONE],
    explicit: false,
    reason: 'invalid-option',
    detail: given,
    note: `传入的时区「${given}」不在支持列表，无法确定 UTC 偏移；没有按默认时区强行解释。`,
    unresolvedMessage: `传入的时区「${given}」不在支持列表（支持：${Object.keys(TZ_OFFSETS).join('、')}），无法确定 UTC 偏移。`,
  }
}

// ---------------------------------------------------------------------------
// Time phrases (dates, periods, clocks, immediacy, vague words)
// ---------------------------------------------------------------------------

const PERIOD_SRC = String.raw`凌晨|清晨|早上|早晨|上午|中午|午后|下午|傍晚|晚上|晚间|夜间|夜里|深夜|半夜|晚(?=\s*(?:\d|[零〇一二两三四五六七八九十]))|早(?=\s*(?:\d|[零〇一二两三四五六七八九十]))`

const DATE_SRC = String.raw`(?<!\d)(?:\d{4}\s*[-/年]\s*\d{1,2}\s*[-/月]\s*\d{1,2}\s*[日号]?|\d{1,2}\s*月\s*\d{1,2}\s*[日号]?|大后天|后天|后日|后晚|明天|明日|明晚|明早|今天|今日|今晚|今早|昨天|昨日|昨晚|前天|前晚|(?:下下|下|本|这|上)?(?:周|星期|礼拜)\s*[一二三四五六日天1-7])`

const CLOCK_SRC = String.raw`(?<![\d:])\d{1,2}\s*:\s*\d{2}\s*(?:am|pm)(?![a-z])|(?<![\d:])\d{1,2}\s*(?:am|pm)(?![a-z])|(?<![\d:])\d{1,2}\s*:\s*\d{2}(?!\d)|(?<!\d)\d{1,2}\s*点(?:\s*(?:半|一刻|三刻|整|\d{1,2}\s*分?|[零〇一二两三四五六七八九十]{1,3}\s*分?))?(?:\s*钟)?|(?<![\d])[零〇一二两三四五六七八九十]{1,3}\s*点(?:\s*(?:半|一刻|三刻|整|\d{1,2}\s*分?|[零〇一二两三四五六七八九十]{1,3}\s*分?))?(?:\s*钟)?`

const SEP_SRC = String.raw`\s*的?\s*`

// Wrap every piece: the source constants contain top-level `|` alternations,
// and concatenating them without a group would attach the prefix to only the
// first (or last) branch.
const D = `(?:${DATE_SRC})`
const P = `(?:${PERIOD_SRC})`
const C = `(?:${CLOCK_SRC})`
const TIME_PHRASE_RE = new RegExp([
  `${D}${SEP_SRC}(?:${P}${SEP_SRC})?${C}`,
  `${D}${SEP_SRC}${P}`,
  D,
  `${P}${SEP_SRC}${C}`,
  P,
  C,
].join('|'), 'giu')

const DATE_ISO_RE = /^(\d{4})\s*[-/年]\s*(\d{1,2})\s*[-/月]\s*(\d{1,2})\s*[日号]?/u
const DATE_MONTH_DAY_RE = /^(\d{1,2})\s*月\s*(\d{1,2})\s*[日号]?/u
const DATE_WEEKDAY_RE = /^(下下|下|本|这|上)?(?:周|星期|礼拜)\s*([一二三四五六日天1-7])/u
const DATE_REL_RE = /^(大后天|后天|后日|后晚|明天|明日|明晚|明早|今天|今日|今晚|今早|昨天|昨日|昨晚|前天|前晚)/u
const PERIOD_ANCHORED_RE = new RegExp(`^(?:${PERIOD_SRC})`, 'u')
const CLOCK_ANCHORED_RE = new RegExp(`^(?:${CLOCK_SRC})`, 'iu')

const REL_DAYS = {
  大后天: { offset: 3, period: null },
  后天: { offset: 2, period: null },
  后日: { offset: 2, period: null },
  后晚: { offset: 2, period: 'evening' },
  明天: { offset: 1, period: null },
  明日: { offset: 1, period: null },
  明晚: { offset: 1, period: 'evening' },
  明早: { offset: 1, period: 'morning' },
  今天: { offset: 0, period: null },
  今日: { offset: 0, period: null },
  今晚: { offset: 0, period: 'evening' },
  今早: { offset: 0, period: 'morning' },
  昨天: { offset: -1, period: null },
  昨日: { offset: -1, period: null },
  昨晚: { offset: -1, period: 'evening' },
  前天: { offset: -2, period: null },
  前晚: { offset: -2, period: 'evening' },
}

const WEEKDAY_NUMBERS = { 一: 1, 二: 2, 三: 3, 四: 4, 五: 5, 六: 6, 日: 7, 天: 7, 1: 1, 2: 2, 3: 3, 4: 4, 5: 5, 6: 6, 7: 7 }

const IMMEDIATE_RE = /立即|立刻|马上|即刻|现在|眼下|当下|实时|直接发(?:布)?/gu
const VAGUE_RE = /(?:尽快|尽早|提前(?:一点|一些|些)?|有空(?:的)?(?:时候|时间)?|抽空|方便(?:的)?(?:时候|时间)?|看情况|待定|稍后|稍等|等会(?:儿)?|等一会儿|一会儿|回头|改天|过几天|过两天|过些天|下次|择期|择日|晚点|晚些|晚一点|早一点|快一点|慢一点|早点|快点|有时间|没时间)|(?:(?<=\d)|(?<=[点时天日号周]))(?:以后|之后|之前|以前|过后)/gu
const RECURRENCE_RE = /(?:每天|每日|每晚|每周|每星期|每礼拜|天天|隔天|隔日|定期|周期性|按周|按月|每隔[一二两三四五六七八九十\d]+天)/gu

const APPROX_BEFORE_RE = /(?:大概|大约|差不多|约莫|左右|前后|上下|(?<!预)约(?:在)?)\s*$/u
const APPROX_AFTER_RE = /^\s*(?:左右|前后|上下|大概|大约|差不多)/u
const ONE_OF_BEFORE_RE = /(?:另?一个|1个)\s*$/u

const CN_DIGITS = { 零: 0, 〇: 0, 一: 1, 二: 2, 两: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9 }

function chineseNumber(value) {
  const text = String(value)
  if (!text) return null
  if (text.includes('十')) {
    const [tensPart, onesPart] = text.split('十')
    const tens = tensPart === '' ? 1 : CN_DIGITS[tensPart]
    const ones = onesPart === '' ? 0 : CN_DIGITS[onesPart]
    if (tens === undefined || ones === undefined) return null
    return tens * 10 + ones
  }
  let number = 0
  for (const char of text) {
    if (CN_DIGITS[char] === undefined) return null
    number = number * 10 + CN_DIGITS[char]
  }
  return number
}

function periodCategory(word) {
  if (!word) return null
  if (/凌晨|半夜/u.test(word)) return 'early'
  if (/清晨|早上|早晨|上午|早/u.test(word)) return 'morning'
  if (/中午/u.test(word)) return 'noon'
  if (/午后|下午/u.test(word)) return 'afternoon'
  if (/傍晚|晚上|晚间|夜间|夜里|深夜|晚/u.test(word)) return 'evening'
  return null
}

function applyPeriod(clock, period) {
  if (!clock || clock.invalid) return { hour: null, minute: null, dayShift: 0 }
  let hour = clock.hour
  const minute = clock.minute
  let dayShift = 0
  if (clock.fixed || !period) return { hour, minute, dayShift }
  if (period === 'afternoon') {
    if (hour >= 1 && hour < 12) hour += 12
  } else if (period === 'noon') {
    if (hour >= 1 && hour < 6) hour += 12
  } else if (period === 'evening') {
    if (hour === 12 || hour === 0) {
      hour = 0
      dayShift = 1
    } else if (hour >= 1 && hour <= 5) {
      dayShift = 1
    } else if (hour >= 6 && hour < 12) {
      hour += 12
    }
  } else if (period === 'early') {
    if (hour === 12) hour = 0
  }
  return { hour, minute, dayShift }
}

function parseClockText(raw) {
  const text = raw.trim().replace(/\s*钟$/u, '').trim()
  const ampmMatch = text.match(/^(\d{1,2})\s*:\s*(\d{2})\s*(am|pm)$/iu) || text.match(/^(\d{1,2})\s*(am|pm)$/iu)
  if (ampmMatch) {
    let hour = Number(ampmMatch[1])
    const minute = ampmMatch.length === 4 ? Number(ampmMatch[2]) : 0
    const suffix = String(ampmMatch[ampmMatch.length - 1]).toLowerCase()
    if (suffix === 'am' && hour === 12) hour = 0
    if (suffix === 'pm' && hour < 12) hour += 12
    if (hour < 0 || hour > 23 || minute < 0 || minute > 59) return { invalid: true, raw }
    return { hour, minute, fixed: true }
  }
  const colonMatch = text.match(/^(\d{1,2})\s*:\s*(\d{2})$/u)
  if (colonMatch) {
    const hour = Number(colonMatch[1])
    const minute = Number(colonMatch[2])
    if (hour > 23 || minute > 59) return { invalid: true, raw }
    return { hour, minute }
  }
  const dotted = text.match(/^(\d{1,2}|[零〇一二两三四五六七八九十]{1,3})\s*点\s*(?:(半|一刻|三刻|整)|(\d{1,2}|[零〇一二两三四五六七八九十]{1,3})\s*分?)?$/u)
  if (dotted) {
    const hour = /^\d+$/u.test(dotted[1]) ? Number(dotted[1]) : chineseNumber(dotted[1])
    let minute = 0
    if (dotted[2] === '半') minute = 30
    else if (dotted[2] === '一刻') minute = 15
    else if (dotted[2] === '三刻') minute = 45
    else if (dotted[3]) minute = /^\d+$/u.test(dotted[3]) ? Number(dotted[3]) : chineseNumber(dotted[3])
    if (hour === null || minute === null || hour < 0 || hour > 23 || minute < 0 || minute > 59) return { invalid: true, raw }
    return { hour, minute }
  }
  return { invalid: true, raw }
}

function looksLikeCountNotClock(norm, start, end, raw) {
  const compact = raw.replace(/\s+/gu, '')
  if (!/^(?:\d{1,2}|[零〇一二两三四五六七八九十]{1,3})点(?:钟)?$/u.test(compact)) return false
  const before = norm.slice(Math.max(0, start - 2), start)
  const after = norm.slice(end, end + 4)
  if (/[第有这那哪另]$/u.test(before)) return true
  if (/^(?:建议|意见|理由|内容|要求|注意|事项|方法|步骤|技巧|经验|干货|原则|重点|清单|问题|原因|优势|好处|区别|地方)/u.test(after)) return true
  if (/^一点/u.test(compact) && /[快慢早晚好差有多再这那前]/u.test(before)) return true
  if (/^一点/u.test(compact) && /^[点儿]/u.test(after)) return true
  return false
}

function looksLikeAspectRatio(norm, start, end) {
  const raw = norm.slice(start, end).replace(/\s+/gu, '')
  if (!/^(?:0?9):16$/u.test(raw)) return false
  const around = norm.slice(Math.max(0, start - 8), Math.min(norm.length, end + 8))
  return /封面|画幅|比例|竖屏|横屏|尺寸|宽高|分辨率|像素/u.test(around)
}

function readDateAndPeriod(raw) {
  let rest = raw
  let date = null
  let period = null

  const iso = rest.match(DATE_ISO_RE)
  if (iso) {
    const year = Number(iso[1])
    const month = Number(iso[2])
    const day = Number(iso[3])
    date = isValidDate(year, month, day)
      ? { type: 'ymd', year, month, day }
      : { type: 'invalid', raw: iso[0], text: iso[0] }
    rest = rest.slice(iso[0].length)
  } else {
    const monthDay = rest.match(DATE_MONTH_DAY_RE)
    if (monthDay) {
      const month = Number(monthDay[1])
      const day = Number(monthDay[2])
      date = month >= 1 && month <= 12 && day >= 1 && day <= 31
        ? { type: 'monthDay', month, day }
        : { type: 'invalid', raw: monthDay[0], text: monthDay[0] }
      rest = rest.slice(monthDay[0].length)
    } else {
      const weekday = rest.match(DATE_WEEKDAY_RE)
      if (weekday) {
        date = { type: 'weekday', prefix: weekday[1] || '', weekday: WEEKDAY_NUMBERS[weekday[2]] }
        rest = rest.slice(weekday[0].length)
      } else {
        const rel = rest.match(DATE_REL_RE)
        if (rel) {
          const info = REL_DAYS[rel[1]]
          date = { type: 'relative', offset: info.offset }
          period = info.period
          rest = rest.slice(rel[0].length)
        }
      }
    }
  }

  rest = rest.replace(/^\s*的?\s*/u, '')
  const periodMatch = rest.match(PERIOD_ANCHORED_RE)
  if (periodMatch) {
    period = periodCategory(periodMatch[0]) || period
    rest = rest.slice(periodMatch[0].length).replace(/^\s*的?\s*/u, '')
  }
  return { date, period, rest }
}

function parseTimeClue(raw, norm, start) {
  const end = start + raw.length
  const { date, period, rest } = readDateAndPeriod(raw)
  let clock = null
  const clockMatch = rest.match(CLOCK_ANCHORED_RE)
  if (clockMatch) clock = parseClockText(clockMatch[0])

  const before = norm.slice(Math.max(0, start - 5), start)
  const after = norm.slice(end, Math.min(norm.length, end + 5))
  const approximate = APPROX_BEFORE_RE.test(before) || APPROX_AFTER_RE.test(after)
  const oneOf = ONE_OF_BEFORE_RE.test(before)

  return {
    kind: 'time',
    start,
    end,
    raw,
    date,
    period,
    clock,
    approximate,
    oneOf,
  }
}

function scanTimeClues(norm) {
  const clues = []
  const occupied = []
  const overlaps = (start, end) => occupied.some(([s, e]) => start < e && s < end)

  for (const match of norm.matchAll(TIME_PHRASE_RE)) {
    const raw = match[0]
    if (!raw || !raw.trim()) continue
    const start = match.index
    const end = start + raw.length
    if (/晚一点|早一点/u.test(raw)) continue // 「晚一点/早一点」是模糊说法，不是 1 点
    if (looksLikeCountNotClock(norm, start, end, raw)) continue
    if (looksLikeAspectRatio(norm, start, end)) continue
    const clue = parseTimeClue(raw, norm, start)
    clues.push(clue)
    occupied.push([start, end])
  }

  for (const match of norm.matchAll(IMMEDIATE_RE)) {
    const start = match.index
    const end = start + match[0].length
    if (overlaps(start, end)) continue
    clues.push({ kind: 'immediate', start, end, raw: match[0], approximate: false, oneOf: false })
    occupied.push([start, end])
  }

  for (const match of norm.matchAll(RECURRENCE_RE)) {
    const start = match.index
    const end = start + match[0].length
    if (overlaps(start, end)) continue
    clues.push({ kind: 'recurrence', start, end, raw: match[0], approximate: false, oneOf: false })
    occupied.push([start, end])
  }

  for (const match of norm.matchAll(VAGUE_RE)) {
    const start = match.index
    const end = start + match[0].length
    if (overlaps(start, end)) continue
    clues.push({ kind: 'vague', start, end, raw: match[0], approximate: false, oneOf: false })
    occupied.push([start, end])
  }

  clues.sort((a, b) => a.start - b.start || (b.end - b.start) - (a.end - a.start))
  return clues
}

function isModifierOnly(clue) {
  return clue.kind === 'time' && !clue.clock && !clue.approximate && clue.date?.type !== 'invalid' && Boolean(clue.date || clue.period)
}

function isClockOnly(clue) {
  return clue.kind === 'time' && clue.clock && !clue.clock.invalid && !clue.date
}

/**
 * 「今天，19:45发抖音」 and 「今天发抖音，19:45」 mean the same thing. If the text
 * has exactly one date/period-only clue and at least one clock without a date,
 * lend that date/period to the clock(s). Multiple date-only clues are ambiguous,
 * so they are left alone.
 */
function mergeModifierClues(clues) {
  const modifierIndexes = clues.map((clue, index) => (isModifierOnly(clue) ? index : -1)).filter((index) => index >= 0)
  const clockIndexes = clues.map((clue, index) => (isClockOnly(clue) ? index : -1)).filter((index) => index >= 0)
  if (modifierIndexes.length !== 1 || clockIndexes.length === 0) return clues
  const modifier = clues[modifierIndexes[0]]
  return clues.flatMap((clue, index) => {
    if (index === modifierIndexes[0]) return []
    if (!clockIndexes.includes(index)) return [clue]
    return [{
      ...clue,
      date: clue.date ?? modifier.date,
      period: clue.period ?? modifier.period,
      approximate: Boolean(clue.approximate || modifier.approximate),
      oneOf: Boolean(clue.oneOf || modifier.oneOf),
      raw: `${modifier.raw}${clue.raw}`,
    }]
  })
}

function resolveClue(clue, ctx) {
  if (clue.kind === 'immediate') return { ...clue, key: 'immediate', immediate: true }
  if (clue.kind === 'vague') return { ...clue, key: 'vague', vague: true }
  if (clue.kind === 'recurrence') return { ...clue, key: 'recurrence', recurrence: true }

  const today = localDate(ctx.nowMs, ctx.offset)
  const todayStr = dateString(today.year, today.month, today.day)

  const applied = applyPeriod(clue.clock, clue.period)
  const time = clue.clock && !clue.clock.invalid && applied.hour !== null
    ? `${pad2(applied.hour)}:${pad2(applied.minute)}`
    : null
  const dayShift = applied.dayShift
  const clockInvalid = Boolean(clue.clock?.invalid)
  let date = null
  let dateInvalid = false

  if (clue.date?.type === 'invalid') {
    dateInvalid = true
  } else if (clue.date?.type === 'ymd') {
    if (!isValidDate(clue.date.year, clue.date.month, clue.date.day)) dateInvalid = true
    else {
      const shifted = shiftDate(clue.date, dayShift)
      date = dateString(shifted.year, shifted.month, shifted.day)
    }
  } else if (clue.date?.type === 'relative') {
    const shifted = shiftDate(today, clue.date.offset + dayShift)
    date = dateString(shifted.year, shifted.month, shifted.day)
  } else if (clue.date?.type === 'weekday') {
    const wdToday = today.weekday === 0 ? 7 : today.weekday
    const target = clue.date.weekday
    let delta
    if (clue.date.prefix === '下下') delta = 14 - wdToday + target
    else if (clue.date.prefix === '下') delta = 7 - wdToday + target
    else if (clue.date.prefix === '上') delta = target - wdToday - 7
    else if (clue.date.prefix === '本' || clue.date.prefix === '这') delta = target - wdToday
    else delta = (target - wdToday + 7) % 7
    const shifted = shiftDate(today, delta + dayShift)
    date = dateString(shifted.year, shifted.month, shifted.day)
  } else if (clue.date?.type === 'monthDay') {
    const { month, day } = clue.date
    const hour = applied.hour
    const minute = applied.minute
    for (let year = today.year; year <= today.year + 8; year += 1) {
      if (!isValidDate(year, month, day)) continue
      const candidate = { year, month, day }
      const shifted = shiftDate(candidate, dayShift)
      if (time !== null && hour !== null) {
        if (dateEpoch(shifted, hour, minute, ctx.offset) >= ctx.nowMs) {
          date = dateString(shifted.year, shifted.month, shifted.day)
          break
        }
      } else if (dateString(shifted.year, shifted.month, shifted.day) >= todayStr) {
        date = dateString(shifted.year, shifted.month, shifted.day)
        break
      }
    }
    if (!date) dateInvalid = true
  }

  let key
  if (clue.approximate) key = `approximate:${clue.raw}`
  else if (clockInvalid) key = `badclock:${clue.raw}`
  else if (dateInvalid) key = `baddate:${clue.raw}`
  else if (date && time) key = `at:${date}T${time}`
  else if (date) key = `date:${date}`
  else if (time) key = `time:${time}`
  else key = `none:${clue.raw}`

  return {
    ...clue,
    immediate: false,
    date,
    time,
    dateInvalid,
    clockInvalid,
    approximate: Boolean(clue.approximate),
    key,
  }
}

// ---------------------------------------------------------------------------
// Platform scanning and selection
// ---------------------------------------------------------------------------

function aliasPattern(source) {
  let out = source
  if (/^[a-z]/iu.test(source)) out = `(?<![a-z0-9])${out}`
  if (/[a-z]$/iu.test(source)) out = `${out}(?![a-z0-9])`
  return out
}

function scanPlatformMentions(norm) {
  const candidates = []
  for (const id of ALL_IDS) {
    const source = [...PLATFORM_MATCH_SOURCES[id]]
      .sort((a, b) => b.replace(/\\s\*/gu, '').length - a.replace(/\\s\*/gu, '').length)
      .map(aliasPattern)
      .join('|')
    for (const match of norm.matchAll(new RegExp(source, 'giu'))) {
      candidates.push({ kind: 'platform', id, start: match.index, end: match.index + match[0].length })
    }
  }
  candidates.sort((a, b) => a.start - b.start || (b.end - b.start) - (a.end - a.start) || ALL_IDS.indexOf(a.id) - ALL_IDS.indexOf(b.id))
  const accepted = []
  for (const candidate of candidates) {
    if (accepted.some((item) => candidate.start < item.end && item.start < candidate.end)) continue
    accepted.push(candidate)
  }
  return accepted
}

function scanGroupMentions(norm) {
  const out = []
  for (const match of norm.matchAll(ALL_GROUP_RE)) {
    out.push({ kind: 'all', start: match.index, end: match.index + match[0].length })
  }
  for (const match of norm.matchAll(OTHER_GROUP_RE)) {
    out.push({ kind: 'other', start: match.index, end: match.index + match[0].length })
  }
  out.sort((a, b) => a.start - b.start || (b.end - b.start) - (a.end - a.start))
  return out
}

function isLocalExcluded(norm, clause, token) {
  if (!clause) return false
  const prefix = norm.slice(clause.start, token.start)
  const suffix = norm.slice(token.end, clause.end)
  if (EXCLUDE_PREFIX_RE.test(prefix)) return true
  if (/^\s*(?:以外|之外|除外)/u.test(suffix)) return true
  if (EXCLUDE_SUFFIX_RE.test(suffix)) return true
  return false
}

/**
 * Decide which platforms the text positively selects.
 *
 * The important asymmetry is deliberate: naming one platform makes the other
 * five "unselected" (false); merely excluding one platform leaves the rest
 * `null` (unresolved) because we do not know whether the user wants them.
 */
function analyzePlatforms(norm, clauses) {
  const platformTokens = scanPlatformMentions(norm)
  const groupTokens = scanGroupMentions(norm)
  const allTokens = [...platformTokens, ...groupTokens].sort((a, b) => a.start - b.start || (b.end - b.start) - (a.end - a.start))
  const clauseOf = (index) => clauses[clauseIndexOf(clauses, index)] || null

  // --- 「除了 X」「除 X 外」 -------------------------------------------------
  const excepts = []
  const exceptCueRe = /(?<![不])除(?:了)?/gu
  for (const match of norm.matchAll(exceptCueRe)) {
    const clause = clauseOf(match.index)
    if (!clause) continue
    let pos = match.index + match[0].length
    const skipSpace = () => {
      while (pos < clause.end && /\s/u.test(norm[pos])) pos += 1
    }
    skipSpace()
    const at = (p) => platformTokens.find((token) => token.start === p)
    let token = at(pos)
    if (!token) continue
    const ids = []
    while (token) {
      if (!ids.includes(token.id)) ids.push(token.id)
      pos = token.end
      skipSpace()
      const rest = norm.slice(pos)
      const conn = rest.match(/^(?:以及|还有|和|与|及|跟|、|\/|＋|\+|加|&|and)\s*/iu)
      if (!conn) break
      const nextPos = pos + conn[0].length
      let look = nextPos
      while (look < clause.end && /\s/u.test(norm[look])) look += 1
      const nextToken = at(look)
      if (!nextToken) break
      pos = look
      token = nextToken
    }
    const after = norm.slice(pos, clause.end)
    const exceptOnly = /^\s*(?:以外|之外|外)?\s*(?:都|全|均|也|全部|全都|一律)?\s*(?:不|别|勿|不要|不用|无需)/u.test(after)
    const strong = /^\s*(?:以外|之外|外)?\s*(?:都|全|均|也|全部|全都|一律)?\s*(?:发|发布|投稿|上传|同步|推送|转发|送|安排)/u.test(after)
    excepts.push({ ids, start: match.index, end: pos, exceptOnly, strong })
  }

  // --- 「只发 X」「仅发 X」 --------------------------------------------------
  const notOnlyCues = []
  const notOnlyPlatforms = new Set()
  const notOnlyGapRe = /^(?:[\s的是发到给在往投向也还要包括含以及和与跟加至作做开始发布投稿推送上传同步分享更新只仅])*$/u
  for (const match of norm.matchAll(/(?:不(?:只|仅|止|光|单)|不限于|不局限于)(?:仅)?/gu)) {
    const clause = clauseOf(match.index)
    if (!clause) continue
    const candidates = [...platformTokens, ...groupTokens]
      .filter((token) => token.start >= match.index + match[0].length && token.start < clause.end)
      .sort((a, b) => a.start - b.start)
    for (const token of candidates) {
      const gap = norm.slice(match.index + match[0].length, token.start)
      if (gap.length > 10 || !notOnlyGapRe.test(gap)) continue
      notOnlyCues.push({ start: match.index, end: match.index + match[0].length, token })
      if (token.kind === 'platform') notOnlyPlatforms.add(token.id)
      break
    }
  }

  const onlyMarkers = []
  const onlyNamed = new Set()
  let onlyAll = false
  let onlyOther = false
  const onlyGapRe = /^(?:[\s发到给在往投推送上传同步分享更新保留选要至于至只仅和与及跟、还有加+＆&])*$/u
  const notOnlySpans = notOnlyCues.map((cue) => [cue.start, cue.end])
  for (const match of norm.matchAll(/仅仅|单独|只|仅/gu)) {
    if (notOnlySpans.some(([start, end]) => match.index >= start && match.index < end)) continue
    if (match.index > 0 && norm[match.index - 1] === '不') continue
    const clause = clauseOf(match.index)
    if (!clause) continue
    const candidates = [...platformTokens, ...groupTokens]
      .filter((token) => token.start >= match.index + match[0].length && token.start < clause.end)
      .sort((a, b) => a.start - b.start)
    let target = null
    for (const token of candidates) {
      const gap = norm.slice(match.index + match[0].length, token.start)
      if (gap.length > 8 || !onlyGapRe.test(gap)) continue
      target = token
      break
    }
    if (!target) continue
    onlyMarkers.push({ start: match.index, end: match.index + match[0].length, token: target })
    if (target.kind === 'all') {
      onlyAll = true
      continue
    }
    if (target.kind === 'other') {
      onlyOther = true
      continue
    }
    onlyNamed.add(target.id)
    // 「只发抖音和B站」: continue through nearby platform names joined by connectors.
    let currentEnd = target.end
    for (const token of platformTokens) {
      if (token.start < currentEnd || token.start >= clause.end) continue
      const gap = norm.slice(currentEnd, token.start)
      if (!PURE_CONNECTOR_RE.test(gap)) break
      onlyNamed.add(token.id)
      currentEnd = token.end
    }
  }

  // --- unrecognised platforms (微博 etc.) -----------------------------------
  const knownSpans = [...platformTokens, ...groupTokens].map((token) => [token.start, token.end])
  const unknownPlatformSpans = []
  const unknownPlatformLabels = []
  for (const match of norm.matchAll(UNKNOWN_PLATFORM_RE)) {
    const start = match.index
    const end = start + match[0].length
    if (knownSpans.some(([s, e]) => start < e && s < end)) continue
    const clause = clauseOf(start)
    const hasVerb = clause ? /发|发布|投稿|上传|同步|推送|转发|投到|分发/u.test(clause.text) : false
    const nearPlatform = clause ? [...platformTokens, ...groupTokens].some((token) => token.start >= clause.start && token.start < clause.end) : false
    const noKnownPlatforms = platformTokens.length === 0 && groupTokens.length === 0
    if (hasVerb || nearPlatform || noKnownPlatforms) {
      unknownPlatformLabels.push(match[0])
      unknownPlatformSpans.push([start, end])
    }
  }
  const unknownLabels = [...new Set(unknownPlatformLabels)]

  // --- local exclusion cues on every platform / group token ----------------
  for (const token of allTokens) {
    token.baseExcluded = isLocalExcluded(norm, clauseOf(token.start), token)
  }

  const propagate = ({ clearExcept, excludeExcept }) => {
    const flags = new Map()
    for (const token of allTokens) flags.set(token, Boolean(token.baseExcluded))
    for (const token of platformTokens) {
      if (token.id && clearExcept?.has(token.id)) flags.set(token, false)
      if (token.id && excludeExcept?.has(token.id)) flags.set(token, true)
    }
    const perClause = new Map()
    for (const token of allTokens) {
      const index = clauseIndexOf(clauses, token.start)
      if (!perClause.has(index)) perClause.set(index, [])
      perClause.get(index).push(token)
    }
    for (const list of perClause.values()) {
      list.sort((a, b) => a.start - b.start)
      let changed = true
      while (changed) {
        changed = false
        for (let i = 0; i < list.length; i += 1) {
          if (!flags.get(list[i])) continue
          if (i > 0 && !flags.get(list[i - 1]) && PURE_CONNECTOR_RE.test(norm.slice(list[i - 1].end, list[i].start))) {
            flags.set(list[i - 1], true)
            changed = true
          }
          if (i + 1 < list.length && !flags.get(list[i + 1]) && PURE_CONNECTOR_RE.test(norm.slice(list[i].end, list[i + 1].start))) {
            flags.set(list[i + 1], true)
            changed = true
          }
        }
      }
    }
    return flags
  }

  const exceptIdsAll = new Set(excepts.flatMap((item) => item.ids))
  const hasExcept = excepts.length > 0
  const exceptOnly = excepts.some((item) => item.exceptOnly)
  const exceptStrong = excepts.some((item) => item.strong)

  // First pass: local cues tell us whether 「其他平台不发」 or 「全平台不发」 is present.
  let flags = propagate({ clearExcept: null, excludeExcept: null })
  const excludedOf = (map, kind) => allTokens.filter((token) => token.kind === kind)
  const groupState = (map, kind) => {
    const tokens = excludedOf(map, kind)
    if (tokens.length === 0) return { positive: false, excluded: false }
    const positive = tokens.some((token) => !map.get(token))
    const excluded = tokens.some((token) => map.get(token))
    return { positive, excluded: excluded && !positive }
  }
  const firstOther = groupState(flags, 'other')
  const firstAll = groupState(flags, 'all')

  // 「除了抖音，其他平台不发」 / 「全平台不发，除了抖音」: the exception becomes
  // the only selected side, so it must not also be marked excluded.
  const clearExcept = exceptOnly || (hasExcept && (firstOther.excluded || firstAll.excluded)) ? exceptIdsAll : null
  const excludeExcept = exceptOnly || (hasExcept && (firstOther.excluded || firstAll.excluded)) ? null : exceptIdsAll
  flags = propagate({ clearExcept, excludeExcept })

  for (const token of allTokens) token.excluded = Boolean(flags.get(token))

  const allGroup = groupState(flags, 'all')
  const otherGroup = groupState(flags, 'other')
  const allPositive = allGroup.positive
  const allExcluded = allGroup.excluded
  const otherPositive = otherGroup.positive
  const otherExcluded = otherGroup.excluded

  const excludedIds = new Set(platformTokens.filter((token) => token.excluded).map((token) => token.id))
  const namedSetAll = new Set(platformTokens.map((token) => token.id))
  const explicitPositiveNamed = new Set([...namedSetAll].filter((id) => !excludedIds.has(id)))
  for (const id of notOnlyPlatforms) if (!excludedIds.has(id)) explicitPositiveNamed.add(id)

  const anchor = new Set([...namedSetAll, ...exceptIdsAll])
  const otherTokens = allTokens.filter((token) => token.kind === 'other')
  const allTokensList = allTokens.filter((token) => token.kind === 'all')

  const otherSet = new Set()
  if (anchor.size > 0) {
    for (const id of ALL_IDS) {
      if (!anchor.has(id) || notOnlyPlatforms.has(id)) {
        if (!excludedIds.has(id)) otherSet.add(id)
      }
    }
  }

  const onlyActive = onlyMarkers.length > 0 || exceptOnly
  const onlySet = new Set()
  if (onlyActive) {
    if (exceptOnly) for (const item of excepts) if (item.exceptOnly) for (const id of item.ids) onlySet.add(id)
    for (const id of onlyNamed) onlySet.add(id)
    if (onlyAll) for (const id of ALL_IDS) onlySet.add(id)
    if (onlyOther) for (const id of otherSet) onlySet.add(id)
  }
  const notOnlyActive = notOnlyCues.length > 0 && notOnlyPlatforms.size > 0

  // --- selection ------------------------------------------------------------
  const selected = new Set()
  let complete = false
  let selectionIssueKind = null

  if (allExcluded && !onlyActive) {
    if (hasExcept) for (const id of exceptIdsAll) selected.add(id)
    complete = true
  } else if (onlyActive) {
    const outsideNamed = [...explicitPositiveNamed].filter((id) => !onlySet.has(id))
    const conflict = (!onlyAll && allPositive)
      || (!onlyOther && otherPositive)
      || outsideNamed.length > 0
      || (hasExcept && !exceptOnly && (exceptStrong || explicitPositiveNamed.size === 0))
    for (const id of onlySet) selected.add(id)
    if (onlySet.size === 0) {
      complete = false
      selectionIssueKind = 'NO_SELECTION'
    } else if (conflict) {
      complete = false
      selectionIssueKind = 'ONLY_CONFLICT'
    } else {
      complete = true
    }
  } else if (allPositive) {
    for (const id of ALL_IDS) if (!excludedIds.has(id)) selected.add(id)
    complete = true
  } else if (otherPositive) {
    if (anchor.size > 0) {
      for (const id of otherSet) selected.add(id)
      for (const id of explicitPositiveNamed) selected.add(id)
      complete = true
    } else {
      complete = false
      selectionIssueKind = 'OTHER_NO_ANCHOR'
    }
  } else if (otherExcluded && anchor.size > 0) {
    if (hasExcept) {
      for (const id of exceptIdsAll) selected.add(id)
    } else {
      for (const id of anchor) if (!excludedIds.has(id)) selected.add(id)
    }
    complete = true
  } else if (otherExcluded) {
    complete = false
    selectionIssueKind = 'OTHER_NO_ANCHOR'
  } else if (hasExcept) {
    if (exceptStrong || explicitPositiveNamed.size === 0) {
      for (const id of ALL_IDS) if (!excludedIds.has(id)) selected.add(id)
      complete = true
    } else {
      for (const id of explicitPositiveNamed) selected.add(id)
      const remaining = ALL_IDS.filter((id) => !selected.has(id) && !excludedIds.has(id))
      complete = remaining.length === 0
      if (!complete) selectionIssueKind = 'EXCEPT_PARTIAL'
    }
  } else if (explicitPositiveNamed.size > 0) {
    for (const id of explicitPositiveNamed) selected.add(id)
    if (notOnlyActive) {
      complete = false
      selectionIssueKind = 'NOT_ONLY'
    } else {
      complete = true
    }
  } else if (allExcluded) {
    complete = true
  } else {
    complete = false
    if (excludedIds.size > 0) selectionIssueKind = 'ONLY_EXCLUDED'
    else selectionIssueKind = 'NO_SELECTION'
  }

  const enabled = {}
  for (const id of ALL_IDS) {
    if (selected.has(id)) enabled[id] = true
    else if (excludedIds.has(id) || complete) enabled[id] = false
    else enabled[id] = null
  }

  // --- mentioned: was this platform named or covered by a group phrase? -----
  const mentioned = new Set()
  for (const id of namedSetAll) mentioned.add(id)
  if (allTokensList.length > 0) for (const id of ALL_IDS) mentioned.add(id)
  if (otherTokens.length > 0 && anchor.size > 0) {
    for (const id of otherSet) mentioned.add(id)
    for (const id of notOnlyPlatforms) mentioned.add(id)
  }
  if (onlyActive) for (const id of onlySet) mentioned.add(id)
  if (onlyAll) for (const id of ALL_IDS) mentioned.add(id)
  if (onlyOther) for (const id of otherSet) mentioned.add(id)
  if (hasExcept && (exceptStrong || explicitPositiveNamed.size === 0 || otherExcluded || exceptOnly || allExcluded)) {
    for (const id of ALL_IDS) mentioned.add(id)
  }
  if (notOnlyActive) for (const id of notOnlyPlatforms) mentioned.add(id)

  // --- build PLATFORM_AMBIGUOUS once `enabled` is known ---------------------
  let selectionIssue = null
  if (selectionIssueKind) {
    const nullIds = ALL_IDS.filter((id) => enabled[id] === null)
    const suppress = selectionIssueKind === 'NO_SELECTION' && unknownLabels.length > 0
      && namedSetAll.size === 0 && excludedIds.size === 0 && !hasExcept && allTokensList.length === 0 && !onlyActive
    if (!suppress) {
      let message = '没有识别到要发布的平台，请选择要发到哪些平台。'
      if (selectionIssueKind === 'ONLY_EXCLUDED') message = `只排除了${namesOf([...excludedIds])}，还需要选择其余要发的平台。`
      else if (selectionIssueKind === 'NOT_ONLY') message = `“不只是${namesOf([...explicitPositiveNamed])}”表示不止这些平台，请补充还要发到哪些平台。`
      else if (selectionIssueKind === 'EXCEPT_PARTIAL') message = `除了${namesOf([...exceptIdsAll])}以外，其余平台是否也要发布还不明确，请确认。`
      else if (selectionIssueKind === 'OTHER_NO_ANCHOR') message = '“其他平台”没有参照，请说明要发到哪些平台（或直接说“全平台”）。'
      else if (selectionIssueKind === 'ONLY_CONFLICT') message = '“只发…”和“也要发其他平台”互相矛盾，请确认要发到哪些平台。'
      else if (selectionIssueKind === 'NO_SELECTION') message = '没有识别到要发布的平台，请选择要发到哪些平台。'
      selectionIssue = {
        code: 'PLATFORM_AMBIGUOUS',
        message,
        ...(nullIds.length > 0 ? { platforms: nullIds } : {}),
      }
    }
  }

  return {
    platformTokens,
    groupTokens,
    allTokens,
    excludedIds,
    selected,
    complete,
    enabled,
    mentioned,
    selectionIssue,
    unknownLabels,
    otherSet,
    namedSetAll,
    explicitPositiveNamed,
    notOnlyPlatforms,
  }
}

// ---------------------------------------------------------------------------
// Assigning time clues to platforms
// ---------------------------------------------------------------------------

function dedupeByKey(outcomes) {
  const seen = new Set()
  const out = []
  for (const outcome of outcomes) {
    if (seen.has(outcome.key)) continue
    seen.add(outcome.key)
    out.push(outcome)
  }
  return out
}

function platformTargetsForClause(clause, platformTokens, groupTokens, excludedIds, otherSet) {
  const items = new Map()
  const add = (id, specificity, pos) => {
    if (excludedIds.has(id)) return
    const existing = items.get(id)
    if (!existing) {
      items.set(id, { id, specificity, pos })
      return
    }
    if (specificity === 'explicit') existing.specificity = 'explicit'
    if (pos < existing.pos) existing.pos = pos
  }
  for (const token of platformTokens) {
    if (token.start < clause.start || token.start >= clause.end) continue
    if (token.excluded) continue
    add(token.id, 'explicit', token.start)
  }
  for (const token of groupTokens) {
    if (token.start < clause.start || token.start >= clause.end) continue
    if (token.excluded) continue
    if (token.kind === 'all') {
      for (const id of ALL_IDS) add(id, 'group', token.start)
    } else {
      for (const id of [...otherSet].sort((a, b) => ALL_IDS.indexOf(a) - ALL_IDS.indexOf(b))) add(id, 'group', token.start)
    }
  }
  return [...items.values()].sort((a, b) => a.pos - b.pos || ALL_IDS.indexOf(a.id) - ALL_IDS.indexOf(b.id))
}

/**
 * Pair platform mentions with time clues in a clause.
 *
 * We build alternating runs of platform groups and time clues. A leading time
 * applies to what follows (`明天下午3点发到A和B`); two adjacent time runs with
 * no platform (`一个立即一个明晚19:45`) stay unpaired and become ambiguous.
 * 「A 19:45 和 B 20:00」 pairs by order; 「A和B 一个立即一个明晚19:45」 does not
 * because both platforms come before both times.
 */
function assignTimesToPlatforms({ clauses, platformTokens, groupTokens, excludedIds, otherSet, clues, ctx }) {
  const assignments = new Map(ALL_IDS.map((id) => [id, []]))
  const pairAmbiguous = new Set()
  const forcedErrors = new Map() // id -> Set of `${code}:${reason}`
  const unscoped = []

  const addForced = (id, code, reason) => {
    if (!forcedErrors.has(id)) forcedErrors.set(id, new Set())
    forcedErrors.get(id).add(`${code}:${reason}`)
  }

  const addClues = (platformItems, rawClues) => {
    const platformIds = [...new Set(platformItems.map((item) => item.id))]
    if (platformIds.length === 0) return
    const merged = mergeModifierClues(rawClues)
    const outcomes = dedupeByKey(merged.map((clue) => resolveClue(clue, ctx)))

    if (outcomes.some((outcome) => outcome.recurrence)) {
      for (const id of platformIds) addForced(id, 'TIME_UNRECOGNIZED', 'recurrence')
      return
    }
    if (outcomes.some((outcome) => outcome.vague)) {
      for (const id of platformIds) addForced(id, 'TIME_UNRECOGNIZED', 'vague')
      return
    }
    if (outcomes.length === 0) return
    if (outcomes.length > 1) {
      for (const id of platformIds) pairAmbiguous.add(id)
      return
    }
    const outcome = outcomes[0]
    if (outcome.oneOf && platformIds.length > 1) {
      for (const id of platformIds) pairAmbiguous.add(id)
      return
    }
    for (const item of platformItems) {
      assignments.get(item.id).push({ outcome, specificity: item.specificity })
    }
  }

  for (let clauseIndex = 0; clauseIndex < clauses.length; clauseIndex += 1) {
    const clause = clauses[clauseIndex]
    const platformItems = platformTargetsForClause(clause, platformTokens, groupTokens, excludedIds, otherSet)
    const clauseClues = clues.filter((clue) => clue.start >= clause.start && clue.start < clause.end)
    if (platformItems.length === 0 && clauseClues.length === 0) continue

    const events = []
    for (const item of platformItems) events.push({ kind: 'P', pos: item.pos, item })
    for (const clue of clauseClues) events.push({ kind: 'T', pos: clue.start, clue })
    events.sort((a, b) => a.pos - b.pos || (a.kind === 'T' ? 0 : 1))

    const runs = []
    for (const event of events) {
      const last = runs[runs.length - 1]
      if (last && last.kind === event.kind) last.items.push(event)
      else runs.push({ kind: event.kind, items: [event] })
    }

    for (let i = 0; i + 1 < runs.length; i += 2) {
      const first = runs[i]
      const second = runs[i + 1]
      const pRun = first.kind === 'P' ? first : second
      const tRun = first.kind === 'T' ? first : second
      addClues(pRun.items.map((event) => event.item), tRun.items.map((event) => event.clue))
    }
    if (runs.length % 2 === 1) {
      const last = runs[runs.length - 1]
      if (last.kind === 'T') for (const event of last.items) unscoped.push(event.clue)
    }
  }

  // Which enabled platforms still need a time from an unscoped clue?
  const enabledIds = ALL_IDS.filter((id) => ctx.enabled[id] === true)
  const unassigned = enabledIds.filter((id) => assignments.get(id).length === 0 && !pairAmbiguous.has(id) && !forcedErrors.has(id))

  const unscopedOutcomes = dedupeByKey(unscoped.map((clue) => resolveClue(clue, ctx)))
  if (unscopedOutcomes.length > 0 && unassigned.length > 0) {
    if (unscopedOutcomes.some((outcome) => outcome.recurrence)) {
      for (const id of unassigned) addForced(id, 'TIME_UNRECOGNIZED', 'recurrence')
    } else if (unscopedOutcomes.some((outcome) => outcome.vague)) {
      if (unscopedOutcomes.every((outcome) => outcome.vague)) {
        for (const id of unassigned) addForced(id, 'TIME_UNRECOGNIZED', 'vague')
      } else {
        for (const id of unassigned) pairAmbiguous.add(id)
      }
    } else if (unscopedOutcomes.length === 1) {
      const outcome = unscopedOutcomes[0]
      if (outcome.oneOf && unassigned.length > 1) {
        for (const id of unassigned) pairAmbiguous.add(id)
      } else {
        for (const id of unassigned) assignments.get(id).push({ outcome, specificity: 'global' })
      }
    } else {
      for (const id of unassigned) pairAmbiguous.add(id)
    }
  } else if (unscopedOutcomes.length > 0 && unassigned.length === 0) {
    // Every enabled platform already has its own time, yet extra time words
    // remain. If they merely repeat an existing time it is harmless; otherwise
    // we cannot tell which platform they were meant for.
    const existingKeys = new Set()
    for (const id of enabledIds) {
      for (const item of assignments.get(id)) existingKeys.add(item.outcome.key)
    }
    const meaningful = unscopedOutcomes.filter((outcome) => !outcome.vague && !outcome.recurrence)
    const extra = meaningful.filter((outcome) => !existingKeys.has(outcome.key))
    if (extra.length > 0) {
      for (const id of enabledIds) addForced(id, 'TIME_CONFLICT', 'extra-time')
    }
  }

  // Resolve precedence: explicit platform mention > group (全平台/其他) > global.
  const resolved = new Map()
  for (const id of ALL_IDS) {
    if (ctx.enabled[id] !== true) {
      resolved.set(id, { status: 'disabled' })
      continue
    }
    if (pairAmbiguous.has(id)) {
      resolved.set(id, { status: 'pair-ambiguous' })
      continue
    }
    if (forcedErrors.has(id)) {
      resolved.set(id, { status: 'forced', errors: forcedErrors.get(id) })
      continue
    }
    const items = assignments.get(id)
    let pool = items.filter((item) => item.specificity === 'explicit')
    if (pool.length === 0) pool = items.filter((item) => item.specificity === 'group')
    if (pool.length === 0) pool = items
    const outcomes = dedupeByKey(pool.map((item) => item.outcome))
    if (outcomes.length === 0) resolved.set(id, { status: 'none' })
    else if (outcomes.length === 1) resolved.set(id, { status: 'assigned', outcome: outcomes[0] })
    else resolved.set(id, { status: 'conflict' })
  }

  return { resolved, unscopedOutcomes }
}

// ---------------------------------------------------------------------------
// Final assembly
// ---------------------------------------------------------------------------

function evaluateOutcome(outcome, ctx) {
  // → { immediate?, codes: [{code, reason}], schedule? }
  const codes = []
  if (outcome.recurrence) return { codes: [{ code: 'TIME_UNRECOGNIZED', reason: 'recurrence' }] }
  if (outcome.vague) return { codes: [{ code: 'TIME_UNRECOGNIZED', reason: 'vague' }] }
  if (outcome.immediate) return { immediate: true, codes }
  if (outcome.approximate) return { codes: [{ code: 'TIME_UNRECOGNIZED', reason: 'approximate' }] }
  if (outcome.clockInvalid) return { codes: [{ code: 'TIME_UNRECOGNIZED', reason: 'invalid-clock' }] }
  if (outcome.dateInvalid) return { codes: [{ code: 'DATE_INVALID', reason: 'invalid-date' }] }
  if (outcome.date && outcome.time) {
    return {
      codes,
      full: true,
      schedule: {
        date: outcome.date,
        time: outcome.time,
        at: `${outcome.date}T${outcome.time}`,
        timezone: ctx.timezone,
        utcOffset: offsetLabel(ctx.offset),
      },
    }
  }
  if (outcome.date && !outcome.time) return { codes: [{ code: 'TIME_MISSING', reason: 'date-only' }] }
  if (!outcome.date && outcome.time) return { codes: [{ code: 'DATE_MISSING', reason: 'clock-only' }] }
  return { codes: [{ code: 'TIME_MISSING', reason: 'no-time' }] }
}

function buildTimeIssueMessage(code, reason, ids) {
  const who = namesOf(ids)
  switch (code) {
    case 'TIME_MISSING':
      if (reason === 'no-time') return `${who}：没有说明发布时间；请选择立即发布，或指定日期和时刻。`
      if (reason === 'date-only') return `${who}：只说了日期或时段，没有具体时刻；请补充时刻（不会按立即发布处理）。`
      return `${who}：没有说明具体发布时间；请补充日期和时刻。`
    case 'DATE_MISSING':
      return `${who}：识别到时刻但没有日期；请补充日期（不会默认今天）。`
    case 'DATE_INVALID':
      return `${who}：日期不存在或无效（例如 2 月 30 日）；请重新指定一个真实日期。`
    case 'TIME_UNRECOGNIZED':
      if (reason === 'recurrence') return `${who}：暂不支持每天/每周等周期发布；请给出单次日期和时刻。`
      if (reason === 'approximate') return `${who}：时间带有“左右/大概”等约数，无法确定具体时刻；请确认一个准确时间。`
      if (reason === 'vague') return `${who}：时间说法不够具体（如“尽快/晚点/看情况”）；请给出确定日期和时刻。`
      if (reason === 'invalid-clock') return `${who}：时刻无效；请使用 00:00–23:59 之间的时间。`
      return `${who}：时间表达无法识别，请给出“明天 19:45”这样的确定时间。`
    case 'TIME_PAIRING_AMBIGUOUS':
      return `${who}：有多个时间但没有说明哪个平台对应哪个时间；请分别指定，例如“抖音立即，B站明晚19:45”。`
    case 'TIME_CONFLICT':
      return `${who}：同一条指令里出现了互相冲突或对不上的时间；请确认每个平台只保留一个时间。`
    default:
      return `${who}：发布时间需要确认。`
  }
}

/**
 * Parse a natural-language publishing instruction into a reviewable draft.
 *
 * @param {string} text
 * @param {{ now?: Date|number|string, timezone?: string }} [options]
 * @returns {{
 *   platforms: Record<string, { enabled: boolean|null, schedule: object|null, scheduleUnresolved: boolean, mentioned: boolean }>,
 *   negations: { goods: boolean|null, course: boolean|null, original: boolean|null },
 *   unresolved: Array<{ code: string, message: string, platforms?: string[] }>,
 *   notes: string[],
 *   partial: boolean,
 * }}
 */
export function parseDistributionIntent(text, options = {}) {
  const { now = new Date(), timezone = DEFAULT_TIMEZONE } = options || {}
  const norm = normalizeText(text)
  const nowDate = now instanceof Date ? new Date(now.getTime()) : new Date(now)
  if (Number.isNaN(nowDate.getTime())) throw new TypeError('now 不是有效的时间。')
  const nowMs = nowDate.getTime()

  const tz = resolveTimezone(norm, timezone)
  const ctx = {
    nowMs,
    offset: tz.offset,
    timezone: tz.timezone,
  }

  const clauses = splitClauses(norm)
  const platforms = analyzePlatforms(norm, clauses)
  ctx.enabled = platforms.enabled

  let clues = scanTimeClues(norm)
  clues = mergeModifierClues(clues)

  const timePlan = assignTimesToPlatforms({
    clauses,
    platformTokens: platforms.platformTokens,
    groupTokens: platforms.groupTokens,
    excludedIds: platforms.excludedIds,
    otherSet: platforms.otherSet,
    clues,
    ctx,
  })

  // Unresolved bucket for time-related codes: key = code|reason → platforms.
  const timeIssues = new Map()
  const addTimeIssue = (id, code, reason) => {
    const key = `${code}|${reason}`
    if (!timeIssues.has(key)) timeIssues.set(key, { code, reason, platforms: new Set() })
    timeIssues.get(key).platforms.add(id)
  }

  const platformResults = {}
  const timezoneBlocked = new Set()
  const allTimeCodes = []

  for (const id of ALL_IDS) {
    const enabled = platforms.enabled[id]
    const result = { enabled, schedule: null, scheduleUnresolved: false, mentioned: platforms.mentioned.has(id) }
    platformResults[id] = result

    if (enabled !== true) continue
    const entry = timePlan.resolved.get(id) || { status: 'none' }

    if (entry.status === 'pair-ambiguous') {
      addTimeIssue(id, 'TIME_PAIRING_AMBIGUOUS', 'multiple-times')
      result.scheduleUnresolved = true
      continue
    }
    if (entry.status === 'forced') {
      for (const packed of entry.errors) {
        const [code, reason] = packed.split(':')
        addTimeIssue(id, code, reason)
      }
      result.scheduleUnresolved = true
      continue
    }
    if (entry.status === 'conflict') {
      addTimeIssue(id, 'TIME_CONFLICT', 'multiple-times')
      result.scheduleUnresolved = true
      continue
    }
    if (entry.status === 'none') {
      // 整条指令完全没有时间线索：沿用原 Skill 的「没说时间=默认立即」，
      // 但只算“按立即准备”，确认页会明确显示。
      // 只要文本出现过任何时间线索，没分到时间的平台仍然必须 unresolved，
      // 不能静默变成立即（见 TIME_MISSING）。
      if (clues.length > 0) {
        addTimeIssue(id, 'TIME_MISSING', 'other-time')
        result.scheduleUnresolved = true
      }
      continue
    }

    const evaluated = evaluateOutcome(entry.outcome, ctx)
    if (evaluated.immediate) {
      // no schedule; not unresolved unless a timezone clue elsewhere is bad
      continue
    }
    for (const item of evaluated.codes) addTimeIssue(id, item.code, item.reason)
    if (evaluated.codes.length > 0) {
      result.scheduleUnresolved = true
      continue
    }
    if (evaluated.full) {
      if (!tz.resolved) {
        timezoneBlocked.add(id)
        result.scheduleUnresolved = true
        continue
      }
      result.schedule = evaluated.schedule
      continue
    }
  }

  // ---- unresolved array ----------------------------------------------------
  const unresolved = []
  if (platforms.selectionIssue) unresolved.push(platforms.selectionIssue)

  if (platforms.unknownLabels.length > 0) {
    unresolved.push({
      code: 'PLATFORM_UNKNOWN',
      message: `暂不支持发布到「${platforms.unknownLabels.join('、')}」；目前支持 YouTube、抖音、B站、视频号、小红书、快手。`,
    })
  }

  if (!tz.resolved) {
    const enabledIds = ALL_IDS.filter((id) => platforms.enabled[id] === true)
    const tzPlatforms = enabledIds.length > 0 ? enabledIds : ALL_IDS.filter((id) => platforms.mentioned.has(id))
    unresolved.push({
      code: 'TIMEZONE_UNRESOLVED',
      message: tz.unresolvedMessage,
      ...(tzPlatforms.length > 0 ? { platforms: tzPlatforms } : {}),
    })
  }

  // Deterministic order for time codes.
  const codeOrder = ['TIME_PAIRING_AMBIGUOUS', 'TIME_CONFLICT', 'DATE_INVALID', 'TIME_UNRECOGNIZED', 'DATE_MISSING', 'TIME_MISSING']
  const reasonOrder = ['invalid-date', 'invalid-clock', 'approximate', 'vague', 'recurrence', 'multiple-times', 'clock-only', 'date-only', 'other-time', 'no-time']
  const sortedTimeIssues = [...timeIssues.values()].sort((a, b) => {
    const codeDiff = codeOrder.indexOf(a.code) - codeOrder.indexOf(b.code)
    if (codeDiff !== 0) return codeDiff
    return reasonOrder.indexOf(a.reason) - reasonOrder.indexOf(b.reason)
  })
  for (const issue of sortedTimeIssues) {
    const ids = ALL_IDS.filter((id) => issue.platforms.has(id))
    unresolved.push({
      code: issue.code,
      message: buildTimeIssueMessage(issue.code, issue.reason, ids),
      ...(ids.length > 0 ? { platforms: ids } : {}),
    })
  }

  // ---- one-off negations (only explicit statements become true/false) ------
  const negations = {
    goods: parseNegation(norm, 'goods'),
    course: parseNegation(norm, 'course'),
    original: parseNegation(norm, 'original'),
  }

  // ---- notes ----------------------------------------------------------------
  const notes = [tz.note]
  const enabledIds = ALL_IDS.filter((id) => platforms.enabled[id] === true)
  const nullIds = ALL_IDS.filter((id) => platforms.enabled[id] === null)
  const falseIds = ALL_IDS.filter((id) => platforms.enabled[id] === false)

  if (enabledIds.length > 0) {
    let line = `已选平台：${namesOf(enabledIds)}。`
    if (falseIds.length > 0) line += `其余 ${falseIds.length} 个平台本次不发布。`
    if (nullIds.length > 0) line += `还有 ${nullIds.length} 个平台待确认。`
    notes.push(line)
  } else if (nullIds.length > 0) {
    notes.push('发布平台尚未确定，需要用户选择。')
  } else if (falseIds.length > 0) {
    notes.push('本次不发布到任何平台。')
  }

  // 只有整条指令完全没有时间线索时，才按原 Skill 的习惯默认立即；
  // 这句话必须在确认页可见，不能把“没提时间”偷偷当成别的时间。
  if (clues.length === 0 && enabledIds.length > 0) {
    notes.push(`未指定时间，按立即发布准备，确认页会明确显示（${namesOf(enabledIds)}）。`)
  }

  const immediateIds = []
  const pendingIds = []
  const scheduleGroups = new Map()
  for (const id of enabledIds) {
    const result = platformResults[id]
    if (result.schedule) {
      const key = `${result.schedule.date} ${result.schedule.time}|${result.schedule.timezone}|${result.schedule.utcOffset}`
      if (!scheduleGroups.has(key)) scheduleGroups.set(key, { schedule: result.schedule, ids: [] })
      scheduleGroups.get(key).ids.push(id)
    } else if (result.scheduleUnresolved) {
      pendingIds.push(id)
    } else {
      immediateIds.push(id)
    }
  }
  if (immediateIds.length > 0) notes.push(`立即发布：${namesOf(immediateIds)}。`)
  for (const group of scheduleGroups.values()) {
    notes.push(`定时发布：${namesOf(group.ids)} → ${group.schedule.date} ${group.schedule.time}（${group.schedule.timezone}，UTC${group.schedule.utcOffset}）。`)
  }
  if (pendingIds.length > 0) notes.push(`时间待确认：${namesOf(pendingIds)}。`)

  if (negations.goods === true) notes.push('本次不带货。')
  else if (negations.goods === false) notes.push('本次明确要带货。')
  if (negations.course === true) notes.push('本次不挂课程。')
  else if (negations.course === false) notes.push('本次明确要挂课程。')
  if (negations.original === true) notes.push('本次不声明原创。')
  else if (negations.original === false) notes.push('本次明确声明原创。')

  if (platforms.enabled && enabledIds.length === 0 && platforms.selectionIssue === null && unresolved.some((item) => item.code === 'PLATFORM_UNKNOWN')) {
    notes.push('没有可用的已选平台。')
  }

  return {
    platforms: platformResults,
    negations,
    unresolved,
    notes,
    partial: unresolved.length > 0,
  }
}

// ---------------------------------------------------------------------------
// Negation switches and compatibility helpers
// ---------------------------------------------------------------------------

const NEGATION_RULES = {
  goods: {
    words: /(?:不需要|不要|不用|无需|暂缓|暂不|先不|取消|不|别|勿)(?:再|去|用|要)?(?:带|挂|加|上|放|附|绑|设置|选|填|接|开|使用|添加|附带|搭)?(?:带货|货|商品|购物车|小黄车|商品链接|商品卡|链接|橱窗|小店|卖货)/u,
    positive: /(?:这次|本次|本期|记得|需要|要|还是|照常|继续)\s*(?:的)?\s*(?:带|挂|加|上|放|附)?\s*(?:货|商品|购物车|小黄车|商品链接|链接|橱窗)/u,
  },
  course: {
    words: /(?:不需要|不要|不用|无需|暂缓|暂不|先不|取消|不|别|勿)(?:再|去|用|要)?(?:带|挂|加|上|放|附|绑|设置|选|填|接|开|使用|添加|附带|搭)?(?:付费课程|课程链接|课程卡|课程商品|课程|训练营|专栏|课包|课)/u,
    positive: /(?:这次|本次|本期|记得|需要|要|还是|照常|继续)\s*(?:的)?\s*(?:带|挂|加|上|放|附)?\s*(?:付费课程|课程链接|课程|专栏|课包|课)/u,
  },
  original: {
    words: /(?:不需要|不要|不用|无需|暂缓|暂不|先不|取消|不|别|勿)(?:再|去|用|要)?(?:声明|勾选|勾|选|开|标|标注|标记|设置|认领|填|加|打|点|选择|勾上|打开)?(?:原创声明|原创标签|原创保护|原创)/u,
    positive: /(?:这次|本次|本期|记得|需要|要|还是|照常|继续)\s*(?:的)?\s*(?:声明|勾选|勾|选|开|标|标注|设置|打)?\s*(?:原创声明|原创标签|原创)/u,
  },
}

function parseNegation(norm, kind) {
  const rule = NEGATION_RULES[kind]
  if (!rule) return null
  if (rule.words.test(norm)) return true
  if (rule.positive.test(norm)) return false
  return null
}

/**
 * Old call shape used by `studio.mjs`:
 *   distributionPlan(text, now = Date.now()) → { [platform]: { enabled, schedule } }
 * `enabled: null` (not decided) collapses to false here so the legacy consumer
 * never turns an unspecified platform into a selected one. New callers should
 * use `parseDistributionIntent` and show `unresolved` for confirmation.
 *
 * @param {string} text
 * @param {number|Date} [now]
 * @param {{ timezone?: string }|string} [options]
 */
export function distributionPlan(text, now = Date.now(), options = {}) {
  const timezone = typeof options === 'string' ? options : (options?.timezone || DEFAULT_TIMEZONE)
  const intent = parseDistributionIntent(text, { now: new Date(now), timezone })
  const plan = {}
  for (const id of ALL_IDS) {
    const item = intent.platforms[id]
    plan[id] = {
      enabled: item.enabled === true,
      schedule: item.schedule ? { ...item.schedule } : null,
    }
  }
  return plan
}

/** Short Chinese one-liner for a confirm sheet / task note. */
export function describeIntent(intent) {
  if (!intent?.platforms) return ''
  const parts = []
  for (const id of ALL_IDS) {
    const item = intent.platforms[id]
    if (!item?.mentioned) continue
    const name = PLATFORM_NAMES[id]
    if (item.enabled === true) {
      if (item.schedule) parts.push(`${name} ${item.schedule.date} ${item.schedule.time}`)
      else if (item.scheduleUnresolved) parts.push(`${name} 时间待定`)
      else parts.push(`${name} 立即`)
    } else if (item.enabled === false) parts.push(`${name} 不发`)
    else parts.push(`${name} 待选`)
  }
  if (intent.negations?.goods === true) parts.push('不带货')
  if (intent.negations?.course === true) parts.push('不挂课')
  if (intent.negations?.original === true) parts.push('不声明原创')
  if (intent.partial) parts.push(`${intent.unresolved.length} 项待确认`)
  return parts.join('；')
}

export { PLATFORM_ORDER, TZ_OFFSETS }
