import { LwbPackGateway, declareRemotes } from '@scitiger-ai/lwb-pack-sdk/gateway'

import { buildReport } from './account-review-engine.mjs'
import { readReport } from './account-review-reports.mjs'

/**
 * The browser's way into the pack.
 *
 * Every method is wrapped in `scope.request` so it runs inside this pack's
 * workspace, with the pack's lifetime and access policy attached. Report
 * bodies are returned as text because a pack workspace file has no HTTP URL;
 * the page turns that text into a Blob and shows it in a sandboxed frame.
 */
export class AccountReviewGateway extends LwbPackGateway {
  static inject = ['accountReviewScope', 'accountReviewWorkspace']

  constructor(ctx) {
    super(ctx, 'accountReview', remotes)
  }

  status() {
    return this.ctx.accountReviewScope.request(() => this.ctx.accountReviewWorkspace.status())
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
    return this.ctx.accountReviewScope.request(() => buildReport(
      this.ctx.accountReviewWorkspace.workspacePath,
      kinds,
      { signal: this.ctx.accountReviewScope.signal },
    ))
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
  'status', 'reports', 'reportContent', 'buildReport', 'importProject', 'dependencies',
])

export default AccountReviewGateway
