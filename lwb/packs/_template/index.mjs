import manifest from './lwb-pack.json' with { type: 'json' }
import { registerLwbPack } from '@scitiger-ai/lwb-pack-sdk'
import TemplateStore from './store.mjs'
import TemplateGateway from './gateway.mjs'

/**
 * Host half of the pack.
 *
 * `inject` names the host services this pack uses. `lwbPackServices` is what
 * gives a pack its own workspace and its `scope`; `lwbPackRegistry` is what the
 * marketplace reads. A pack that never mounts anything needs neither.
 */
export const inject = ['lwbPackRegistry', 'lwbPackServices']

export async function apply(ctx, config = {}) {
  // The browser half of the same package is applied with `clientOnly`; it must
  // not create a second store or a second gateway.
  if (config.clientOnly) return
  const scope = ctx.lwbPackServices.forPack(manifest.id)
  const store = await new TemplateStore((await scope.context()).workspacePath).init()
  // Everything below is provided on the host context so the gateway can inject it
  // by name. Prefix the names with your pack id — the context is shared by every
  // loaded pack.
  ctx.provide('myPackScope', scope)
  ctx.provide('myPackStore', store)
  ctx.plugin(TemplateGateway)
  // Registration is an effect so unloading the pack removes it from the market.
  ctx.effect(() => registerLwbPack(ctx, manifest), 'my-pack: register')
}

export { manifest }