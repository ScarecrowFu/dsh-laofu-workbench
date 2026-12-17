/**
 * Browser → host for the auto-publish pack. No business rules here: it resolves
 * the pack scope, calls the store / engine, and returns what the page draws.
 */
import { LwbPackGateway, declareRemotes } from '@scitiger-ai/lwb-pack-sdk/gateway'
import { readFile, stat } from 'node:fs/promises'
import { dirname, isAbsolute, resolve } from 'node:path'
import { homedir } from 'node:os'
import { checkWork, platformRules, PLATFORM_ORDER, PLATFORMS, BILIBILI_ZONES } from './auto-publish-constraints.mjs'
import { importEpisode, fromPublishJson } from './auto-publish-importer.mjs'

function text(value, label, max = 4000) {
  if (typeof value !== 'string' || !value.trim()) throw new Error(`${label}不能为空。`)
  if (value.length > max) throw new Error(`${label}太长了。`)
  return value.trim()
}

function expandPath(value) {
  const raw = text(value, '路径', 2000)
  return resolve(raw.startsWith('~') && (raw.length === 1 || raw[1] === '/') ? `${homedir()}${raw.slice(1)}` : raw)
}

export class AutoPublishGateway extends LwbPackGateway {
  static inject = ['autoPublishScope', 'autoPublishStore', 'autoPublishRuns', 'autoPublishEngine']

  constructor(ctx) {
    super(ctx, 'autoPublish', remotes)
  }

  async platforms() {
    return { order: PLATFORM_ORDER, rules: platformRules(), zones: BILIBILI_ZONES }
  }

  /* ---------------------------------------------------------------- works */

  async works() {
    return this.ctx.autoPublishScope.request(() => this.ctx.autoPublishStore.listWorks())
  }

  async work(request) {
    return this.ctx.autoPublishScope.request(async () => {
      const work = await this.ctx.autoPublishStore.getWork(text(request?.id, '作品标识'))
      const issues = checkWork(work, { now: Date.now() })
      return { work, issues }
    })
  }

  /**
   * Import an EP directory. Re-importing the same directory updates the existing
   * work (new covers, fixed copy) instead of making a second copy of it.
   */
  async importEpisode(request) {
    return this.ctx.autoPublishScope.request(async () => {
      const dir = expandPath(request?.path)
      const info = await stat(dir).catch(() => null)
      if (!info?.isDirectory()) throw new Error('这个目录不存在。')
      const existing = await this.ctx.autoPublishStore.findWorkBySource(dir)
      const imported = await importEpisode(dir)
      if (existing) {
        // Import only ever fills what is missing/updated from disk; it never wipes
        // a field the user filled (playlist, collection, schedule).
        const merged = mergeImport(existing, imported)
        return { work: await this.ctx.autoPublishStore.saveWork(existing.id, merged, existing.revision), updated: true, notes: imported.notes }
      }
      const work = await this.ctx.autoPublishStore.createWork(imported)
      return { work, updated: false, notes: imported.notes }
    })
  }

  async importPublishJson(request) {
    return this.ctx.autoPublishScope.request(async () => {
      const file = expandPath(request?.path)
      const data = JSON.parse(await readFile(file, 'utf8'))
      const imported = fromPublishJson(data, { dir: dirname(file) })
      const work = await this.ctx.autoPublishStore.createWork(imported)
      return { work, updated: false, notes: [] }
    })
  }

  async createWork(request) {
    return this.ctx.autoPublishScope.request(async () => {
      const title = typeof request?.title === 'string' ? request.title.trim().slice(0, 200) : ''
      const now = new Date().toISOString()
      const work = await this.ctx.autoPublishStore.createWork({
        episode: typeof request?.episode === 'string' ? request.episode.trim().slice(0, 80) : '',
        title,
        description: '',
        hashtags: [],
        tags: [],
        covers: {},
        video: typeof request?.video === 'string' ? request.video.trim() : '',
        platforms: Object.fromEntries(PLATFORM_ORDER.map((platform) => [platform, {}])),
        source: { kind: 'manual', path: '', importedAt: now },
      })
      return { work, notes: [] }
    })
  }

  async saveWork(request) {
    return this.ctx.autoPublishScope.request(async () => {
      const id = text(request?.id, '作品标识')
      const next = await this.ctx.autoPublishStore.saveWork(id, request?.work, request?.expectedRevision)
      const issues = checkWork(next, { now: Date.now() })
      return { work: next, issues }
    })
  }

  async deleteWork(request) {
    return this.ctx.autoPublishScope.request(() => this.ctx.autoPublishStore.deleteWork(text(request?.id, '作品标识')))
  }

  async checkWork(request) {
    return this.ctx.autoPublishScope.request(async () => {
      const work = await this.ctx.autoPublishStore.getWork(text(request?.id, '作品标识'))
      return checkWork(work, { now: Date.now() })
    })
  }

