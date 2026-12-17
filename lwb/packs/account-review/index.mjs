import { reviewStudio } from './studio.mjs'
import manifest from './lwb-pack.json' with { type: 'json' }
import { registerLwbPack } from '@scitiger-ai/lwb-pack-sdk'

import { AccountReviewGateway } from './gateway.mjs'
import { buildReport, exportDerived } from './account-review-engine.mjs'
import { archiveReports } from './account-review-reports.mjs'
import { AccountReviewRuns } from './account-review-runs.mjs'
import { AccountReviewSchedule } from './account-review-schedule.mjs'
import { AccountReviewWeekly } from './account-review-weekly.mjs'
import { AccountReviewWorkspace } from './account-review-workspace.mjs'

export const inject = ['lwbPackRegistry', 'lwbPackServices']

/**
 * Host half of the account-review pack.
 *
 * The pack owns one workspace: the imported project lives under `project/`,
 * run records and retained copies under `state/`. Nothing here writes outside
 * that workspace, and the browser only ever names a report kind or an import
 * source the owner explicitly chose.
 */
export async function apply(ctx, config = {}) {
  if (config.clientOnly) return
  if (!ctx.lwbPackRegistry || typeof ctx.lwbPackRegistry.register !== 'function') {
    throw new Error('账号复盘能力包必须由 LWB Profile 加载。')
  }
  const scope = ctx.lwbPackServices.forPack(manifest.id)
  const context = await scope.context()
  const workspace = await new AccountReviewWorkspace(context.workspacePath).init()
  const runs = await new AccountReviewRuns({ workspacePath: context.workspacePath, scope }).init()
  const weekly = await new AccountReviewWeekly({
    workspacePath: context.workspacePath,
    scope,
    runs,
    buildReport: (workspacePath, kinds) => buildReport(workspacePath, kinds, { signal: scope.signal }),
    exportDerived: (workspacePath) => exportDerived(workspacePath, { signal: scope.signal }),
    archiveReports: (workspacePath) => archiveReports(workspacePath),
  }).init()
  const schedule = await new AccountReviewSchedule({
    workspacePath: context.workspacePath,
    weekly,
  }).init()
  ctx.provide('accountReviewScope', scope)
  ctx.provide('accountReviewWorkspace', workspace)
  ctx.provide('accountReviewRuns', runs)
  ctx.provide('accountReviewWeekly', weekly)
  ctx.provide('accountReviewSchedule', schedule)
  if (scope.studio) ctx.effect(() => scope.studio(reviewStudio(runs, weekly, schedule)), 'studio: register project actions')
  ctx.plugin(AccountReviewGateway)
  ctx.effect(() => {
    const stop = () => { weekly.stopAll(); runs.stopAll() }
    scope.onStop(stop)
    return stop
  }, 'account-review: stop collection runs on unload')
  ctx.effect(() => {
    const stop = schedule.start()
    scope.onStop(stop)
    return stop
  }, 'account-review: weekly schedule timer')
  ctx.effect(() => registerLwbPack(ctx, manifest), 'account-review: register')
}

export { manifest }
