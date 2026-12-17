/**
 * Read-only cross-check between auto-publish receipts and account-review's
 * existing 内容映射.csv. It never rewrites the mapping, snapshots or reports.
 *
 * - a matching platform work id is the only "exact" match;
 * - title/time candidates are only suggestions for a person to confirm;
 * - platforms without an account-review adapter are reported as unsupported.
 */
export const CROSSCHECK_SCHEMA = 'lwb.receipt-review-crosscheck/1'

const PLATFORM_ALIASES = Object.freeze({ bili: 'bili', bilibili: 'bili', douyin: 'douyin' })
const PLATFORM_NAMES = Object.freeze({ bili: 'B站', douyin: '抖音', bilibili: 'B站', xiaohongshu: '小红书', kuaishou: '快手', wechat: '视频号', youtube: 'YouTube' })
const MAX_RECEIPTS = 300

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

/** Pure cross-check: inputs in, suggestions out. No file or state writes. */
export function buildReceiptCrossCheck({ mapping = [], receipts = [], decisions = {}, now = Date.now() } = {}) {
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
    note: 'exact 只在平台作品 ID 一致时成立；candidate 是标题/时间候选项。人工确认只记录在账号复盘自己的状态文件里，仍不改写内容映射.csv、旧库或报告。',
  }
  result.evidenceCsv = receiptEvidenceCsv(result)
  return result
}
