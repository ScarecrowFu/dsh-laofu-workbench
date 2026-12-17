import { LwbPackGateway, declareRemotes } from '@scitiger-ai/lwb-pack-sdk/gateway'

import { buildReport } from './account-review-engine.mjs'
import { archiveReports, listReportHistory, readReport } from './account-review-reports.mjs'

/**
 * The browser's way into the pack.
 *
 * Every method is wrapped in `scope.request` so it runs inside this pack's
 * workspace, with the pack's lifetime and access policy attached. Report
 * bodies are returned as text because a pack workspace file has no HTTP URL;
 * the page turns that text into a Blob and shows it in a sandboxed frame.
 */
export class AccountReviewGateway extends LwbPackGateway {
  static inject = ['accountReviewScope', 'accountReviewWorkspace', 'accountReviewRuns', 'accountReviewWeekly']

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
      return buildReport(
        this.ctx.accountReviewWorkspace.workspacePath,
        kinds,
        { signal: this.ctx.accountReviewScope.signal },
      )
    })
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

  importProject(request) {
    return this.ctx.accountReviewScope.request(() => this.ctx.accountReviewWorkspace.importProject({
      sourcePath: request?.sourcePath,
      replace: request?.replace === true,
    }))
  }

  dependencies() {
    return this.ctx.accountReviewScope.request(() => this.ctx.accountReviewWorkspace.dependencies())
  }
}

const remotes = declareRemotes(AccountReviewGateway.prototype, [
  'status', 'reports', 'reportContent', 'buildReport',
  'startCollect', 'runStatus', 'runs', 'cancelRun',
  'startWeekly', 'weeklyStatus', 'weeklyRuns', 'cancelWeekly', 'reportHistory',
  'importProject', 'dependencies',
])

export default AccountReviewGateway
