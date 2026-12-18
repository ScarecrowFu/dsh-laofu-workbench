/**
 * The six platform drivers, and the input they read.
 *
 * The driver bodies under `drivers/` are the scripts that had already been run
 * against the real creator consoles (2026-12). They are kept verbatim on
 * purpose: their value is that every selector in them was tried in a real
 * window, and a rewrite would put all of that back up for re-verification.
 *
 * What the host adds around them:
 *  - the one line `const INPUT = __INPUT__;` becomes a generated JSON literal;
 *  - each round gets a fresh `spaceId` to come back to (ego keeps the tabs);
 *  - output is read line by line as protocol (STAGE / FAILED_AT / DONE / ...).
 */
import { readFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { PLATFORMS, platformHashtags } from './auto-publish-constraints.mjs'
import { toPublishJson } from './auto-publish-importer.mjs'
import { buildIdentityGuardPrelude, guardExpectedIdentity } from './auto-publish-identity-guard.mjs'

const HERE = dirname(fileURLToPath(import.meta.url))

export const DRIVERS = Object.freeze({
  youtube: { file: 'youtube.js', rehearsal: false },
  douyin: { file: 'douyin.js', rehearsal: true },
  bilibili: { file: 'bilibili.js', rehearsal: true },
  wechat: { file: 'wechat.js', rehearsal: true },
  xiaohongshu: { file: 'xiaohongshu.js', rehearsal: true },
  kuaishou: { file: 'kuaishou.js', rehearsal: true },
})

export const DRIVER_INPUT_LINE = 'const INPUT = __INPUT__;'

/** The generated-literal boundary: read one object, run one platform. */
export function jsLiteral(value) {
  return JSON.stringify(value)
    .replace(/\u2028/g, '\\u2028')
    .replace(/\u2029/g, '\\u2029')
}

/** Read the driver body for a platform. */
export async function readDriverSource(platform) {
  const entry = DRIVERS[platform]
  if (!entry) throw new Error(`没有 ${platform} 的平台驱动。`)
  return readFile(join(HERE, 'drivers', entry.file), 'utf8')
}

/** Put the input into the driver's one injection point. */
export function withInput(source, input) {
  if (!source.includes(DRIVER_INPUT_LINE)) throw new Error('平台驱动的 INPUT 注入点不见了。')
  const prelude = input?.expectedIdentity ? '\n' + buildIdentityGuardPrelude() : ''
  return source.replace(DRIVER_INPUT_LINE, () => `const INPUT = ${jsLiteral(input)};${prelude}`)
}

/**
 * The INPUT a driver expects: the flat publish.json shape (platform-targeted),
 * plus the run-time fields the CLI wrappers used to add.
 */
export function buildDriverInput({ work, platform, accounts = { defaults: {} }, spaceId = null, rehearsal = false, now = new Date(), expected = undefined }) {
  const out = toPublishJson(work, platform)
  const p = out.platforms[platform] ? { ...out.platforms[platform] } : {}
  const defaults = accounts.defaults?.[platform] || {}
  const pick = (key, fallback = '') => (p[key] === undefined || p[key] === null || p[key] === '' ? fallback : p[key])

  if (platform === 'youtube') {
    p.channelUrl = pick('channelUrl', defaults.channelUrl || '')
    if (!p.channelUrl) throw new Error('YouTube 缺 channelUrl：先到「账号」页填频道地址。')
    p.playlist = p.playlist ?? defaults.playlist ?? ''
    p.visibility = pick('visibility', defaults.visibility || 'private')
    if (p.madeForKids === undefined) p.madeForKids = false
  }
  if (platform === 'douyin') {
    p.homeUrl = pick('homeUrl', 'https://creator.douyin.com/creator-micro/home')
    p.cover = pick('cover', work.covers?.['3:4'] || work.covers?.['4:3'] || '')
    p.collection = p.collection ?? defaults.collection ?? ''
    p.hashtags = p.hashtags?.length ? p.hashtags : platformHashtags(work, 'douyin')
    p.visibility = pick('visibility', 'public')
  }
  if (platform === 'bilibili') {
    p.cover = pick('cover', work.covers?.['4:3'] || '')
    p.zone = pick('zone', defaults.zone || '人工智能')
    p.declare = pick('declare', defaults.declare || '内容无需标注')
    p.season = p.season ?? defaults.season ?? ''
    p.goods = p.goods || null
    p.tags = p.tags?.length ? p.tags : (work.tags || [])
    p.timezone = pick('timezone', '(UTC+08:00) Beijing, Chongqing, Hong Kong SAR, Urumqi')
  }
  if (platform === 'wechat') {
    p.cover34 = pick('cover34', work.covers?.['3:4'] || '')
    p.cover43 = pick('cover43', work.covers?.['4:3'] || '')
    p.shortTitle = pick('shortTitle', defaults.shortTitle || '')
    p.album = p.album ?? defaults.album ?? ''
    p.hashtags = p.hashtags?.length ? p.hashtags : platformHashtags(work, 'wechat')
    if (p.declareOriginal === undefined) p.declareOriginal = false
    if (p.link === undefined) p.link = null
  }
  if (platform === 'xiaohongshu') {
    p.cover = pick('cover', work.covers?.['3:4'] || work.covers?.['4:3'] || '')
    p.collection = p.collection ?? defaults.collection ?? ''
    p.hashtags = p.hashtags?.length ? p.hashtags : platformHashtags(work, 'xiaohongshu')
  }
  if (platform === 'kuaishou') {
    p.cover = pick('cover', work.covers?.['3:4'] || work.covers?.['4:3'] || '')
    p.collection = p.collection ?? defaults.collection ?? ''
    p.declaration = pick('declaration', defaults.declaration || '')
    p.hashtags = p.hashtags?.length ? p.hashtags : platformHashtags(work, 'kuaishou')
  }
  out.platforms = { ...out.platforms, [platform]: p }

  return {
    ...out,
    spaceId,
    profileId: accounts.profiles?.[platform] || undefined,
    expectedIdentity: guardExpectedIdentity(platform, accounts, expected),
    ...(DRIVERS[platform]?.rehearsal ? { noSubmit: Boolean(rehearsal) } : {}),
    ...(platform === 'wechat' ? { videoSizeMB: Math.round(Number(work.videoBytes || 0) / 1048576) || undefined } : {}),
  }
}

/** Runtime fields the driver reads at the top level that are not in publish.json. */
export function rehearsalSupported(platform) {
  return Boolean(DRIVERS[platform]?.rehearsal)
}

/** A short, user-facing name for a STAGE line the driver printed. */
export function stageLabel(stage) {
  if (!stage) return ''
  const map = {
    open_studio: '打开频道',
    open_create_menu: '打开发布入口',
    click_upload_item: '选上传视频',
    choose_file: '选择文件',
    upload_video: '上传视频',
    wait_upload: '等上传完成',
    title: '填标题',
    description: '填描述',
    cover: '设封面',
    playlist: '选播放列表',
    schedule: '设定时',
    submit: '提交',
    verify: '核验结果',
    open_home: '打开首页',
    open_upload: '打开上传页',
    resume_existing_upload: '接着上次的上传',
    collect_fields: '填表',
    collection: '选合集',
    cover_34: '设 3:4 封面',
    cover_43: '设 4:3 封面',
    topic: '填话题',
    topics: '填话题',
    publish: '发布',
  }
  return map[stage] || stage.replace(/_/g, ' ')
}

export { PLATFORMS }
