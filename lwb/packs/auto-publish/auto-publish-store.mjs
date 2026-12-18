/**
 * Durable records this pack owns: tasks and account settings.
 *
 * One JSON file per task; accounts are a single document. Both are written with
 * the SDK's atomic writer behind a SerialQueue, and a task save carries the
 * revision the page loaded so a stale tab cannot overwrite a newer edit.
 */
import { randomUUID } from 'node:crypto'
import { mkdir, readdir, readFile, unlink } from 'node:fs/promises'
import { join, resolve, sep } from 'node:path'
import { SerialQueue, writeJsonAtomic } from '../../pack-sdk/store.mjs'
import { PLATFORM_ORDER, PLATFORMS, DEFAULT_TIMEZONE } from './auto-publish-constraints.mjs'
import { blankTask, normalizeTask, withTargetSelection, withTargetSupplement, withoutTargetSupplement } from './auto-publish-task.mjs'
import { applyReuseCopy } from './auto-publish-reuse.mjs'
import { removeTaskAssets } from './auto-publish-assets.mjs'

const ID = /^[a-f0-9-]{36}$/u

function clone(value) { return value === undefined ? undefined : JSON.parse(JSON.stringify(value)) }
function nowIso() { return new Date().toISOString() }

/** Baseline account document. Empty on purpose: no author's playlist or course name ships here. */
export function defaultAccounts() {
  const defaults = {}
  for (const platform of PLATFORM_ORDER) defaults[platform] = { ...PLATFORMS[platform].defaults }
  return {
    schemaVersion: 1,
    profiles: Object.fromEntries(PLATFORM_ORDER.map((platform) => [platform, ''])),
    defaults,
    // What the owner expects the platform account to be, and the latest
    // read-back. A browser profile never stands in for this.
    identities: Object.fromEntries(PLATFORM_ORDER.map((platform) => [platform, { expected: '' }])),
    lists: {
      playlists: [],
      douyinCollections: [],
      wechatAlbums: [],
      xhsCollections: [],
      ksCollections: [],
      bilibiliSeasons: [],
      bilibiliGoods: [],
      wechatCourses: [],
    },
    lastCheck: {},
    prefs: { leadMinutes: 60, timezone: DEFAULT_TIMEZONE, autoRecheck: false },
  }
}

function normalizeAccounts(input) {
  const base = defaultAccounts()
  if (!input || typeof input !== 'object') return base
  for (const platform of PLATFORM_ORDER) {
    if (typeof input.profiles?.[platform] === 'string') base.profiles[platform] = input.profiles[platform].slice(0, 120)
    if (typeof input.identities?.[platform]?.expected === 'string') {
      base.identities[platform].expected = input.identities[platform].expected.trim().slice(0, 120)
    }
    if (input.defaults?.[platform] && typeof input.defaults[platform] === 'object') {
      base.defaults[platform] = { ...base.defaults[platform], ...input.defaults[platform] }
    }
    if (input.lastCheck?.[platform] && typeof input.lastCheck[platform] === 'object') {
      base.lastCheck[platform] = input.lastCheck[platform]
    }
  }
  for (const key of Object.keys(base.lists)) {
    if (Array.isArray(input.lists?.[key])) {
      base.lists[key] = [...new Set(input.lists[key].filter((item) => typeof item === 'string' && item.trim()).map((item) => item.trim()))].slice(0, 200)
    }
  }
  if (input.prefs && typeof input.prefs === 'object') base.prefs = { ...base.prefs, ...input.prefs }
  return base
}

function assertTaskId(id) {
  const value = String(id || '')
  if (!ID.test(value)) throw new Error('任务标识无效。')
  return value
}

export class AutoPublishStore {
  /** @param {string} workspacePath the pack workspace handed out by the host */
  constructor(workspacePath) {
    this.root = join(workspacePath, 'data')
    this.tasksDir = join(this.root, 'tasks')
    this.accountsPath = join(this.root, 'accounts.json')
    this.writes = new SerialQueue()
    this.accounts = null
    this.cache = new Map()
  }

  async init() {
    await mkdir(this.tasksDir, { recursive: true, mode: 0o700 })
    await this.#loadAccounts()
    return this
  }

