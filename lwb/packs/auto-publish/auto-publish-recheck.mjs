/**
 * Delayed receipt recheck: one read-only platform round after a submission.
 *
 * This is deliberately NOT a retry. It never opens the upload form and never
 * clicks submit; it opens the platform's content-management list, reads the
 * existing card, and feeds that evidence through the same receipt classifier
 * as the original run. A previous manual or stronger receipt is never lost to
 * a weaker result, and failures are recorded as failed checks rather than as
 * proof that nothing was submitted.
 *
 * Bilibili (BV id + `.pubdate.is-success`), Douyin (title + time window; no
 * work id in the manage DOM), Kuaishou (title + time window with explicit
 * status/date), Xiaohongshu (note id from `data-impression` + status filter
 * tabs), WeChat (title/short title/description keys on the post list) and
 * YouTube (title lookup on the channel content page; video id + visibility)
 * are calibrated. Other platforms still use the manual "去平台核实 / 更新回执"
 * path until their manage pages are calibrated.
 */
import { PLATFORMS } from './auto-publish-constraints.mjs'
import { identityGate } from './auto-publish-identity.mjs'
import { buildDriverInput, withInput } from './auto-publish-drivers.mjs'
import { classifyReceipt } from './auto-publish-receipts.mjs'

export const RECHECK_PLATFORMS = Object.freeze(['bilibili', 'douyin', 'kuaishou', 'xiaohongshu', 'wechat', 'youtube'])
// A person's explicit "not found / rejected" decision is not overwritten by a
// list readback that simply didn't see the card this time.
const DECIDED_STATES = new Set(['not_found', 'rejected'])

function toMillis(value) {
  if (value instanceof Date) return value.getTime()
  if (typeof value === 'number') return value
  const parsed = Date.parse(String(value || ''))
  return Number.isFinite(parsed) ? parsed : null
}

function iso(value) {
  const ms = toMillis(value)
  return ms === null ? new Date().toISOString() : new Date(ms).toISOString()
}

export function parseVerifyOutput(output) {
  const lines = String(output || '').split(/\r?\n/u)
  for (let index = lines.length - 1; index >= 0; index -= 1) {
    if (!lines[index].startsWith('VERIFY ')) continue
    try {
      const value = JSON.parse(lines[index].slice('VERIFY '.length))
      return value && typeof value === 'object' ? value : null
    } catch {
      return null
    }
  }
  return null
}

/** The recheck window should follow the approved run, not the edited task. */
export function verifyWindowFor(run, nowMs) {
  const candidates = [
    run?.submissionStartedAt, run?.finishedAt, run?.startedAt, run?.createdAt, run?.scheduledFor,
  ].map(toMillis).filter((value) => value !== null)
  const anchor = candidates.length ? Math.min(...candidates) : nowMs
  const latest = candidates.length ? Math.max(...candidates) : nowMs
  return {
    fromMs: anchor - 2 * 60 * 60 * 1000,
    // A scheduled work can appear after its planned time, so the upper edge
    // follows now once the target is due instead of freezing at submission.
    toMs: Math.max(latest + 24 * 60 * 60 * 1000, nowMs + 10 * 60 * 1000),
  }
}

export class ReceiptRechecker {
  constructor({ runs, loadTask, loadAccounts, sourceFor, spawn, now = () => new Date(), timeoutMs = 180_000 }) {
    this.runs = runs
    this.loadTask = loadTask
    this.loadAccounts = loadAccounts
    this.sourceFor = sourceFor
    this.spawn = spawn
    this.now = now
    this.timeoutMs = timeoutMs
    this.inFlight = new Map()
  }

  supports(platform) {
    return RECHECK_PLATFORMS.includes(platform)
  }

  /**
   * Read the platform list once and update only the receipt/status evidence.
   * Throws without changing a previously trusted receipt when the check could
   * not run or produced no usable evidence.
   */
  async recheck(runId) {
    if (this.inFlight.has(runId)) throw new Error('这条回执正在复查，请稍等。')
    const pending = this.#doRecheck(runId)
    this.inFlight.set(runId, pending)
    try { return await pending } finally { this.inFlight.delete(runId) }
  }

  async #doRecheck(runId) {
    const run = await this.runs.get(runId, { refresh: true })
    if (['queued', 'running', 'checkpoint'].includes(run.status)) {
      throw new Error('这条发布还在进行中，等它结束或停止后再复查。')
    }
    if (!this.supports(run.platform)) {
      const name = PLATFORMS[run.platform]?.name || run.platform
      throw new Error(`${name} 的自动复查尚未接通，请点「去平台核实」并在页面里更新回执。`)
    }
    if (run.mode === 'rehearsal' || run.receipt?.state === 'rehearsed' || run.status === 'rehearsed') {
      throw new Error('预演没有提交作品，不需要复查平台。')
    }
    if (run.receipt?.state && DECIDED_STATES.has(run.receipt.state)) {
      throw new Error('这条回执已经由人工确认未找到或未通过，不再用列表结果覆盖；需要改动请到平台核实后手动更新回执。')
    }
    if (!run.receipt && !run.possibleSubmission && run.status === 'failed') {
      throw new Error('这条记录没有进入提交阶段，不需要查平台。')
    }

