import { Remote, TypertRemoteService } from '@deepseek-ai/dsh-typert-protocol'

const initializers = []

/**
 * The browser's way in.
 *
 * Every method the page calls must be declared with `Remote` using the same name;
 * the client reaches it as `ui.api('myPack')('list')`. Wrap the body in
 * `scope.request(...)` so the call runs inside this pack's workspace with its
 * lifetime attached, and so the host can apply the pack's access policy.
 */
export class TemplateGateway extends TypertRemoteService {
  static inject = ['myPackScope', 'myPackStore']

  constructor(ctx) {
    super(ctx, 'myPack')
    for (const initialize of initializers) initialize.call(this)
  }

  list() { return this.ctx.myPackScope.request(() => this.ctx.myPackStore.list()) }
  create(request) { return this.ctx.myPackScope.request(() => this.ctx.myPackStore.create(request?.title)) }
}

for (const name of ['list', 'create']) {
  Remote(name)(TemplateGateway.prototype[name], { kind: 'method', name, static: false, private: false, addInitializer(fn) { initializers.push(fn) } })
}

export default TemplateGateway