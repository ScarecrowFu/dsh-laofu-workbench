/**
 * A run is one work going to one platform, over as many browser rounds as it
 * takes. This module owns the run record, the protocol the drivers speak, and
 * the loop that turns round output into the next decision.
 *
 * The loop is deliberately browser-agnostic: `spawn` is injected, so the whole
 * state machine is tested with a fake that replays recorded lines.
 */
import { randomUUID } from 'node:crypto'
import { SerialQueue } from '../../pack-sdk/store.mjs'
import { mkdir, readdir, readFile, appendFile } from 'node:fs/promises'
import { join } from 'node:path'
import { writeJsonAtomic } from '../../pack-sdk/store.mjs'
import { withInput, buildDriverInput, rehearsalSupported } from './auto-publish-drivers.mjs'
import { DEFAULT_ROUND_MS } from './auto-publish-browser.mjs'
import { checkWork, blockingIssues, PLATFORMS } from './auto-publish-constraints.mjs'

export const RUN_STATUSES = Object.freeze(['queued', 'running', 'checkpoint', 'succeeded', 'failed', 'cancelled', 'rehearsed', 'submitted', 'scheduled', 'unverified'])
export const TERMINAL = new Set(['succeeded', 'failed', 'cancelled', 'rehearsed', 'submitted', 'scheduled', 'unverified'])
const ACTIVE = new Set(['queued', 'running', 'checkpoint'])

function nowIso() { return new Date().toISOString() }

function isSubmit(event) {
  return event.type === 'stage' && /^(?:submit|click_publish|publish|schedule_confirm|read_result|verify|核对内容管理)/u.test(event.name)
}

export function resultStatus(mode, result) {
  if (mode === 'rehearsal' || result.dryRun || result.noSubmit || result.published === false || result.submitted === false) return 'rehearsed'
  if (result.raw || result.unverified || result.card === null || result.goodsAttached === false || result.linkInPayloadOk === false) return 'unverified'
  if (result.scheduled || result.scheduleApplied || result.scheduledFor) return result.scheduledLabel ? 'scheduled' : 'submitted'
  if (result.visibility === 'private' || result.visibility === 'unlisted') return 'submitted'
  return result.videoId ? 'succeeded' : result.card ? 'submitted' : 'unverified'
}

/* ------------------------------------------------------------------ protocol */

/**
 * One line of driver output → one event, or null when it is just log noise.
 *
 * The driver bodies were written for a terminal: STAGE / FAILED_AT / DONE are
 * their established protocol, and this is the only place that knows how to read
 * them. Anything unexpected is kept as a `log` event so the record still shows
 * what the page said.
 */
