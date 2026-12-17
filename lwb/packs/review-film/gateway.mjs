import { LwbPackGateway, declareRemotes } from '@scitiger-ai/lwb-pack-sdk/gateway'
import { planProject } from './engine/project.mjs'

/**
 * The browser's way in.
 *
 * Every method runs through the pack scope: it supplies the owned workspace,
 * applies the pack's access policy, and ties the call to the pack lifetime. The
 * browser never names a directory; episode ids are the only address it sees.
 */
export class ReviewFilmGateway extends LwbPackGateway {
  static inject = ['reviewFilmScope', 'reviewFilmStore', 'reviewFilmDoctor']

  constructor(ctx) {
    super(ctx, 'reviewFilm', remotes)
  }

  get scope() { return this.ctx.reviewFilmScope }
  get store() { return this.ctx.reviewFilmStore }

  status() {
    return this.scope.request(async () => {
      const entries = this.store.entries()
      const library = await this.store.library()
      return { episodes: entries.length, library: { count: library.count } }
    })
  }

  listEpisodes() {
    return this.scope.request((context) => {
      this.store.assertWorkspace(context)
      return this.store.entries()
    })
  }

  async createEpisode(request) {
    return this.scope.request(async (context) => {
      this.store.assertWorkspace(context)
      const episode = await this.store.create(request?.title)
      return { episode, plan: await this.#plan(episode.id) }
    })
  }

  async getEpisode(request) {
    return this.scope.request(async (context) => {
      this.store.assertWorkspace(context)
      const project = await this.store.getEpisode(request?.id)
      return { ...project, plan: await this.#plan(request.id) }
    })
  }

  async saveScript(request) {
    return this.scope.request(async (context) => {
      this.store.assertWorkspace(context)
      const episode = await this.store.saveScript(request?.id, request?.text, request?.expectedRevision)
      return { episode, plan: await this.#plan(request.id) }
    })
  }

  async saveFacts(request) {
    return this.scope.request(async (context) => {
      this.store.assertWorkspace(context)
      const episode = await this.store.saveFacts(request?.id, request?.source, request?.expectedRevision)
      return { episode, plan: await this.#plan(request.id) }
    })
  }

  async saveStoryboard(request) {
    return this.scope.request(async (context) => {
      this.store.assertWorkspace(context)
      const episode = await this.store.saveStoryboard(request?.id, request?.source, request?.expectedRevision)
      return { episode, plan: await this.#plan(request.id) }
    })
  }

  async updateEpisode(request) {
    return this.scope.request(async (context) => {
      this.store.assertWorkspace(context)
      const episode = await this.store.saveMeta(request?.id, request?.patch, request?.expectedRevision)
      return { episode, plan: await this.#plan(request.id) }
    })
  }

  plan(request) {
    return this.scope.request(async (context) => {
      this.store.assertWorkspace(context)
      return this.#plan(request?.id)
    })
  }

  library() {
    return this.scope.request((context) => {
      this.store.assertWorkspace(context)
      return this.store.library()
    })
  }

  checkEnvironment() {
    return this.scope.request(() => this.ctx.reviewFilmDoctor())
  }

  /** Read, compute, persist the derived ids and summary, and return the plan. */
  async #plan(id) {
    const project = await this.store.readProject(id)
    const plan = planProject(project)
    await this.store.updateLineIds(id, plan.lineIds)
    await this.store.updateSummary(id, plan.summary)
    const { lineIds, ...view } = plan
    return view
  }
}

// Declared after the class: `declareRemotes` reads the prototype.
const remotes = declareRemotes(ReviewFilmGateway.prototype, [
  'status',
  'listEpisodes',
  'createEpisode',
  'getEpisode',
  'saveScript',
  'saveFacts',
  'saveStoryboard',
  'updateEpisode',
  'plan',
  'library',
  'checkEnvironment',
])

export default ReviewFilmGateway