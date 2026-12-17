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
import { preparePlan } from './auto-publish-plan.mjs'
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

/** The 体检 for one task: blockers that would stop a platform, warnings that would only hurt. */
function issuesOf(task) {
  return checkWork(contractOf(task), { now: Date.now() })
}

export function recoverSpace(history, item) {
  const previous = history.find(run => run.platform === item.id)
  if (!previous || previous.status !== 'failed' || previous.possibleSubmission || !item.fingerprint ||
      previous.fingerprint !== item.fingerprint || !['douyin', 'youtube'].includes(item.id)) return null
  if (previous.failure?.code !== 'NEED_LOGIN' && !/upload|choose_file/u.test(previous.stage || '')) return null
  return previous.round?.spaceId || null
}

export class AutoPublishGateway extends LwbPackGateway {
  static inject = ['autoPublishInbox', 'autoPublishScope', 'autoPublishStore', 'autoPublishRuns', 'autoPublishEngine', 'autoPublishAdapter']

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
      return { task, runs, activeBatch: this.ctx.autoPublishEngine.batch?.id === id, issues: issuesOf(task), options }
    })
  }

  beginMedia(request) {
    return this.ctx.autoPublishScope.request(() => this.ctx.autoPublishInbox.begin(request))
  }

  putMedia(request) {
    return this.ctx.autoPublishScope.request(() => this.ctx.autoPublishInbox.part(request))
  }

  async createTask() {
    return this.ctx.autoPublishScope.request(async () => {
      const task = await this.ctx.autoPublishStore.createTask({
        platforms: Object.fromEntries(PLATFORM_ORDER.map(id => [id, { enabled: false }])),
      })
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
    return this.ctx.autoPublishScope.request(async () => {
      const id = text(request?.id, '任务标识')
      if (this.ctx.autoPublishEngine.batch?.id === id || (await this.ctx.autoPublishRuns.list({ taskId: id })).length) throw new Error('有执行记录的任务需保留。')
      return this.ctx.autoPublishStore.deleteTask(id)
    })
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
      const legacy = await readFile(join(dir, 'publish.json'), 'utf8').catch(error => {
        if (error.code !== 'ENOENT') throw error
        return null
      })
      if (legacy) {
        const previous = fromPublishJson(JSON.parse(legacy), { dir })
        for (const key of ['title', 'description', 'video']) if (previous[key]) imported[key] = previous[key]
        for (const key of ['tags', 'hashtags']) if (previous[key].length) imported[key] = previous[key]
        Object.assign(imported.covers, previous.covers)
        for (const id of PLATFORM_ORDER) {
          const old = previous.platforms[id]
          if (!old) continue
          const row = { ...imported.platforms[id], ...old }
          if (old.link?.course) row.linkCourse = old.link.course
          for (const key of ['goods','collection']) if (typeof row[key] === 'object') row[key] = row[key]?.name || ''
          imported.platforms[id] = row
        }
        imported.notes.push('沿用已有发布资料。请检查专稿和排期，已发布的平台请勿重复提交。')
      }
      const platforms = {}
      for (const id of PLATFORM_ORDER) {
        const row = imported.platforms[id]
        const { enabled, visibility, declareOriginal, ...fields } = row
        platforms[id] = { ...fields, locked: Boolean(row.title || row.description || legacy && (row.tags?.length || row.hashtags?.length)) }
      }
      return {
        draft: {
          platforms,
          video: { path: imported.video || '', bytes: (await stat(imported.video).catch(() => null))?.size || 0, name: basename(imported.video || '') },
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

  async previewTask(request) {
    return this.ctx.autoPublishScope.request(async () => {
      const store = this.ctx.autoPublishStore
      const task = await store.getTask(text(request?.id, '任务标识'), { refresh: true })
      if (task.revision !== request?.revision) throw new Error('内容已变化，请重新保存并核对。')
      const mode = request?.mode === 'rehearsal' ? 'rehearsal' : 'now'
      const plan = await preparePlan(task, store.getAccounts(), await this.ctx.autoPublishScope.browser.status(), mode)
      const history = await this.ctx.autoPublishRuns.list({ taskId: task.id, limit: Infinity })
      for (const item of plan.items) item.resumeSpace = recoverSpace(history, item)
      return plan
    })
  }

  async startTask(request) {
    return this.ctx.autoPublishScope.request(async () => {
      const { autoPublishStore: store, autoPublishEngine: engine, autoPublishRuns: runs, autoPublishScope: scope } = this.ctx
      const id = text(request?.id, '任务标识')
      if (engine.batch) throw new Error('已有一批任务执行中。')
      const batch = { id, stop: false }
      engine.batch = batch
      let started = false
      try {
        const task = await store.getTask(id, { refresh: true })
        const accounts = store.getAccounts()
        const mode = request?.mode === 'rehearsal' ? 'rehearsal' : 'now'
        const plan = await preparePlan(task, accounts, await scope.browser.status(), mode)
        if (request?.digest !== plan.digest || request?.approved !== true) throw new Error('素材、账号或内容已变化，请重新核对。')
        const past = await runs.list({ taskId: id, limit: Infinity })
        const blocked = past.find(r => r.mode !== 'rehearsal' && plan.items.some(i => i.id === r.platform)
          && (['succeeded','unverified','submitted','scheduled'].includes(r.status) || r.possibleSubmission))
        if (blocked) throw new Error(PLATFORMS[blocked.platform].name + ' 已经提交或待核实。请取消勾选，避免重复发布。')
        for (const item of plan.items) accounts.profiles[item.id] = item.profileId
        const loop = async () => {
          for (const item of plan.items) {
            if (batch.stop || scope.signal.aborted) break
            const platform = item.id
            try {
              const resumeSpace = recoverSpace(past, item)
              if (resumeSpace !== (request.resume?.[platform] ?? null)) throw new Error('恢复窗口变化，请重新核对。')
              const frozen = structuredClone(task)
              for (const key of PLATFORM_ORDER) frozen.platforms[key].enabled = key === platform
              const check = await preparePlan(frozen, accounts, await scope.browser.status(), mode)
              if (check.items[0].fingerprint !== item.fingerprint) throw new Error('素材或账号已变化，已停止。')
              if (batch.stop || scope.signal.aborted) break
              const { driving } = await engine.start({ task: contractOf(task), platform, mode, accounts, fingerprint: item.fingerprint, resumeSpace,
                scheduledFor: task.platforms[platform].schedule?.at || null })
              const record = await driving
              if (record.status === 'cancelled') break
            } catch (error) {
              await runs.create({ taskId: id, taskRevision: task.revision, platform, mode, status: 'failed',
                failure: { at: 'preflight', code: 'PREFLIGHT', message: error.message, resumable: false },
                finishedAt: new Date().toISOString() })
            }
          }
        }
        scope.background(loop().finally(() => { engine.batch = null }))
        started = true
        return { started: plan.items.map(item => item.id) }
      } finally { if (!started) engine.batch = null }
    })
  }

  async cancelTask(request) {
    return this.ctx.autoPublishScope.request(async () => {
      const id = text(request?.id, '任务标识')
      const engine = this.ctx.autoPublishEngine
      if (engine.batch?.id === id) engine.batch.stop = true
      for (const run of await this.ctx.autoPublishRuns.list({ taskId: id })) {
        if (['queued','running','checkpoint'].includes(run.status)) engine.cancel(run.id)
      }
      return { stopped: true }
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
  'beginMedia', 'putMedia', 'overview', 'task', 'createTask', 'saveTask', 'deleteTask', 'fillFromFolder', 'adaptTask',
  'previewTask', 'startTask', 'cancelTask', 'run',
  'accounts', 'saveAccounts', 'browserStatus',
])

export default AutoPublishGateway