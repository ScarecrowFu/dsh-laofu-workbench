/**
 * Browser → host for the auto-publish pack.
 *
 * The browser only ever sees a plan bound to actual content bytes, a real
 * platform account and one approved mode. Everything else — identity checks,
 * duplicate records, safe checkpoints, receipts and batches — stays behind this
 * seam so a button and a sentence cannot bypass the same rules.
 */
import { LwbPackGateway, declareRemotes } from '@scitiger-ai/lwb-pack-sdk/gateway'
import { readFile, stat } from 'node:fs/promises'
import { dirname, basename, resolve, join } from 'node:path'
import { homedir } from 'node:os'
import { checkWork, blockingIssues, platformRules, PLATFORM_ORDER, PLATFORMS, BILIBILI_ZONES } from './auto-publish-constraints.mjs'
import { contractOf, lockedConflicts, normalizeTask } from './auto-publish-task.mjs'
import { reuseCandidates } from './auto-publish-reuse.mjs'
import { mergeAdaptation } from './auto-publish-adapt.mjs'
import { preparePlan, profileFor, resolveTarget } from './auto-publish-plan.mjs'
import { importEpisode, fromPublishJson } from './auto-publish-importer.mjs'
import { contentByTaskId } from './auto-publish-content.mjs'
import { priorForItem, duplicateDecision } from './auto-publish-ledger.mjs'
import { identityGate, identityKey, normalizeIdentity } from './auto-publish-identity.mjs'
import { applyManualReceipt, describeReceipt } from './auto-publish-receipts.mjs'
import { buildReceiptWorkIndex } from './auto-publish-review-index.mjs'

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

/**
 * Only a failed upload/login on a driver that can reuse its space may attach
 * the next attempt to the same browser window. A submission boundary never
 * qualifies — that must be verified, not retried.
 */
export function recoverSpace(history, item) {
  const previous = history.find(run => run.platform === item.id)
  if (!previous || previous.status !== 'failed' || previous.possibleSubmission || !item.fingerprint ||
      previous.fingerprint !== item.fingerprint || !['douyin', 'youtube'].includes(item.id)) return null
  if (['not_found', 'rejected'].includes(previous.receipt?.state)) return null
  const safe = previous.failure?.code === 'NEED_LOGIN' || previous.failure?.code === 'INTERRUPTED_SAFE' ||
    /upload|choose_file/u.test(previous.stage || '')
  if (!safe) return null
  return previous.round?.spaceId || null
}

function compactIdentity(gate) {
  if (!gate) return null
  return {
    ok: Boolean(gate.ok), status: gate.status || 'unavailable',
    expected: gate.expected || '', actual: gate.actual || null,
    accountKey: gate.accountKey || null, key: identityKey(gate) || gate.key || null,
    targetKey: gate.key || null,
    profileId: gate.profileId || null, checkedAt: gate.checkedAt || null,
    evidence: gate.evidence || 'none', reason: gate.reason || '', label: gate.label || '',
  }
}

function withReceiptView(run, now = Date.now()) {
  try {
    return { ...run, receiptView: describeReceipt(run, { now }) }
  } catch {
    return { ...run, receiptView: null }
  }
}

function failedReceiptRecord(reason) {
  return {
    platform: '', profileId: null, expected: '', actual: null, accountKey: null,
    status: 'unavailable', reason, checkedAt: new Date().toISOString(),
    evidence: { source: 'platform-page', url: '', title: '', matchedText: null, candidates: [] },
  }
}

function nowMs() { return Date.now() }

async function readBrowser(ctx) {
  const scope = ctx.autoPublishScope
  try {
    return (await scope.browser?.status?.()) || { ego: { available: false, profiles: [], error: '宿主没有提供浏览器探测。' } }
  } catch (error) {
    return { ego: { available: false, profiles: [], error: error?.message || String(error) } }
  }
}

/**
 * Read the platform's actual account for one platform and persist the record.
 * The record keeps the expected snapshot, the actual text and the check time
 * so a later gate can notice a different profile, expectation or account.
 */
async function refreshIdentity(ctx, platform, accounts, browser, expectedOverride = undefined, now = nowMs()) {
  const profile = profileFor(platform, accounts, browser)
  // undefined keeps the account page's expectation; a handoff draft passes its
  // frozen target account instead, without rewriting the global account.
  const expected = String(expectedOverride === undefined
    ? accounts.identities?.[platform]?.expected || ''
    : expectedOverride || '').trim()
  const gateArgs = { accounts, platform, profileId: profile?.id || null, now }
  if (expectedOverride !== undefined) gateArgs.expected = expected
  const baseGate = identityGate(gateArgs)
  if (!expected || typeof ctx.autoPublishIdentity?.probe !== 'function') {
    return { gate: baseGate, refreshed: false, candidates: baseGate.record?.evidence?.candidates || [] }
  }
  let record
  try {
    record = await ctx.autoPublishIdentity.probe({
      platform, expected, profileId: profile?.id || null, accounts,
    })
    if (!record || typeof record !== 'object') throw new Error('身份探测没有返回记录。')
  } catch (error) {
    record = {
      ...failedReceiptRecord(error?.message || String(error)),
      platform, profileId: profile?.id || null, expected,
    }
  }
  if (!record.platform) record.platform = platform
  if (!record.profileId && profile?.id) record.profileId = profile.id
  if (!record.expected) record.expected = expected
  await ctx.autoPublishStore.saveIdentityCheck(platform, record)
  const fresh = ctx.autoPublishStore.getAccounts()
  const gate = identityGate({ ...gateArgs, accounts: fresh, now: Date.now() })
  return { gate, refreshed: true, candidates: record.evidence?.candidates || [], record }
}

