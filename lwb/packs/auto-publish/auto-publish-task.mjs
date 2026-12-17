/**
 * The task: one video going out once.
 *
 * This is the only record a user sees. It holds what they gave (video, copy,
 * covers) and what each platform will receive; the six drivers and the 体检
 * read a flattened `contract` view of it, so the rules live in exactly one
 * place and the user never has to look at a contract file.
 */
import { PLATFORM_ORDER, PLATFORMS, platformDefaults } from './auto-publish-constraints.mjs'

const TASK_NAME = /^[^\\/:*?"<>|]{1,120}$/u

function text(value, max = 4000) {
  return String(value == null ? '' : value).slice(0, max)
}

function list(value, maxItems = 60, maxLength = 60) {
  if (!Array.isArray(value)) return []
  const out = []
  for (const item of value) {
    const clean = text(item, maxLength).trim()
    if (clean && !out.includes(clean)) out.push(clean)
    if (out.length >= maxItems) break
  }
  return out
}

function scheduleOf(value) {
  if (!value || typeof value !== 'object') return null
  const date = text(value.date, 10)
  const time = text(value.time, 5)
  if (!/^\d{4}-\d{2}-\d{2}$/u.test(date) || !/^\d{2}:\d{2}$/u.test(time)) return null
  return { at: `${date}T${time}`, date, time, timezone: text(value.timezone, 40) || 'Asia/Shanghai', utcOffset: text(value.utcOffset, 8) || '+08:00' }
}

/** A blank task: nothing filled, every platform on, nothing scheduled. */
export function blankTask(now = new Date()) {
  const at = now.toISOString()
  return {
    schemaVersion: 1,
    id: '',
    revision: 1,
    createdAt: at,
    updatedAt: at,
    video: { path: '', bytes: 0, name: '' },
    copy: { title: '', description: '', tags: [], hashtags: [] },
    covers: { '16:9': '', '4:3': '', '3:4': '' },
    platforms: Object.fromEntries(PLATFORM_ORDER.map((platform) => [platform, { enabled: true, ...platformDefaults(platform) }])),
    adapt: { at: null, source: null, notes: {} },
    publish: { confirmEachTime: true },
  }
}

/** Coerce an edited task into the stored shape. Unknown keys are dropped on purpose. */
export function normalizeTask(input, previous = null) {
  const base = previous || blankTask()
  if (!input || typeof input !== 'object') throw new Error('任务内容无效。')
  const task = {
    schemaVersion: 1,
    id: base.id,
    instruction: text(input.instruction ?? base.instruction, 500),
    revision: base.revision,
    createdAt: base.createdAt,
    updatedAt: base.updatedAt,
    video: {
      path: text(input.video?.path ?? base.video.path, 2000).trim(),
      bytes: Number.isFinite(input.video?.bytes) ? Math.max(0, Math.trunc(input.video.bytes)) : base.video.bytes,
      name: text(input.video?.name ?? base.video.name, 200).trim(),
    },
    copy: {
      title: text(input.copy?.title ?? base.copy.title, 300).trim(),
      description: text(input.copy?.description ?? base.copy.description, 20_000),
      tags: list(input.copy?.tags ?? base.copy.tags),
      hashtags: list(input.copy?.hashtags ?? base.copy.hashtags),
    },
    covers: { '16:9': '', '4:3': '', '3:4': '' },
    platforms: {},
    adapt: {
      at: input.adapt?.at === null ? null : typeof input.adapt?.at === 'string' ? input.adapt.at : previous?.adapt.at ?? null,
      source: input.adapt?.source === 'model' || input.adapt?.source === 'rules' ? input.adapt.source : (previous ? previous.adapt.source : null),
      notes: input.adapt?.notes ?? previous?.adapt?.notes ?? {},
    },
    publish: { confirmEachTime: input.publish?.confirmEachTime !== false },
  }
  for (const ratio of ['16:9', '4:3', '3:4', '9:16']) {
    const file = text(input.covers?.[ratio] ?? base.covers[ratio], 2000).trim()
    if (file) task.covers[ratio] = file
  }

  for (const platform of PLATFORM_ORDER) {
    const rule = PLATFORMS[platform]
    const incoming = input.platforms?.[platform] || {}
    const previousOne = base.platforms?.[platform] || {}
    const entry = {
      enabled: incoming.enabled === undefined ? (previousOne.enabled !== false) : Boolean(incoming.enabled),
      schedule: scheduleOf(Object.hasOwn(incoming, 'schedule') ? incoming.schedule : previousOne.schedule),
    }
    // Per-platform copy overrides. An empty string means "use the task's copy",
    // which is what the drivers already do when the field is absent.
    entry.title = text(incoming.title ?? previousOne.title, 300).trim()
    entry.description = text(incoming.description ?? previousOne.description, 20_000).trim()
    entry.hashtags = list(incoming.hashtags ?? previousOne.hashtags)
    entry.tags = list(incoming.tags ?? previousOne.tags, 20)
    for (const key of Object.keys(rule.defaults)) {
      const fallback = rule.defaults[key]
      const value = incoming[key] ?? previousOne[key]
      entry[key] = typeof fallback === 'boolean' ? (value === undefined ? fallback : Boolean(value)) : text(value ?? fallback, 300)
    }
    entry.locked = Boolean(incoming.locked ?? previousOne.locked)
    if (previous && JSON.stringify(task.copy) !== JSON.stringify(previous.copy)) {
      task.adapt = { at: null, source: null, notes: {} }
      if (!entry.locked) {
        Object.assign(entry, { title: '', description: '', tags: [], hashtags: [] })
        if (platform === 'wechat') entry.shortTitle = ''
      }
    }
    task.platforms[platform] = entry
  }
  return task
}

/**
 * The flat shape the rules and the six drivers read.
 *
 * Same fields `publish.json` always had: title / description / tags / hashtags /
 * covers / video / platforms.<p>. Keeping this seam means the 40 field rules and
 * the driver inputs did not have to change when the user-facing model did.
 */
export function contractOf(task) {
  return {
    // The engine keys runs on the task and needs the revision it started from,
    // so the contract carries both; everything else is the flat publish shape.
    id: task.id,
    revision: task.revision,
    episode: task.video?.name || '',
    videoBytes: task.video?.bytes,
    video: task.video?.path || '',
    title: task.copy?.title || '',
    description: task.copy?.description || '',
    tags: task.copy?.tags || [],
    hashtags: task.copy?.hashtags || [],
    covers: task.covers || {},
    platforms: task.platforms || {},
  }
}

/** What the file path is allowed to look like before we touch disk with it. */
export function assertVideoPath(value) {
  const path = text(value, 2000).trim()
  if (!path) throw new Error('还没有选视频文件。')
  if (/^https?:/iu.test(path)) throw new Error('请填本机文件的路径，不是网址。')
  const name = path.split('/').pop() || ''
  if (!TASK_NAME.test(name)) throw new Error('这个路径看起来不是一个视频文件。')
  return { path, name }
}

/** A one-line summary for the task list: what is left and what is wrong. */
export function taskSummary(task, issues) {
  const enabled = PLATFORM_ORDER.filter((platform) => task.platforms?.[platform]?.enabled !== false)
  const blockers = (issues || []).filter((issue) => issue.severity === 'blocker' && (!issue.platform || enabled.includes(issue.platform)))
  return { enabled: enabled.length, blockers: blockers.length }
}