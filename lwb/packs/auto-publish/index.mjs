import { MediaInbox } from './auto-publish-media.mjs'
import { publishingStudio } from './studio.mjs'
import manifest from './lwb-pack.json' with { type: 'json' }
import { registerLwbPack } from '@scitiger-ai/lwb-pack-sdk'
import AutoPublishGateway from './gateway.mjs'
import { AutoPublishStore } from './auto-publish-store.mjs'
import { AutoPublishRunStore, PublishEngine } from './auto-publish-runs.mjs'
import { AutoPublishBatchStore } from './auto-publish-batches.mjs'
import { ReceiptRechecker } from './auto-publish-recheck.mjs'
import { AutoRecheckScheduler } from './auto-publish-recheck-scheduler.mjs'
import { readDriverSource } from './auto-publish-drivers.mjs'
import { createAdapter } from './auto-publish-adapt.mjs'
import { contractOf } from './auto-publish-task.mjs'
import { runEgoRound, EgoUnavailableError } from './auto-publish-browser.mjs'
import { buildIdentityProbeScript, parseIdentityProbeOutput } from './auto-publish-identity.mjs'
import { registerAutoPublishTools } from './auto-publish-tools.mjs'

export const inject = ['lwbPackRegistry', 'lwbPackServices', 'tools']

/**
 * Host entry for the multi-platform publishing pack.
 *
 * A task is one video going out once. The six drivers do the clicking, the
 * adapter turns one piece of copy into six compliant ones, and no agent is
 * needed to sit in the middle of a twenty-minute upload.
 */
export async function apply(ctx, config = {}) {
  if (config.clientOnly) return
  if (!ctx.lwbPackRegistry || typeof ctx.lwbPackRegistry.register !== 'function') {
    throw new Error('auto-publish 必须在 LWB Profile 里加载。')
  }
  const scope = ctx.lwbPackServices.forPack(manifest.id)
  const context = await scope.context()
  const store = await new AutoPublishStore(context.workspacePath).init()
  const runs = await new AutoPublishRunStore(context.workspacePath).init()
  const batches = await new AutoPublishBatchStore(context.workspacePath).init()

  const inbox = new MediaInbox(context.workspacePath)
  ctx.provide('autoPublishInbox', inbox)
  scope.onStop?.(() => inbox.close())
  const engine = new PublishEngine({
    runs,
    // The rules and the drivers read the flat contract; the task is the user's view.
    loadTask: async (id) => contractOf(await store.getTask(id)),
    loadAccounts: () => store.getAccounts(),
    sourceFor: readDriverSource,
    spawn: async ({ script, signal, timeoutMs, onLine }) => {
      const status = await scope.browser.status()
      if (!status?.ego?.available) {
        throw new EgoUnavailableError('没有找到 ego-browser：这台电脑还没装 ego lite。到「账号」页看安装说明。')
      }
      return runEgoRound({ command: status.ego.command, script, signal, timeoutMs, onLine })
    },
  })

  scope.onStop?.(() => {
    engine.stopping = true
    if (engine.batch) engine.batch.stop = true
    for (const id of engine.controllers.keys()) engine.cancel(id)
  })
  ctx.provide('autoPublishScope', scope)
  ctx.provide('autoPublishStore', store)
  ctx.provide('autoPublishRuns', runs)
  ctx.provide('autoPublishBatches', batches)
  ctx.provide('autoPublishEngine', engine)
  // A delayed recheck reuses the same browser spawn seam and read-only drivers;
  // it never starts a publish run and never touches the submit boundary.
  const rechecker = new ReceiptRechecker({
    runs,
    loadTask: async (id) => contractOf(await store.getTask(id)),
    loadAccounts: () => store.getAccounts(),
    sourceFor: readDriverSource,
    spawn: engine.spawn,
  })
  ctx.provide('autoPublishRecheck', rechecker)
  // Opt-in only: the scheduler does nothing unless accounts.prefs.autoRecheck
  // is true. Its tick is the same read-only recheck as the UI button.
  const recheckScheduler = new AutoRecheckScheduler({ runs, rechecker, store, engine })
  recheckScheduler.start()
  scope.onStop?.(() => recheckScheduler.stop())
  ctx.provide('autoPublishRecheckScheduler', recheckScheduler)
  ctx.provide('autoPublishAdapter', createAdapter({ ctx, packId: manifest.id }))
  ctx.provide('autoPublishIdentity', {
    /** One read-only browser round. It never clicks, uploads or submits. */
    async probe({ platform, expected = '', profileId = null, accounts = null }) {
      const status = await scope.browser.status()
      if (!status?.ego?.available) throw new EgoUnavailableError('没有找到 ego-browser：这台电脑还没装 ego lite。')
      const script = buildIdentityProbeScript({
        platform, expected, profileId,
        channelUrl: accounts?.defaults?.youtube?.channelUrl || '',
      })
      const result = await runEgoRound({ command: status.ego.command, script, timeoutMs: 90_000 })
      return parseIdentityProbeOutput(result.output, {
        platform, profileId, expected, checkedAt: new Date().toISOString(),
      })
    },
  })
  if (scope.studio) ctx.effect(() => scope.studio(publishingStudio(store, runs)), 'studio: register project actions')
  registerAutoPublishTools(ctx, {
    store, runs, batches, studio: ctx.lwbPackServices.studio, scope,
  })
  ctx.plugin(AutoPublishGateway)
  ctx.effect(() => registerLwbPack(ctx, manifest), 'auto-publish: register capability pack')
}

export { manifest }