async function identityChecks(ctx, accounts, browser) {
  const out = {}
  for (const platform of PLATFORM_ORDER) {
    const profile = profileFor(platform, accounts, browser)
    const gate = identityGate({ accounts, platform, profileId: profile?.id || null, now: nowMs() })
    out[platform] = { gate, candidates: gate.record?.evidence?.candidates || [] }
  }
  return out
}

async function preSubmitIdentity(ctx, platform, item, accounts, browser) {
  let current = accounts
  // The approved item carries the destination this submission was confirmed
  // for (a frozen handoff account, or the legacy account-page expectation).
  const expected = String(item.identity?.expected || '').trim()
  if (typeof ctx.autoPublishIdentity?.probe === 'function' &&
      (expected || String(current.identities?.[platform]?.expected || '').trim())) {
    const refreshed = await refreshIdentity(ctx, platform, current, browser, expected || undefined)
    current = ctx.autoPublishStore.getAccounts()
    const gate = refreshed.gate
    if (!gate.ok) return { gate, accounts: current, changed: false }
    if (item.identity?.key && gate.key !== item.identity.key) return { gate, accounts: current, changed: true }
    if (gate.profileId !== item.profileId) return { gate, accounts: current, changed: true }
    if (expected && normalizeIdentity(gate.expected) !== normalizeIdentity(expected)) {
      return { gate, accounts: current, changed: true }
    }
    return { gate, accounts: current, changed: false }
  }
  const gate = identityGate({ accounts: current, platform, profileId: item.profileId, now: nowMs() })
  return { gate, accounts: current, changed: false }
}

async function recordBlocked(ctx, task, item, mode, gate, batchId, authorization) {
  const failureCode = gate?.status === 'mismatch' ? 'IDENTITY_MISMATCH'
    : gate?.status === 'login_required' ? 'IDENTITY_LOGIN_REQUIRED'
      : gate?.ok === false ? 'IDENTITY_UNVERIFIED' : 'PREFLIGHT_BLOCKED'
  const message = gate?.label || gate?.reason || '发布前核对未通过。'
  return ctx.autoPublishRuns.create({
    taskId: task.id, taskRevision: task.revision, platform: item.id, mode,
    status: 'failed', stage: 'identity_check', possibleSubmission: false, finishedAt: new Date().toISOString(),
    contentSha256: item.contentSha256 || null, batchId,
    authorization: { ...(authorization || {}), identity: compactIdentity(gate) },
    failure: { at: 'identity_check', code: failureCode, message, resumable: false, identityStatus: gate?.status || null },
  })
}

const ACTIVE_RUN_STATUSES = new Set(['queued', 'running', 'checkpoint'])

/**
 * The engine holds a live batch as `{ id: <batch id> }`, not a task id. Always
 * resolve it through the batch store before deciding which draft is running.
 */
async function engineBatchFor(ctx) {
  const batchId = ctx.autoPublishEngine?.batch?.id
  if (!batchId) return null
  return ctx.autoPublishBatches.get(batchId).catch(() => null)
}

/**
 * One mutex per draft, shared by the two target operations and the commit point
 * of a start. It is deliberately per-task: another draft's publish flow never
 * waits on this one. A supplement that lands first changes the task revision
 * and invalidates the old confirmation; a start that lands first makes the
 * batch active, so the target operation is refused.
 */
const TASK_LOCKS = new WeakMap()
function withTaskLock(gateway, id, operation) {
  let locks = TASK_LOCKS.get(gateway)
  if (!locks) { locks = new Map(); TASK_LOCKS.set(gateway, locks) }
  const key = String(id)
  const prior = locks.get(key) || Promise.resolve()
  const run = prior.then(operation, operation)
  const settled = run.then(() => {}, () => {})
  locks.set(key, settled)
  settled.then(() => { if (locks.get(key) === settled) locks.delete(key) })
  return run
}

/**
 * A draft may only be changed through a dedicated target/copy operation while
 * it has never been delivered or rehearsed and has no live run or batch. A
 * failed pre-submit identity check is not a delivery: it never uploaded, so the
 * correction path stays open exactly where the old draft used to dead-end.
 */
