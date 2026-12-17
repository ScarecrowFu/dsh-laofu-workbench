/**
 * Platform rules, in code.
 *
 * These are facts about what each creator console accepts — title and body
 * ceilings, which cover ratios it demands, how far ahead it lets you schedule.
 * They are read by three callers: the 体检 page, the preflight before a run, and
 * the driver that types the values in. One table so they cannot disagree.
 *
 * What is NOT here: the author's own playlist / collection / course names.
 * Those are account data, kept in `accounts.json`. Embedding them would make a
 * second user's 体检 tell them to pick someone else's course.
 *
 * Source of truth: the rules in `.workbuddy/skills/multi-platform-publish/SKILL.md`
 * and the MAX_* constants of the publish_*.py wrappers (2026-12).
 */

export const PLATFORM_ORDER = Object.freeze(['youtube', 'douyin', 'bilibili', 'wechat', 'xiaohongshu', 'kuaishou'])

/** Bilibili's 30 first-level zones, from its upload page (2026-12). */
export const BILIBILI_ZONES = Object.freeze([
  '影视', '娱乐', '音乐', '舞蹈', '动画', '绘画', '鬼畜', '游戏',
  '资讯', '知识', '人工智能', '科技数码', '汽车', '时尚美妆', '家装房产',
  '户外潮流', '健身', '体育运动', '手工', '美食', '小剧场', '旅游出行',
  '三农', '动物', '亲子', '健康', '情感', 'vlog', '生活兴趣', '生活经验',
])

export const DEFAULT_TIMEZONE = 'Asia/Shanghai'

/** Minutes east of UTC for the timezones the existing scripts accepted. */
export const TZ_OFFSETS = Object.freeze({
  'Asia/Shanghai': 480,
  'Asia/Hong_Kong': 480,
  'Asia/Taipei': 480,
  'Asia/Tokyo': 540,
  'Asia/Seoul': 540,
  'Asia/Singapore': 480,
  UTC: 0,
  'Europe/London': 0,
  'America/New_York': -300,
  'America/Los_Angeles': -480,
})

/**
 * @typedef {object} CoverRule
 * @property {string} ratio  one of the keys in `work.covers` (16:9 / 4:3 / 3:4)
 * @property {string} role   what the platform uses this cover for, in user words
 */

/**
 * @typedef {object} PlatformRule
 * @property {string} name
 * @property {string} short
 * @property {string} titleLabel   what the platform calls the title field; '' = no title box
 * @property {number|null} titleMax
 * @property {number|null} descriptionMax   null = no hard ceiling we rely on
 * @property {string} descriptionLabel
 * @property {{max:number, field:'hashtags'|'tags'}|null} hashtagRule
 * @property {{min:number, max:number}|null} shortTitle
 * @property {CoverRule[]} covers
 * @property {{minLeadMinutes:number, maxDaysAhead:number, granularityMinutes:number}|null} schedule
 * @property {string[]} requiredFields           e.g. ['zone'] for bilibili
 * @property {Record<string, {label:string, default:string}>} defaults
 * @property {boolean} titleInFirstLine  the "title" is the first line of the body (wechat / kuaishou)
 */
