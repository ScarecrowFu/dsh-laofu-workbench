import { mkdir, readFile } from 'node:fs/promises'
import { join } from 'node:path'

import { writeJsonAtomic } from '../../pack-sdk/store.mjs'
import { stateRoot } from './account-review-paths.mjs'

const DEFAULT = Object.freeze({ enabled: false, weekday: 1, hour: 8, minute: 0, createdAt: null, nextAt: null, lastRunAt: null })
const MISSED_GRACE_MS = 24 * 60 * 60 * 1000
const TICK_MS = 60_000

function number(value, min, max, label) {
  const n = Number(value)
  if (!Number.isInteger(n) || n < min || n > max) throw new Error(`${label}无效。`)
  return n
}

/** The next local-time occurrence strictly after `after`. Uses the host's zone. */
export function nextOccurrence(config, after = new Date()) {
  const start = new Date(after.getTime())
  for (let offset = 0; offset <= 8; offset += 1) {
    const candidate = new Date(start.getFullYear(), start.getMonth(), start.getDate() + offset, config.hour, config.minute, 0, 0)
    if (candidate.getDay() === config.weekday % 7 && candidate.getTime() > start.getTime()) return candidate
  }
  return null
}

/**
 * The weekly review plan. A plain in-host timer (like spoken-video's content
 * schedule): while the host runs, a due slot starts a weekly run; a slot missed
 * by more than a day is skipped rather than fired late.
 */
export class AccountReviewSchedule {
  constructor({ workspacePath, weekly, now = () => new Date(), tickMs = TICK_MS }) {
    this.workspacePath = workspacePath
    this.weekly = weekly
    this.now = now
    this.tickMs = tickMs
    this.file = join(stateRoot(workspacePath), 'schedule.json')
    this.config = { ...DEFAULT }
    this.timer = null
  }

  async init() {
    await mkdir(stateRoot(this.workspacePath), { recursive: true, mode: 0o700 })
    try {
      const stored = JSON.parse(await readFile(this.file, 'utf8'))
      this.config = { ...DEFAULT, ...stored }
    } catch (error) {
      if (error?.code !== 'ENOENT') {
        if (!(error instanceof SyntaxError)) throw error
      }
    }
    return this
  }

  view() {
    return {
      ...this.config,
      nextAt: this.config.enabled ? this.config.nextAt : null,
      label: this.config.enabled
        ? `每周${['日', '一', '二', '三', '四', '五', '六'][this.config.weekday % 7]} ${String(this.config.hour).padStart(2, '0')}:${String(this.config.minute).padStart(2, '0')}`
        : '未启用',
    }
  }

  async save(patch) {
    const next = {
      ...this.config,
      weekday: patch.weekday === undefined ? this.config.weekday : number(patch.weekday, 1, 7, '星期'),
      hour: patch.hour === undefined ? this.config.hour : number(patch.hour, 0, 23, '小时'),
      minute: patch.minute === undefined ? this.config.minute : number(patch.minute, 0, 59, '分钟'),
      enabled: patch.enabled === undefined ? this.config.enabled : patch.enabled === true,
      createdAt: this.config.createdAt || this.now().toISOString(),
    }
    if (next.enabled) next.nextAt = (nextOccurrence(next, this.now()) || new Date(this.now().getTime() + 7 * 86400000)).toISOString()
    else next.nextAt = null
    this.config = next
    await writeJsonAtomic(this.file, next)
    return this.view()
  }

  /** One check. Separated from the timer so tests can drive it with a clock. */
  async tick() {
    const config = this.config
    if (!config.enabled || !config.nextAt) return { ran: false, reason: 'disabled' }
    const now = this.now()
    const due = new Date(config.nextAt)
    if (Number.isNaN(due.getTime()) || now.getTime() < due.getTime()) return { ran: false, reason: 'not-due' }
    const late = now.getTime() - due.getTime()
    if (late > MISSED_GRACE_MS) {
      let next = nextOccurrence(config, now)
      if (!next) next = new Date(now.getTime() + 7 * 86400000)
      this.config = { ...config, nextAt: next.toISOString(), lastRunAt: now.toISOString() }
      await writeJsonAtomic(this.file, this.config)
      return { ran: false, reason: 'missed' }
    }
    if (this.weekly.active) return { ran: false, reason: 'busy' }
    if (this.weekly.runs?.activeRun) return { ran: false, reason: 'busy' }
    let next = nextOccurrence(config, now)
    if (!next) next = new Date(now.getTime() + 7 * 86400000)
    this.config = { ...config, nextAt: next.toISOString(), lastRunAt: now.toISOString() }
    await writeJsonAtomic(this.file, this.config)
    try {
      const record = await this.weekly.start()
      return { ran: true, weeklyId: record.id }
    } catch (error) {
      return { ran: false, reason: String(error?.message || error) }
    }
  }

  start() {
    if (this.timer) return () => this.stop()
    this.timer = setInterval(() => { this.tick().catch(() => {}) }, this.tickMs)
    if (typeof this.timer.unref === 'function') this.timer.unref()
    return () => this.stop()
  }

  stop() {
    if (this.timer) clearInterval(this.timer)
    this.timer = null
  }
}
