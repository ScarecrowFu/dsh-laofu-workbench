import { Remote, TypertRemoteService } from '@deepseek-ai/dsh-typert-protocol'

const remoteInitializers = []

function decorateRemote(prototype, method, exportName) {
  const decorate = Remote(exportName)
  decorate(prototype[method], {
    kind: 'method',
    name: method,
    static: false,
    private: false,
    addInitializer(initializer) { remoteInitializers.push(initializer) },
  })
}

/** Browser-safe projection of the packs mounted in the current DSH Profile. */
export class LwbPackGateway extends TypertRemoteService {
  static inject = ['lwbPackRegistry', 'lwbPackRuntime', 'lwbPackWorkspaces', 'lwbPackServices', 'clientModules', 'tools']

  constructor(ctx) {
    super(ctx, 'lwbPacks')
    for (const initializer of remoteInitializers) initializer.call(this)
  }

  async list() {
    // Bounded, not unbounded: a stuck start-up must still produce an answer the
    // page can render ("still loading" plus the failure list) instead of leaving
    // the request — and the capability page — open forever.
    await this.ctx.lwbPackRuntime.settle()
    return { schemaVersion: 1, packs: this.ctx.lwbPackRegistry.list(), startup: this.ctx.lwbPackRuntime.status() }
  }

  async studio() {
    await this.ctx.lwbPackRuntime.settle()
    return this.ctx.lwbPackServices.studio.overview()
  }

  async studioSuggest(request) {
    await this.ctx.lwbPackRuntime.ready()
    return this.ctx.lwbPackServices.studio.suggest(this.ctx.lwbPackServices.ctx, request)
  }

  async studioChange(request) {
    await this.ctx.lwbPackRuntime.ready()
    return this.ctx.lwbPackServices.studio.change(request)
  }

  /** Run one background-plan tick now (the scheduler runs the same method). */
  async studioPlanTick() {
    await this.ctx.lwbPackRuntime.ready()
    const studio = this.ctx.lwbPackServices.studio
    const tick = await studio.tick()
    return { tick, studio: await studio.overview() }
  }

  /** Read-only preview of the layered preference merge for a given context. */
  async studioPreferences(request) {
    await this.ctx.lwbPackRuntime.ready()
    return this.ctx.lwbPackServices.studio.resolvePreferences(request || {})
  }

  async clientGraph() {
    await this.ctx.lwbPackRuntime.ready()
    return this.ctx.clientModules.graph()
  }

  /** Read-only inventory of the tools visible to a normal agent in this Host. */
  async toolCatalog() {
    await this.ctx.lwbPackRuntime.ready()
    const tools = this.ctx.tools.definitions()
      .map(definition => ({ name: definition.name, description: String(definition.description || '').slice(0, 240) }))
      .sort((left, right) => left.name.localeCompare(right.name))
    return { schemaVersion: 1, tools }
  }

  async market() {
    await this.ctx.lwbPackRuntime.settle()
    return this.ctx.lwbPackRuntime.market()
  }

  async load(request) {
    await this.ctx.lwbPackRuntime.ready()
    return this.ctx.lwbPackRuntime.load(request)
  }

  async unload(request) {
    await this.ctx.lwbPackRuntime.ready()
    return this.ctx.lwbPackRuntime.unload(request)
  }

  async visibility() {
    await this.ctx.lwbPackRuntime.ready()
    return this.ctx.lwbPackWorkspaces.visibility()
  }
  async clearData(request) { await this.ctx.lwbPackRuntime.ready(); return this.ctx.lwbPackRuntime.maintain(request, 'clearData') }
  async unregisterWorkspace(request) { await this.ctx.lwbPackRuntime.ready(); return this.ctx.lwbPackRuntime.maintain(request, 'unregister') }
  async executionStatus(request) { return this.ctx.lwbPackWorkspaces.run(request.id, () => this.ctx.lwbPackServices.executionStatus(request.id)) }
}

decorateRemote(LwbPackGateway.prototype, 'list', 'list')
decorateRemote(LwbPackGateway.prototype, 'market', 'market')
decorateRemote(LwbPackGateway.prototype, 'load', 'load')
decorateRemote(LwbPackGateway.prototype, 'unload', 'unload')
for (const method of ['studio', 'studioSuggest', 'studioChange', 'studioPlanTick', 'studioPreferences', 'clientGraph', 'toolCatalog', 'visibility', 'clearData', 'unregisterWorkspace', 'executionStatus']) {
  decorateRemote(LwbPackGateway.prototype, method, method)
}

export default LwbPackGateway