export const PLATFORMS = Object.freeze({
  youtube: {
    id: 'youtube',
    name: 'YouTube',
    short: 'YT',
    titleLabel: '标题',
    titleMax: 100,
    descriptionLabel: '简介',
    descriptionMax: 5000,
    // New Studio has no separate tag box; hashtags live at the end of the description.
    hashtagRule: { max: 60, field: 'description' },
    shortTitle: null,
    covers: [{ ratio: '16:9', role: '缩略图' }],
    schedule: { minLeadMinutes: 1, maxDaysAhead: 92, granularityMinutes: 1 },
    requiredFields: [],
    defaults: { channelUrl: '', playlist: '', visibility: 'private' },
    titleInFirstLine: false,
  },
  douyin: {
    id: 'douyin',
    name: '抖音',
    short: 'DY',
    titleLabel: '标题',
    titleMax: 30,
    descriptionLabel: '描述',
    descriptionMax: 1000,
    hashtagRule: { max: 5, field: 'hashtags' },
    shortTitle: null,
    covers: [
      { ratio: '4:3', role: '横封面' },
      { ratio: '3:4', role: '竖封面 · 主曝光位' },
    ],
    schedule: { minLeadMinutes: 120, maxDaysAhead: 14, granularityMinutes: 1 },
    requiredFields: [],
    defaults: { collection: '', visibility: 'public' },
    titleInFirstLine: false,
  },
  bilibili: {
    id: 'bilibili',
    name: 'B站',
    short: 'B站',
    titleLabel: '标题',
    titleMax: 80,
    descriptionLabel: '简介',
    descriptionMax: 2000,
    hashtagRule: { max: 10, field: 'tags' },
    shortTitle: null,
    covers: [{ ratio: '4:3', role: '首页推荐封面' }],
    schedule: { minLeadMinutes: 5, maxDaysAhead: 15, granularityMinutes: 5 },
    requiredFields: ['zone'],
    defaults: { zone: '人工智能', season: '', goods: '', declare: '内容无需标注' },
    titleInFirstLine: false,
  },
  wechat: {
    id: 'wechat',
    name: '视频号',
    short: '视频号',
    // 视频号没有标题框：标题写进正文第一行，另有 ≤10 字的短标题。
    titleLabel: '',
    titleMax: null,
    descriptionLabel: '正文',
    descriptionMax: 1000,
    hashtagRule: { max: 10, field: 'hashtags' },
    shortTitle: { min: 6, max: 10 },
    covers: [
      { ratio: '3:4', role: '个人主页卡片 · 主曝光位' },
      { ratio: '4:3', role: '分享卡片' },
    ],
    schedule: { minLeadMinutes: 30, maxDaysAhead: 30, granularityMinutes: 1 },
    requiredFields: [],
    defaults: { album: '', declareOriginal: false, shortTitle: '', linkCourse: '' },
    titleInFirstLine: true,
  },
  xiaohongshu: {
    id: 'xiaohongshu',
    name: '小红书',
    short: '小红书',
    titleLabel: '标题',
    titleMax: 20,
    descriptionLabel: '正文',
    descriptionMax: 1000,
    hashtagRule: { max: 20, field: 'hashtags' },
    shortTitle: null,
    covers: [{ ratio: '3:4', role: '瀑布流卡片' }],
    schedule: { minLeadMinutes: 10, maxDaysAhead: 14, granularityMinutes: 1 },
    requiredFields: [],
    defaults: { collection: '', declareOriginal: false },
    titleInFirstLine: false,
  },
  kuaishou: {
    id: 'kuaishou',
    name: '快手',
    short: '快手',
    // 没有标题框：标题拼在「作品描述」第一行，和正文、话题合计 500 字。
    titleLabel: '',
    titleMax: null,
    descriptionLabel: '作品描述',
    descriptionMax: 500,
    hashtagRule: { max: 4, field: 'hashtags' },
    shortTitle: null,
    covers: [{ ratio: '3:4', role: '个人主页卡片' }],
    schedule: { minLeadMinutes: 10, maxDaysAhead: 30, granularityMinutes: 1 },
    requiredFields: [],
    defaults: { collection: '', declaration: '' },
    titleInFirstLine: true,
  },
})

/** The platform's own fields a work carries, so the UI and the exporter agree. */
export function platformDefaults(platformId) {
  const rule = PLATFORMS[platformId]
  if (!rule) return {}
  return { ...rule.defaults, schedule: null }
}

/** A stable, user-facing list for the 体检 and the confirm sheet. */
export function platformRules() {
  return PLATFORM_ORDER.map((id) => {
    const rule = PLATFORMS[id]
    return {
      id,
      name: rule.name,
      short: rule.short,
      titleLabel: rule.titleLabel,
      titleMax: rule.titleMax,
      descriptionLabel: rule.descriptionLabel,
      descriptionMax: rule.descriptionMax,
      hashtagRule: rule.hashtagRule,
      shortTitle: rule.shortTitle,
      covers: rule.covers,
      schedule: rule.schedule,
      requiredFields: rule.requiredFields,
      titleInFirstLine: rule.titleInFirstLine,
      defaults: rule.defaults,
    }
  })
}

