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
 *
 * A frozen handoff draft may publish to an account that differs from the
 * account page's global expectation. The list readback must therefore run
 * under the account this run was actually approved for — otherwise a
 * same-titled work on another logged-in account could be attached to this
 * receipt. Records that predate the frozen identity keep the old guard.
 */
import { PLATFORMS } from './auto-publish-constraints.mjs'
import { identityGate, normalizeIdentity } from './auto-publish-identity.mjs'
import { buildDriverInput, withInput } from './auto-publish-drivers.mjs'
import { resolveTarget } from './auto-publish-plan.mjs'
import { classifyReceipt } from './auto-publish-receipts.mjs'

export const RECHECK_PLATFORMS = Object.freeze(['bilibili', 'douyin', 'kuaishou', 'xiaohongshu', 'wechat', 'youtube'])
// A person's explicit "not found / rejected" decision is not overwritten by a
// list readback that simply didn't see the card this time.
const DECIDED_STATES = new Set(['not_found', 'rejected'])

function isObject(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
}

function sameAccount(a, b) {
  const left = normalizeIdentity(a)
  const right = normalizeIdentity(b)
  return Boolean(left) && left === right
}

function nonEmpty(value) {
  return String(value ?? '').trim()
}

/**
 * The destination this run was actually approved for.
 *
 * New records freeze the approved item and the pre-submit identity readback.
 * A handoff draft may target a frozen creator account that differs from the
 * account page's global expectation, so the read-only verify must compare
 * against this record's account, never the global one or another task's.
 *
 * Records without any frozen identity fields return `{ legacy: true }` and
 * keep the previous global-account guard. A frozen record that cannot prove
 * one verified account throws instead of silently falling back.
 */
export function recheckTargetFor(run) {
  const platform = nonEmpty(run?.platform)
  const authorization = isObject(run?.authorization) ? run.authorization : null
  const items = Array.isArray(authorization?.items) ? authorization.items.filter(isObject) : []
  const item = items.find((entry) => entry.platform === platform) || null
  const runIdentity = isObject(authorization?.identity) ? authorization.identity : null
  const itemIdentity = isObject(item?.identity) ? item.identity : null
  const frozenTarget = isObject(item?.target) ? item.target : null
  const hasFrozenIdentity = Boolean(runIdentity || itemIdentity || frozenTarget)
  if (!hasFrozenIdentity) return { legacy: true, item, expected: '', profileId: null, accountKey: null }

  const authorizedPlatform = nonEmpty(authorization?.platform)
  if (authorizedPlatform && authorizedPlatform !== platform) {
    throw new Error(`这条记录的授权平台是 ${authorizedPlatform}，不是 ${platform}；不能拿它核对本平台回执。请人工核实。`)
  }
  if (items.length && !item) {
    throw new Error('这条记录批准时的平台条目已经找不到，无法确认复查的是原账号。请到平台人工核实。')
  }

  const expectedSources = [runIdentity?.expected, itemIdentity?.expected, frozenTarget?.expected]
    .map(nonEmpty)
    .filter(Boolean)
  if (!expectedSources.length) {
    throw new Error('这条记录没有保存批准时的发布账号，不能确认列表里的作品属于原账号。请到平台人工核实。')
  }
  const expected = expectedSources[0]
  if (expectedSources.some((value) => !sameAccount(value, expected))) {
    throw new Error('这条记录批准时的账号前后不一致，不能确认复查的是原账号。请到平台人工核实。')
  }

  const identities = [runIdentity, itemIdentity].filter(isObject)
  const verified = identities.filter((identity) => identity.status === 'verified' && identity.ok !== false)
  if (!verified.length) {
    throw new Error('这条记录没有保存已核实的账号依据，不能确认列表里的作品属于原账号。请到平台人工核实。')
  }
  for (const identity of verified) {
    const identityExpected = nonEmpty(identity.expected)
    if (identityExpected && !sameAccount(identityExpected, expected)) {
      throw new Error('这条记录批准时的账号前后不一致，不能确认复查的是原账号。请到平台人工核实。')
    }
  }

  const accountKeys = verified.map((identity) => nonEmpty(identity.accountKey)).filter(Boolean)
  if (new Set(accountKeys).size > 1) {
    throw new Error('这条记录批准时的账号标识前后不一致，不能确认复查的是原账号。请到平台人工核实。')
  }

  const itemProfile = nonEmpty(item?.profileId)
  const identityProfile = nonEmpty(runIdentity?.profileId)
  const runProfile = nonEmpty(run?.profileId)
  if (itemProfile && identityProfile && itemProfile !== identityProfile) {
    throw new Error('这条记录批准时的浏览器档案前后不一致，不能确认复查的是原账号。请到平台人工核实。')
  }
  const profileId = itemProfile || identityProfile || runProfile || null
  if (runProfile && profileId && runProfile !== profileId) {
    throw new Error('这条记录批准时的浏览器档案与执行时不同，不能确认复查的是原账号。请到平台人工核实。')
  }

  const primary = verified[0]
  return {
    legacy: false,
    item,
    expected,
    profileId,
    accountKey: accountKeys[0] || null,
    actual: nonEmpty(primary.actual) || null,
    checkedAt: nonEmpty(primary.checkedAt) || null,
  }
}