  /* ------------------------------------------------------------- accounts */

  async accounts() {
    return this.ctx.autoPublishScope.request(async () => {
      const store = this.ctx.autoPublishStore
      const accounts = store.getAccounts()
      const options = {}
      for (const platform of PLATFORM_ORDER) options[platform] = store.optionsFor(platform)
      return { accounts, options }
    })
  }

  async saveAccounts(request) {
    return this.ctx.autoPublishScope.request(async () => {
      const accounts = await this.ctx.autoPublishStore.saveAccounts(request?.accounts || request)
      return { accounts }
    })
  }

  async browserStatus() {
    return this.ctx.autoPublishScope.request(async () => {
      const scope = this.ctx.autoPublishScope
      const status = typeof scope.browser?.status === 'function' ? await scope.browser.status() : null
      return status || { ego: { available: false, command: null, profiles: [], error: '宿主没有提供浏览器探测。' }, chromium: { available: false } }
    })
  }

  /* ----------------------------------------------------------------- runs */

  async runs() {
    return this.ctx.autoPublishScope.request(() => this.ctx.autoPublishRuns.list({ limit: 100 }))
  }

  async run(request) {
    return this.ctx.autoPublishScope.request(async () => {
      const run = await this.ctx.autoPublishRuns.get(text(request?.id, '记录标识'), { refresh: true })
      return { run, log: await this.ctx.autoPublishRuns.readLog(run.id, 200) }
    })
  }

  async startRun(request) {
    return this.ctx.autoPublishScope.request(async () => {
      const store = this.ctx.autoPublishStore
      const work = await store.getWork(text(request?.workId, '作品标识'))
      const platform = text(request?.platform, '平台', 40)
      const mode = request?.mode === 'rehearsal' ? 'rehearsal' : 'now'
      const scheduledFor = typeof request?.scheduledFor === 'string' && request.scheduledFor ? request.scheduledFor : null
      const { run, driving } = await this.ctx.autoPublishEngine.start({ work, platform, mode, scheduledFor })
      // The loop outlives this request; the scope tracks it so unload waits for it.
      this.ctx.autoPublishScope.background(driving.catch(() => {}))
      return run
    })
  }

  async resumeRun(request) {
    return this.ctx.autoPublishScope.request(async () => {
      const id = text(request?.id, '记录标识')
      const promise = this.ctx.autoPublishEngine.resume(id)
      // resume() returns the drive promise; answer with the run as it is now and
      // let the loop report through the record.
      const current = await this.ctx.autoPublishRuns.get(id, { refresh: true })
      this.ctx.autoPublishScope.background(promise.catch(() => {}))
      return current
    })
  }

  async cancelRun(request) {
    return this.ctx.autoPublishScope.request(async () => {
      const id = text(request?.id, '记录标识')
      this.ctx.autoPublishEngine.cancel(id)
      return this.ctx.autoPublishRuns.get(id, { refresh: true })
    })
  }
}

/**
 * Merge a fresh import into an existing work.
 *
 * Import owns what comes from disk (video, covers, the lines the markdown
 * answers); the user owns run-time answers (schedule, playlist, collection,
 * visibility). Import only replaces the first; it fills the second only when
 * the work had nothing there.
 */
function mergeImport(existing, imported) {
  const merged = { ...existing, ...imported, id: existing.id, createdAt: existing.createdAt, revision: existing.revision }
  merged.source = imported.source
  const platforms = {}
  for (const platform of PLATFORM_ORDER) {
    platforms[platform] = { ...(imported.platforms?.[platform] || {}) }
    const prev = existing.platforms?.[platform] || {}
    for (const key of ['schedule', 'playlist', 'collection', 'season', 'album', 'visibility', 'zone', 'declare', 'goods', 'link', 'declareOriginal', 'declaration', 'shortTitle', 'timezone']) {
      if (key === 'shortTitle' && platforms[platform].shortTitle) continue
      if (prev[key] !== undefined && prev[key] !== null && prev[key] !== '') {
        if (platforms[platform][key] === undefined || platforms[platform][key] === null || platforms[platform][key] === '' || key === 'schedule') {
          platforms[platform][key] = prev[key]
        }
      }
    }
    if (!platforms[platform].title && prev.title) platforms[platform].title = prev.title
    if (!platforms[platform].description && prev.description) platforms[platform].description = prev.description
  }
  merged.platforms = platforms
  return merged
}

const remotes = declareRemotes(AutoPublishGateway.prototype, [
  'platforms', 'works', 'work', 'importEpisode', 'importPublishJson', 'createWork', 'saveWork', 'deleteWork', 'checkWork',
  'accounts', 'saveAccounts', 'browserStatus',
  'runs', 'run', 'startRun', 'resumeRun', 'cancelRun',
])

export default AutoPublishGateway
