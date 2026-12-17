/**
 * Read-only cross-check between auto-publish receipts and account-review's
 * existing 内容映射.csv. It never rewrites the mapping, snapshots or reports.
 *
 * - a matching platform work id is the only "exact" match;
 * - title/time candidates are only suggestions for a person to confirm;
 * - platforms without an account-review adapter are reported as unsupported.
 */
import { createHash } from 'node:crypto'

export const CROSSCHECK_SCHEMA = 'lwb.receipt-review-crosscheck/1'
export const RECEIPT_FEEDBACK_SCHEMA = 'lwb.receipt-feedback/1'

const PLATFORM_ALIASES = Object.freeze({ bili: 'bili', bilibili: 'bili', douyin: 'douyin' })
const PLATFORM_NAMES = Object.freeze({ bili: 'B站', douyin: '抖音', bilibili: 'B站', xiaohongshu: '小红书', kuaishou: '快手', wechat: '视频号', youtube: 'YouTube' })
const MAX_RECEIPTS = 300
const RECEIPT_STATE_TEXT = Object.freeze({
  published: { label: '已公开', note: '平台回执显示已公开。' },
  scheduled: { label: '已排期', note: '只说明已排期，不等于已公开。' },
  reviewing: { label: '审核中', note: '只说明正在审核，不等于已公开。' },
  submitted: { label: '已提交（待核实）', note: '只说明已提交或列表中有卡片，不等于已公开。' },
})

export function reviewPlatformFor(platform) {
  return PLATFORM_ALIASES[text(platform, 30)] || null
}

function text(value, max = 300) {
  return String(value == null ? '' : value).replace(/\s+/gu, ' ').trim().slice(0, max)
}

/** Small RFC-4180-ish parser: quotes, commas and newlines inside quoted fields. */
export function parseCsv(textValue) {
  const source = String(textValue || '').replace(/^\ufeff/u, '')
  const rows = []
  let row = []
  let field = ''
  let quoted = false
  for (let index = 0; index < source.length; index += 1) {
    const ch = source[index]
    if (quoted) {
      if (ch === '"') {
        if (source[index + 1] === '"') { field += '"'; index += 1 }
        else quoted = false
      } else field += ch
    } else if (ch === '"') quoted = true
    else if (ch === ',') { row.push(field); field = '' }
    else if (ch === '\n') { row.push(field); field = ''; if (row.some(cell => cell !== '')) rows.push(row); row = [] }
    else if (ch !== '\r') field += ch
  }
  if (field !== '' || row.length > 0) { row.push(field); if (row.some(cell => cell !== '')) rows.push(row) }
  return rows
}

export function parseMappingCsv(csvText) {
  const rows = parseCsv(csvText)
  if (!rows.length) return []
  const headers = rows[0].map(cell => text(cell, 80))
  const out = []
  for (const row of rows.slice(1)) {
    const record = {}
    headers.forEach((header, index) => { record[header] = row[index] ?? '' })
    if (!text(record['内容ID']) || !text(record['平台作品ID'])) continue
    out.push({
      contentId: text(record['内容ID'], 300),
      platform: text(record['平台'], 30),
      workId: text(record['平台作品ID'], 200),
      title: text(record['标题'], 300),
      publishedAt: text(record['发布时刻'], 80),
      matchMethod: text(record['匹配方式'], 80),
      similarity: text(record['相似度'], 40),
      slice: text(record['切片'], 20),
    })
  }
  return out
}

