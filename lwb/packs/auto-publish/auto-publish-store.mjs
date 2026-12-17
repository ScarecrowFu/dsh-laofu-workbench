/**
 * Durable records this pack owns: works, accounts, preferences.
 *
 * Everything sits under `<pack workspace>/data`; the host already gave this pack
 * that directory and owns its lifecycle. One JSON file per work, written with
 * the SDK's atomic writer behind a SerialQueue so two saves cannot interleave.
 */
import { randomUUID } from 'node:crypto'
import { mkdir, readdir, readFile } from 'node:fs/promises'
import { join, resolve, sep } from 'node:path'
import { SerialQueue, writeJsonAtomic } from '../../pack-sdk/store.mjs'
import { PLATFORM_ORDER, PLATFORMS, DEFAULT_TIMEZONE } from './auto-publish-constraints.mjs'

const ID = /^[a-f0-9-]{36}$/u

function clone(value) {
  return value === undefined ? undefined : JSON.parse(JSON.stringify(value))
}

function nowIso() {
  return new Date().toISOString()
}

function cleanText(value, label, max = 200) {
  if (typeof value !== 'string') throw new Error(`${label}必须是文本。`)
  const text = value.trim()
  if (!text) throw new Error(`${label}不能为空。`)
  if (text.length > max) throw new Error(`${label}不能超过 ${max} 个字符。`)
  return text
}

/** Baseline account document. Empty on purpose: no author's playlist or course name ships here. */
export function defaultAccounts() {
  const defaults = {}
  for (const platform of PLATFORM_ORDER) defaults[platform] = { ...PLATFORMS[platform].defaults }
  return {
    schemaVersion: 1,
    profiles: Object.fromEntries(PLATFORM_ORDER.map((platform) => [platform, ''])),
    defaults,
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
    prefs: { leadMinutes: 60, timezone: DEFAULT_TIMEZONE },
  }
}

function normalizeAccounts(input) {
  const base = defaultAccounts()
  if (!input || typeof input !== 'object') return base
  for (const platform of PLATFORM_ORDER) {
    if (typeof input.profiles?.[platform] === 'string') base.profiles[platform] = input.profiles[platform].slice(0, 120)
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

function assertWorkId(id) {
  const value = String(id || '')
  if (!ID.test(value)) throw new Error('作品标识无效。')
  return value
}

function normalizeWork(raw, { id, revision, createdAt, updatedAt }) {
  const work = clone(raw)
  delete work.notes
  return {
    ...work,
    schemaVersion: 1,
    id,
    revision,
    createdAt,
    updatedAt,
  }
}

export class AutoPublishStore {
  /** @param {string} workspacePath the pack workspace handed out by the host */
  constructor(workspacePath) {
    this.root = join(workspacePath, 'data')
    this.worksDir = join(this.root, 'works')
    this.accountsPath = join(this.root, 'accounts.json')
    this.writes = new SerialQueue()
    this.accounts = null
    this.cache = new Map()
  }

  async init() {
    await mkdir(this.worksDir, { recursive: true, mode: 0o700 })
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

  /* --------------------------------------------------------------- works */

  async #readWork(id) {
    const file = join(this.worksDir, `${assertWorkId(id)}.json`)
    const stored = await this.#json(file, null)
    if (!stored) return null
    if (stored.id !== id || !Number.isInteger(stored.revision)) throw new Error('作品记录损坏。')
    return stored
  }

  /** Newest first. Each summary is the whole work; the list is small by design. */
  async listWorks() {
    let names
    try { names = await readdir(this.worksDir) } catch { return [] }
    const out = []
    for (const name of names) {
      if (!name.endsWith('.json')) continue
      const id = name.slice(0, -5)
      if (!ID.test(id)) continue
      const work = await this.#readWork(id).catch(() => null)
      if (work) out.push(work)
    }
    out.sort((a, b) => String(b.updatedAt).localeCompare(String(a.updatedAt)))
    return out
  }

  async getWork(id, { refresh = false } = {}) {
    const key = assertWorkId(id)
    if (!refresh && this.cache.has(key)) return clone(this.cache.get(key))
    const work = await this.#readWork(key)
    if (!work) throw new Error('找不到这条作品。')
    this.cache.set(key, work)
    return clone(work)
  }

  /**
   * Persist a work that already has an id + revision (normally from the importer).
   * A new work gets its identity here; the caller never picks the id.
   */
  async createWork(input) {
    return this.writes.run('works', async () => {
      const id = randomUUID()
      const at = nowIso()
      const work = normalizeWork(input, { id, revision: 1, createdAt: at, updatedAt: at })
      await writeJsonAtomic(join(this.worksDir, `${id}.json`), work)
      this.cache.set(id, work)
      return clone(work)
    })
  }

  /**
   * Replace a work. `expectedRevision` is the revision the page loaded; a stale
   * page cannot silently overwrite a newer edit.
   */
  async saveWork(id, input, expectedRevision) {
    const key = assertWorkId(id)
    return this.writes.run(`work:${key}`, async () => {
      const current = await this.#readWork(key)
      if (!current) throw new Error('找不到这条作品。')
      const seen = expectedRevision ?? input?.revision
      if (seen !== current.revision) throw new Error('这条作品已经改过了，刷新后再保存。')
      const work = normalizeWork(input, {
        id: key,
        revision: current.revision + 1,
        createdAt: current.createdAt,
        updatedAt: nowIso(),
      })
      await writeJsonAtomic(join(this.worksDir, `${key}.json`), work)
      this.cache.set(key, work)
      return clone(work)
    })
  }

  async deleteWork(id) {
    const key = assertWorkId(id)
    return this.writes.run(`work:${key}`, async () => {
      const { unlink } = await import('node:fs/promises')
      await unlink(join(this.worksDir, `${key}.json`)).catch((error) => { if (error?.code !== 'ENOENT') throw error })
      this.cache.delete(key)
      return { id: key }
    })
  }

  /** An import of the same directory should land on the same work, not a copy. */
  async findWorkBySource(dir) {
    const path = resolve(dir)
    for (const work of await this.listWorks()) {
      if (work.source?.kind === 'directory' && work.source.path && resolve(work.source.path) === path) return work
    }
    return null
  }

  /* ------------------------------------------------------------ accounts */

  getAccounts() {
    return clone(this.accounts || defaultAccounts())
  }

  async saveAccounts(patch) {
    const next = normalizeAccounts({ ...this.getAccounts(), ...(patch && typeof patch === 'object' ? patch : {}) })
    await writeJsonAtomic(this.accountsPath, next)
    this.accounts = next
    return clone(next)
  }

  /** Merge one platform's defaults (what the 账号 page edits). */
  async saveDefaults(platform, defaults) {
    if (!PLATFORMS[platform]) throw new Error('平台无效。')
    const accounts = this.getAccounts()
    accounts.defaults[platform] = { ...accounts.defaults[platform], ...(defaults && typeof defaults === 'object' ? defaults : {}) }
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

  /** What the 作品 page offers in a dropdown, per platform. */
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

export function newWorkId() {
  return randomUUID()
}
