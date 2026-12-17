/**
 * Which earlier attempt already covers this video, platform and account?
 *
 * Task ids, paths and titles all change when someone duplicates a file or
 * starts a fresh draft. Those are not identities. The only safe comparison is
 * the video's content digest plus a platform account that was actually read
 * back. A prior submission or an uncertain submission is a blocker; only an
 * explicit "repost this too" decision may get past a known submission, and an
 * uncertain one must be verified on the platform first.
 */
import { PLATFORMS } from './auto-publish-constraints.mjs'
import { identityKey } from './auto-publish-identity.mjs'

const BLOCKING_STATUS = new Set(['succeeded', 'submitted', 'scheduled', 'reviewing', 'unverified'])
const VERIFIED_RECEIPT = new Set(['published', 'submitted', 'scheduled', 'reviewing'])

function norm(value) {
  return String(value == null ? '' : value).trim().toLowerCase().replace(/\s+/gu, ' ')
}

function identityOf(value) {
  const record = value?.record && typeof value.record === 'object' ? value.record : value
  if (!record || typeof record !== 'object') return { key: null, expected: '', actual: '', profileId: null, accountKey: null }
  const expected = String(record.expected || '').trim()
  const actual = String(record.actual || '').trim()
  const accountKey = String(record.accountKey || record.key || '').trim() || null
  // Use the same canonical identity key as the identity gate. A target key
  // (with a platform prefix) may have been stored by an older caller; strip it
  // so same-platform comparisons still line up.
  const platform = String(record.platform || value?.platform || '').trim()
  const rawStored = String(record.key || value?.key || '').trim()
  const unprefixed = platform && rawStored.startsWith(`${platform}:`) ? rawStored.slice(platform.length + 1) : rawStored
  const key = identityKey(record) || identityKey(value) || unprefixed || (accountKey ? `account:${accountKey}` : expected ? `expected:${norm(expected)}` : null)
  return { key, expected, actual, accountKey, profileId: record.profileId || null }
}

function relationBetween(current, prior) {
  if (current.key && prior.key) return current.key === prior.key ? 'same' : 'different'
  if (current.expected && prior.expected) return norm(current.expected) === norm(prior.expected) ? 'same' : 'different'
  return 'unknown'
}

function runIdentity(run) {
  return identityOf(run.authorization?.identity || run.identity || {
    expected: run.authorization?.expectedAccount,
    accountKey: run.authorization?.accountKey,
    key: run.authorization?.identityKey,
    profileId: run.authorization?.profileId || run.profileId,
  })
}

function priorContent(run, contentByTaskId) {
  return run.contentSha256 || run.authorization?.contentSha256 || contentByTaskId?.get?.(run.taskId) || null
}

/** Whether a run's last receipt says it did not happen. */
function clearedByVerification(run) {
  return ['not_found', 'rejected'].includes(run.receipt?.state) || run.verifiedNotPublished === true
}

export function outcomeOf(run) {
  if (clearedByVerification(run)) {
    return { blocking: false, requiresVerification: false, overrideable: false, label: '已核实未发布' }
  }
  const receiptState = run.receipt?.state || null
  const blocking = BLOCKING_STATUS.has(run.status) || VERIFIED_RECEIPT.has(receiptState) || Boolean(run.possibleSubmission)
  if (!blocking) return { blocking: false, requiresVerification: false, overrideable: false, label: '' }
  const verified = VERIFIED_RECEIPT.has(receiptState) || ['succeeded', 'submitted', 'scheduled', 'reviewing'].includes(run.status)
  const requiresVerification = !verified || run.status === 'unverified' || receiptState === 'unverified'
  return {
    blocking: true,
    requiresVerification,
    overrideable: !requiresVerification,
    label: requiresVerification ? '提交后尚未核实' : '已有提交记录',
  }
}

/**
 * All blocking prior attempts for one platform item, newest first.
 *
 * @param {object} options
 * @param {string} options.taskId current task id
 * @param {object} options.item plan item (platform id, contentSha256, identity gate)
 * @param {object[]} options.runs all run records (or at least the ones for this platform)
 * @param {object[]} options.tasks all task records, for titles
 * @param {Map<string,string|null>} [options.contentByTaskId] legacy content fallback
 */