function parseTime(value) {
  const raw = text(value, 80)
  if (!raw) return null
  const normalized = raw
    .replace(/年|月/gu, '-').replace(/日/gu, ' ')
    .replace(/\//gu, '-').replace(/\s+/gu, ' ').trim()
  const direct = Date.parse(normalized)
  if (Number.isFinite(direct)) return direct
  const match = normalized.match(/^(\d{4})-(\d{1,2})-(\d{1,2})(?:\s+(\d{1,2}):(\d{2}))?/u)
  if (!match) return null
  return new Date(+match[1], +match[2] - 1, +match[3], +(match[4] || 0), +(match[5] || 0)).getTime()
}

export function normalizeTitle(value) {
  return String(value == null ? '' : value).normalize('NFKC').toLowerCase()
    .replace(/#[^\s#]+/gu, ' ')
    .replace(/[\p{P}\p{S}\s]+/gu, '')
}

function bigrams(value) {
  const chars = [...value]
  const out = new Set()
  if (chars.length <= 1) { if (chars.length) out.add(chars[0]); return out }
  for (let index = 0; index < chars.length - 1; index += 1) out.add(chars[index] + chars[index + 1])
  return out
}

export function titleSimilarity(left, right) {
  const a = normalizeTitle(left)
  const b = normalizeTitle(right)
  if (!a || !b) return 0
  if (a === b) return 1
  const shorter = a.length < b.length ? a : b
  if (shorter.length >= 6 && (a.includes(b) || b.includes(a))) return 0.94
  const ga = bigrams(a)
  const gb = bigrams(b)
  if (!ga.size || !gb.size) return 0
  let common = 0
  for (const value of ga) if (gb.has(value)) common += 1
  return common / (ga.size + gb.size - common)
}

function parseDateList(receipt) {
  return [receipt.targetScheduledFor, receipt.scheduledFor, receipt.observedAt].map(parseTime).filter(value => value !== null)
}

function bestTimeDelta(receipt, row) {
  const published = parseTime(row.publishedAt)
  if (published === null) return null
  const dates = parseDateList(receipt)
  if (!dates.length) return null
  return Math.min(...dates.map(value => Math.abs(value - published) / 86_400_000))
}

function candidateFor(receipt, rows) {
  const scored = []
  for (const row of rows) {
    const similarity = titleSimilarity(receipt.title, row.title)
    if (similarity < 0.35) continue
    const delta = bestTimeDelta(receipt, row)
    if (delta !== null && delta > 30) continue
    scored.push({
      contentId: row.contentId, workId: row.workId, title: row.title, publishedAt: row.publishedAt,
      similarity: Number(similarity.toFixed(2)),
      timeDeltaDays: delta === null ? null : Number(delta.toFixed(1)),
      slice: row.slice || null, matchMethod: row.matchMethod || null,
    })
  }
  scored.sort((left, right) => {
    const ld = left.timeDeltaDays === null ? 30 : left.timeDeltaDays
    const rd = right.timeDeltaDays === null ? 30 : right.timeDeltaDays
    return (right.similarity - ld / 100) - (left.similarity - rd / 100)
  })
  return scored.slice(0, 3)
}

function csvCell(value) {
  const raw = String(value == null ? '' : value)
  return /[",\n\r]/u.test(raw) ? `"${raw.replaceAll('"', '""')}"` : raw
}

/** Spreadsheet-friendly view of the same read-only results; never a write path. */
export function receiptEvidenceCsv(result) {
  const headers = ['回执运行ID', '平台', '回执标题', '回执状态', '作品ID', '对账状态', '复盘内容ID', '复盘标题', '匹配方式', '相似度', '时间差天数', '人工判断', '确认时间']
  const rows = (result?.results || []).map(row => [
    row.runId || '', row.platform || '', row.title || '', row.state || '', row.workId || '',
    row.status || '', row.humanConfirmed ? (row.confirmedContentId || row.contentId || '') : (row.contentId || ''),
    row.humanConfirmed ? (row.confirmedTitle || row.matchedTitle || '') : (row.matchedTitle || ''),
    row.matchMethod || '', row.similarity ?? '', row.timeDeltaDays ?? '',
    row.humanConfirmed ? '人工已确认' : row.humanRejected ? '人工已排除' : (row.status === 'candidate' ? '待确认' : ''),
    row.confirmedAt || '',
  ])
  return '\ufeff' + [headers, ...rows].map(cells => cells.map(csvCell).join(',')).join('\n') + '\n'
}

function compareText(left, right) {
  return left < right ? -1 : left > right ? 1 : 0
}

function receiptStateView(state) {
  const key = text(state, 30)
  if (!key) return { label: '未知', note: '本次没有找到这条回执的状态，不能当作发布证据。' }
  return RECEIPT_STATE_TEXT[key] || { label: key, note: `回执状态为 ${key}，不能当作已公开的证据。` }
}

function mappingFingerprint(mapping) {
  const rows = mapping.map(row => [
    row.contentId, row.platform, row.workId, row.title, row.publishedAt, row.matchMethod, row.similarity, row.slice,
  ].map(value => String(value ?? '')).join('\u0001')).sort(compareText)
  return 'sha256:' + createHash('sha256').update(rows.join('\u0002')).digest('hex')
}

function appliedIdentity(row) {
  return [row.runId, row.platform, row.contentId, row.workId, row.confirmedAt || '', row.receiptState || ''].join('|')
}

function feedbackSignature(doc) {
  return JSON.stringify({
    schema: doc?.schema || '',
    mappingFingerprint: doc?.mappingFingerprint || '',
    counts: doc?.counts || null,
    applied: (doc?.applied || []).map(row => ({ ...row, appliedAt: undefined })),
    invalid: doc?.invalid || [],
    feedback: doc?.feedback || [],
  })
}

function feedbackSuggestion(row) {
  const state = receiptStateView(row.receiptState)
  const canProve = [
    `人工确认：复盘内容 ${row.contentId} ↔ ${row.platformName} 作品 ${row.workId}（回执 ${row.runId}）。`,
    row.receiptState
      ? `回执 ${row.runId} 当前记录的状态是 ${row.receiptState}（${state.label}）。`
      : `回执 ${row.runId} 的状态未知。`,
  ]
  const cannotProve = [
    '不能证明播放、点赞、评论、涨粉等表现数据；这里不引用也不推算任何表现数字。',
    '不能证明这是唯一对应或不是切片；对应关系来自人工确认。',
  ]
  if (row.receiptState && row.receiptState !== 'published') cannotProve.push(`回执状态 ${row.receiptState} 不等于已公开，不能当作发布成功。`)
  if (!row.receiptState) cannotProve.push('回执状态未知，不能作为发布证据。')
  let suggestion = '这条确认缺少回执状态，暂不作发布证据；请重新对账，补齐回执后再应用。'
  if (row.receiptState === 'published') {
    suggestion = '可以把这条回执作为「已公开且已人工关联」的线索留档；要判断表现，请用平台明细的实测数据另行对照，不要用回执状态推断播放或涨粉。'
  } else if (row.receiptState) {
    suggestion = `这条回执只说明「${state.label}」：${state.note} 还不能当作已公开的证据，也不要据此推断播放或涨粉；等平台明细出现实际发布与实测表现后再对照。`
  }
  return {
    contentId: row.contentId, platform: row.platform, platformName: row.platformName,
    title: row.title, workId: row.workId, runId: row.runId,
    confirmedAt: row.confirmedAt, receiptState: row.receiptState, receiptStateLabel: state.label,
    canProve, cannotProve, suggestion,
  }
}

/**
 * Apply human-confirmed receipt links to a derived feedback document.
 *
 * This is pure: the caller decides where (if anywhere) the result is written.
 * A link is applied only when its content id + platform still exist in the
 * current mapping, its recorded mapping work id still matches, and the
 * receipt state (when the receipt ledger is supplied) is recorded alongside.
 * A conflict is returned in `invalid`; nothing is silently re-pointed.
 * Passing the previous document keeps `generatedAt` / `appliedAt` stable, so
 * re-applying the same inputs is idempotent.
 */
export function buildReceiptFeedback({ mapping = [], receipts = [], decisions = {}, now = Date.now(), previous = null } = {}) {
  const rows = Array.isArray(mapping) ? mapping : []
  const receiptByRun = new Map()
  for (const receipt of Array.isArray(receipts) ? receipts : []) {
    const runId = text(receipt?.runId, 80)
    if (runId && !receiptByRun.has(runId)) receiptByRun.set(runId, receipt)
  }
  const previousApplied = new Map()
  for (const row of Array.isArray(previous?.applied) ? previous.applied : []) previousApplied.set(appliedIdentity(row), row)

  const applied = []
  const invalid = []
  let confirmed = 0
  let rejected = 0
  const entries = Object.entries(decisions && typeof decisions === 'object' ? decisions : {})
  for (const [key, entry] of entries) {
    if (!entry || typeof entry !== 'object') continue
    if (entry.decision === 'rejected') { rejected += 1; continue }
    confirmed += 1
    const runId = text(entry.runId, 80) || text(key, 80)
    const rawPlatform = text(entry.platform, 30)
    const reviewPlatform = reviewPlatformFor(rawPlatform) || reviewPlatformFor(entry.reviewPlatform)
    const platformName = PLATFORM_NAMES[reviewPlatform || rawPlatform] || rawPlatform
    const contentId = text(entry.contentId, 300)
    const storedWorkId = text(entry.mappingWorkId, 200)
    const confirmedAt = text(entry.confirmedAt, 50) || null
    const fail = (code, reason) => invalid.push({
      runId: runId || null, platform: reviewPlatform || rawPlatform, platformName,
      contentId: contentId || null, mappingWorkId: storedWorkId || null, confirmedAt, code, reason,
    })
    if (!runId) { fail('missing-run-id', '人工确认缺少回执运行ID。'); continue }
    if (!reviewPlatform) { fail('unsupported-platform', '平台不在账号复盘支持范围内（只支持 B站 与 抖音）。'); continue }
    if (entry.reviewPlatform && entry.reviewPlatform !== reviewPlatform) { fail('platform-mismatch', '确认记录里的平台前后不一致。'); continue }
    if (!contentId) { fail('missing-content-id', '人工确认缺少内容ID。'); continue }
    const row = rows.find(item => item.contentId === contentId && item.platform === reviewPlatform) || null
    if (!row) {
      const sameContent = rows.some(item => item.contentId === contentId)
      fail(sameContent ? 'platform-mismatch' : 'mapping-missing', sameContent
        ? `内容ID ${contentId} 当前不属于 ${platformName} 的映射。`
        : `内容ID ${contentId} 不在当前 内容映射.csv 里；请重新对账确认。`)
      continue
    }
    if (!storedWorkId) { fail('missing-mapping-work-id', '确认记录缺少当时的平台作品ID，无法校验映射是否变化；请重新确认。'); continue }
    if (storedWorkId !== row.workId) {
      fail('mapping-changed', `内容映射里 ${contentId} 的平台作品ID已从 ${storedWorkId} 变为 ${row.workId}；请重新对账确认。`)
      continue
    }
    const receipt = receiptByRun.get(runId) || null
    if (receipt) {
      const receiptPlatform = reviewPlatformFor(receipt.platform)
      if (receiptPlatform && receiptPlatform !== reviewPlatform) {
        fail('platform-mismatch', `回执 ${runId} 属于其他平台，与确认记录不一致。`)
        continue
      }
    }
    const receiptState = receipt ? (text(receipt.state, 30) || null) : null
    const state = receiptStateView(receiptState)
    const row0 = {
      contentId, platform: reviewPlatform, platformName, title: row.title || '',
      workId: row.workId, runId, confirmedAt,
      receiptState, receiptStateLabel: state.label,
      receiptTitle: text(receipt?.title || entry.title, 240) || null,
      receiptWorkId: text(receipt?.workId, 200) || null,
      receiptObservedAt: text(receipt?.observedAt, 50) || null,
      source: 'human-confirmed',
    }
    applied.push({ ...row0, appliedAt: previousApplied.get(appliedIdentity(row0))?.appliedAt || new Date(now).toISOString() })
  }
  applied.sort((left, right) => compareText(left.platform, right.platform) || compareText(left.contentId, right.contentId) || compareText(left.runId, right.runId))
  invalid.sort((left, right) => compareText(left.runId || '', right.runId || '') || compareText(left.code, right.code))

  const counts = {
    links: entries.length, confirmed, rejected,
    applied: applied.length, invalid: invalid.length,
    receiptMissing: applied.filter(row => !row.receiptState).length,
  }
  const doc = {
    schema: RECEIPT_FEEDBACK_SCHEMA,
    generatedAt: new Date(now).toISOString(),
    mappingFingerprint: mappingFingerprint(rows),
    mappingRows: rows.length,
    counts,
    applied,
    invalid,
    feedback: applied.map(feedbackSuggestion),
    note: '这是人工确认回执的派生结果：只写 state/receipt-feedback.json 与 数据/契约/回执映射.csv，不改写 内容映射.csv、报告或旧库。回执状态只说明发布流程进展，不代表播放/互动等表现。',
  }
  if (previous?.schema === RECEIPT_FEEDBACK_SCHEMA && feedbackSignature(previous) === feedbackSignature(doc)) {
    doc.generatedAt = previous.generatedAt || doc.generatedAt
  }
  return doc
}

const SUPPLEMENT_HEADERS = ['内容ID', '平台', '平台作品ID', '标题', '回执运行ID', '回执状态', '回执状态说明', '确认时间', '应用时间', '回执标题', '回执作品ID', '来源']

/** Spreadsheet-friendly derived supplement map; never the original 内容映射.csv. */
export function receiptSupplementCsv(feedback) {
  const rows = (feedback?.applied || []).map(row => [
    row.contentId || '', row.platform || '', row.workId || '', row.title || '', row.runId || '',
    row.receiptState || '', row.receiptStateLabel || '', row.confirmedAt || '', row.appliedAt || '',
    row.receiptTitle || '', row.receiptWorkId || '', '人工确认',
  ])
  return '\ufeff' + [SUPPLEMENT_HEADERS, ...rows].map(cells => cells.map(csvCell).join(',')).join('\n') + '\n'
}

function staleReasonsFor(stored, expected) {
  const reasons = []
  if ((stored.mappingFingerprint || '') !== (expected.mappingFingerprint || '')) reasons.push('内容映射.csv 已变化')
  const before = stored.applied || []
  const after = expected.applied || []
  const beforeByRun = new Map(before.map(row => [row.runId, row]))
  const afterByRun = new Map(after.map(row => [row.runId, row]))
  let removed = false
  let added = false
  let moved = false
  let stateChanged = false
  for (const [runId, left] of beforeByRun) {
    const right = afterByRun.get(runId)
    if (!right) { removed = true; continue }
    if (left.contentId !== right.contentId || left.workId !== right.workId || left.platform !== right.platform ||
      (left.confirmedAt || '') !== (right.confirmedAt || '')) moved = true
    else if ((left.receiptState || '') !== (right.receiptState || '')) stateChanged = true
  }
  for (const runId of afterByRun.keys()) if (!beforeByRun.has(runId)) added = true
  if (removed) reasons.push('已应用的确认在当前映射或回执下不再成立')
  if (added) reasons.push('有新的已确认回执尚未应用')
  if (moved) reasons.push('人工确认的对应关系已变化')
  if (stateChanged) reasons.push('回执状态已变化')
  const invalidBefore = new Set((stored.invalid || []).map(row => `${row.runId}|${row.code}`))
  const invalidAfter = new Set((expected.invalid || []).map(row => `${row.runId}|${row.code}`))
  if (invalidBefore.size !== invalidAfter.size || [...invalidBefore].some(key => !invalidAfter.has(key))) reasons.push('失效确认记录已变化')
  if (!reasons.length) reasons.push('人工确认或回执台账已变化')
  return [...new Set(reasons)]
}

function receiptFeedbackView({ mapping, receipts, decisions, feedback, now }) {
  const stored = feedback?.schema === RECEIPT_FEEDBACK_SCHEMA ? feedback : null
  const expected = buildReceiptFeedback({ mapping, receipts, decisions, now, previous: stored })
  const confirmed = expected.counts.confirmed
  const invalid = expected.counts.invalid
  let status = 'none'
  let staleReasons = []
  if (stored) {
    if (feedbackSignature(stored) === feedbackSignature(expected)) status = 'applied'
    else { status = 'stale'; staleReasons = staleReasonsFor(stored, expected) }
  }
  const appliedCount = stored?.applied?.length || 0
  let summary
  if (status === 'none') {
    summary = confirmed > 0
      ? `已确认 ${confirmed} 条回执关联，尚未应用；点「应用已确认回执」生成回执补充映射。`
      : '还没有已确认的回执关联；先对账并确认候选，再应用。'
    if (invalid > 0) summary += ` 其中 ${invalid} 条已确认记录未通过当前映射校验。`
  } else if (status === 'applied') {
    summary = `已确认 ${confirmed} 条回执关联，已应用 ${appliedCount} 条。`
    if (invalid > 0) summary += ` 另有 ${invalid} 条未通过当前映射校验，未应用。`
  } else {
    summary = `已确认 ${confirmed} 条回执关联；先前的应用结果已过期（${staleReasons.join('；')}），请重新应用。`
  }
  const appliedSet = new Set((status === 'applied' ? stored.applied : []).map(appliedIdentity))
  const suggestions = expected.feedback.map(item => ({ ...item, applied: appliedSet.has(appliedIdentity(item)) }))
  return {
    status, summary, stale: status === 'stale', staleReasons,
    appliedAt: stored?.generatedAt || null,
    confirmed, applied: appliedCount, applicable: expected.applied.length, invalid,
    appliedRows: stored?.applied || [],
    invalidRows: expected.invalid,
    suggestions,
    supplementCsv: stored ? receiptSupplementCsv(stored) : '',
  }
}

/** Pure cross-check: inputs in, suggestions out. No file or state writes. */
export function buildReceiptCrossCheck({ mapping = [], receipts = [], decisions = {}, feedback = null, now = Date.now() } = {}) {
  const providedReceipts = Array.isArray(receipts) ? receipts : []
  const safeReceipts = providedReceipts.slice(0, MAX_RECEIPTS)
  const rows = Array.isArray(mapping) ? mapping : []
  const counts = { receipts: safeReceipts.length, exact: 0, candidates: 0, unmatched: 0, unsupported: 0, confirmed: 0, rejected: 0 }
  const results = []
  for (const receipt of safeReceipts) {
    const platform = text(receipt?.platform, 30)
    const reviewPlatform = PLATFORM_ALIASES[platform] || null
    const base = {
      runId: text(receipt?.runId, 80) || null, taskId: text(receipt?.taskId, 80) || null,
      platform, platformName: PLATFORM_NAMES[platform] || platform,
      title: text(receipt?.title, 240), state: text(receipt?.state, 30), workId: text(receipt?.workId, 200) || null,
      reviewPlatform,
    }
    if (!reviewPlatform) {
      counts.unsupported += 1
      results.push({ ...base, status: 'unsupported', contentId: null, matchedWorkId: null, matchedTitle: null,
        matchMethod: null, similarity: null, timeDeltaDays: null, candidates: [], slice: null, humanConfirmed: false, humanRejected: false, confirmedAt: null,
        note: '账号复盘目前只有抖音与 B站的映射，这个平台的回执未参与对账。' })
      continue
    }
    const platformRows = rows.filter(row => row.platform === reviewPlatform)
    const exact = base.workId
      ? platformRows.find(row => row.workId && row.workId.trim() === base.workId) || null
      : null
    if (exact) {
      counts.exact += 1
      const decision = decisions?.[base.runId]
      const humanConfirmed = Boolean(decision && decision.platform === platform && decision.contentId === exact.contentId)
      if (humanConfirmed) counts.confirmed += 1
      results.push({ ...base, status: 'exact', contentId: exact.contentId, matchedWorkId: exact.workId,
        matchedTitle: exact.title, matchMethod: 'workId', similarity: 1, timeDeltaDays: null,
        candidates: [], slice: exact.slice || null, humanConfirmed, humanRejected: false, confirmedAt: humanConfirmed ? decision.confirmedAt || null : null,
        confirmedTitle: humanConfirmed ? exact.title : null,
        note: '平台作品 ID 与复盘映射完全一致；仍只读对照，不改写映射或统计。' + (exact.slice === '是' ? ' 复盘将这条作品标为切片。' : '') })
      continue
    }
    const candidates = candidateFor(receipt, platformRows)
    const top = candidates[0] || null
    if (top) {
      counts.candidates += 1
      const strong = top.similarity >= 0.8 && (top.timeDeltaDays === null || top.timeDeltaDays <= 3)
      const decision = decisions?.[base.runId]
      const humanRejected = Boolean(decision && decision.platform === platform && decision.decision === 'rejected')
      const humanConfirmed = Boolean(decision && decision.platform === platform && decision.decision !== 'rejected' &&
        candidates.some(item => item.contentId === decision.contentId))
      if (humanConfirmed) counts.confirmed += 1
      if (humanRejected) counts.rejected += 1
      const candidateAmbiguous = candidates.length > 1 && (candidates[0].similarity - candidates[1].similarity) < 0.05
      results.push({ ...base, status: 'candidate', contentId: top.contentId, matchedWorkId: top.workId,
        matchedTitle: top.title, matchMethod: 'title-time-candidate', similarity: top.similarity,
        timeDeltaDays: top.timeDeltaDays, candidates, slice: top.slice || null,
        candidateAmbiguous, confidence: strong ? 'high' : 'low', humanConfirmed, humanRejected,
        confirmedAt: humanConfirmed ? decision.confirmedAt || null : null,
        confirmedContentId: humanConfirmed ? decision.contentId : null,
        confirmedTitle: humanConfirmed ? (candidates.find(item => item.contentId === decision.contentId)?.title || null) : null,
        note: `${candidateAmbiguous ? '多个候选相似度接近，请人工逐一确认，不要自动采用第一条。' : `${strong ? '较高相似' : '低置信'}候选，必须人工确认。`}${top.slice === '是' ? ' 首个候选在复盘里标为切片。' : ''}${base.workId ? '回执作品 ID 未出现在复盘映射中，可能尚未重新采集。' : '该平台回执没有作品 ID。'}` })
    } else {
      counts.unmatched += 1
      results.push({ ...base, status: 'unmatched', contentId: null, matchedWorkId: null, matchedTitle: null,
        matchMethod: null, similarity: null, timeDeltaDays: null, candidates: [], slice: null,
        humanConfirmed: false, humanRejected: false, confirmedAt: null,
        note: base.workId ? '回执作品 ID 不在复盘映射中，也没有可用的标题/时间候选；可能尚未重新采集。' : '没有找到标题/时间候选。' })
    }
  }
  const result = {
    schema: CROSSCHECK_SCHEMA, generatedAt: new Date(now).toISOString(), available: true,
    mappingRows: rows.length, receiptLimit: MAX_RECEIPTS, truncated: providedReceipts.length > MAX_RECEIPTS, counts, results,
    note: 'exact 只在平台作品 ID 一致时成立；candidate 是标题/时间候选项。人工确认记录在账号复盘自己的状态文件里；应用已确认回执只生成 state/receipt-feedback.json 与 数据/契约/回执映射.csv 两份派生结果，仍不改写 内容映射.csv、旧库或报告。',
  }
  result.receiptFeedback = receiptFeedbackView({ mapping: rows, receipts: providedReceipts, decisions, feedback, now })
  result.evidenceCsv = receiptEvidenceCsv(result)
  return result
}