async function assertDraftSlot(ctx, id, messages) {
  const engineBatch = await engineBatchFor(ctx)
  if (engineBatch?.taskId === id) throw new Error(messages.running)
  // Read every record, not the newest page: a delivery may be older than the
  // latest two hundred attempts, and it still closes the correction path.
  const records = await ctx.autoPublishRuns.list({ taskId: id, limit: Infinity })
  if (records.some(run => ACTIVE_RUN_STATUSES.has(run.status))) {
    throw new Error(messages.activeRun)
  }
  const attempted = records.find(run => run.mode === 'rehearsal' || run.possibleSubmission === true ||
    run.receipt || ['submitted', 'succeeded', 'unverified', 'scheduled', 'reviewing', 'rehearsed'].includes(run.status))
  if (attempted) throw new Error(messages.attempted)
  const batches = await ctx.autoPublishBatches.list({ taskId: id, limit: Infinity })
  if (batches.some(batch => batch.state === 'running')) {
    throw new Error(messages.batch)
  }
}

function assertSupplementSlot(ctx, id) {
  return assertDraftSlot(ctx, id, {
    running: '这篇草稿正在执行，不能改目标账号。',
    activeRun: '这篇草稿正在发布，结束前不能改目标账号。',
    attempted: '这篇草稿已经有投递或预演记录，目标账号不能再改；请新建一篇草稿重新核对。',
    batch: '这篇草稿还有活动的发布批次，不能改目标账号。',
  })
}

function assertReuseSlot(ctx, id) {
  return assertDraftSlot(ctx, id, {
    running: '这篇草稿正在执行，不能沿用旧稿。',
    activeRun: '这篇草稿正在发布，结束前不能沿用旧稿。',
    attempted: '这篇草稿已经有投递或预演记录，不能再沿用旧稿；请新建一篇草稿重新核对。',
    batch: '这篇草稿还有活动的发布批次，不能沿用旧稿。',
  })
}

export class AutoPublishGateway extends LwbPackGateway {
  static inject = ['autoPublishInbox', 'autoPublishScope', 'autoPublishStore', 'autoPublishRuns',
    'autoPublishBatches', 'autoPublishEngine', 'autoPublishAdapter', 'autoPublishIdentity', 'autoPublishRecheck', 'autoPublishRecheckScheduler']

  constructor(ctx) {
    super(ctx, 'autoPublish', remotes)
  }

  /** Read-only status of the optional background receipt recheck. */
  recheckSchedulerStatus() {
    const scheduler = this.ctx.autoPublishRecheckScheduler
    return {
      enabled: scheduler.enabled(), busy: Boolean(scheduler.busy),
      lastResult: scheduler.lastResult || null,
      config: scheduler.config,
    }
  }

  /** One read for the whole first screen: tasks, platform rules, browser, accounts. */
  async overview() {
    return this.ctx.autoPublishScope.request(async () => {
      const store = this.ctx.autoPublishStore
      const tasks = await store.listTasks()
      const rawRuns = await this.ctx.autoPublishRuns.list({ limit: 200 })
      const now = nowMs()
      const runs = rawRuns.map(run => withReceiptView(run, now))
      const options = {}
      for (const platform of PLATFORM_ORDER) options[platform] = store.optionsFor(platform)
      const browser = await readBrowser(this.ctx)
      const batches = await this.ctx.autoPublishBatches.list({ limit: 30 })
      const accounts = store.getAccounts()
      // A handoff draft's real destination is its frozen target, not the
      // account page's global expectation. Expose that gate per task so the
      // list never shows a different account than the draft would submit to.
      const targetChecks = {}
      for (const task of tasks) {
        if (!task.target) continue
        const row = {}
        for (const platform of PLATFORM_ORDER) {
          const resolved = resolveTarget(task, platform)
          const profileId = profileFor(platform, accounts, browser)?.id || null
          const args = { accounts, platform, profileId, now }
          if (!resolved.legacy) args.expected = resolved.issue ? '' : resolved.expected
          row[platform] = { gate: identityGate(args), issue: resolved.issue || null }
        }
        targetChecks[task.id] = row
      }
      return {
        tasks, runs, options,
        accounts,
        checks: await identityChecks(this.ctx, accounts, browser),
        targetChecks,
        platforms: { order: PLATFORM_ORDER, rules: platformRules(), zones: BILIBILI_ZONES },
        browser,
        batches,
        activeBatchId: this.ctx.autoPublishEngine.batch?.id || null,
      }
    })
  }

  async task(request) {
    return this.ctx.autoPublishScope.request(async () => {
      const id = text(request?.id, '任务标识')
      const task = await this.ctx.autoPublishStore.getTask(id, { refresh: true })
      const now = nowMs()
      const runs = (await this.ctx.autoPublishRuns.list({ taskId: id })).map(run => withReceiptView(run, now))
      const options = {}
      for (const platform of PLATFORM_ORDER) options[platform] = this.ctx.autoPublishStore.optionsFor(platform)
      const browser = await readBrowser(this.ctx)
      const accounts = this.ctx.autoPublishStore.getAccounts()
      const checks = {}
      for (const platform of PLATFORM_ORDER) {
        const resolved = resolveTarget(task, platform)
        const profileId = profileFor(platform, accounts, browser)?.id || null
        const args = { accounts, platform, profileId, now }
        if (!resolved.legacy) args.expected = resolved.issue ? '' : resolved.expected
        checks[platform] = {
          gate: identityGate(args),
          issue: resolved.issue || null,
          candidates: resolved.candidates || [],
        }
      }
      const taskBatches = await this.ctx.autoPublishBatches.list({ taskId: id, limit: 10 })
      const allTasks = await this.ctx.autoPublishStore.listTasks()
      return {
        task, runs, options, checks,
        // This page is live only when a batch for this draft is running. A
        // batch id is not a task id; compare the stored taskId instead.
        activeBatch: taskBatches.some(batch => batch.state === 'running'),
        batch: taskBatches[0] || null,
        batches: taskBatches,
        issues: issuesOf(task),
        lockedConflicts: lockedConflicts(task),
        // Read-only comparisons only; applying one is a separate explicit call.
        reuse: reuseCandidates(task, allTasks),
      }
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
      return {
        task, issues: issuesOf(task), lockedConflicts: lockedConflicts(task),
        reuse: reuseCandidates(task, await this.ctx.autoPublishStore.listTasks()),
      }
    })
  }

