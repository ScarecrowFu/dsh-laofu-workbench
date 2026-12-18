import { LwbPackGateway, declareRemotes } from '@scitiger-ai/lwb-pack-sdk/gateway'
import { mkdir, readFile, unlink, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'

import { buildReport, exportDerived } from './account-review-engine.mjs'
import { projectRoot } from './account-review-paths.mjs'
import { archiveReports, listReportHistory, readReport } from './account-review-reports.mjs'
import {
  RECEIPT_FEEDBACK_SCHEMA,
  buildReceiptCrossCheck,
  buildReceiptFeedback,
  parseMappingCsv,
  receiptSupplementCsv,
  reviewPlatformFor,
} from './account-review-receipts.mjs'

function receiptLinksPath(workspace) {
  return join(workspace.state || join(workspace.workspacePath, 'state'), 'receipt-links.json')
}

async function readReceiptLinks(workspace) {
  try {
    const parsed = JSON.parse(await readFile(receiptLinksPath(workspace), 'utf8'))
    return parsed && typeof parsed.links === 'object' && parsed.links ? parsed.links : {}
  } catch (error) {
    if (error?.code === 'ENOENT' || error instanceof SyntaxError) return {}
    throw error
  }
}

async function writeReceiptLinks(workspace, links) {
  const file = receiptLinksPath(workspace)
  await mkdir(dirname(file), { recursive: true, mode: 0o700 })
  await writeFile(file, JSON.stringify({ schemaVersion: 1, updatedAt: new Date().toISOString(), links }, null, 2), { mode: 0o600 })
}

function receiptFeedbackPath(workspace) {
  return join(workspace.state || join(workspace.workspacePath, 'state'), 'receipt-feedback.json')
}

function receiptSupplementPath(workspace) {
  return join(projectRoot(workspace.workspacePath), '数据', '契约', '回执映射.csv')
}

async function readReceiptFeedback(workspace) {
  try {
    const parsed = JSON.parse(await readFile(receiptFeedbackPath(workspace), 'utf8'))
    return parsed?.schema === RECEIPT_FEEDBACK_SCHEMA ? parsed : null
  } catch (error) {
    if (error?.code === 'ENOENT' || error instanceof SyntaxError) return null
    throw error
  }
}

async function writeTextIfChanged(file, content, mode) {
  try {
    if (await readFile(file, 'utf8') === content) return false
  } catch (error) {
    if (error?.code !== 'ENOENT') throw error
  }
  await mkdir(dirname(file), { recursive: true, mode: 0o700 })
  await writeFile(file, content, { mode })
  return true
}

async function removeReceiptFeedback(workspace) {
  for (const file of [receiptFeedbackPath(workspace), receiptSupplementPath(workspace)]) {
    try { await unlink(file) } catch (error) { if (error?.code !== 'ENOENT') throw error }
  }
}

/**
 * The browser's way into the pack.
 *
 * Every method is wrapped in `scope.request` so it runs inside this pack's
 * workspace, with the pack's lifetime and access policy attached. Report
 * bodies are returned as text because a pack workspace file has no HTTP URL;
 * the page turns that text into a Blob and shows it in a sandboxed frame.
 */
export class AccountReviewGateway extends LwbPackGateway {
  static inject = ['accountReviewScope', 'accountReviewWorkspace', 'accountReviewRuns', 'accountReviewWeekly', 'accountReviewSchedule']

  constructor(ctx) {
    super(ctx, 'accountReview', remotes)
  }

  status() {
    return this.ctx.accountReviewScope.request(async () => ({
      ...(await this.ctx.accountReviewWorkspace.status()),
      activeRun: this.ctx.accountReviewRuns.active(),
      weeklyActive: this.ctx.accountReviewWeekly.active ? this.ctx.accountReviewWeekly.public(this.ctx.accountReviewWeekly.active) : null,
      weeklyRecent: this.ctx.accountReviewWeekly.list().slice(0, 5),
    }))
  }

  reports() {
    return this.ctx.accountReviewScope.request(async () => (await this.ctx.accountReviewWorkspace.status()).reports)
  }

  reportContent(request) {
    const kind = request?.kind
    return this.ctx.accountReviewScope.request(() => readReport(this.ctx.accountReviewWorkspace.workspacePath, kind))
  }

  buildReport(request) {
    const kinds = Array.isArray(request?.kinds) ? request.kinds : []
    return this.ctx.accountReviewScope.request(async () => {
      await archiveReports(this.ctx.accountReviewWorkspace.workspacePath)
      const result = await buildReport(
        this.ctx.accountReviewWorkspace.workspacePath,
        kinds,
        { signal: this.ctx.accountReviewScope.signal },
      )
      if (result.ok) await exportDerived(this.ctx.accountReviewWorkspace.workspacePath, { signal: this.ctx.accountReviewScope.signal })
      return result
    })
  }

  async facts() {
    return this.ctx.accountReviewScope.request(() => this._readDerived('facts.json'))
  }

  async topics() {
    return this.ctx.accountReviewScope.request(() => this._readDerived('topics.json'))
  }

  async _readDerived(name) {
    const file = join(projectRoot(this.ctx.accountReviewWorkspace.workspacePath), '数据', '契约', name)
    try {
      return JSON.parse(await readFile(file, 'utf8'))
    } catch (error) {
      if (error?.code === 'ENOENT') throw new Error('还没有导出这份数据；先在报告页生成一次报告。')
      throw error
    }
  }

  reportHistory() {
    return this.ctx.accountReviewScope.request(() => listReportHistory(this.ctx.accountReviewWorkspace.workspacePath))
  }

  startCollect(request) {
    return this.ctx.accountReviewScope.request(async () => {
      const browser = await this.ctx.accountReviewScope.browser.status()
      const ego = browser?.ego?.available ? browser.ego.command : null
      if (!ego) throw new Error('找不到 ego-browser。请先在「设置」里检查依赖。')
      return this.ctx.accountReviewRuns.start(request?.chain, { egoCommand: ego })
    })
  }

  runStatus(request) {
    return this.ctx.accountReviewScope.request(() => {
      const record = this.ctx.accountReviewRuns.get(request?.runId)
      if (!record) throw new Error('找不到这次采集。')
      return this.ctx.accountReviewRuns.public(record)
    })
  }

  runs() {
    return this.ctx.accountReviewScope.request(() => this.ctx.accountReviewRuns.list())
  }

  cancelRun(request) {
    return this.ctx.accountReviewScope.request(() => this.ctx.accountReviewRuns.cancel(request?.runId))
  }

  startWeekly() {
    return this.ctx.accountReviewScope.request(() => this.ctx.accountReviewWeekly.start())
  }

  weeklyStatus(request) {
    return this.ctx.accountReviewScope.request(() => {
      const record = this.ctx.accountReviewWeekly.get(request?.id)
      if (!record) throw new Error('找不到这次周更。')
      return this.ctx.accountReviewWeekly.public(record)
    })
  }

  weeklyRuns() {
    return this.ctx.accountReviewScope.request(() => this.ctx.accountReviewWeekly.list())
  }

  cancelWeekly() {
    return this.ctx.accountReviewScope.request(() => this.ctx.accountReviewWeekly.cancel())
  }

  schedule() {
    return this.ctx.accountReviewScope.request(() => this.ctx.accountReviewSchedule.view())
  }

  saveSchedule(request) {
    return this.ctx.accountReviewScope.request(() => this.ctx.accountReviewSchedule.save(request || {}))
  }

  importProject(request) {
    return this.ctx.accountReviewScope.request(() => this.ctx.accountReviewWorkspace.importProject({
      sourcePath: request?.sourcePath,
      replace: request?.replace === true,
    }))
  }

  dependencies() {
    return this.ctx.accountReviewScope.request(() => this.ctx.accountReviewWorkspace.dependencies())
  }

  /** Clear every human receipt decision; this never touches 内容映射.csv or reports. */
  async clearReceiptLinks() {
    return this.ctx.accountReviewScope.request(async () => {
      const workspace = this.ctx.accountReviewWorkspace
      const previous = await readReceiptLinks(workspace)
      const cleared = Object.keys(previous).length
      await writeReceiptLinks(workspace, {})
      await removeReceiptFeedback(workspace)
      return { cleared, total: 0 }
    })
  }

  /** Merge an exported receipt-review decisions file into the pack's own state only. */
  async importReceiptDecisions(request) {
    return this.ctx.accountReviewScope.request(async () => {
      const document = request?.document
      if (!document || document.schema !== 'lwb.receipt-review-decisions/1' || !Array.isArray(document.decisions)) {
        throw new Error('不是有效的人工判断文件（需要 schema lwb.receipt-review-decisions/1）。')
      }
      const workspace = this.ctx.accountReviewWorkspace
      const file = join(projectRoot(workspace.workspacePath), '数据', '契约', '内容映射.csv')
      const mapping = parseMappingCsv(await readFile(file, 'utf8'))
      const links = await readReceiptLinks(workspace)
      let imported = 0
      let skipped = 0
      const errors = []
      for (let index = 0; index < document.decisions.length; index += 1) {
        const entry = document.decisions[index]
        try {
          if (!entry || typeof entry !== 'object') throw new Error('条目不是对象。')
          const runId = String(entry.runId || '').trim()
          if (!runId) throw new Error('缺少 runId。')
          const platform = String(entry.platform || '').trim()
          const reviewPlatform = reviewPlatformFor(platform)
          if (!reviewPlatform) throw new Error('平台不在账号复盘支持范围内。')
          const cameAt = typeof entry.decidedAt === 'string' && entry.decidedAt.length <= 50 ? entry.decidedAt : new Date().toISOString()
          if (entry.decision === 'rejected') {
            links[runId] = { runId, platform, reviewPlatform, decision: 'rejected', contentId: null, mappingWorkId: null, title: null, confirmedAt: cameAt, importedAt: new Date().toISOString() }
            imported += 1
            continue
          }
          if (entry.decision !== 'confirmed') throw new Error('decision 必须是 confirmed 或 rejected。')
          const contentId = String(entry.contentId || '').trim()
          const candidateRows = mapping.filter(item => item.contentId === contentId && item.platform === reviewPlatform)
          if (!candidateRows.length) throw new Error('确认的内容ID不在当前内容映射里。')
          // One content can own several works (slices). A decision must point at
          // the exact platform work; if it does not, only a unique mapping row
          // may be used. Never silently pick the first slice.
          const requestedWorkId = String(entry.mappingWorkId || entry.workId || '').trim()
          let row
          if (requestedWorkId) {
            row = candidateRows.find(item => item.workId === requestedWorkId)
            if (!row) throw new Error('确认的平台作品ID不在当前内容映射里。')
          } else if (candidateRows.length === 1) {
            row = candidateRows[0]
          } else {
            throw new Error('这个内容ID对应多条平台作品，请重新确认并带上平台作品ID。')
          }
          links[runId] = { runId, platform, reviewPlatform, decision: 'confirmed', contentId, mappingWorkId: row.workId, title: row.title, confirmedAt: cameAt, importedAt: new Date().toISOString() }
          imported += 1
        } catch (error) {
          skipped += 1
          if (errors.length < 20) errors.push({ index, message: error?.message || String(error) })
        }
      }
      await writeReceiptLinks(workspace, links)
      return { imported, skipped, errors, total: Object.keys(links).length }
    })
  }

  /** Read-only cross-check of auto-publish receipts against 内容映射.csv. */
  receiptCrossCheck(request) {
    return this.ctx.accountReviewScope.request(async () => {
      const receipts = Array.isArray(request?.receipts) ? request.receipts : []
      const file = join(projectRoot(this.ctx.accountReviewWorkspace.workspacePath), '数据', '契约', '内容映射.csv')
      let csv
      try {
        csv = await readFile(file, 'utf8')
      } catch (error) {
        if (error?.code === 'ENOENT') {
          return {
            schema: 'lwb.receipt-review-crosscheck/1', available: false,
            reason: '还没有 数据/契约/内容映射.csv；请先在「报告」里生成一次报告，再做回执对账。',
            mappingRows: 0, counts: { receipts: Array.isArray(receipts) ? receipts.length : 0, exact: 0, candidates: 0, unmatched: 0, unsupported: 0 }, results: [],
          }
        }
        throw error
      }
      const decisions = await readReceiptLinks(this.ctx.accountReviewWorkspace)
      const feedback = await readReceiptFeedback(this.ctx.accountReviewWorkspace)
      return buildReceiptCrossCheck({ mapping: parseMappingCsv(csv), receipts, decisions, feedback, now: Date.now() })
    })
  }

  /**
   * Apply the human-confirmed receipt links into derived feedback artifacts.
   *
   * Only writes state/receipt-feedback.json and 数据/契约/回执映射.csv; the
   * original 内容映射.csv, reports and imported databases stay untouched.
   * Repeated calls with the same inputs are idempotent.
   */
  async applyReceiptLinks(request) {
    return this.ctx.accountReviewScope.request(async () => {
      const workspace = this.ctx.accountReviewWorkspace
      const receipts = Array.isArray(request?.receipts) ? request.receipts : []
      const mappingFile = join(projectRoot(workspace.workspacePath), '数据', '契约', '内容映射.csv')
      let csv
      try {
        csv = await readFile(mappingFile, 'utf8')
      } catch (error) {
        if (error?.code === 'ENOENT') throw new Error('还没有 数据/契约/内容映射.csv；请先在「报告」里生成一次报告，再应用已确认回执。')
        throw error
      }
      const previous = await readReceiptFeedback(workspace)
      const decisions = await readReceiptLinks(workspace)
      const draft = buildReceiptFeedback({ mapping: parseMappingCsv(csv), receipts, decisions, now: Date.now(), previous })
      const supplementCsv = receiptSupplementCsv(draft)
      const feedbackChanged = await writeTextIfChanged(receiptFeedbackPath(workspace), JSON.stringify(draft, null, 2) + '\n', 0o600)
      const supplementChanged = await writeTextIfChanged(receiptSupplementPath(workspace), supplementCsv, 0o600)
      return {
        ...draft,
        changed: feedbackChanged || supplementChanged,
        supplementCsv,
        artifacts: { feedback: 'state/receipt-feedback.json', supplement: '数据/契约/回执映射.csv' },
      }
    })
  }

  /** Read the latest applied receipt feedback (derived, never a write path). */
  async receiptFeedback() {
    return this.ctx.accountReviewScope.request(async () => {
      const doc = await readReceiptFeedback(this.ctx.accountReviewWorkspace)
      if (!doc) return { available: false, reason: '还没有应用已确认回执；先在回执对账里点「应用已确认回执」。' }
      return {
        available: true,
        ...doc,
        supplementCsv: receiptSupplementCsv(doc),
        artifacts: { feedback: 'state/receipt-feedback.json', supplement: '数据/契约/回执映射.csv' },
      }
    })
  }

  /** Record a person's candidate confirmation in the pack's own state, never in 内容映射.csv. */
  async confirmReceiptLink(request) {
    return this.ctx.accountReviewScope.request(async () => {
      const workspace = this.ctx.accountReviewWorkspace
      const runId = String(request?.runId || '').trim()
      if (!runId) throw new Error('需要回执运行标识。')
      const links = await readReceiptLinks(workspace)
      if (request?.clear === true) {
        delete links[runId]
        await writeReceiptLinks(workspace, links)
        return { cleared: true, runId, confirmedCount: Object.keys(links).length }
      }
      const platform = String(request?.platform || '').trim()
      const reviewPlatform = reviewPlatformFor(platform)
      if (!reviewPlatform) throw new Error('这个平台不在账号复盘支持范围内。')
      if (request?.action === 'reject') {
        links[runId] = {
          runId, platform, reviewPlatform, decision: 'rejected',
          contentId: null, mappingWorkId: null, title: null, confirmedAt: new Date().toISOString(),
        }
        await writeReceiptLinks(workspace, links)
        return { rejected: true, decision: links[runId], confirmedCount: Object.keys(links).length }
      }
      const contentId = String(request?.contentId || '').trim()
      if (!contentId) throw new Error('需要要确认的内容ID。')
      const file = join(projectRoot(workspace.workspacePath), '数据', '契约', '内容映射.csv')
      let csv
      try { csv = await readFile(file, 'utf8') } catch (error) {
        if (error?.code === 'ENOENT') throw new Error('还没有 内容映射.csv；请先生成一次报告。')
        throw error
      }
      const candidateRows = parseMappingCsv(csv).filter(entry => entry.contentId === contentId && entry.platform === reviewPlatform)
      if (!candidateRows.length) throw new Error('这条内容ID不在当前内容映射里；请重新生成映射后再确认。')
      const requestedWorkId = String(request?.workId || request?.mappingWorkId || '').trim()
      let row
      if (requestedWorkId) {
        row = candidateRows.find(item => item.workId === requestedWorkId)
        if (!row) throw new Error('这个平台作品ID不在当前内容映射里；请重新对账后再确认。')
      } else if (candidateRows.length === 1) {
        row = candidateRows[0]
      } else {
        throw new Error('这个内容ID对应多条平台作品（可能包含切片），请指定要确认的平台作品ID。')
      }
      links[runId] = {
        runId, platform, reviewPlatform, decision: 'confirmed', contentId,
        mappingWorkId: row.workId, title: row.title, confirmedAt: new Date().toISOString(),
      }
      await writeReceiptLinks(workspace, links)
      return { confirmed: true, decision: links[runId], confirmedCount: Object.keys(links).length }
    })
  }
}

const remotes = declareRemotes(AccountReviewGateway.prototype, [
  'status', 'reports', 'reportContent', 'buildReport',
  'facts', 'topics',
  'startCollect', 'runStatus', 'runs', 'cancelRun',
  'startWeekly', 'weeklyStatus', 'weeklyRuns', 'cancelWeekly', 'reportHistory',
  'schedule', 'saveSchedule', 'receiptCrossCheck', 'confirmReceiptLink', 'importReceiptDecisions', 'clearReceiptLinks',
  'applyReceiptLinks', 'receiptFeedback',
  'importProject', 'dependencies',
])

export default AccountReviewGateway