    const now = this.now()
    const nowMs = toMillis(now) ?? Date.now()
    const accounts = this.loadAccounts()
    // Use the profile recorded on the run: accounts.profiles is only a set of
    // per-platform overrides and is normally empty (the browser default was
    // used). The verify driver's live guard is what actually re-reads the
    // account in the current browser window.
    const gate = identityGate({ accounts, platform: run.platform, profileId: run.profileId, now: nowMs })
    // A stale record is fine here only because the read-only verify driver
    // runs the live identity guard before it opens the manage page. Profile
    // changes, mismatches, login loss and unavailable records still stop us.
    if (!gate.ok && gate.status !== 'stale') {
      throw new Error(`复查前的账号核对没有通过（${gate.label || gate.status}）：${gate.reason || '请重新核对账号。'} 请先到「账号」页重新核对，或人工更新回执。`)
    }

    const approvedItem = (run.authorization?.items || []).find((item) => item.platform === run.platform) || null
    const approvedConfig = approvedItem?.config || null
    const resultTitle = String(run.result?.title || approvedItem?.title || run.receipt?.title || '').trim()
    let work = null
    let task = null
    try {
      task = await this.loadTask(run.taskId)
      work = structuredClone(task)
    } catch {
      // The task may have been deleted after a run. Verification only needs the
      // approved title/config, not the task to still exist.
      work = null
    }
    if (!work) {
      work = {
        id: run.taskId, revision: run.taskRevision, episode: '', video: '',
        title: resultTitle, description: '', tags: [], hashtags: [], covers: {},
        platforms: { [run.platform]: { ...(approvedConfig || {}), ...(resultTitle ? { title: resultTitle } : {}) } },
      }
    } else if (resultTitle) {
      work.title = resultTitle
      work.platforms = work.platforms || {}
      work.platforms[run.platform] = { ...(work.platforms[run.platform] || {}), ...(approvedConfig || {}), title: resultTitle }
    } else if (approvedConfig) {
      work.platforms = work.platforms || {}
      work.platforms[run.platform] = { ...(work.platforms[run.platform] || {}), ...approvedConfig }
    }

    const baseInput = buildDriverInput({ work, platform: run.platform, accounts, rehearsal: false })
    const verifyWorkId = String(run.receipt?.workId || run.result?.workId || '').trim() || null
    const input = {
      ...baseInput,
      verifyOnly: true,
      verifyWorkId,
      verifyWindow: verifyWindowFor(run, nowMs),
    }
    const source = await this.sourceFor(run.platform)
    const script = withInput(source, input)
    const outputLines = []
    let spawned
    try {
      spawned = await this.spawn({
        script, timeoutMs: this.timeoutMs,
        onLine: (line) => { outputLines.push(String(line)) },
      })
    } catch (error) {
      const message = `重新查平台失败：${error?.message || error}`
      await this.#noteAttempt(runId, { at: iso(now), ok: false, message })
      throw new Error(message)
    }
    const output = String(spawned?.output || outputLines.join('\n'))
    const verify = parseVerifyOutput(output)
    if (!verify) {
      const lines = output.split(/\r?\n/u)
      const errorLine = [...lines].reverse().find((line) => line.startsWith('ERROR '))
      const failedLine = [...lines].reverse().find((line) => line.startsWith('FAILED_AT '))
      const message = `这次只读复查没有拿到平台结果：${[failedLine, errorLine].filter(Boolean).join(' · ') || '驱动没有输出 VERIFY。'} 原回执保持不变。`
      await this.#noteAttempt(runId, { at: iso(now), ok: false, message })
      throw new Error(message)
    }
    if (spawned?.timedOut) {
      const message = '重新查平台超时，原回执保持不变；请稍后重试或人工更新回执。'
      await this.#noteAttempt(runId, { at: iso(now), ok: false, message })
      throw new Error(message)
    }

    const planned = approvedConfig || work.platforms?.[run.platform] || null
    const classified = classifyReceipt({
      platform: run.platform, mode: run.mode, result: verify,
      previous: run.receipt || null, planned, now: nowMs,
    })
    const ok = verify.unverified !== true
    const message = ok
      ? (run.platform === 'douyin'
        ? '抖音作品管理列表读到这张作品卡片；列表没有公开状态文字，只能确认列表里已有，不能当作已公开。'
        : `平台列表回读：${classified.label}。`)
      : `平台列表这次没有读到可确认的这条作品（${verify.matchedBy || '未匹配'}）。`
    const saved = await this.runs.update(runId, {
      status: classified.status,
      receipt: classified.receipt || run.receipt || null,
      extras: Array.isArray(classified.extras) ? classified.extras : run.extras,
      lastVerify: {
        at: iso(now), ok, message,
        state: classified.receipt?.state || null,
        label: classified.label || null,
        matchedBy: verify.matchedBy || null,
        ambiguous: verify.ambiguous === true,
        workId: verify.workId || run.receipt?.workId || run.result?.workId || null,
      },
    })
    return {
      run: saved,
      verify: {
        ok, state: classified.receipt?.state || null, label: classified.label || null,
        matchedBy: verify.matchedBy || null, ambiguous: verify.ambiguous === true,
        message,
      },
    }
  }

  async #noteAttempt(runId, attempt) {
    try { await this.runs.update(runId, { lastVerify: attempt }) } catch (_) {}
  }
}