  /**
   * Choose one frozen platform account for a handoff draft. It is deliberately
   * separate from saveTask: an ordinary edit can never change the target scope,
   * the candidates, the frozen source version or the selected account.
   */
  async selectTarget(request) {
    return this.ctx.autoPublishScope.request(async () => {
      const id = text(request?.id, '任务标识')
      const platform = text(request?.platform, '平台')
      if (!PLATFORMS[platform]) throw new Error('平台无效。')
      const expected = text(request?.expected, '发布账号')
      const task = await this.ctx.autoPublishStore.selectTarget(id, platform, expected, request?.expectedRevision)
      return { task, issues: issuesOf(task) }
    })
  }

  /**
   * Copy locked platform words from a previous cut of the same work.
   *
   * The request must name each platform explicitly and carry both revisions the
   * page saw. Only wording/tags/short title move; target, selection,
   * supplements, toggles, schedule, visibility, media and covers stay as they
   * are. The old draft is read-only here and is never modified.
   */
  async reuseCopy(request) {
    const id = text(request?.id, '任务标识')
    return this.ctx.autoPublishScope.request(() => withTaskLock(this, id, async () => {
      if (!Number.isInteger(request?.expectedRevision)) throw new Error('缺少任务版本，请刷新后再沿用旧稿。')
      // Like a target supplement, reuse changes the saved draft. It is refused
      // once the draft has entered submission, so a running or delivered draft
      // cannot have its platform copy rewritten behind an active authorization.
      await assertReuseSlot(this.ctx, id)
      const task = await this.ctx.autoPublishStore.reuseLockedCopy(id, request?.reuse, request.expectedRevision)
      return {
        task,
        issues: issuesOf(task),
        lockedConflicts: lockedConflicts(task),
        reuse: reuseCandidates(task, await this.ctx.autoPublishStore.listTasks()),
      }
    }))
  }

  /**
   * The only correction path for a frozen draft whose creator snapshot has no
   * account on an enabled platform. It is deliberately narrow: the creator
   * snapshot stays frozen, the supplement lives on this draft, and it is
   * refused once a delivery or rehearsal record exists.
   */
  async supplementTarget(request) {
    return this.ctx.autoPublishScope.request(async () => {
      const id = text(request?.id, '任务标识')
      // The same per-draft mutex as startTask: a supplement either lands before
      // the start commits (and changes the revision it approved) or waits for
      // that batch to become active and is refused.
      return withTaskLock(this, id, async () => {
        const platform = text(request?.platform, '平台')
        if (!PLATFORMS[platform]) throw new Error('平台无效。')
        const expected = text(request?.expected, '补充的目标账号', 120)
        if (!Number.isInteger(request?.expectedRevision)) throw new Error('缺少任务版本，请刷新后再补充目标。')
        const task = await this.ctx.autoPublishStore.getTask(id, { refresh: true })
        if (!task.target) throw new Error('这条草稿没有创作账号目标，不能补充本次目标。')
        if (task.platforms?.[platform]?.enabled === false) {
          throw new Error('这个平台还没有勾选发布；请先勾选并保存，再补充这次的目标账号。')
        }
        const resolved = resolveTarget(task, platform)
        if (resolved.candidates.length) {
          throw new Error('这个平台已经有创作账号目标，不能补充；请直接选择已有账号。')
        }
        await assertSupplementSlot(this.ctx, id)
        const saved = await this.ctx.autoPublishStore.supplementTarget(id, platform, expected, request?.expectedRevision)
        return { task: saved, issues: issuesOf(saved), target: resolveTarget(saved, platform) }
      })
    })
  }

  /** Revoke one draft-only supplement; the frozen creator target stays intact. */
  async removeTargetSupplement(request) {
    return this.ctx.autoPublishScope.request(async () => {
      const id = text(request?.id, '任务标识')
      return withTaskLock(this, id, async () => {
        const platform = text(request?.platform, '平台')
        if (!PLATFORMS[platform]) throw new Error('平台无效。')
        if (!Number.isInteger(request?.expectedRevision)) throw new Error('缺少任务版本，请刷新后再撤销补充。')
        const task = await this.ctx.autoPublishStore.getTask(id, { refresh: true })
        if (!task.target) throw new Error('这条草稿没有创作账号目标，不能撤销补充。')
        if (!task.targetSupplements?.[platform]) throw new Error('这篇草稿没有为这个平台补充目标账号。')
        await assertSupplementSlot(this.ctx, id)
        const saved = await this.ctx.autoPublishStore.removeTargetSupplement(id, platform, request?.expectedRevision)
        return { task: saved, issues: issuesOf(saved), target: resolveTarget(saved, platform) }
      })
    })
  }