/** Count code points, not UTF-16 units. A Chinese character is one either way; an emoji is not. */
export function lengthOf(value) {
  return [...String(value ?? '')].length
}

/**
 * The hashtags a platform will actually publish for this work.
 *
 * They live in different places per platform, and copying the base list into all
 * of them is the bug that ate B站's ten tags twice (SKILL.md §1): 视频号 / 小红书
 * only use their own hasthag list.
 */
export function platformHashtags(work, platformId) {
  const plats = work?.platforms || {}
  const own = plats[platformId]
  if (platformId === 'youtube') return (Array.isArray(work?.hashtags) ? work.hashtags : []).filter(Boolean)
  if (platformId === 'bilibili') return (Array.isArray(own?.tags) ? own.tags : (work?.tags || [])).filter(Boolean)
  if (platformId === 'wechat' || platformId === 'xiaohongshu' || platformId === 'kuaishou' || platformId === 'douyin') {
    return (Array.isArray(own?.hashtags) ? own.hashtags : (work?.hashtags || [])).filter(Boolean)
  }
  return []
}

/** The title this work sends to a platform. */
export function platformTitle(work, platformId) {
  const rule = PLATFORMS[platformId]
  if (!rule?.titleLabel) return ''
  const own = work?.platforms?.[platformId]?.title
  return typeof own === 'string' && own.trim() ? own : String(work?.title ?? '')
}

/** The description this work sends to a platform. */
export function platformDescription(work, platformId) {
  const own = work?.platforms?.[platformId]?.description
  return typeof own === 'string' && own.trim() ? own : String(work?.description ?? '')
}

/**
 * Description the 快手 driver will actually write, for its 500-character budget.
 *
 * The driver strips the trailing hashtag line from the body and then appends
 * 「title \n\n body \n\n hashtags」. Counting `description` alone double-counts the
 * tags already in the text (SKILL.md §8 notes this: "直接累加会重复计一次").
 */