/**
 * Give the driver's live identity guard the account this run was approved for.
 * Only the in-memory clone is changed; the account page on disk is untouched.
 */
function accountsForVerify(accounts, platform, target, nowIso) {
  if (!target || target.legacy) return accounts
  const next = structuredClone(accounts)
  next.profiles = { ...(next.profiles || {}) }
  if (target.profileId) next.profiles[platform] = target.profileId
  next.lastCheck = { ...(next.lastCheck || {}) }
  next.lastCheck[platform] = {
    platform,
    profileId: target.profileId,
    expected: target.expected,
    actual: target.actual || target.expected,
    accountKey: target.accountKey,
    status: 'verified',
    reason: '使用这条记录批准时的账号作为只读复查的比对目标。',
    checkedAt: target.checkedAt || nowIso,
    evidence: {
      source: 'platform-page', url: '', title: '',
      matchedText: target.actual || target.expected,
      candidates: [target.actual || target.expected],
    },
  }
  return next
}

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

    // The account this run was approved for. A frozen handoff draft may have
    // published to an account that differs from the global expectation; using
    // the global account here could attach another account's same-titled work
    // to this receipt.
    const target = recheckTargetFor(run)

    const now = this.now()
    const nowMs = toMillis(now) ?? Date.now()
    const accounts = this.loadAccounts()
    // Use the profile recorded on the run: accounts.profiles is only a set of
    // per-platform overrides and is normally empty (the browser default was
    // used). The verify driver's live guard is what actually re-reads the
    // account in the current browser window.
    const gate = target.legacy
      ? identityGate({ accounts, platform: run.platform, profileId: run.profileId, now: nowMs })
      : identityGate({
        accounts, platform: run.platform,
        profileId: target.profileId ?? run.profileId,
        expected: target.expected, now: nowMs,
      })
    // A stale record is fine here only because the read-only verify driver
    // runs the live identity guard before it opens the manage page. Profile
    // changes, mismatches, login loss and unavailable records still stop us.
    if (!gate.ok && gate.status !== 'stale') {
      throw new Error(`复查前的账号核对没有通过（${gate.label || gate.status}）：${gate.reason || '请重新核对账号。'} 请先到「账号」页重新核对，或人工更新回执。`)
    }

    const approvedItem = target.item
      || (run.authorization?.items || []).find((item) => item.platform === run.platform) || null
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

    // A frozen draft that has since been pointed at another account must not
    // reuse this run's receipt: stop instead of mixing two destinations.
    if (!target.legacy && isObject(work?.target)) {
      const resolved = resolveTarget(work, run.platform)
      if (resolved.issue) {
        throw new Error(`任务当前的发布账号无法确认（${resolved.issue.message}）；这条记录是按「${target.expected}」提交的，请到平台人工核实。`)
      }
      if (resolved.expected && !sameAccount(resolved.expected, target.expected)) {
        throw new Error(`任务已切换到「${resolved.expected}」，与这条记录批准时的「${target.expected}」不同；不能把新账号的作品当成原回执，请到平台人工核实。`)
      }
    }

    // The driver's verify-only path runs the same live guard as a real
    // submission. Give it this run's approved account and stable key; the
    // global account page is never consulted for a frozen target.
    const driverAccounts = accountsForVerify(accounts, run.platform, target, iso(now))
    const baseInput = buildDriverInput({
      work, platform: run.platform, accounts: driverAccounts, rehearsal: false,
      ...(target.legacy ? {} : { expected: target.expected }),
    })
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
