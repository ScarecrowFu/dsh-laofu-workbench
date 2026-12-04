import { LwbPackGateway, declareRemotes } from '@scitiger-ai/lwb-pack-sdk/gateway'
import { replayHtml, reportMarkdown } from './export.mjs'

export class ArenaGateway extends LwbPackGateway {
  static inject = ['arenaScope', 'arenaStore', 'arenaGames', 'arenaHost', 'arenaExport']
  constructor(ctx) { super(ctx, 'aiArena', remotes) }
  async within(operation) { await this.ctx.arenaScope.assertAccess(); return this.ctx.arenaScope.request(operation) }
  games() { return this.within(() => this.ctx.arenaGames.list()) }
  models() { return this.within(() => this.ctx.arenaScope.models.list()) }
  matches() { return this.within(() => this.ctx.arenaStore.list()) }
  match(request) { return this.within(() => this.ctx.arenaHost.get(request.id)) }
  start(request) { return this.within(() => this.ctx.arenaHost.start(request)) }
  control(request) { return this.within(() => this.ctx.arenaHost.control(request)) }
  exportVideo(request) { return this.within(() => this.ctx.arenaExport.start(request)) }
  exportReplay(request) { return this.within(() => this.ctx.arenaExport.startReplay(request)) }
  videoChunk(request) { return this.within(() => this.ctx.arenaExport.chunk(request)) }
  exportRecord(request) {
    return this.within(async () => {
      const match = await this.ctx.arenaStore.get(request.id)
      if (request.format === 'html') return { text: replayHtml(match), type: 'text/html', extension: 'html' }
      if (request.format === 'markdown') return { text: reportMarkdown(match), type: 'text/markdown', extension: 'md' }
      if (request.format === 'json') return { text: JSON.stringify(match, null, 2), type: 'application/json', extension: 'json' }
      throw new Error('导出格式无效。')
    })
  }
}
const remotes = declareRemotes(ArenaGateway.prototype, ['games', 'models', 'matches', 'match', 'start', 'control', 'exportVideo', 'exportReplay', 'videoChunk', 'exportRecord'])