  async #json(path, fallback) {
    try { return JSON.parse(await readFile(path, 'utf8')) } catch (error) {
      if (error?.code === 'ENOENT') return fallback
      throw error
    }
  }

  async #loadAccounts() {
    const stored = await this.#json(this.accountsPath, null)
    this.accounts = normalizeAccounts(stored)
    if (!stored) await writeJsonAtomic(this.accountsPath, this.accounts)
  }

  /* ---------------------------------------------------------------- tasks */

  #file(id) { return join(this.tasksDir, `${assertTaskId(id)}.json`) }

  async #readTask(id) {
    const stored = await this.#json(this.#file(id), null)
    if (!stored) return null
    if (stored.id !== id || !Number.isInteger(stored.revision)) throw new Error('任务记录损坏。')
    return stored
  }

  /** Newest first. The list is small by design: one video is one task. */
  async listTasks() {
    let names
    try { names = await readdir(this.tasksDir) } catch { return [] }
    const out = []
    for (const name of names) {
      if (!name.endsWith('.json')) continue
      const id = name.slice(0, -5)
      if (!ID.test(id)) continue
      const task = await this.#readTask(id).catch(() => null)
      if (task) out.push(task)
    }
    out.sort((left, right) => String(right.updatedAt).localeCompare(String(left.updatedAt)))
    return out
  }

  async getTask(id, { refresh = false } = {}) {
    const key = assertTaskId(id)
    if (!refresh && this.cache.has(key)) return clone(this.cache.get(key))
    const task = await this.#readTask(key)
    if (!task) throw new Error('找不到这条发布任务。')
    this.cache.set(key, task)
    return clone(task)
  }

  /**
   * A new task from a blank (or partially filled) draft.
   *
   * `options.id` lets a caller reserve a task id before writing the task so
   * handoff media can be frozen under `data/assets/<taskId>/` first. Without
   * it the store picks a fresh UUID as before.
   */
  async createTask(draft = {}, options = {}) {
    return this.writes.run('tasks', async () => {
      const id = options?.id === undefined ? randomUUID() : assertTaskId(options.id)
      const at = nowIso()
      const base = { ...blankTask(), ...draft, id, revision: 1, createdAt: at, updatedAt: at }
      const task = normalizeTask(base)
      for (const id of PLATFORM_ORDER) {
        const defaults = this.accounts?.defaults?.[id] || {}
        const fields = task.platforms[id]
        for (const key of Object.keys(PLATFORMS[id].defaults)) {
          if (['visibility','declareOriginal','shortTitle'].includes(key)) continue
          if (typeof defaults[key] === 'string' && defaults[key] && (!fields[key] || key === 'zone' && !draft.platforms?.[id]?.zone)) fields[key] = defaults[key]
        }
      }
      task.id = id
      task.revision = 1
      task.createdAt = at
      task.updatedAt = at
      await writeJsonAtomic(this.#file(id), task)
      this.cache.set(id, task)
      return clone(task)
    })
  }

  /**
   * Replace a task. `expectedRevision` is what the page loaded; a stale page
   * cannot silently overwrite a newer edit.
   */
  async saveTask(id, input, expectedRevision) {
    const key = assertTaskId(id)
    return this.writes.run(`task:${key}`, async () => {
      const current = await this.#readTask(key)
      if (!current) throw new Error('找不到这条发布任务。')
      const seen = expectedRevision ?? input?.revision
      if (seen !== current.revision) throw new Error('这条任务已经改过了，刷新后再保存。')
      const task = normalizeTask(input, current)
      task.id = key
      task.revision = current.revision + 1
      task.createdAt = current.createdAt
      task.updatedAt = nowIso()
      await writeJsonAtomic(this.#file(key), task)
      this.cache.set(key, task)
      return clone(task)
    })
  }

  /**
   * Explicitly choose one of the frozen platform accounts of a handoff draft.
   * This is a separate operation because an ordinary save may never change the
   * target scope, the candidate list or the frozen source version.
   */
  async selectTarget(id, platform, expected, expectedRevision) {
    const key = assertTaskId(id)
    return this.writes.run(`task:${key}`, async () => {
      const current = await this.#readTask(key)
      if (!current) throw new Error('找不到这条发布任务。')
      const seen = expectedRevision ?? current.revision
      if (seen !== current.revision) throw new Error('这条任务已经改过了，刷新后再选择。')
      const next = withTargetSelection(current, platform, expected)
      const task = normalizeTask(next, current)
      // normalizeTask copies the previous selection on purpose; the dedicated
      // operation is the one path allowed to replace it.
      task.targetSelection = next.targetSelection
      task.id = key
      task.revision = current.revision + 1
      task.createdAt = current.createdAt
      task.updatedAt = nowIso()
      await writeJsonAtomic(this.#file(key), task)
      this.cache.set(key, task)
      return clone(task)
    })
  }

  /**
   * Add one draft-only platform target where the frozen creator snapshot has
   * no candidate. Like selectTarget it is a separate operation, because an
   * ordinary form save may never change the target scope.
   */
  async supplementTarget(id, platform, expected, expectedRevision) {
    const key = assertTaskId(id)
    return this.writes.run(`task:${key}`, async () => {
      const current = await this.#readTask(key)
      if (!current) throw new Error('找不到这条发布任务。')
      // A supplement is a correction like a selection: the caller must state
      // the revision it read. Silently defaulting to the newest revision lets a
      // stale page revoke a supplement it never saw.
      if (!Number.isInteger(expectedRevision)) throw new Error('缺少任务版本，请刷新后再补充目标。')
      if (expectedRevision !== current.revision) throw new Error('这条任务已经改过了，刷新后再补充目标。')
      const next = withTargetSupplement(current, platform, expected)
      const task = normalizeTask(next, current)
      // normalizeTask carries the previous field on purpose; the dedicated
      // operation is the one path allowed to write the supplement.
      task.targetSupplements = next.targetSupplements
      task.id = key
      task.revision = current.revision + 1
      task.createdAt = current.createdAt
      task.updatedAt = nowIso()
      await writeJsonAtomic(this.#file(key), task)
      this.cache.set(key, task)
      return clone(task)
    })
  }

  /** Remove one draft-only supplement. The frozen creator target is untouched. */
  async removeTargetSupplement(id, platform, expectedRevision) {
    const key = assertTaskId(id)
    return this.writes.run(`task:${key}`, async () => {
      const current = await this.#readTask(key)
      if (!current) throw new Error('找不到这条发布任务。')
      if (!Number.isInteger(expectedRevision)) throw new Error('缺少任务版本，请刷新后再撤销补充。')
      if (expectedRevision !== current.revision) throw new Error('这条任务已经改过了，刷新后再撤销补充。')
      const next = withoutTargetSupplement(current, platform)
      const task = normalizeTask(next, current)
      task.targetSupplements = next.targetSupplements
      task.id = key
      task.revision = current.revision + 1
      task.createdAt = current.createdAt
      task.updatedAt = nowIso()
      await writeJsonAtomic(this.#file(key), task)
      this.cache.set(key, task)
      return clone(task)
    })
  }

  /**
   * Copy locked platform words from one previous cut of the same work.
   *
   * This is a dedicated operation, not a normal form save: it carries only
   * title/body/tags/hashtags and a platform short title, and it writes the old
   * lock baseline after normalization. The caller must state both the draft
   * revision it read and the source draft revision it was shown, so a stale
   * tab or an edited old draft fails instead of silently copying newer text.
   */
  async reuseLockedCopy(id, selections, expectedRevision) {
    const key = assertTaskId(id)
    return this.writes.run(`task:${key}`, async () => {
      const current = await this.#readTask(key)
      if (!current) throw new Error('找不到这条发布任务。')
      if (!Number.isInteger(expectedRevision)) throw new Error('缺少任务版本，请刷新后再沿用旧稿。')
      if (expectedRevision !== current.revision) throw new Error('这条任务已经改过了，刷新后再沿用旧稿。')
      if (!Array.isArray(selections) || !selections.length) throw new Error('请选择要沿用的平台旧稿。')
      const picked = []
      const seenPlatforms = new Set()
      for (const raw of selections) {
        const platform = String(raw?.platform || '').trim().toLowerCase()
        if (!PLATFORMS[platform]) throw new Error('平台无效。')
        if (seenPlatforms.has(platform)) throw new Error('同一个平台只能沿用一份旧稿。')
        seenPlatforms.add(platform)
        const sourceTaskId = String(raw?.sourceTaskId || '')
        if (!ID.test(sourceTaskId)) throw new Error('旧稿标识无效。')
        if (!Number.isInteger(raw?.expectedSourceRevision)) throw new Error('缺少旧稿版本，请刷新对照后再沿用。')
        picked.push({ platform, sourceTaskId, expectedSourceRevision: raw.expectedSourceRevision })
      }
      const sourceCache = new Map()
      const baselines = {}
      let next = current
      for (const pick of picked) {
        let source = sourceCache.get(pick.sourceTaskId)
        if (!source) {
          source = await this.#readTask(pick.sourceTaskId)
          if (!source) throw new Error('这份旧稿已经不存在，请刷新对照后再选择。')
          sourceCache.set(pick.sourceTaskId, source)
        }
        if (source.revision !== pick.expectedSourceRevision) {
          throw new Error('这份旧稿已经改过了，请刷新对照后再沿用。')
        }
        const applied = applyReuseCopy(next, source, pick.platform)
        next = applied.task
        baselines[pick.platform] = applied.lockBase
      }
      const task = normalizeTask(next, current)
      // normalizeTask treats the first lock as a new snapshot. Reuse is the one
      // path that must keep the *old* baseline so the difference against this
      // version stays visible until it is explicitly checked or unlocked.
      for (const [platform, lockBase] of Object.entries(baselines)) {
        task.platforms[platform].locked = true
        task.platforms[platform].lockBase = lockBase
      }
      task.id = key
      task.revision = current.revision + 1
      task.createdAt = current.createdAt
      task.updatedAt = nowIso()
      await writeJsonAtomic(this.#file(key), task)
      this.cache.set(key, task)
      return clone(task)
    })
  }

  async deleteTask(id) {
    const key = assertTaskId(id)
    return this.writes.run(`task:${key}`, async () => {
      await unlink(this.#file(key)).catch((error) => { if (error?.code !== 'ENOENT') throw error })
      // The frozen handoff copies belong to this task alone: deleting the
      // task deletes them too, so a removed video does not stay on disk.
      await removeTaskAssets(this.root, key)
      this.cache.delete(key)
      return { id: key }
    })
  }

  /* ------------------------------------------------------------- accounts */

  getAccounts() {
    return clone(this.accounts || defaultAccounts())
  }

  async saveAccounts(patch) {
    return this.writes.run('accounts', async () => {
      const next = normalizeAccounts({ ...this.getAccounts(), ...(patch && typeof patch === 'object' ? patch : {}) })
      await writeJsonAtomic(this.accountsPath, next)
      this.accounts = next
      return clone(next)
    })
  }

  /** Merge one platform's defaults (what the 账号 page edits). */
  async saveDefaults(platform, defaults) {
    if (!PLATFORMS[platform]) throw new Error('平台无效。')
    const accounts = this.getAccounts()
    accounts.defaults[platform] = { ...accounts.defaults[platform], ...(defaults && typeof defaults === 'object' ? defaults : {}) }
    return this.saveAccounts(accounts)
  }

  /** Record one platform read-back; the expectation stays the owner's setting. */
  async saveIdentityCheck(platform, record) {
    if (!PLATFORMS[platform]) throw new Error('平台无效。')
    const accounts = this.getAccounts()
    accounts.lastCheck = { ...(accounts.lastCheck || {}), [platform]: record }
    return this.saveAccounts(accounts)
  }

  /** Which account lists each platform's contract fields pick from. */
  static OPTION_LISTS = {
    youtube: { playlist: 'playlists' },
    douyin: { collection: 'douyinCollections' },
    bilibili: { season: 'bilibiliSeasons', goods: 'bilibiliGoods' },
    wechat: { album: 'wechatAlbums', linkCourse: 'wechatCourses' },
    xiaohongshu: { collection: 'xhsCollections' },
    kuaishou: { collection: 'ksCollections' },
  }

  optionsFor(platform) {
    if (!PLATFORMS[platform]) throw new Error('平台无效。')
    const accounts = this.getAccounts()
    const lists = {}
    for (const [field, key] of Object.entries(AutoPublishStore.OPTION_LISTS[platform] || {})) {
      lists[field] = (accounts.lists[key] || []).slice(0, 200)
    }
    return { platform, defaults: accounts.defaults[platform] || {}, lists }
  }
}

/** A safe child path under the pack workspace. Used for screenshot/log paths. */
export function insideWorkspace(root, ...segments) {
  const target = resolve(root, ...segments)
  const rel = target.slice(resolve(root).length)
  if (!rel.startsWith(sep) && rel !== '') throw new Error('路径越过了工作区。')
  return target
}

export function newTaskId() { return randomUUID() }