  async deleteTask(request) {
    return this.ctx.autoPublishScope.request(async () => {
      const id = text(request?.id, '任务标识')
      const engineBatch = await engineBatchFor(this.ctx)
      if (engineBatch?.taskId === id || (await this.ctx.autoPublishRuns.list({ taskId: id })).length) {
        throw new Error('有执行记录的任务需保留。')
      }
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
      return {
        task: saved, issues: issuesOf(saved), notes: result.notes, source: result.source,
        lockedConflicts: lockedConflicts(saved),
        reuse: reuseCandidates(saved, await store.listTasks()),
      }
    })
  }

  /* ----------------------------------------------------------- identity */

  async checkIdentity(request) {
    return this.ctx.autoPublishScope.request(async () => {
      const platform = text(request?.platform, '平台')
      if (!PLATFORMS[platform]) throw new Error('平台无效。')
      const store = this.ctx.autoPublishStore
      let accounts = store.getAccounts()
      const browser = await readBrowser(this.ctx)
      if (!browser?.ego?.available) throw new Error('请先连接 ego lite 并检查浏览器身份。')
      const profile = profileFor(platform, accounts, browser)
      if (!profile) throw new Error(PLATFORMS[platform].name + ' 缺少有效浏览器身份，请在账号页重新选择。')
      // A task-scoped check reads the destination frozen on that task (or the
      // draft-only supplement). A platform with two candidates must be chosen
      // first; a platform with no candidate never falls back to the global
      // account.
      let expectedOverride
      if (request?.taskId) {
        const task = await store.getTask(text(request.taskId, '任务标识'), { refresh: true })
        const resolved = resolveTarget(task, platform)
        if (resolved.issue) throw new Error(resolved.issue.message)
        if (!resolved.legacy) expectedOverride = resolved.expected
      }
      const expected = String(expectedOverride === undefined
        ? accounts.identities?.[platform]?.expected || ''
        : expectedOverride || '').trim()
      if (typeof this.ctx.autoPublishIdentity?.probe !== 'function') {
        throw new Error('当前环境不能读取平台账号，请人工核对后更新回执。')
      }
      let record
      try {
        record = await this.ctx.autoPublishIdentity.probe({
          platform, expected, profileId: profile.id, accounts,
        })
        if (!record || typeof record !== 'object') throw new Error('身份探测没有返回记录。')
      } catch (error) {
        record = {
          ...failedReceiptRecord(error?.message || String(error)),
          platform, profileId: profile.id, expected,
        }
      }
      if (!record.platform) record.platform = platform
      if (!record.profileId) record.profileId = profile.id
      if (!record.expected) record.expected = expected
      await store.saveIdentityCheck(platform, record)
      accounts = store.getAccounts()
      const gate = identityGate({
        accounts, platform, profileId: profile.id, now: nowMs(),
        ...(expectedOverride === undefined ? {} : { expected }),
      })
      return { platform, gate, record, candidates: record.evidence?.candidates || [] }
    })
  }

  async accounts() {
    return this.ctx.autoPublishScope.request(async () => {
      const accounts = this.ctx.autoPublishStore.getAccounts()
      const browser = await readBrowser(this.ctx)
      const checks = await identityChecks(this.ctx, accounts, browser)
      return { accounts, checks }
    })
  }

  async saveAccounts(request) {
    return this.ctx.autoPublishScope.request(async () => {
      const accounts = await this.ctx.autoPublishStore.saveAccounts(request?.accounts || request)
      const browser = await readBrowser(this.ctx)
      return { accounts, checks: await identityChecks(this.ctx, accounts, browser) }
    })
  }

  async browserStatus() {
    return this.ctx.autoPublishScope.request(async () => readBrowser(this.ctx))
  }

  /* ------------------------------------------------------------ preview */

