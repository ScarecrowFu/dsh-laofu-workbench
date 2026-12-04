/**
 * The pack-facing gateway contract.
 *
 * A capability pack exposes its business calls through a Typert Remote service:
 * every browser-callable method has to be declared with DSH's `Remote`
 * decorator, and the decorator's initializer has to run inside the service
 * constructor. That is one version-sensitive seam per pack. Packs used to import
 * `@deepseek-ai/dsh-typert-protocol` themselves, which made an upstream change to
 * that API four edits in four business packages. This module owns the seam the
 * same way `dsh-execution.mjs` owns the agent seam: a pack imports it from LWB.
 *
 * The behaviour is unchanged from the hand-written pattern packs used before:
 * declare at module scope (it reads the prototype), then run the initializers in
 * the constructor, after the service has been registered.
 */
import { Remote, TypertRemoteService } from '@deepseek-ai/dsh-typert-protocol'

export { TypertRemoteService }

/**
 * Base class for a pack gateway: registers the service, then runs the declared
 * remote initializers in declaration order.
 */
export class LwbPackGateway extends TypertRemoteService {
  /**
   * @param ctx - owning Cordis Context.
   * @param serviceKey - exact Cordis service key, also the default wire namespace.
   * @param initializers - what `declareRemote`/`declareRemotes` returned.
   */
  constructor(ctx, serviceKey, initializers = []) {
    super(ctx, serviceKey)
    for (const initialize of initializers) initialize.call(this)
  }
}

/**
 * Declare one browser-callable gateway method.
 *
 * Call this at module scope, after the class body: it reads the prototype.
 * @param prototype - the gateway class prototype.
 * @param method - instance method name as the page calls it.
 * @param endpoint - Remote endpoint name, or Remote options such as `{ mode: 'stream' }`.
 * @returns the initializer the gateway constructor must run.
 */
export function declareRemote(prototype, method, endpoint = method) {
  if (typeof prototype?.[method] !== 'function') {
    throw new Error(`LWB pack gateway declares a missing method: ${String(method)}`)
  }
  const initializers = []
  Remote(endpoint)(prototype[method], {
    kind: 'method',
    name: method,
    static: false,
    private: false,
    addInitializer(initializer) { initializers.push(initializer) },
  })
  return initializers
}

/**
 * Declare several methods at once.
 *
 * Each entry is either a method name or `[method, endpoint]`, so one stream can
 * sit in the same list as plain calls.
 * @param prototype - the gateway class prototype.
 * @param methods - method names or `[method, endpoint]` pairs.
 * @returns the initializers, in declaration order.
 */
export function declareRemotes(prototype, methods = []) {
  const initializers = []
  for (const entry of methods) {
    const [method, endpoint] = Array.isArray(entry) ? entry : [entry, entry]
    initializers.push(...declareRemote(prototype, method, endpoint ?? method))
  }
  return initializers
}