export function kuaishouDescriptionLength(work) {
  const title = platformTitle(work, 'kuaishou') || String(work?.title ?? '')
  const raw = platformDescription(work, 'kuaishou')
  const body = raw.replace(/(?:^|\n)\s*(?:#[^\s#]+\s*)+$/u, '').trim()
  const tags = platformHashtags(work, 'kuaishou').join(' ')
  return lengthOf(title) + lengthOf(body) + lengthOf(tags) + 4
}

/** Parse a schedule object's local date/time into an epoch millisecond value. */
export function scheduleEpoch(schedule) {
  const date = typeof schedule?.date === 'string' ? schedule.date : ''
  const time = typeof schedule?.time === 'string' ? schedule.time : ''
  if (!/^\d{4}-\d{2}-\d{2}$/u.test(date) || !/^\d{2}:\d{2}$/u.test(time)) return null
  const offset = TZ_OFFSETS[schedule?.timezone || DEFAULT_TIMEZONE]
  if (!Number.isInteger(offset)) return null
  const ms = Date.parse(`${date}T${time}:00Z`)
  if (!Number.isFinite(ms)) return null
  return ms - offset * 60_000
}

/**
 * All the reason a platform cannot take this work as it stands.
 *
 * Severity `blocker` means the platform would reject it or silently drop a
 * required piece; `warn` means it would go out but worse than it should (no
 * playlist, a short title, a hashtag the platform's dictionary may not know).
 *
 * @returns {Array<{code:string, severity:'blocker'|'warn', platform:string|null, field:string, message:string, action?:string}>}
 */
export function checkWork(work, { now = Date.now() } = {}) {
  const issues = []
  const add = (severity, platform, field, code, message, action) => {
    issues.push({ severity, platform, field, code, message, ...(action ? { action } : {}) })
  }

  if (!work?.video) add('blocker', null, 'video', 'VIDEO_MISSING', '还没有成片文件。', '在「作品」里重新选择成片')
  if (!work?.title && !work?.platforms?.wechat?.shortTitle) {
    add('blocker', null, 'title', 'TITLE_MISSING', '没有标题。', '填写标题')
  }

  for (const platform of PLATFORM_ORDER) {
    const rule = PLATFORMS[platform]
    const cfg = work?.platforms?.[platform] || {}
    const title = platformTitle(work, platform)
    const description = platformDescription(work, platform)
    const hashtags = platformHashtags(work, platform)

    if (rule.titleLabel) {
      if (!title.trim()) add('blocker', platform, 'title', 'TITLE_EMPTY', `${rule.name} 的${rule.titleLabel}是空的。`)
      else if (rule.titleMax && lengthOf(title) > rule.titleMax) {
        add('blocker', platform, 'title', 'TITLE_TOO_LONG',
          `${rule.name} 标题 ${lengthOf(title)} 字，超过上限 ${rule.titleMax} 字。`,
          `删掉 ${lengthOf(title) - rule.titleMax} 个字`)
      }
    }

    if (platform === 'kuaishou') {
      const total = kuaishouDescriptionLength(work)
      if (total > 500) {
        add('blocker', platform, 'description', 'DESCRIPTION_TOO_LONG',
          `快手 作品描述（标题 + 正文 + 话题）约 ${total} 字，上限 500 字。`,
          `删掉约 ${total - 500} 个字，或用「按句裁剪」`)
      }
    } else if (rule.descriptionMax && lengthOf(description) > rule.descriptionMax) {
      add('blocker', platform, 'description', 'DESCRIPTION_TOO_LONG',
        `${rule.name} ${rule.descriptionLabel} ${lengthOf(description)} 字，超过上限 ${rule.descriptionMax} 字。`,
        `删掉 ${lengthOf(description) - rule.descriptionMax} 个字`)
    }

    if (rule.hashtagRule) {
      const count = hashtags.length
      if (count > rule.hashtagRule.max) {
        add('blocker', platform, 'hashtags', 'HASHTAGS_TOO_MANY',
          `${rule.name} 最多 ${rule.hashtagRule.max} 个话题，现在是 ${count} 个。`,
          `删掉 ${count - rule.hashtagRule.max} 个`)
      }
      if (count === 0) {
        add('warn', platform, 'hashtags', 'HASHTAGS_EMPTY', `${rule.name} 一个话题都没有，推荐量会差很多。`)
      }
    }

    if (rule.shortTitle) {
      const st = String(cfg.shortTitle ?? '')
      if (!st) add('warn', platform, 'shortTitle', 'SHORT_TITLE_MISSING', '视频号没有标题框，短标题不填就拿不到那部分曝光。')
      else if (lengthOf(st) > rule.shortTitle.max) {
        add('blocker', platform, 'shortTitle', 'SHORT_TITLE_TOO_LONG',
          `视频号短标题 ${lengthOf(st)} 字，上限 ${rule.shortTitle.max} 字（输入框会直接截断）。`)
      } else if (lengthOf(st) < rule.shortTitle.min) {
        add('warn', platform, 'shortTitle', 'SHORT_TITLE_TOO_SHORT',
          `短标题「${st}」只有 ${lengthOf(st)} 字，视频号要求至少 ${rule.shortTitle.min} 字。`)
      }
    }

    for (const cover of rule.covers) {
      if (!work?.covers?.[cover.ratio]) {
        add('blocker', platform, 'covers', 'COVER_MISSING',
          `${rule.name} 缺 ${cover.ratio} 封面（${cover.role}）。`,
          `补一张 ${cover.ratio} 的图，或从别的比例裁一张`)
      }
    }

    for (const field of rule.requiredFields) {
      if (!String(cfg[field] ?? '').trim()) {
        add('blocker', platform, field, 'REQUIRED_FIELD_MISSING', `${rule.name} 必选「${field}」，现在没选。`)
      }
    }
    if (platform === 'bilibili' && cfg.zone && !BILIBILI_ZONES.includes(cfg.zone)) {
      add('blocker', platform, 'zone', 'ZONE_UNKNOWN',
        `B站 分区「${cfg.zone}」不在 30 个一级分区里。`, '从下拉里重新选一个')
    }

    if (platform === 'douyin') {
      if (title && !/[。？！?!.…]$/u.test(title.trim())) {
        add('warn', platform, 'title', 'DOUYIN_TITLE_PUNCTUATION', '抖音标题结尾最好带标点（。或？），否则和描述连成一行看不出分界。')
      }
      if (hashtags.length > 0 && hashtags.length < rule.hashtagRule.max) {
        add('warn', platform, 'hashtags', 'DOUYIN_HASHTAGS_SHORT', `抖音话题上限就是 5 个，现在 ${hashtags.length} 个，建议写满。`)
      }
    }

    if (rule.schedule) {
      if (cfg.scheduleUnresolved) {
        add('blocker', platform, 'schedule', 'SCHEDULE_UNRESOLVED',
          `${rule.name} 的发布时间还没说清：指令里提到了时间，但没有识别成确定的日期和时刻。`,
          '请选一个具体时间，或点「立即发布」明确表示现在发')
      }
      if (cfg.schedule) {
        const at = scheduleEpoch(cfg.schedule)
        if (at === null) {
          add('blocker', platform, 'schedule', 'SCHEDULE_INVALID', `${rule.name} 的定时时间读不出来。`, '重新选择时间')
        } else {
          const lead = at - now
          if (lead < rule.schedule.minLeadMinutes * 60_000) {
            add('blocker', platform, 'schedule', 'SCHEDULE_TOO_SOON',
              `${rule.name} 至少提前 ${rule.schedule.minLeadMinutes >= 60 ? `${rule.schedule.minLeadMinutes / 60} 小时` : `${rule.schedule.minLeadMinutes} 分钟`}排期。`,
              '把时间往后挪')
          }
          if (lead > rule.schedule.maxDaysAhead * 86_400_000) {
            add('blocker', platform, 'schedule', 'SCHEDULE_TOO_FAR',
              `${rule.name} 最多排到 ${rule.schedule.maxDaysAhead} 天内。`,
              '把时间往前挪')
          }
          if (rule.schedule.granularityMinutes > 1) {
            const minutes = Number(cfg.schedule.time?.split(':')[1] ?? NaN)
            if (Number.isFinite(minutes) && minutes % rule.schedule.granularityMinutes !== 0) {
              add('blocker', platform, 'schedule', 'SCHEDULE_GRANULARITY',
                `${rule.name} 的定时只能按 ${rule.schedule.granularityMinutes} 分钟一跳选，:${String(minutes).padStart(2, '0')} 选不上。`,
                `改成 :${String(Math.ceil(minutes / rule.schedule.granularityMinutes) * rule.schedule.granularityMinutes).padStart(2, '0')}`)
            }
          }
        }
      }
    }
  }

  // The loud-by-design omissions. Rule 6 in SKILL.md: "缺席要出声".
  if (work?.platforms?.youtube && !String(work.platforms.youtube.playlist ?? '').trim()) {
    add('warn', 'youtube', 'playlist', 'PLAYLIST_EMPTY', 'YouTube 播放列表没选：发出去以后不会进任何播放列表。', '在「作品」里选一个播放列表')
  }
  for (const platform of ['douyin', 'wechat', 'xiaohongshu', 'kuaishou']) {
    if (work?.platforms?.[platform] && !String(work.platforms[platform].collection ?? '').trim() && !String(work.platforms[platform].album ?? '').trim()) {
      add('warn', platform, 'collection', 'COLLECTION_EMPTY', `${PLATFORMS[platform].name} 合集没选：这条不会进任何合集。`, '在「作品」里选一个合集')
    }
  }
  if (work?.platforms?.bilibili && !String(work.platforms.bilibili.season ?? '').trim()) {
    add('warn', 'bilibili', 'season', 'SEASON_EMPTY', 'B站 合集没选：这条不会进任何合集。', '在「作品」里选一个合集')
  }

  return issues
}

/** Whether a work has nothing that would block publishing. */
export function blockingIssues(issues) {
  return issues.filter((issue) => issue.severity === 'blocker')
}