  async previewTask(request) {
    return this.ctx.autoPublishScope.request(async () => {
      const store = this.ctx.autoPublishStore
      const runsStore = this.ctx.autoPublishRuns
      const task = await store.getTask(text(request?.id, '任务标识'), { refresh: true })
      if (task.revision !== request?.revision) throw new Error('内容已变化，请重新保存并核对。')
      const mode = request?.mode === 'rehearsal' ? 'rehearsal' : 'now'
      const browser = await readBrowser(this.ctx)
      let accounts = store.getAccounts()
      const enabled = PLATFORM_ORDER.filter(id => task.platforms[id].enabled)

      // A first confirmation must show a real read-back. If the last check is
      // missing, stale or mismatched, try once now; a failure still returns the
      // plan so the confirmation page can explain why it is not ready.
      for (const platform of enabled) {
        const profile = profileFor(platform, accounts, browser)
        const resolved = resolveTarget(task, platform)
        // An unresolved target is a blocker shown by preparePlan; probing the
        // global account would launder it into an unrelated verification.
        if (resolved.issue) continue
        const expected = resolved.legacy ? undefined : resolved.expected
        const gate = resolved.legacy
          ? identityGate({ accounts, platform, profileId: profile?.id || null, now: nowMs() })
          : identityGate({ accounts, platform, profileId: profile?.id || null, expected, now: nowMs() })
        const wanted = expected === undefined
          ? String(accounts.identities?.[platform]?.expected || '').trim()
          : expected
        if (!gate.ok && wanted) {
          await refreshIdentity(this.ctx, platform, accounts, browser, expected)
          accounts = store.getAccounts()
        }
      }

      const plan = await preparePlan(task, accounts, browser, mode)
      const allTasks = await store.listTasks()
      const allRuns = await runsStore.list({ limit: Infinity })
      const legacyTasks = allTasks.filter(row => allRuns.some(run => run.taskId === row.id &&
        !run.contentSha256 && !run.authorization?.contentSha256))
      const contentMap = await contentByTaskId(legacyTasks)
      const history = allRuns.filter(run => run.taskId === task.id)
      for (const item of plan.items) {
        item.resumeSpace = recoverSpace(history, item)
        item.prior = priorForItem({
          taskId: task.id, item, runs: allRuns, tasks: allTasks, contentByTaskId: contentMap, now: nowMs(),
        })
        item.identityReady = Boolean(item.identity?.ok)
        item.lockedConflict = item.lockedConflict || null
      }
      plan.ready = plan.items.every(item => item.identityReady && !item.targetIssue)
      plan.service = Boolean(typeof this.ctx.autoPublishIdentity?.probe === 'function')
      return plan
    })
  }

  /* -------------------------------------------------------------- start */

