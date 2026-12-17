import { filmStudio } from './studio.mjs'
import { fileURLToPath } from 'node:url'
import manifest from './lwb-pack.json' with { type: 'json' }
import { registerLwbPack } from '@scitiger-ai/lwb-pack-sdk'
import ReviewFilmStore from './store.mjs'
import ReviewFilmGateway from './gateway.mjs'
import ReviewFilmRuns from './runs.mjs'
import { runDoctor } from './engine/doctor.mjs'

const PACK_ROOT = fileURLToPath(new URL('.', import.meta.url))

/** Host half of the review-film pack: one owned workspace, one store, one gateway. */
export const inject = ['lwbPackRegistry', 'lwbPackServices']

export async function apply(ctx, config = {}) {
  // The browser half is applied with `clientOnly`; it must not build a second store.
  if (config.clientOnly) return
  if (!ctx.lwbPackRegistry || typeof ctx.lwbPackRegistry.register !== 'function') {
    throw new Error('The review-film pack must be loaded by an LWB Profile.')
  }
  const scope = ctx.lwbPackServices.forPack(manifest.id)
  const context = await scope.context()
  const store = await new ReviewFilmStore(context.workspacePath).init()
  const runs = await new ReviewFilmRuns({
    workspacePath: context.workspacePath,
    background: scope.background,
    signal: scope.signal,
  }).init()
  // Names are prefixed with the pack id: every pack shares this Cordis context.
  ctx.provide('reviewFilmScope', scope)
  ctx.provide('reviewFilmStore', store)
  ctx.provide('reviewFilmRuns', runs)
  ctx.provide('reviewFilmDoctor', () => runDoctor({
    workspacePath: context.workspacePath,
    packRoot: PACK_ROOT,
  }))
  if (scope.studio) ctx.effect(() => scope.studio(filmStudio(store, runs)), 'studio: register project actions')
  ctx.plugin(ReviewFilmGateway)
  ctx.effect(() => registerLwbPack(ctx, manifest), 'review-film: register LWB capability pack')
}

export { manifest }