export function priorForItem({ taskId, item, runs = [], tasks = [], contentByTaskId = new Map(), now = Date.now() } = {}) {
  const taskById = new Map((tasks || []).map(task => [task.id, task]))
  const current = identityOf(item.identity)
  const out = []
  for (const run of runs || []) {
    if (run.platform !== item.id) continue
    const outcome = outcomeOf(run)
    if (!outcome.blocking) continue
    const priorSha = priorContent(run, contentByTaskId)
    let contentMatch = 'same'
    if (!priorSha) contentMatch = 'unknown'
    else if (priorSha !== item.contentSha256) continue
    const priorIdentity = runIdentity(run)
    const relation = relationBetween(current, priorIdentity)
    if (relation === 'different') continue
    const identityUnknown = relation === 'unknown'
    const task = taskById.get(run.taskId)
    const sameTask = run.taskId === taskId
    const when = run.submissionStartedAt || run.finishedAt || run.updatedAt || run.createdAt || null
    const accountText = priorIdentity.actual || priorIdentity.expected || ''
    let reason
    if (contentMatch === 'unknown') {
      reason = '有一条旧的发布记录缺少素材摘要，无法确认它是不是这条视频；先核实原记录，避免重复发布。'
    } else if (identityUnknown) {
      reason = `有一条同素材的${PLATFORMS[item.id]?.name || item.id}发布记录，但没有可比较的平台账号，不能确认是不是同一个号。`
    } else if (outcome.requiresVerification) {
      reason = `这条视频已于 ${when || '之前'} 进入${PLATFORMS[item.id]?.name || item.id}提交，但还没有可靠回执。请先到平台核实并更新回执，不要直接重发。`
    } else {
      reason = `这条视频已在 ${when || '之前'} 发到${PLATFORMS[item.id]?.name || item.id}${accountText ? `（${accountText}）` : ''}${sameTask ? '' : `，记录在「${task?.copy?.title || task?.video?.name || run.taskId}」`}。如只是重试请勿重复提交；确实要再发一条才可确认。`
    }
    out.push({
      taskId: run.taskId, taskTitle: task?.copy?.title || task?.video?.name || '未命名内容', sameTask,
      runId: run.id, platform: run.platform, status: run.status, receiptState: run.receipt?.state || null,
      possibleSubmission: Boolean(run.possibleSubmission), when,
      label: outcome.label, requiresVerification: outcome.requiresVerification,
      overrideable: outcome.overrideable, contentMatch, identityMatch: relation,
      identity: priorIdentity, url: run.receipt?.url || run.result?.url || run.result?.manageUrl || null,
      reason, blocks: true,
    })
  }
  return out.sort((left, right) => String(right.when).localeCompare(String(left.when)))
}

/**
 * Decide whether the current start may proceed past prior submissions.
 * Returns `{ok, code, message}`; an explicit acknowledgement is bound to the
 * prior run ids and carries a reason, so it cannot be reused blindly.
 */
export function duplicateDecision(prior = [], repost = null) {
  const blocking = (prior || []).filter(row => row.blocks)
  if (!blocking.length) return { ok: true, code: null, message: '' }
  const verify = blocking.find(row => row.requiresVerification)
  if (verify) return { ok: false, code: 'VERIFY_FIRST', message: verify.reason }
  const acknowledged = new Set(Array.isArray(repost?.priorRunIds) ? repost.priorRunIds : repost?.priorRunId ? [repost.priorRunId] : [])
  const missing = blocking.filter(row => !acknowledged.has(row.runId))
  if (!repost?.confirmed || missing.length || !String(repost?.reason || '').trim()) {
    return {
      ok: false, code: 'REPOST_CONFIRM', message: blocking[0].reason +
        ' 如确认要再发一次，请填写原因并勾选“仍然再发”。',
    }
  }
  return { ok: true, code: 'REPOST_ACKNOWLEDGED', message: '已明确确认再发一次。' }
}