  async startTask(request) {
    const id = text(request?.id, '任务标识')
    return this.ctx.autoPublishScope.request(() => withTaskLock(this, id, async () => {
      const { autoPublishStore: store, autoPublishEngine: engine, autoPublishRuns: runs,
        autoPublishBatches: batches, autoPublishScope: scope } = this.ctx
      if (engine.batch) throw new Error('已有一批任务执行中。')
      if (await batches.active()) throw new Error('已有一批任务执行中。')

      const task = await store.getTask(id, { refresh: true })
      const mode = request?.mode === 'rehearsal' ? 'rehearsal' : 'now'
      const browser = await readBrowser(this.ctx)
      const accounts = store.getAccounts()
      const plan = await preparePlan(task, accounts, browser, mode)
      if (request?.digest !== plan.digest || request?.approved !== true) {
        throw new Error('素材、账号或内容已变化，请重新核对。')
      }

      const targetBlocked = plan.items.find(item => item.targetIssue)
      if (targetBlocked) {
        const gate = {
          ...targetBlocked.identity,
          ok: false,
          status: targetBlocked.identity?.status || 'unconfigured',
          label: targetBlocked.targetIssue.message,
          reason: targetBlocked.targetIssue.message,
        }
        await recordBlocked(this.ctx, task, targetBlocked, mode, gate, null, {
          taskId: task.id, taskRevision: task.revision, mode, digest: plan.digest,
          contentSha256: plan.contentSha256, approvedAt: new Date().toISOString(),
        })
        throw new Error(targetBlocked.targetIssue.message)
      }

      const unready = plan.items.filter(item => !item.identity?.ok)
      if (unready.length) {
        const item = unready[0]
        await recordBlocked(this.ctx, task, item, mode, item.identity, null, {
          taskId: task.id, taskRevision: task.revision, mode, digest: plan.digest,
          contentSha256: plan.contentSha256, approvedAt: new Date().toISOString(),
        })
        throw new Error(`${PLATFORMS[item.id].name} 的发布账号还没有核实：${item.identity?.label || '请先到账号页核对'}，请核对后再来。`)
      }

      const allTasks = await store.listTasks()
      const allRuns = await runs.list({ limit: Infinity })
      const legacyTasks = allTasks.filter(row => allRuns.some(run => run.taskId === row.id &&
        !run.contentSha256 && !run.authorization?.contentSha256))
      const contentMap = await contentByTaskId(legacyTasks)
      for (const item of plan.items) {
        item.prior = priorForItem({
          taskId: task.id, item, runs: allRuns, tasks: allTasks, contentByTaskId: contentMap, now: nowMs(),
        })
        const decision = duplicateDecision(item.prior, request?.repost?.[item.id])
        if (!decision.ok) throw new Error(`${PLATFORMS[item.id].name}：${decision.message}`)
        if (item.lockedConflict && request?.locks?.[item.id] !== item.lockedConflict.digest) {
          throw new Error(`${PLATFORMS[item.id].name} 的锁定专稿与当前基础文案不同，请确认保留这份专稿，或解锁后重新适配。`)
        }
      }

      const approvedAt = new Date().toISOString()
      const authorization = {
        taskId: id, taskRevision: task.revision, mode, digest: plan.digest, approvedAt,
        contentSha256: plan.contentSha256,
        taskTitle: task.copy.title || task.video.name || '',
        video: { path: task.video.path, name: task.video.name, bytes: task.video.bytes, sha256: plan.contentSha256 },
        target: plan.target,
        items: plan.items.map(item => ({
          platform: item.id, title: item.title, body: item.body, config: item.config,
          contentSha256: item.contentSha256, fingerprint: item.fingerprint,
          profileId: item.profileId, identity: compactIdentity(item.identity),
          target: item.target ? { expected: item.target.expected, selected: item.target.selected, supplemented: item.target.supplemented === true } : null,
          scheduledFor: item.plannedFor, prior: item.prior || [],
          lockedConflict: item.lockedConflict ? { platform: item.lockedConflict.platform, digest: item.lockedConflict.digest, summary: item.lockedConflict.summary } : null,
          repost: request?.repost?.[item.id] || null,
        })),
      }
      // The plan and its digest were built from the snapshot read under this
      // lock. Re-read at the commit point: an ordinary save cannot slip between
      // the approval and the batch, and a target operation that landed first
      // has already changed the revision this confirmation approved.
      const current = await store.getTask(id, { refresh: true })
      if (current.revision !== task.revision) throw new Error('内容已变化，请重新核对。')
      const batch = await batches.create({
        taskId: id, taskRevision: current.revision, mode, digest: plan.digest,
        platforms: plan.items.map(item => item.id), authorization,
      })
      const batchState = { id: batch.id, stop: false }
      engine.batch = batchState
      let loopStarted = false

      const loop = async () => {
        let outcome = 'completed'
        try {
          for (const item of plan.items) {
            if (batchState.stop || scope.signal.aborted || (await batches.get(batch.id)).stopRequested) {
              outcome = 'stopped'
              break
            }
            try {
              let accountsNow = store.getAccounts()
              const pre = await preSubmitIdentity(this.ctx, item.id, item, accountsNow, browser)
              accountsNow = pre.accounts
              if (!pre.gate.ok || pre.changed) {
                const gate = pre.changed ? {
                  ...pre.gate, ok: false, status: 'mismatch',
                  reason: `${PLATFORMS[item.id].name} 的账号核实结果与已批准方案不一致，请重新核对。`,
                  label: `${PLATFORMS[item.id].name} 账号与批准方案不一致，请重新核对`,
                } : pre.gate
                await recordBlocked(this.ctx, task, item, mode, gate, batch.id, authorization)
                await batches.settleItem(batch.id, item.id, { status: 'failed' })
                outcome = 'attention'
                break
              }

              const frozen = structuredClone(task)
              for (const key of PLATFORM_ORDER) frozen.platforms[key].enabled = key === item.id
              const runAccounts = structuredClone(accountsNow)
              runAccounts.profiles[item.id] = item.profileId
              // The driver's last-line identity guard must compare the platform
              // page against the account approved for this draft, not against a
              // globally selected account that may differ.
              if (item.identity?.expected) {
                runAccounts.identities = {
                  ...runAccounts.identities,
                  [item.id]: { ...(runAccounts.identities?.[item.id] || {}), expected: item.identity.expected },
                }
              }
              const check = await preparePlan(frozen, runAccounts, await readBrowser(this.ctx), mode)
              if (check.items[0].fingerprint !== item.fingerprint) {
                await recordBlocked(this.ctx, task, item, mode, { ...pre.gate, ok: false, status: 'unavailable', label: '素材、时间或账号在确认后发生变化，请重新核对。' }, batch.id, authorization)
                await batches.settleItem(batch.id, item.id, { status: 'failed' })
                outcome = 'attention'
                break
              }
              if (batchState.stop || scope.signal.aborted) { outcome = 'stopped'; break }

              await batches.startItem(batch.id, item.id, null)
              const runAuthorization = {
                ...authorization, batchId: batch.id, platform: item.id,
                identity: compactIdentity(pre.gate), scheduledFor: item.plannedFor,
                repost: request?.repost?.[item.id] || null,
              }
              const { run, driving } = await engine.start({
                task: contractOf(task), platform: item.id, mode, accounts: runAccounts,
                fingerprint: item.fingerprint, resumeSpace: item.resumeSpace,
                scheduledFor: task.platforms[item.id].schedule?.at || null,
                authorization: runAuthorization, batchId: batch.id,
              })
              await batches.startItem(batch.id, item.id, run.id)
              const record = await driving
              await batches.settleItem(batch.id, item.id, { runId: run.id, status: record.status })
              if (record.status === 'cancelled') { outcome = 'stopped'; break }
              if (['failed', 'unverified'].includes(record.status)) { outcome = 'attention'; break }
            } catch (error) {
              await batches.settleItem(batch.id, item.id, { status: 'failed', runId: null }).catch(() => {})
              outcome = 'attention'
              break
            }
          }
        } finally {
          if (scope.signal.aborted && outcome === 'completed') outcome = 'interrupted'
          if ((await batches.get(batch.id)).stopRequested && outcome === 'completed') outcome = 'stopped'
          await batches.finish(batch.id, outcome).catch(() => {})
          engine.batch = null
        }
      }

      try {
        scope.background(loop())
        loopStarted = true
      } finally {
        if (!loopStarted) engine.batch = null
      }
      return { started: plan.items.map(item => item.id), batchId: batch.id }
    }))
  }

