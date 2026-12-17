import { LwbPackGateway, declareRemotes } from '@scitiger-ai/lwb-pack-sdk/gateway'
import { blindTranscript, replayHtml, reportMarkdown } from './export.mjs'
import { matchMetrics, seriesMetrics } from './metrics.mjs'

export class ArenaGateway extends LwbPackGateway {
  static inject = ['arenaScope', 'arenaStore', 'arenaGames', 'arenaHost', 'arenaExport']
  constructor(ctx) { super(ctx, 'aiArena', remotes) }
  async within(operation) { await this.ctx.arenaScope.assertAccess(); return this.ctx.arenaScope.request(operation) }
  games() { return this.within(() => this.ctx.arenaGames.list()) }
  models() { return this.within(() => this.ctx.arenaScope.models.list()) }
  matches() { return this.within(() => this.ctx.arenaStore.list()) }
  match(request) { return this.within(() => this.ctx.arenaHost.get(request.id)) }
  metrics(request) {
    return this.within(async () => {
      const match = await this.ctx.arenaStore.get(request.id)
      const series = match.config?.seriesId
        ? seriesMetrics((await this.ctx.arenaStore.list(true)).filter(item => item.config?.seriesId === match.config.seriesId))
        : null
      return { match: matchMetrics(match), series }
    })
  }
  series(request) {
    return this.within(async () => {
      const matches = (await this.ctx.arenaStore.list(true)).filter(item => item.config?.seriesId === request.seriesId)
      if (!matches.length) throw new Error('系列赛不存在。')
      return seriesMetrics(matches)
    })
  }
  seriesList() {
    return this.within(async () => {
      const groups = new Map()
      for (const match of await this.ctx.arenaStore.list(true)) {
        const id = match.config?.seriesId
        if (!id) continue
        if (!groups.has(id)) groups.set(id, [])
        groups.get(id).push(match)
      }
      return [...groups.values()].map(seriesMetrics).sort((left, right) => (right.matches[0]?.id || '').localeCompare(left.matches[0]?.id || ''))
    })
  }
  start(request) { return this.within(() => this.ctx.arenaHost.start(request)) }
  startSeries(request) { return this.within(() => this.ctx.arenaHost.startSeries(request)) }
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
      if (request.format === 'blind') { const blind = blindTranscript(match); return { text: blind.text, type: 'text/markdown', extension: 'blind.md' } }
      if (request.format === 'blind-key') { const blind = blindTranscript(match); return { text: blind.key, type: 'application/json', extension: 'blind-key.json' } }
      throw new Error('导出格式无效。')
    })
  }
}
const remotes = declareRemotes(ArenaGateway.prototype, ['games', 'models', 'matches', 'match', 'metrics', 'series', 'seriesList', 'start', 'startSeries', 'control', 'exportVideo', 'exportReplay', 'videoChunk', 'exportRecord'])
