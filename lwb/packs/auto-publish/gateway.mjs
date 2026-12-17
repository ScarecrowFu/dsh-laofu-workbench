/**
 * Browser → host for the auto-publish pack.
 *
 * The browser only ever sees two things: one task (a video, its copy and what
 * each platform will receive) and the account settings. Everything else — the
 * contract shape, the driver inputs, the round loop — stays behind this seam.
 */
import { LwbPackGateway, declareRemotes } from '@scitiger-ai/lwb-pack-sdk/gateway'
import { readFile, stat } from 'node:fs/promises'
import { dirname, basename, isAbsolute, resolve, join } from 'node:path'
import { homedir } from 'node:os'
import { checkWork, blockingIssues, platformRules, PLATFORM_ORDER, PLATFORMS, BILIBILI_ZONES } from './auto-publish-constraints.mjs'
import { contractOf, assertVideoPath, normalizeTask } from './auto-publish-task.mjs'
import { mergeAdaptation } from './auto-publish-adapt.mjs'
import { importEpisode } from './auto-publish-importer.mjs'

function text(value, label, max = 4000) {
  if (typeof value !== 'string' || !value.trim()) throw new Error(`${label}不能为空。`)
  if (value.length > max) throw new Error(`${label}太长了。`)
  return value.trim()
}

function expandPath(value) {
  const raw = text(value, '路径', 2000)
  return resolve(raw.startsWith('~') && (raw.length === 1 || raw[1] === '/') ? `${homedir()}${raw.slice(1)}` : raw)
}

/** The 体检 for one task: blockers that would stop a platform, warnings that would only hurt. */
function issuesOf(task) {
  return checkWork(contractOf(task), { now: Date.now() })
}

export class AutoPublishGateway extends LwbPackGateway {
  static inject = ['autoPublishScope', 'autoPublishStore', 'autoPublishRuns', 'autoPublishEngine', 'autoPublishAdapter']

  constructor(ctx) {
    super(ctx, 'autoPublish', remotes)
  }

  /** One read for the whole first screen: tasks, platform rules, browser, accounts. */
  async overview() {
    return this.ctx.autoPublishScope.request(async () => {
      const store = this.ctx.autoPublishStore
      const tasks = await store.listTasks()
      const runs = await this.ctx.autoPublishRuns.list({ limit: 200 })
      const options = {}
      for (const platform of PLATFORM_ORDER) options[platform] = store.optionsFor(platform)
      const scope = this.ctx.autoPublishScope
      let browser = null
      try { browser = await scope.browser?.status?.() } catch { browser = null }
      return {
        tasks,
        runs,
        options,
        accounts: store.getAccounts(),
        platforms: { order: PLATFORM_ORDER, rules: platformRules(), zones: BILIBILI_ZONES },
        browser: browser || { ego: { available: false, command: null, profiles: [], error: '宿主没有提供浏览器探测。' } },
      }
    })
  }

  async task(request) {
    return this.ctx.autoPublishScope.request(async () => {
      const id = text(request?.id, '任务标识')
      const task = await this.ctx.autoPublishStore.getTask(id, { refresh: true })
      const runs = await this.ctx.autoPublishRuns.list({ taskId: id })
      const options = {}
      for (const platform of PLATFORM_ORDER) options[platform] = this.ctx.autoPublishStore.optionsFor(platform)
      return { task, runs, issues: issuesOf(task), options }
    })
  }

  async createTask() {
    return this.ctx.autoPublishScope.request(async () => {
      const task = await this.ctx.autoPublishStore.createTask()
      return { task, issues: issuesOf(task) }
    })
  }

  async saveTask(request) {
    return this.ctx.autoPublishScope.request(async () => {
      const id = text(request?.id, '任务标识')
      const task = await this.ctx.autoPublishStore.saveTask(id, request?.task, request?.expectedRevision)
      return { task, issues: issuesOf(task) }
    })
  }

  async deleteTask(request) {
    return this.ctx.autoPublishScope.request(() => this.ctx.autoPublishStore.deleteTask(text(request?.id, '任务标识')))
  }

  /**
   * Fill the task from a folder the user already has.
   *
   * Not the way in — a shortcut for someone migrating from the CLI workflow:
   * it reads the video, the covers and 发布资料.md and returns a draft, so the
   * form arrives pre-filled instead of asking for a file path and six texts.
   */
  async fillFromFolder(request) {
    return this.ctx.autoPublishScope.request(async () => {
      const dir = expandPath(request?.path)
      const info = await stat(dir).catch(() => null)
      if (!info?.isDirectory()) throw new Error('这个文件夹不存在。')
      const imported = await importEpisode(dir)
      return {
        draft: {
          video: { path: imported.video || '', bytes: 0, name: basename(imported.video || '') },
          copy: { title: imported.title || '', description: imported.description || '', tags: imported.tags || [], hashtags: imported.hashtags || [] },
          covers: imported.covers || {},
        },
        notes: imported.notes || [],
      }
    })
  }

