/**
 * Opt-in background receipt recheck.
 *
 * It is off unless accounts.prefs.autoRecheck === true. Each tick is the same
 * read-only recheck used by the "重新查平台" button; it never starts a publish
 * run, uploads, fills a form or clicks submit. It skips while a publish batch
 * or another check is active, checks at most a couple of eligible runs, and
 * lets scheduled runs wait until the platform target time has passed.
 */
const ACTIVE = new Set(['queued', 'running', 'checkpoint'])
const RECHECKABLE = new Set(['unverified', 'submitted', 'reviewing', 'scheduled'])

function timeOf(value) {
  if (typeof value === 'number' && Number.isFinite(value)) return value
  if (value && typeof value === 'object' && typeof value.getTime === 'function') return value.getTime()
  const parsed = Date.parse(String(value || ''))
  return Number.isFinite(parsed) ? parsed : null
}

export const AUTO_RECHECK_DEFAULTS = Object.freeze({
  firstDelayMs: 45_000,
  intervalMs: 5 * 60_000,
  minAgeMs: 10 * 60_000,
  maxPerTick: 2,
})

export function selectAutoRecheckRuns({
  runs = [], now = Date.now(), supports = () => true,
  minAgeMs = AUTO_RECHECK_DEFAULTS.minAgeMs,
  maxPerTick = AUTO_RECHECK_DEFAULTS.maxPerTick,
  attempts = {},
} = {}) {
  const out = []
  for (const run of runs) {
    if (!run || ACTIVE.has(run.status)) continue
    if (run.mode === 'rehearsal' || run.receipt?.state === 'rehearsed' || run.status === 'rehearsed') continue
    const state = run.receipt?.state || (run.receiptView?.state || null)
    if (!RECHECKABLE.has(state)) continue
    if (!supports(run.platform)) continue
    const finished = timeOf(run.finishedAt) ?? timeOf(run.updatedAt) ?? timeOf(run.createdAt)
    if (state === 'scheduled') {
      const due = timeOf(run.scheduledFor) ?? timeOf(run.receipt?.targetScheduledFor) ?? timeOf(run.receipt?.scheduledFor)
      if (due === null || now < due + 2 * 60_000) continue
    }
    const lastVerify = timeOf(run.lastVerify?.at) ?? 0
    const lastAttempt = timeOf(attempts[run.id]) ?? 0
    const last = Math.max(lastVerify, lastAttempt)
    if (last > 0) {
      if (now - last < minAgeMs) continue
    } else if (finished !== null && now - finished < minAgeMs) {
      continue
    }
    out.push(run)
  }
  return out.slice(0, Math.max(0, maxPerTick))
}

export class AutoRecheckScheduler {
  constructor({
    runs, rechecker, store, engine = null,
    now = () => Date.now(), config = {}, onResult = null,
    setTimeoutImpl = setTimeout, clearTimeoutImpl = clearTimeout,
  }) {
    this.runs = runs
    this.rechecker = rechecker
    this.store = store
    this.engine = engine
    this.now = now
    this.config = { ...AUTO_RECHECK_DEFAULTS, ...config }
    this.onResult = onResult
    this.setTimeoutImpl = setTimeoutImpl
    this.clearTimeoutImpl = clearTimeoutImpl
    this.attempts = {}
    this.timer = null
    this.started = false
    this.stopped = false
    this.busy = false
    this.lastResult = null
  }

  enabled() {
    try { return this.store?.getAccounts?.()?.prefs?.autoRecheck === true } catch { return false }
  }

  start() {
    if (this.started) return
    this.started = true
    this.stopped = false
    this.#plan(this.config.firstDelayMs)
  }

  stop() {
    this.stopped = true
    if (this.timer) { this.clearTimeoutImpl(this.timer); this.timer = null }
  }

  #plan(delayMs) {
    if (this.stopped) return
    this.timer = this.setTimeoutImpl(() => {
      this.timer = null
      void this.tick().catch(() => {}).finally(() => this.#plan(this.config.intervalMs))
    }, delayMs)
    this.timer?.unref?.()
  }

  /** One scheduler round; safe to call directly in tests or manually. */
  async tick() {
    if (this.busy) return { skipped: 'busy', checked: [] }
    if (this.stopped) return { skipped: 'stopped', checked: [] }
    if (!this.enabled()) return { skipped: 'disabled', checked: [] }
    if (this.engine?.batch) return { skipped: 'publishing', checked: [] }
    if (this.rechecker.inFlight?.size > 0) return { skipped: 'checking', checked: [] }
    this.busy = true
    try {
      const now = timeOf(this.now()) ?? Date.now()
      const runs = await this.runs.list({ limit: 200 })
      if (runs.some(run => ACTIVE.has(run.status))) return { skipped: 'publishing', checked: [] }
      const selected = selectAutoRecheckRuns({
        runs, now, supports: platform => this.rechecker.supports?.(platform) === true,
        minAgeMs: this.config.minAgeMs, maxPerTick: this.config.maxPerTick, attempts: this.attempts,
      })
      const checked = []
      for (const run of selected) {
        if (this.stopped) break
        this.attempts[run.id] = now
        try {
          const result = await this.rechecker.recheck(run.id)
          checked.push({ runId: run.id, platform: run.platform, ok: result.verify?.ok !== false, state: result.verify?.state || null })
        } catch (error) {
          checked.push({ runId: run.id, platform: run.platform, ok: false, error: error?.message || String(error) })
        }
      }
      this.lastResult = { at: new Date(now).toISOString(), checked }
      try { this.onResult?.(this.lastResult) } catch (_) {}
      return { skipped: null, checked }
    } finally {
      this.busy = false
    }
  }
}
