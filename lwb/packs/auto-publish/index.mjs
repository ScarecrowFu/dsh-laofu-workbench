import manifest from './lwb-pack.json' with { type: 'json' }
import { registerLwbPack } from '@scitiger-ai/lwb-pack-sdk'
import AutoPublishGateway from './gateway.mjs'
import { AutoPublishStore } from './auto-publish-store.mjs'
import { AutoPublishRunStore, PublishEngine } from './auto-publish-runs.mjs'
import { readDriverSource } from './auto-publish-drivers.mjs'
import { runEgoRound, EgoUnavailableError } from './auto-publish-browser.mjs'

export const inject = ['lwbPackRegistry', 'lwbPackServices']

/**
 * Host entry for the multi-platform publishing pack.
 *
 * The browser work is driven by ego lite — the browser the original scripts
 * already run on. No agent is involved in a publish: the six driver bodies are
 * deterministic, and everything that varies (which title, which cover, which
 * time) is in the work record before the run starts.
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

  const engine = new PublishEngine({
    runs,
    loadWork: (id) => store.getWork(id),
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

  ctx.provide('autoPublishScope', scope)
  ctx.provide('autoPublishStore', store)
  ctx.provide('autoPublishRuns', runs)
  ctx.provide('autoPublishEngine', engine)
  ctx.plugin(AutoPublishGateway)
  ctx.effect(() => registerLwbPack(ctx, manifest), 'auto-publish: register capability pack')
}

export { manifest }