  /**
   * Adapt the one copy into the six platforms will receive.
   *
   * The model phrasing is optional; the rules always produce a complete result.
   */
  async adaptTask(request) {
    return this.ctx.autoPublishScope.request(async () => {
      const store = this.ctx.autoPublishStore
      const id = text(request?.id, '任务标识')
      const task = await store.getTask(id, { refresh: true })
      const result = await this.ctx.autoPublishAdapter(task, { signal: this.ctx.autoPublishScope.signal })
      const merged = mergeAdaptation(task, result)
      merged.adapt = { at: new Date().toISOString(), source: result.source, notes: result.notes }
      const saved = await store.saveTask(id, merged, task.revision)
      return { task: saved, issues: issuesOf(saved), notes: result.notes, source: result.source }
    })
  }

  /**
   * Start the platforms in order, one at a time.
   *
   * Six uploads at once is not faster — it is six windows fighting for the same
   * account and a queue nobody can read. The loop runs in the background and the
   * page follows it through the run records.
   */
  async startTask(request) {
    return this.ctx.autoPublishScope.request(async () => {
      const store = this.ctx.autoPublishStore
      const engine = this.ctx.autoPublishEngine
      const id = text(request?.id, '任务标识')
      const mode = request?.mode === 'rehearsal' ? 'rehearsal' : 'now'
      const task = await store.getTask(id, { refresh: true })
      const wanted = Array.isArray(request?.platforms) && request.platforms.length
        ? request.platforms.filter((platform) => PLATFORMS[platform])
        : PLATFORM_ORDER.filter((platform) => task.platforms?.[platform]?.enabled !== false)
      if (!wanted.length) throw new Error('没有选中任何平台。')

      const blocking = blockingIssues(issuesOf(task)).filter((issue) => !issue.platform || wanted.includes(issue.platform))
      if (blocking.length) throw new Error(`还有 ${blocking.length} 项没解决：${blocking[0].message}`)

      const loop = (async () => {
        for (const platform of wanted) {
          try {
            const { driving } = await engine.start({ task: contractOf(task), platform, mode, scheduledFor: task.platforms?.[platform]?.schedule?.at || null })
            await driving
          } catch (error) {
            // One platform failing must not stop the next one; the failure is
            // already on that platform's run record.
            await this.ctx.autoPublishRuns.create({
              taskId: task.id,
              taskRevision: task.revision,
              platform,
              mode,
              status: 'failed',
              failure: { at: 'preflight', code: 'PREFLIGHT', message: error?.message || String(error), resumable: false },
              finishedAt: new Date().toISOString(),
            }).catch(() => {})
          }
        }
      })()
      this.ctx.autoPublishScope.background(loop.catch(() => {}))
      return { started: wanted }
    })
  }

  async resumeTask(request) {
    return this.ctx.autoPublishScope.request(async () => {
      const store = this.ctx.autoPublishStore
      const engine = this.ctx.autoPublishEngine
      const id = text(request?.id, '任务标识')
      const task = await store.getTask(id, { refresh: true })
      const runs = await this.ctx.autoPublishRuns.list({ taskId: id })
      const failed = runs.filter((run) => run.status === 'failed' || run.status === 'cancelled')
      if (!failed.length) return { resumed: [] }
      const loop = (async () => {
        for (const run of failed) {
          try { await engine.resume(run.id) } catch { /* recorded on the run */ }
        }
      })()
      this.ctx.autoPublishScope.background(loop.catch(() => {}))
      return { resumed: failed.map((run) => run.platform) }
    })
  }

  async cancelTask(request) {
    return this.ctx.autoPublishScope.request(async () => {
      const id = text(request?.id, '任务标识')
      const runs = await this.ctx.autoPublishRuns.list({ taskId: id })
      for (const run of runs) if (['queued', 'running', 'checkpoint'].includes(run.status)) this.ctx.autoPublishEngine.cancel(run.id)
      return { cancelled: runs.filter((run) => ['queued', 'running', 'checkpoint'].includes(run.status)).map((run) => run.platform) }
    })
  }

  async resumeRun(request) {
    return this.ctx.autoPublishScope.request(async () => {
      const id = text(request?.id, '记录标识')
      const promise = this.ctx.autoPublishEngine.resume(id)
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

  async run(request) {
    return this.ctx.autoPublishScope.request(async () => {
      const run = await this.ctx.autoPublishRuns.get(text(request?.id, '记录标识'), { refresh: true })
      return { run, log: await this.ctx.autoPublishRuns.readLog(run.id, 200) }
    })
  }

  /* ------------------------------------------------------------- accounts */

  async accounts() {
    return this.ctx.autoPublishScope.request(async () => ({ accounts: this.ctx.autoPublishStore.getAccounts() }))
  }

  async saveAccounts(request) {
    return this.ctx.autoPublishScope.request(async () => ({
      accounts: await this.ctx.autoPublishStore.saveAccounts(request?.accounts || request),
    }))
  }

  async browserStatus() {
    return this.ctx.autoPublishScope.request(async () => {
      const scope = this.ctx.autoPublishScope
      const status = typeof scope.browser?.status === 'function' ? await scope.browser.status() : null
      return status || { ego: { available: false, command: null, profiles: [], error: '宿主没有提供浏览器探测。' } }
    })
  }
}

const remotes = declareRemotes(AutoPublishGateway.prototype, [
  'overview', 'task', 'createTask', 'saveTask', 'deleteTask', 'fillFromFolder', 'adaptTask',
  'startTask', 'resumeTask', 'cancelTask', 'resumeRun', 'cancelRun', 'run',
  'accounts', 'saveAccounts', 'browserStatus',
])

export default AutoPublishGateway