export function parseLine(line) {
  const text = String(line ?? '').trimEnd()
  if (!text) return null
  let m = text.match(/^(?:STAGE|STEP)\s+(\S+)(?:\s+(.*))?$/u)
  if (m) {
    let data = null
    if (m[2]) { try { data = JSON.parse(m[2]) } catch { data = { text: m[2].slice(0, 400) } } }
    return { type: 'stage', name: m[1], data }
  }
  m = text.match(/^CHECKPOINT\s+(\S+)(?:\s+(.*))?$/u)
  if (m) return { type: 'checkpoint', name: m[1], data: m[2] ? m[2].slice(0, 400) : null }
  m = text.match(/^DONE\s+(\{[\s\S]*\})$/u)
  if (m) {
    let data = null
    try { data = JSON.parse(m[1]) } catch { data = { raw: m[1].slice(0, 1000) } }
    return { type: 'done', data }
  }
  m = text.match(/^FAILED_AT\s+(.*)$/u)
  if (m) return { type: 'failed', message: m[1].slice(0, 1000) }
  m = text.match(/^NEED_LOGIN\b\s*(.*)$/u)
  if (m) return { type: 'need_login', message: m[1].slice(0, 1000) }
  m = text.match(/^RESULT\s+(\{[\s\S]*\})$/u)
  if (m) { try { return { type: 'result', data: JSON.parse(m[1]) } } catch { /* fall through */ } }
  m = text.match(/^SPACE\s+(\d+)/u)
  if (m) return { type: 'space', spaceId: Number(m[1]) }
  m = text.match(/TaskSpace\s+(\d+)/u)
  if (m) return { type: 'space', spaceId: Number(m[1]) }
  // YouTube / douyin print a bare JSON line { spaceId, page } right after opening the space.
  if (/^\{\s*"spaceId"\s*:/u.test(text)) {
    try {
      const parsed = JSON.parse(text)
      if (Number.isInteger(parsed.spaceId)) return { type: 'space', spaceId: parsed.spaceId }
    } catch { /* not json after all */ }
  }
  return { type: 'log', text: text.slice(0, 800) }
}

/** Fold a whole round's output into the facts the loop needs. */
export function readProtocol(output) {
  const events = []
  let spaceId = null
  let done = null
  let failed = null
  let needLogin = null
  let lastStage = null
  let firstError = null
  for (const line of String(output ?? '').split('\n')) {
    const event = parseLine(line)
    if (!event) continue
    events.push(event)
    if (event.type === 'stage') lastStage = event.name
    else if (event.type === 'space') spaceId = event.spaceId
    else if (event.type === 'done' && !done) done = event.data
    else if (event.type === 'failed' && !failed) { failed = event.message; firstError = firstError || event.message }
    else if (event.type === 'need_login' && !needLogin) needLogin = event.message
  }
  return { events, spaceId, done, failed, needLogin, lastStage }
}

/* -------------------------------------------------------------------- record */

export class AutoPublishRunStore {
  constructor(workspacePath) {
    this.root = join(workspacePath, 'data', 'runs')
    this.cache = new Map()
    this.writes = new SerialQueue()
  }

  async init() {
    await mkdir(this.root, { recursive: true, mode: 0o700 })
    for (const run of await this.list({ limit: Infinity })) {
      if (!ACTIVE.has(run.status)) continue
      await this.update(run.id, { status: run.mode === 'rehearsal' ? 'cancelled' : 'unverified',
        possibleSubmission: run.mode !== 'rehearsal', finishedAt: nowIso(),
        failure: { code: 'INTERRUPTED', message: '上次工作台中断，请先核对平台记录。', resumable: false } })
    }
    return this
  }

  #file(id) { return join(this.root, `${id}.json`) }

  async list({ taskId, platform, limit = 50 } = {}) {
    let names = []
    try { names = await readdir(this.root) } catch { return [] }
    const out = []
    for (const name of names) {
      if (!name.endsWith('.json')) continue
      const run = await this.get(name.slice(0, -5), { refresh: true }).catch(() => null)
      if (!run) continue
      if (taskId && run.taskId !== taskId) continue
      if (platform && run.platform !== platform) continue
      out.push(run)
    }
    out.sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)))
    return out.slice(0, limit)
  }

  async get(id, { refresh = false } = {}) {
    if (!refresh && this.cache.has(id)) return structuredClone(this.cache.get(id))
    const run = JSON.parse(await readFile(this.#file(id), 'utf8'))
    this.cache.set(id, run)
    return structuredClone(run)
  }

  async create(run) {
    const record = {
      id: run.id || randomUUID(),
      taskId: run.taskId,
      taskRevision: run.taskRevision,
      platform: run.platform,
      mode: run.mode,
      scheduledFor: run.scheduledFor || null,
      status: 'queued',
      stage: null,
      round: { n: 0, spaceId: null, startedAt: null, deadlineHit: false },
      result: null,
      failure: null,
      createdAt: nowIso(),
      updatedAt: nowIso(),
      startedAt: null,
      finishedAt: null,
      ...run,
    }
    await writeJsonAtomic(this.#file(record.id), record)
    this.cache.set(record.id, record)
    return structuredClone(record)
  }

  /** Patch a record and write it; serialized per run so two patches cannot cross. */
  async update(id, patch) {
    return this.writes.run(id, async () => {
      const current = await this.get(id, { refresh: true })
      const next = typeof patch === 'function' ? patch(current) : { ...current, ...patch }
      next.updatedAt = nowIso()
      await writeJsonAtomic(this.#file(id), next)
      this.cache.set(id, next)
      return structuredClone(next)
    })
  }

  async appendLog(id, events) {
    if (!events?.length) return
    const line = events.map((event) => JSON.stringify(event)).join('\n') + '\n'
    await appendFile(this.#file(id).replace(/\.json$/u, '.ndjson'), line, 'utf8')
  }

  async readLog(id, limit = 400) {
    try {
      const text = await readFile(this.#file(id).replace(/\.json$/u, '.ndjson'), 'utf8')
      const lines = text.trim().split('\n').filter(Boolean)
      return lines.slice(-limit).map((line) => { try { return JSON.parse(line) } catch { return { type: 'log', text: line } } })
    } catch { return [] }
  }

  /** The runs that still own a browser space, one at most per platform. */
  async active(platform) {
    return (await this.list({ platform })).find((run) => ACTIVE.has(run.status)) || null
  }
}

/* -------------------------------------------------------------------- engine */

export class PublishEngine {
  /**
   * @param {object} deps
   * @param {AutoPublishRunStore} deps.runs
   * @param {() => object} deps.loadTask             (taskId) => work
   * @param {() => object} deps.loadAccounts         () => accounts doc
   * @param {(platform:string) => Promise<string>} deps.sourceFor  driver body
   * @param {(args:{script:string, signal:AbortSignal, onLine:(line:string)=>void}) => Promise<{code:number|null, output:string, timedOut?:boolean}>} deps.spawn
   * @param {() => Date} [deps.now]
   * @param {(ms:number)=>Promise<void>} [deps.sleep]
   * @param {number} [deps.maxRounds]
   * @param {number} [deps.roundMs]
   */
  constructor({ runs, loadTask, loadAccounts, sourceFor, spawn, now = () => new Date(), sleep = (ms) => new Promise((r) => setTimeout(r, ms)), maxRounds = 6, roundMs = DEFAULT_ROUND_MS }) {
    this.runs = runs
    this.loadTask = loadTask
    this.loadAccounts = loadAccounts
    this.sourceFor = sourceFor
    this.spawn = spawn
    this.now = now
    this.sleep = sleep
    this.maxRounds = maxRounds
    this.roundMs = roundMs
    this.controllers = new Map()
    this.cancelled = new Set()
    /** platforms with a round loop in flight (controllers are keyed by run id) */
    this.platforms = new Set()
  }

  /** Preflight before any browser opens: blocking checks and a free platform. */
  async preflight({ work, platform, mode }) {
    const issues = blockingIssues(checkWork(work, { now: this.now().getTime() }))
      .filter((issue) => !issue.platform || issue.platform === platform)
    if (issues.length) throw new Error(`还有 ${issues.length} 项阻塞没解决：${issues[0].message}`)
    if (!PLATFORMS[platform]) throw new Error('平台无效。')
    if (mode === 'rehearsal' && !rehearsalSupported(platform)) throw new Error(`${PLATFORMS[platform].name} 的驱动不支持预演（它没有「停在提交前」的开关）。`)
    if (this.platforms.has(platform)) throw new Error(`${PLATFORMS[platform].name} 正在发布中，等它结束或取消。`)
    const running = await this.runs.active(platform)
    if (running) throw new Error(`${PLATFORMS[platform].name} 还有一条没结束的发布。`)
  }

  /**
   * Create a run and start driving it. Returns the queued record; the caller
   * tracks the promise in the pack lifecycle (`scope.background`).
   */
  async start({ task, platform, mode = 'now', scheduledFor = null, accounts = this.loadAccounts(), fingerprint = null, resumeSpace = null }) {
    await this.preflight({ work: task, platform, mode })
    const run = await this.runs.create({
      taskId: task.id,
      taskRevision: task.revision,
      fingerprint, profileId: accounts.profiles?.[platform] || null,
      ...(resumeSpace ? { round: { n: 0, spaceId: resumeSpace, startedAt: null, deadlineHit: false } } : {}),
      platform,
      mode,
      scheduledFor,
    })
    const driving = this.drive(run.id, structuredClone(task), structuredClone(accounts))
    return { run, driving }
  }

  async resume(runId) {
    const run = await this.runs.get(runId, { refresh: true })
    if (run.status !== 'failed' || !run.failure?.resumable || run.possibleSubmission || run.fingerprint) throw new Error('这条记录不能再续跑了。')
    if (this.platforms.has(run.platform)) throw new Error('这个平台已经有一条在跑。')
    const task = await this.loadTask(run.taskId)
    if (task.revision !== run.taskRevision || task.platforms?.[run.platform]?.enabled === false) throw new Error('任务已经变化，请重新核对。')
    const last = (await this.runs.list({ taskId: run.taskId, platform: run.platform }))[0]
    if (last?.id !== run.id) throw new Error('仅允许继续最新一次执行。')
    await this.preflight({ work: task, platform: run.platform, mode: run.mode })
    await this.runs.update(runId, { status: 'queued', failure: null, finishedAt: null })
    return this.drive(runId)
  }

  cancel(runId) {
    const controller = this.controllers.get(runId)?.controller
    if (controller) controller.abort()
    // The loop may still be between `create` and registering its controller:
    // remember the request so it stops before the first round.
    else this.cancelled.add(runId)
  }

  /**
   * The loop. One round's output decides whether to stop, continue, or wait for
   * a person. It only ever has one round in flight for a run.
   */
  async drive(runId, frozenTask, frozenAccounts) {
    let run = await this.runs.get(runId, { refresh: true })
    if (this.controllers.has(runId)) throw new Error('这条记录正在跑。')
    const controller = new AbortController()
    this.controllers.set(runId, { controller, promise: Promise.resolve() })
    this.platforms.add(run.platform)
    if (this.cancelled.delete(runId)) controller.abort()

    let rounds = 0
    let possibleSubmission = false
    try {
      await this.runs.update(runId, { status: 'running', startedAt: run.startedAt || nowIso() })
      while (true) {
        if (this.batch?.stop || this.stopping) controller.abort()
        if (controller.signal.aborted) { run = await this.runs.update(runId, { status: 'cancelled', finishedAt: nowIso() }); break }
        const task = frozenTask ?? await this.loadTask(run.taskId)
        const accounts = frozenAccounts ?? this.loadAccounts()
        if (rounds >= this.maxRounds) {
          run = await this.runs.update(runId, {
            status: 'failed', finishedAt: nowIso(),
            failure: { at: run.stage, message: `已经跑了 ${run.round.n} 轮还没完成，先停在这里。`, resumable: true, code: 'ROUND_LIMIT' },
          })
          break
        }
        rounds += 1
        const source = await this.sourceFor(run.platform)
        const input = buildDriverInput({ work: task, platform: run.platform, accounts, spaceId: run.round.spaceId, rehearsal: run.mode === 'rehearsal' })
        const script = withInput(source, input)

        run = await this.runs.update(runId, (current) => ({
          ...current, status: 'running', round: { ...current.round, n: current.round.n + 1, startedAt: nowIso() },
        }))
        const lines = []
        const seen = { stage: run.stage }
        const result = await this.spawn({
          script, signal: controller.signal, timeoutMs: this.roundMs,
          onLine: (line) => {
            const event = parseLine(line)
            if (!event) return
            lines.push(event)
            if (run.mode !== 'rehearsal' && isSubmit(event)) possibleSubmission = true
            if (event.type === 'space') run = { ...run, round: { ...run.round, spaceId: event.spaceId } }
            // Persist every stage boundary but keep per-line writes off the hot path.
            if (event.type === 'stage' && event.name !== seen.stage) {
              seen.stage = event.name
              void this.runs.update(runId, (current) => ({ ...current, stage: event.name })).catch(() => {})
            }
          },
        })
        const protocol = readProtocol(result.output)
        const events = lines.length ? lines : protocol.events
        if (run.mode !== 'rehearsal' && events.some(isSubmit)) possibleSubmission = true
        await this.runs.appendLog(runId, events.map((event) => ({ ...event, at: nowIso(), round: run.round.n })))
        if ((!protocol.done || controller.signal.aborted) && possibleSubmission) {
          run = await this.runs.update(runId, { status: 'unverified', possibleSubmission, finishedAt: nowIso(),
            failure: { at: protocol.lastStage, code: 'VERIFY_FIRST', message: '已进入提交阶段，结果未知。请到平台核实，请勿重发。', resumable: false } })
          break
        }
        if (controller.signal.aborted) {
          run = await this.runs.update(runId, { status: 'cancelled', finishedAt: nowIso() })
          break
        }

        const spaceId = protocol.spaceId ?? run.round.spaceId
        if (protocol.done) {
          run = await this.runs.update(runId, {
            status: resultStatus(run.mode, protocol.done), stage: protocol.lastStage || run.stage, finishedAt: nowIso(), failure: null,
            round: { ...run.round, spaceId },
            result: protocol.done ?? {},
          })
          break
        }
        if (protocol.needLogin) {
          run = await this.runs.update(runId, {
            status: 'failed', finishedAt: nowIso(),
            round: { ...run.round, spaceId },
            failure: { at: 'login', code: 'NEED_LOGIN', message: '这个浏览器空间还没有登录这个平台。去浏览器里登录，然后重新核对方案续跑。', resumable: true },
          })
          break
        }
        if (protocol.failed) {
          run = await this.runs.update(runId, {
            status: 'failed', finishedAt: nowIso(),
            round: { ...run.round, spaceId },
            failure: { at: protocol.lastStage || run.stage, message: [protocol.failed, events.find(e => e.text?.startsWith('ERROR '))?.text].filter(Boolean).join(' · '), resumable: true, code: 'DRIVER_FAILED' },
          })
          break
        }
        // A round that ran out of clock is not a failure: the page is still there.
        const ranOut = result.timedOut === true && Boolean(spaceId) && ['douyin', 'youtube'].includes(run.platform) && /upload|choose_file/.test(protocol.lastStage ?? '')
        if (ranOut) {
          run = await this.runs.update(runId, {
            status: 'checkpoint', finishedAt: null,
            round: { ...run.round, spaceId, deadlineHit: true },
            failure: null,
          })
          await this.sleep(Math.min(3000, this.roundMs))
          continue
        }
        // Clean exit with no DONE / FAILED_AT: the driver stopped early on purpose (e.g. it returned after handOff).
        run = await this.runs.update(runId, {
          status: 'failed', finishedAt: nowIso(),
          round: { ...run.round, spaceId },
          failure: { at: protocol.lastStage || run.stage, code: 'NO_VERDICT', message: '驱动退出了，但没有给出成功或失败的结果。大多是停在需要你处理的页面（登录、验证码、弹窗）。', resumable: true },
        })
        break
      }
    } catch (error) {
      run = await this.runs.update(runId, {
        status: possibleSubmission ? 'unverified' : 'failed', possibleSubmission, finishedAt: nowIso(),
        failure: { at: run?.stage || null, code: 'ENGINE_ERROR', message: error?.message || String(error), resumable: true },
      }).catch(() => run)
    } finally {
      this.controllers.delete(runId)
      this.platforms.delete(run.platform)
    }
    return run
  }
}