  async cancelTask(request) {
    return this.ctx.autoPublishScope.request(async () => {
      const id = text(request?.id, '任务标识')
      const engine = this.ctx.autoPublishEngine
      const engineBatch = await engineBatchFor(this.ctx)
      if (engineBatch?.taskId === id) engine.batch.stop = true
      const batch = await this.ctx.autoPublishBatches.active()
      if (batch?.taskId === id) await this.ctx.autoPublishBatches.requestStop(batch.id)
      for (const run of await this.ctx.autoPublishRuns.list({ taskId: id })) {
        if (['queued','running','checkpoint'].includes(run.status)) engine.cancel(run.id)
      }
      return {
        stopped: true,
        note: '已停止后续平台；已经提交或待核实的记录不会被撤销，请到平台核实。',
      }
    })
  }

  async run(request) {
    return this.ctx.autoPublishScope.request(async () => {
      const run = await this.ctx.autoPublishRuns.get(text(request?.id, '记录标识'), { refresh: true })
      return { run: withReceiptView(run, nowMs()), log: await this.ctx.autoPublishRuns.readLog(run.id, 200) }
    })
  }

  async recordReceipt(request) {
    return this.ctx.autoPublishScope.request(async () => {
      const runId = text(request?.runId || request?.id, '记录标识')
      const run = await this.ctx.autoPublishRuns.get(runId, { refresh: true })
      if (['queued', 'running', 'checkpoint'].includes(run.status)) throw new Error('发布还在进行中，等它结束或停止后再更新回执。')
      const updated = applyManualReceipt(run, request || {}, { now: nowMs() })
      const saved = await this.ctx.autoPublishRuns.update(runId, () => updated)
      return { run: withReceiptView(saved, nowMs()) }
    })
  }

  /** One read-only platform list check; never a retry or a second submission. */
  async recheckReceipt(request) {
    return this.ctx.autoPublishScope.request(async () => {
      const runId = text(request?.runId || request?.id, '记录标识')
      const result = await this.ctx.autoPublishRecheck.recheck(runId)
      return { run: withReceiptView(result.run, nowMs()), verify: result.verify || null }
    })
  }

  /** Recheck the eligible receipts of one task, one run at a time. */
  async recheckPending(request) {
    return this.ctx.autoPublishScope.request(async () => {
      const taskId = text(request?.taskId || request?.id, '任务标识')
      const now = nowMs()
      const runs = (await this.ctx.autoPublishRuns.list({ taskId, limit: 200 })).map(run => withReceiptView(run, now))
      const candidates = runs.filter(run => {
        if (['queued', 'running', 'checkpoint'].includes(run.status)) return false
        const view = run.receiptView
        if (!view || view.canVerify !== true) return false
        if (!['unverified', 'submitted', 'reviewing', 'scheduled'].includes(view.state)) return false
        return this.ctx.autoPublishRecheck.supports(run.platform)
      })
      const eligible = candidates.slice(0, 8)
      const checked = []
      for (const run of eligible) {
        try {
          const result = await this.ctx.autoPublishRecheck.recheck(run.id)
          const verify = result.verify || {}
          checked.push({
            runId: run.id, platform: run.platform, ok: verify.ok !== false,
            state: verify.state || null, label: verify.label || null, message: verify.message || '',
          })
        } catch (error) {
          checked.push({ runId: run.id, platform: run.platform, ok: false, error: error?.message || String(error) })
        }
      }
      return {
        taskId, tried: eligible.length, checked,
        failed: checked.filter(item => !item.ok).length,
        remaining: Math.max(0, candidates.length - eligible.length),
      }
    })
  }

  /** Portable receipt work index for the future account-review handoff. */
  async receiptWorkIndex(request) {
    return this.ctx.autoPublishScope.request(async () => {
      const taskId = request?.taskId ? text(request.taskId, '任务标识') : null
      const tasks = taskId
        ? [await this.ctx.autoPublishStore.getTask(taskId, { refresh: true })]
        : await this.ctx.autoPublishStore.listTasks()
      const runs = await this.ctx.autoPublishRuns.list(taskId ? { taskId, limit: 500 } : { limit: 500 })
      return buildReceiptWorkIndex({ tasks, runs, taskId, now: nowMs() })
    })
  }
}

const remotes = declareRemotes(AutoPublishGateway.prototype, [
  'beginMedia', 'putMedia', 'overview', 'task', 'createTask', 'saveTask', 'selectTarget', 'reuseCopy', 'supplementTarget', 'removeTargetSupplement', 'deleteTask', 'fillFromFolder', 'adaptTask',
  'previewTask', 'startTask', 'cancelTask', 'run', 'recordReceipt', 'recheckReceipt', 'recheckPending', 'receiptWorkIndex', 'recheckSchedulerStatus', 'checkIdentity',
  'accounts', 'saveAccounts', 'browserStatus',
])

export default AutoPublishGateway
