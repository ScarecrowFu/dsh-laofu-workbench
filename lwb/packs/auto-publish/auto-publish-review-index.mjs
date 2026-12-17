/**
 * A read-only, portable index of receipt-confirmed platform work.
 *
 * This is the first handoff seam toward account review (M7): it carries the
 * platform work id, URL, account, content digest, receipt state and the last
 * read-only check. It does not merge anything into account-review and does not
 * touch any existing mapping file. A later review step can match these rows
 * against its own snapshots; until then the index is only a downloadable,
 * inspectable artifact.
 */
import { PLATFORMS } from './auto-publish-constraints.mjs'
import { describeReceipt } from './auto-publish-receipts.mjs'

const INDEXED_STATES = new Set(['published', 'scheduled', 'reviewing', 'submitted'])

function text(value, max = 300) {
  return String(value == null ? '' : value).replace(/\s+/gu, ' ').trim().slice(0, max)
}

function compactIdentity(identity) {
  if (!identity || typeof identity !== 'object') return null
  return {
    expected: text(identity.expected, 200) || null,
    actual: text(identity.actual, 200) || null,
    accountKey: text(identity.accountKey, 200) || null,
    profileId: text(identity.profileId, 100) || null,
    checkedAt: text(identity.checkedAt, 50) || null,
  }
}

function compactVerify(lastVerify) {
  if (!lastVerify || typeof lastVerify !== 'object') return null
  return {
    at: text(lastVerify.at, 50) || null,
    ok: lastVerify.ok === true,
    state: text(lastVerify.state, 40) || null,
    label: text(lastVerify.label, 80) || null,
    matchedBy: text(lastVerify.matchedBy, 60) || null,
    message: text(lastVerify.message, 300) || null,
  }
}

export function buildReceiptWorkIndex({ tasks = [], runs = [], taskId = null, now = Date.now() } = {}) {
  const taskById = new Map(tasks.map(task => [task.id, task]))
  const rows = []
  let skippedRehearsal = 0
  for (const run of runs) {
    if (taskId && run.taskId !== taskId) continue
    if (run.mode === 'rehearsal' || run.receipt?.state === 'rehearsed' || run.status === 'rehearsed') {
      skippedRehearsal += 1
      continue
    }
    let view
    try { view = describeReceipt(run, { now }) } catch { continue }
    if (!view || !INDEXED_STATES.has(view.state)) continue
    const task = taskById.get(run.taskId)
    const approved = (run.authorization?.items || []).find(item => item.platform === run.platform)
    const workId = view.workId || null
    const url = view.url || null
    rows.push({
      runId: run.id, taskId: run.taskId,
      platform: run.platform, platformName: PLATFORMS[run.platform]?.name || run.platform,
      title: text(run.result?.title || approved?.title || task?.copy?.title || task?.video?.name || '', 240),
      state: view.state, label: view.label, evidence: view.evidence || 'none', source: view.source || 'driver',
      observedAt: view.observedAt || null,
      workId, url, scheduledFor: view.scheduledFor || null, targetScheduledFor: view.targetScheduledFor || null,
      contentSha256: text(run.contentSha256, 100) || null,
      account: compactIdentity(run.authorization?.identity),
      lastVerify: compactVerify(run.lastVerify),
      readyForReview: Boolean(workId || url),
    })
  }
  rows.sort((left, right) => {
    if (left.readyForReview !== right.readyForReview) return left.readyForReview ? -1 : 1
    return String(right.observedAt || '').localeCompare(String(left.observedAt || ''))
  })
  const countsByPlatform = {}
  for (const row of rows) countsByPlatform[row.platform] = (countsByPlatform[row.platform] || 0) + 1
  const withWorkId = rows.filter(row => row.workId).length
  const withUrl = rows.filter(row => row.url).length
  return {
    schema: 'lwb.receipt-work-index/1',
    generatedAt: new Date(now).toISOString(),
    count: rows.length, indexedStates: [...INDEXED_STATES],
    withWorkId, withUrl, readyForReview: rows.filter(row => row.readyForReview).length,
    missingIds: rows.filter(row => !row.readyForReview).length,
    skippedRehearsal, countsByPlatform, rows,
    hint: '只含回执已确认或部分确认的作品；没有作品 ID 或链接的行仍需在平台核实，不能自动对账。此索引尚未写入账号复盘，也不会改写旧库。',
  }
}
