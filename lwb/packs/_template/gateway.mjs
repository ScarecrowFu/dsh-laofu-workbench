import { LwbPackGateway, declareRemotes } from '@scitiger-ai/lwb-pack-sdk/gateway'

/**
 * The browser's way in.
 *
 * Every method the page calls must be declared below with `declareRemotes`
 * using the same name; the client reaches it as `ui.api('myPack')('list')`.
 * Wrap the body in `scope.request(...)` so the call runs inside this pack's
 * workspace with its lifetime attached, and so the host can apply the pack's
 * access policy. The Remote protocol itself lives in the SDK, not here.
 */
export class TemplateGateway extends LwbPackGateway {
  static inject = ['myPackScope', 'myPackStore']

  constructor(ctx) {
    super(ctx, 'myPack', remotes)
  }

  list() { return this.ctx.myPackScope.request(() => this.ctx.myPackStore.list()) }
  create(request) { return this.ctx.myPackScope.request(() => this.ctx.myPackStore.create(request?.title)) }
}

// Declared after the class because it reads the prototype; the constructor
// only runs it once the module has finished evaluating.
const remotes = declareRemotes(TemplateGateway.prototype, ['list', 'create'])

export default TemplateGateway