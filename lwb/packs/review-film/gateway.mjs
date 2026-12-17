import { LwbPackGateway, declareRemotes } from '@scitiger-ai/lwb-pack-sdk/gateway'
import { planProject } from './engine/project.mjs'
import { randomUUID } from 'node:crypto'
import { appendFile, mkdir, open, readFile, readdir, rename, rm, stat, writeFile } from 'node:fs/promises'
import { basename, extname, join } from 'node:path'
import {
  AssetError, MEDIA_EXT, aliasForPath, decodeBase64Strict,
} from './engine/assets.mjs'
import { auditLibrary, importLibrary, readCatalog } from './engine/library.mjs'
import { analyzeEpisodeAssets } from './engine/analyze.mjs'
import { buildEpisodeScenes, hyperframes } from './engine/scene-compiler.mjs'
import { buildStoryboardDraft } from './engine/draft.mjs'
import {
  SemanticError,
  buildSemanticInput,
  buildSemanticPrompt,
  checkSuggestionProject,
  parseSemanticAnswer,
} from './engine/semantic.mjs'
import { askSemanticSelector } from './engine/semantic-agent.mjs'
import { assertNumbersSourced } from './engine/numbers.mjs'
import { synthesizeVoiceover } from './engine/tts.mjs'
import { validateStoryboard } from './engine/storyboard.mjs'
import { makePreview, renderEpisode } from './engine/render.mjs'
import { verifyFinal } from './engine/verify.mjs'
import { buildVoiceTimeline, parseWav } from './engine/timeline.mjs'
import { buildCovers as runCovers, readCover as runReadCover } from './engine/cover.mjs'
import { archiveEpisode as runArchive, checkArchive as runCheckArchive } from './engine/archive.mjs'

const UPLOAD_CHUNK_LIMIT = 8 * 1024 * 1024
const MAX_UPLOAD_BYTES = 2 * 1024 * 1024 * 1024
const MAX_VOICE_BYTES = 20 * 1024 * 1024
const MAX_PREVIEW_BYTES = 80 * 1024 * 1024
const UPLOAD_ID = /^[a-f0-9-]{36}$/iu


/**
 * The browser's way in.
 *
 * Every method runs through the pack scope: it supplies the owned workspace,
 * applies the pack's access policy, and ties the call to the pack lifetime. The
 * browser never names a directory; episode ids are the only address it sees.
 */
export class ReviewFilmGateway extends LwbPackGateway {
  static inject = ['reviewFilmScope', 'reviewFilmStore', 'reviewFilmDoctor', 'reviewFilmRuns']

  constructor(ctx) {
    super(ctx, 'reviewFilm', remotes)
  }

  get scope() { return this.ctx.reviewFilmScope }
  get store() { return this.ctx.reviewFilmStore }
  get runs() { return this.ctx.reviewFilmRuns }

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
      return { episode, plan: await this.planFor(episode.id) }
    })
  }

  async getEpisode(request) {
    return this.scope.request(async (context) => {
      this.store.assertWorkspace(context)
      const project = await this.store.getEpisode(request?.id)
      const entry = this.store.entries().find((item) => item.id === request.id)
      return {
        ...project,
        delivery: entry?.delivery ?? null,
        proposal: await this.store.readProposal(request.id),
        suggestion: await this.store.readSuggestion(request.id),
        plan: await this.planFor(request.id),
      }
    })
  }

  async saveScript(request) {
    return this.scope.request(async (context) => {
      this.store.assertWorkspace(context)
      const episode = await this.store.saveScript(request?.id, request?.text, request?.expectedRevision)
      return { episode, plan: await this.planFor(request.id) }
    })
  }

  async saveFacts(request) {
    return this.scope.request(async (context) => {
      this.store.assertWorkspace(context)
      const episode = await this.store.saveFacts(request?.id, request?.source, request?.expectedRevision)
      return { episode, plan: await this.planFor(request.id) }
    })
  }

  async saveStoryboard(request) {
    return this.scope.request(async (context) => {
      this.store.assertWorkspace(context)
      const episode = await this.store.saveStoryboard(request?.id, request?.source, request?.expectedRevision)
      return { episode, plan: await this.planFor(request.id) }
    })
  }

  async saveAssets(request) {
    return this.scope.request(async (context) => {
      this.store.assertWorkspace(context)
      const episode = await this.store.saveAssets(request?.id, request?.source, request?.expectedRevision)
      return { episode, plan: await this.planFor(request.id) }
    })
  }

  async saveNumbers(request) {
    return this.scope.request(async (context) => {
      this.store.assertWorkspace(context)
      const episode = await this.store.updateNumbers(request?.id, request?.entries, request?.expectedRevision)
      return { episode, plan: await this.planFor(request.id) }
    })
  }

  async updateEpisode(request) {
    return this.scope.request(async (context) => {
      this.store.assertWorkspace(context)
      const episode = await this.store.saveMeta(request?.id, request?.patch, request?.expectedRevision)
      return { episode, plan: await this.planFor(request.id) }
    })
  }

  /** Scan the episode's media folder, add unseen files as assets, probe everything. */
  async analyzeEpisode(request) {
    return this.scope.request(async (context) => {
      this.store.assertWorkspace(context)
      const project = await this.store.readProject(request?.id)
      const mediaDir = join(project.dir, 'media')
      await mkdir(mediaDir, { recursive: true, mode: 0o700 })
      const assets = { ...(project.assets ?? {}) }
      const known = new Set(Object.values(assets).map((item) => item?.file))
      let added = 0
      for (const entry of await readdir(mediaDir, { withFileTypes: true })) {
        if (!entry.isFile() || !MEDIA_EXT.has(extname(entry.name).toLowerCase())) continue
        const rel = `media/${entry.name}`
        if (known.has(rel)) continue
        const alias = aliasForPath(rel, new Set(Object.keys(assets)))
        assets[alias] = { file: rel, title: basename(entry.name, extname(entry.name)), marks: {} }
        known.add(rel)
        added += 1
      }
      if (added > 0) {
        await this.store.saveAssets(request.id, JSON.stringify(assets, null, 2), project.episode.revision)
      }
      const { media } = await analyzeEpisodeAssets({
        episodeDir: project.dir,
        assets,
        signal: this.scope.signal,
      })
      return { added, assets, media }
    })
  }

  /** Probe (with a size/mtime cache) without changing the asset table. */
  episodeMedia(request) {
    return this.scope.request(async (context) => {
      this.store.assertWorkspace(context)
      const project = await this.store.readProject(request?.id)
      const { media, errors } = await analyzeEpisodeAssets({
        episodeDir: project.dir,
        assets: project.assets ?? {},
        signal: this.scope.signal,
      })
      return { media, errors }
    })
  }

  beginUpload(request) {
    return this.scope.request(async (context) => {
      this.store.assertWorkspace(context)
      const name = String(request?.name ?? '').trim()
      if (!name || name.length > 200 || !MEDIA_EXT.has(extname(name).toLowerCase())) {
        throw new AssetError('只支持上传视频或图片文件。', 'UPLOAD_INPUT')
      }
      const size = Number(request?.size)
      if (!Number.isInteger(size) || size <= 0 || size > MAX_UPLOAD_BYTES) {
        throw new AssetError('文件大小无效或超过 2 GB。', 'UPLOAD_INPUT')
      }
      const uploadId = randomUUID()
      const dir = join(this.uploadsDir(request?.id), uploadId)
      await mkdir(dir, { recursive: true, mode: 0o700 })
      await writeFile(join(dir, 'meta.json'), JSON.stringify({ name, size, received: 0 }), { mode: 0o600 })
      return { uploadId, chunkLimit: UPLOAD_CHUNK_LIMIT }
    })
  }

  putUpload(request) {
    return this.scope.request(async (context) => {
      this.store.assertWorkspace(context)
      const dir = this.uploadDir(request?.id, request?.uploadId)
      const meta = JSON.parse(await readFile(join(dir, 'meta.json'), 'utf8'))
      const bytes = decodeBase64Strict(request?.data, UPLOAD_CHUNK_LIMIT)
      const received = Number(meta.received) + bytes.length
      if (received > meta.size) throw new AssetError('上传数据超过了声明的大小。', 'UPLOAD_INVALID')
      await appendFile(join(dir, 'part'), bytes, { mode: 0o600 })
      meta.received = received
      await writeFile(join(dir, 'meta.json'), JSON.stringify(meta), { mode: 0o600 })
      return { received, size: meta.size }
    })
  }

  async finishUpload(request) {
    return this.scope.request(async (context) => {
      this.store.assertWorkspace(context)
      const episodeId = request?.id
      const dir = this.uploadDir(episodeId, request?.uploadId)
      const meta = JSON.parse(await readFile(join(dir, 'meta.json'), 'utf8'))
      if (Number(meta.received) !== Number(meta.size)) {
        throw new AssetError('上传没有完成，请重试。', 'UPLOAD_INCOMPLETE')
      }
      const mediaDir = join(this.store.episodeDir(episodeId), 'media')
      await mkdir(mediaDir, { recursive: true, mode: 0o700 })
      const clean = basename(String(meta.name))
      let name = clean
      for (let index = 2; await stat(join(mediaDir, name)).then(() => true, () => false); index += 1) {
        name = `${basename(clean, extname(clean))}-${index}${extname(clean)}`
      }
      await rename(join(dir, 'part'), join(mediaDir, name))
      await rm(dir, { recursive: true, force: true })
      const result = await this.analyzeEpisode({ id: episodeId })
      return { file: `media/${name}`, ...result }
    })
  }

  cancelUpload(request) {
    return this.scope.request(async (context) => {
      this.store.assertWorkspace(context)
      await rm(this.uploadDir(request?.id, request?.uploadId), { recursive: true, force: true })
      return { cancelled: true }
    })
  }

  importLibrary(request) {
    return this.scope.request(async (context) => {
      this.store.assertWorkspace(context)
      const sourcePath = String(request?.sourcePath ?? '').trim()
      if (!sourcePath) throw new AssetError('请填写素材库目录。', 'IMPORT_INPUT')
      return this.runs.start('import', null, ({ signal, progress }) => importLibrary({
        workspacePath: context.workspacePath,
        sourcePath,
        signal,
        onProgress: (update) => progress(update),
      }))
    })
  }

  async auditLibrary() {
    const context = await this.scope.context()
    this.store.assertWorkspace(context)
    return this.scope.request(() => auditLibrary(context.workspacePath))
  }

  plan(request) {
    return this.scope.request(async (context) => {
      this.store.assertWorkspace(context)
      return this.planFor(request?.id)
    })
  }

  /** Read-only sentence-level fact check: script values against the fact table. */
  factCheck(request) {
    return this.scope.request(async (context) => {
      this.store.assertWorkspace(context)
      const project = await this.store.readProject(request?.id)
      return planProject(project).factCheck
    })
  }

  library() {
    return this.scope.request(async (context) => {
      this.store.assertWorkspace(context)
      const result = await this.store.library()
      const catalog = await readCatalog(context.workspacePath)
      const usedBy = new Map()
      for (const entry of this.store.list()) {
        const project = await this.store.readProject(entry.id)
        for (const item of Object.values(project.assets ?? {})) {
          const key = item?.library
          if (!key) continue
          usedBy.set(key, [...(usedBy.get(key) ?? []), entry.number])
        }
      }
      return {
        ...result,
        items: Object.entries(catalog).map(([id, row]) => ({
          id,
          title: row?.title ?? id,
          kind: row?.kind ?? 'unknown',
          duration: row?.duration ?? null,
          width: row?.width ?? null,
          height: row?.height ?? null,
          marks: row?.marks ?? {},
          origin: row?.origin ?? null,
          usedBy: usedBy.get(id) ?? [],
        })),
      }
    })
  }

  checkEnvironment() {
    return this.scope.request(() => this.ctx.reviewFilmDoctor())
  }

  voiceStatus(request) {
    return this.scope.request(async (context) => {
      this.store.assertWorkspace(context)
      const project = await this.store.readProject(request?.id)
      return this.voiceView(project.dir, planProject(project))
    })
  }

  uploadVoice(request) {
    return this.scope.request(async (context) => {
      this.store.assertWorkspace(context)
      const project = await this.store.readProject(request?.id)
      const plan = planProject(project)
      const row = plan.rows.find((item) => item.stableId === request?.stableId)
      if (!row) throw new AssetError('未知的句子编号。', 'VOICE_INPUT')
      const bytes = decodeBase64Strict(request?.data, MAX_VOICE_BYTES)
      let wav
      try {
        wav = parseWav(bytes)
      } catch (error) {
        throw new AssetError(error.message, 'VOICE_FORMAT')
      }
      if (wav.channels !== 1 || wav.bits !== 16 || wav.rate !== 24_000 || wav.code !== 1) {
        throw new AssetError('配音需要 24 kHz、16bit、单声道 PCM WAV。', 'VOICE_FORMAT')
      }
      await mkdir(join(project.dir, 'voice'), { recursive: true, mode: 0o700 })
      await writeFile(join(project.dir, 'voice', `${row.stableId}.wav`), bytes, { mode: 0o600 })
      return this.voiceView(project.dir, plan)
    })
  }

  deleteVoice(request) {
    return this.scope.request(async (context) => {
      this.store.assertWorkspace(context)
      const project = await this.store.readProject(request?.id)
      const plan = planProject(project)
      if (!plan.rows.some((item) => item.stableId === request?.stableId)) throw new AssetError('未知的句子编号。', 'VOICE_INPUT')
      await rm(join(project.dir, 'voice', `${request.stableId}.wav`), { force: true })
      return this.voiceView(project.dir, plan)
    })
  }

  voiceAccount() {
    return this.scope.request(async () => {
      const status = await this.scope.account.status('tts')
      return {
        authenticated: Boolean(status?.authenticated),
        configured: Boolean(status?.configured),
        reason: status?.reason ?? null,
        points: null,
      }
    })
  }

  /** Analyze materials, build the deterministic draft, and stop for review. */
  startDraft(request) {
    return this.scope.request(async (context) => {
      this.store.assertWorkspace(context)
      const id = request?.id
      if (this.runs.active(id)) throw new AssetError('这一期已经有任务在跑。', 'RUN_BUSY')
      return this.runs.start('draft', id, async ({ signal, progress }) => {
        const project = await this.store.readProject(id)
        const plan = planProject(project)
        if (!plan.rows.length) throw new AssetError('先保存口播稿，再开始制作。', 'DRAFT_NO_SCRIPT')
        progress({ phase: 'analyze', label: '分析素材与打点' })
        const { media } = await analyzeEpisodeAssets({ episodeDir: project.dir, assets: project.assets ?? {}, signal })
        if (!Object.keys(media).length) throw new AssetError('还没有可用素材，请先上传。', 'DRAFT_NO_ASSET')
        progress({ phase: 'draft', label: '生成分镜草案' })
        const proposal = buildStoryboardDraft({
          rows: plan.rows,
          chapters: plan.chapters,
          media,
          episode: project.episode,
        })
        const check = validateStoryboard({ shots: proposal.shots }, { rows: plan.rows, assets: project.assets ?? {} })
        const errors = check.diagnostics.filter((item) => item.level === 'error')
        if (errors.length) throw new AssetError(`草案未通过校验：${errors[0].message}`, 'DRAFT_INVALID')
        await this.store.saveProposal(id, proposal)
        return { proposal }
      })
    })
  }

  /**
   * Ask the scene model for a semantic shot selection suggestion.
   *
   * Read-only with respect to the confirmed storyboard and the deterministic
   * proposal: a valid answer is written to its own suggestion file and never
   * approved or applied here. Any model/schema/validation failure throws an
   * explicit `SemanticError` and leaves all previous state untouched.
   */
  async suggestStoryboard(request) {
    return this.scope.request(async (context) => {
      this.store.assertWorkspace(context)
      const id = request?.id
      if (this.runs?.active?.(id)) throw new SemanticError('这一期已有任务在跑，请稍后再做 AI 语义选镜。', 'SEMANTIC_BUSY')
      const project = await this.store.readProject(id)
      const plan = planProject(project)
      if (!plan.rows.length) {
        const scriptError = plan.diagnostics.find((item) => item.level === 'error' && item.code === 'SCRIPT')
        throw new SemanticError(
          scriptError ? `口播稿需要先修正，再做 AI 语义选镜：${scriptError.message}` : '还没有口播稿，先保存稿件再生成 AI 语义选镜建议。',
          'SEMANTIC_NO_SCRIPT',
        )
      }
      const baseRevision = project.episode.revision
      let media
      try {
        ({ media } = await analyzeEpisodeAssets({
          episodeDir: project.dir,
          assets: project.assets ?? {},
          signal: this.scope.signal,
        }))
      } catch (error) {
        throw new SemanticError(`素材分析失败，无法生成 AI 建议：${error?.message ?? String(error)}`, 'SEMANTIC_ANALYZE')
      }
      let draft
      try {
        draft = buildStoryboardDraft({
          rows: plan.rows,
          chapters: plan.chapters,
          media,
          episode: project.episode,
        })
      } catch (error) {
        if (error?.code === 'DRAFT_NO_ASSET') throw new SemanticError(error.message, 'SEMANTIC_NO_ASSET')
        if (error?.code === 'DRAFT_NO_SCRIPT') throw new SemanticError(error.message, 'SEMANTIC_NO_SCRIPT')
        throw new SemanticError(`无法生成确定性草案摘要：${error?.message ?? String(error)}`, 'SEMANTIC_NO_DRAFT')
      }
      const input = buildSemanticInput({
        rows: plan.rows,
        chapters: plan.chapters,
        media,
        draft,
        episode: project.episode,
      })
      const prompt = buildSemanticPrompt(input)
      let answer
      try {
        answer = await askSemanticSelector({
          ctx: this.ctx,
          scope: this.scope,
          prompt,
          signal: this.scope.signal,
        })
      } catch (error) {
        if (error instanceof SemanticError) throw error
        throw new SemanticError(`场景模型调用失败：${error?.message ?? String(error)}`, 'SEMANTIC_UNAVAILABLE')
      }
      const suggestion = parseSemanticAnswer(answer, {
        rows: plan.rows,
        chapters: plan.chapters,
        media,
        assets: project.assets ?? {},
        episode: project.episode,
        baseRevision,
      })
      checkSuggestionProject({ project, suggestion })
      const current = await this.store.readProject(id)
      if (Number(current.episode.revision) !== Number(baseRevision)) {
        throw new SemanticError('稿件或素材在选镜期间有更新，建议未保存，请重新生成。', 'SEMANTIC_STALE')
      }
      const saved = await this.store.saveSuggestion(id, suggestion, baseRevision)
      return { suggestion: saved }
    })
  }

  /**
   * Explicitly adopt a stored suggestion. This is the only path that writes a
   * model suggestion into the confirmed storyboard, and it re-validates
   * against the current script/assets and requires the suggestion's base
   * revision to still be current before writing.
   */
  async applyStoryboardSuggestion(request) {
    return this.scope.request(async (context) => {
      this.store.assertWorkspace(context)
      const id = request?.id
      if (this.runs?.active?.(id)) throw new SemanticError('这一期已有任务在跑，请稍后再采用 AI 建议。', 'SEMANTIC_BUSY')
      const project = await this.store.readProject(id)
      const suggestion = await this.store.readSuggestion(id)
      if (!suggestion) throw new SemanticError('还没有可采用的 AI 语义选镜建议，请先生成。', 'SUGGESTION_MISSING')
      if (suggestion.status !== 'suggested') {
        throw new SemanticError('这份 AI 建议已经采用或已失效，不能重复采用；可以重新生成。', 'SUGGESTION_APPLIED')
      }
      if (Number(suggestion.baseRevision) !== Number(project.episode.revision)) {
        throw new SemanticError('稿件或素材已更新，这份 AI 建议已过期，请重新生成。', 'SUGGESTION_STALE')
      }
      const plan = planProject(project)
      const check = validateStoryboard({ shots: suggestion.shots }, { rows: plan.rows, assets: project.assets ?? {} })
      const errors = check.diagnostics.filter((item) => item.level === 'error')
      if (!Array.isArray(suggestion.shots) || suggestion.shots.length === 0 || errors.length > 0) {
        throw new SemanticError(`这份 AI 建议未通过当前分镜校验：${errors[0]?.message ?? '没有镜头'}`, 'SUGGESTION_INVALID')
      }
      checkSuggestionProject({ project, suggestion })
      const result = await this.store.applySuggestion(id, request?.expectedRevision)
      return { episode: result.episode, suggestion: result.suggestion, plan: await this.planFor(id) }
    })
  }

  /** Dismiss an unused suggestion without touching the current storyboard. */
  async discardStoryboardSuggestion(request) {
    return this.scope.request(async (context) => {
      this.store.assertWorkspace(context)
      const suggestion = await this.store.readSuggestion(request?.id)
      if (suggestion?.status === 'applied') {
        throw new SemanticError('这份 AI 建议已经采用；如需替换当前分镜，请重新生成建议。', 'SUGGESTION_APPLIED')
      }
      await this.store.discardSuggestion(request?.id)
      return { suggestion: null }
    })
  }

  proposal(request) {
    return this.scope.request(async (context) => {
      this.store.assertWorkspace(context)
      return this.store.readProposal(request?.id)
    })
  }

  async approveChapter(request) {
    return this.scope.request(async (context) => {
      this.store.assertWorkspace(context)
      const { episode, proposal } = await this.store.approveProposalChapter(
        request?.id, request?.chapterIndex, request?.expectedRevision,
      )
      return { episode, proposal, plan: await this.planFor(request.id) }
    })
  }

  async approveAll(request) {
    return this.scope.request(async (context) => {
      this.store.assertWorkspace(context)
      const { episode, proposal } = await this.store.approveAllProposal(request?.id, request?.expectedRevision)
      return { episode, proposal, plan: await this.planFor(request.id) }
    })
  }

  async discardProposal(request) {
    return this.scope.request(async (context) => {
      this.store.assertWorkspace(context)
      await this.store.discardProposal(request?.id)
      return { plan: await this.planFor(request.id) }
    })
  }

  /** Synthesize the first sentence only: a cheap way to verify login and billing. */
  testVoice(request) {
    return this.scope.request(async (context) => {
      this.store.assertWorkspace(context)
      const project = await this.store.readProject(request?.id)
      const plan = planProject(project)
      if (!plan.rows.length) throw new AssetError('还没有句子，先保存口播稿。', 'TTS_INPUT')
      const service = await this.ttsService()
      const dir = join(project.dir, 'voice', '.smoke')
      const row = plan.rows[0]
      const result = await synthesizeVoiceover({
        service,
        fetchImpl: this.scope.fetch,
        rows: [row],
        voice: { source: 'system', rate: 1, volume: 1, pitch: 1 },
        voiceDir: dir,
        cacheDir: join(project.dir, 'voice', 'tts'),
        signal: this.scope.signal,
        pollMs: 1000,
      })
      if (result.errors.length > 0) throw new AssetError(result.errors[0].message, 'TTS_FAILED')
      const bytes = await readFile(join(dir, `${row.stableId}.wav`))
      return {
        stableId: row.stableId,
        text: row.sub,
        duration: result.results[0].duration,
        mediaType: 'audio/wav',
        data: bytes.toString('base64'),
      }
    })
  }

  startVoiceover(request) {
    return this.scope.request(async (context) => {
      this.store.assertWorkspace(context)
      const id = request?.id
      if (this.runs.active(id)) throw new AssetError('这一期已经有任务在跑。', 'RUN_BUSY')
      return this.runs.start('voice', id, ({ signal, progress }) => this.synthesizeProject(id, { signal, progress }))
    })
  }

  /** One click after the storyboard is approved: voice (if missing) then cut. */
  continueProduction(request) {
    return this.scope.request(async (context) => {
      this.store.assertWorkspace(context)
      const id = request?.id
      if (this.runs.active(id)) throw new AssetError('这一期已经有任务在跑。', 'RUN_BUSY')
      return this.runs.start('production', id, async ({ signal, progress }) => {
        const project = await this.store.readProject(id)
        const plan = planProject(project)
        if (!plan.shots.length) throw new AssetError('分镜还没有确认。', 'PRODUCTION_NO_STORYBOARD')
        assertNumbersSourced(plan)
        let missing = 0
        for (const row of plan.rows) {
          const present = await stat(join(project.dir, 'voice', `${row.stableId}.wav`)).then(() => true, () => false)
          if (!present) missing += 1
        }
        if (missing > 0) {
          progress({ phase: 'voice', label: '生成配音', missing })
          const voice = await this.synthesizeProject(id, { signal, progress })
          if (voice.errors.length > 0) {
            throw new AssetError(`还有 ${voice.errors.length} 句配音失败：${voice.errors[0].message}`, 'VOICE_FAILED')
          }
        }
        return this.produceProject(id, { signal, progress })
      })
    })
  }

  produce(request) {
    return this.scope.request(async (context) => {
      this.store.assertWorkspace(context)
      const id = request?.id
      if (this.runs.active(id)) throw new AssetError('这一期已经有任务在跑。', 'RUN_BUSY')
      return this.runs.start('produce', id, ({ signal, progress }) => this.produceProject(id, { signal, progress }))
    })
  }

  async ttsService() {
    const status = await this.scope.account.status('tts')
    if (!status?.authenticated) throw new AssetError(status?.reason || '请先登录 LWB 账号。', 'TTS_ACCOUNT')
    if (!status?.configured) throw new AssetError(status?.reason || 'LWB 配音服务暂不可用。', 'TTS_UNAVAILABLE')
    return this.scope.account.open('tts')
  }

  async synthesizeProject(id, { signal, progress }) {
    const project = await this.store.readProject(id)
    const plan = planProject(project)
    if (!plan.shots.length) throw new AssetError('分镜还没有确认。', 'PRODUCTION_NO_STORYBOARD')
    assertNumbersSourced(plan)
    const service = await this.ttsService()
    progress({ phase: 'voice', label: '生成配音', done: 0, total: plan.rows.length })
    const result = await synthesizeVoiceover({
      service,
      fetchImpl: this.scope.fetch,
      rows: plan.rows,
      voice: { source: 'system', rate: 1, volume: 1, pitch: 1 },
      voiceDir: join(project.dir, 'voice'),
      cacheDir: join(project.dir, 'voice', 'tts'),
      signal,
      onProgress: (update) => progress({ phase: 'voice', ...update }),
    })
    if (result.errors.length > 0) {
      return { ...result, timeline: null }
    }
    const timeline = await buildVoiceTimeline({
      episodeDir: project.dir,
      rows: plan.rows,
      episode: project.episode,
      signal,
    })
    return { ...result, timeline }
  }

  async produceProject(id, { signal, progress }) {
    const project = await this.store.readProject(id)
    assertNumbersSourced(planProject(project))
    progress({ phase: 'analyze', label: '分析素材' })
    const { assetInfo } = await analyzeEpisodeAssets({ episodeDir: project.dir, assets: project.assets, signal })
    progress({ phase: 'build', label: '编译分镜' })
    const built = await buildEpisodeScenes({
      episodeDir: project.dir,
      episode: project.episode,
      scriptText: project.script,
      factsSource: project.facts ?? {},
      assets: project.assets ?? {},
      storyboard: project.storyboard ?? { shots: [] },
      assetInfo,
      signal,
      onProgress: (update) => progress({ phase: 'build', ...update }),
    })
    progress({ phase: 'render', label: '逐章渲染' })
    const render = await renderEpisode({ episodeDir: project.dir, signal, onProgress: (update) => progress(update) })
    progress({ phase: 'verify', label: '技术验收' })
    const report = await verifyFinal({ episodeDir: project.dir, signal })
    progress({ phase: 'preview', label: '生成审片版' })
    await makePreview({ episodeDir: project.dir, signal })
    await this.store.updateDelivery(id, {
      verifiedAt: new Date().toISOString(), revision: project.episode.revision,
      pass: report.pass,
      duration: report.duration,
      sha256: report.sha256,
    })
    return {
      pass: report.pass,
      duration: report.duration,
      frames: render.frames,
      lufs: report.integrated_lufs,
      peak: report.true_peak_dbfs,
      black: report.black_frames_at,
      still: report.static_stretches_over_2s,
      chapters: built.scenes.length,
    }
  }

  previewChapter(request) {
    return this.scope.request(async (context) => {
      this.store.assertWorkspace(context)
      const id = request?.id
      if (this.runs.active(id)) throw new AssetError('这一期已经有任务在跑。', 'RUN_BUSY')
      return this.runs.start('preview', id, async ({ signal, progress }) => {
        const project = await this.store.readProject(id)
        progress({ phase: 'analyze' })
        const { assetInfo } = await analyzeEpisodeAssets({ episodeDir: project.dir, assets: project.assets, signal })
        progress({ phase: 'build' })
        await buildEpisodeScenes({
          episodeDir: project.dir,
          episode: project.episode,
          scriptText: project.script,
          factsSource: project.facts ?? {},
          assets: project.assets ?? {},
          storyboard: project.storyboard ?? { shots: [] },
          assetInfo,
          signal,
        })
        const chapter = String(request?.chapter ?? 'h1')
        if (!/^h\d{1,3}$/u.test(chapter)) throw new AssetError('章节编号无效。', 'PREVIEW_INPUT')
        progress({ phase: 'snapshot', chapter })
        await hyperframes(['snapshot', '.', '--review', '--json'], {
          cwd: join(project.dir, 'build', chapter, 'film'),
          signal,
          timeout: 300_000,
        })
        // The image is fetched separately: a long base64 payload inside a polled
        // run record is re-sent every 1.5 s and was truncated by the summary.
        await newestReviewImage(join(project.dir, 'build', chapter, 'film'))
        return { chapter }
      })
    })
  }

  previewImage(request) {
    return this.scope.request(async (context) => {
      this.store.assertWorkspace(context)
      const chapter = String(request?.chapter ?? 'h1')
      if (!/^h\d{1,3}$/u.test(chapter)) throw new AssetError('章节编号无效。', 'PREVIEW_INPUT')
      const image = await newestReviewImage(join(this.store.episodeDir(request?.id), 'build', chapter, 'film'))
      return { chapter, image }
    })
  }

  readMedia(request) {
    return this.scope.request(async (context) => {
      this.store.assertWorkspace(context)
      const dir = this.store.episodeDir(request?.id)
      const proxy = request?.kind === 'sheet' ? null : join(dir, 'out', '审片版.mp4')
      const proxyInfo = proxy ? await stat(proxy).catch(() => null) : null
      const target = request?.kind === 'sheet'
        ? join(dir, 'out', '关键帧.jpg')
        : proxyInfo?.isFile() ? proxy : join(dir, 'out', '成片.mp4')
      const info = await stat(target).catch(() => null)
      if (!info?.isFile()) throw new AssetError('还没有成片或关键帧，请先出片。', 'MEDIA_MISSING')
      if (info.size > MAX_PREVIEW_BYTES) throw new AssetError('文件超过 80 MiB 且审片版尚未生成，请重新出片或直接从工作目录打开。', 'MEDIA_TOO_LARGE')
      const mediaType = target.endsWith('.mp4') ? 'video/mp4' : 'image/jpeg'
      return { mediaType, bytes: info.size, data: (await readFile(target)).toString('base64') }
    })
  }

  buildCovers(request) {
    return this.scope.request(async (context) => {
      this.store.assertWorkspace(context)
      const id = request?.id
      if (this.runs.active(id)) throw new AssetError('这一期已经有任务在跑。', 'RUN_BUSY')
      return this.runs.start('covers', id, async ({ signal, progress }) => {
        const project = await this.store.readProject(id)
        return runCovers({ episodeDir: project.dir, episode: project.episode, signal, onProgress: (update) => progress(update) })
      })
    })
  }

  readCover(request) {
    return this.scope.request(async (context) => {
      this.store.assertWorkspace(context)
      return runReadCover({ episodeDir: this.store.episodeDir(request?.id), name: request?.name })
    })
  }

  archiveEpisode(request) {
    return this.scope.request(async (context) => {
      this.store.assertWorkspace(context)
      const id = request?.id
      if (this.runs.active(id)) throw new AssetError('这一期已经有任务在跑。', 'RUN_BUSY')
      return this.runs.start('archive', id, async ({ signal, progress }) => {
        const project = await this.store.readProject(id)
        progress({ phase: 'archive' })
        return runArchive({ episodeDir: project.dir, episode: project.episode, signal })
      })
    })
  }

  checkArchive(request) {
    return this.scope.request(async (context) => {
      this.store.assertWorkspace(context)
      return runCheckArchive({ episodeDir: this.store.episodeDir(request?.id) })
    })
  }

  runStatus(request) {
    return this.scope.request(() => {
      const run = this.runs.get(request?.runId)
      if (!run) throw new AssetError('找不到这次任务。', 'RUN_MISSING')
      return run
    })
  }

  listRuns(request) {
    return this.scope.request(() => this.runs.list(request?.id))
  }

  cancelRun(request) {
    return this.scope.request(() => {
      const run = this.runs.cancel(request?.runId)
      if (!run) throw new AssetError('找不到这次任务。', 'RUN_MISSING')
      return run
    })
  }

  /** Read, compute, persist the derived ids and summary, and return the plan. */
  async planFor(id) {
    const project = await this.store.readProject(id)
    const plan = planProject(project)
    await this.store.updateLineIds(id, plan.lineIds)
    await this.store.updateSummary(id, plan.summary)
    const { lineIds, ...view } = plan
    return view
  }

  uploadsDir(id) {
    if (!/^[a-f0-9-]{36}$/iu.test(String(id ?? ''))) throw new AssetError('剧集标识无效。', 'INVALID_ID')
    return join(this.store.episodeDir(id), 'uploads')
  }

  uploadDir(id, uploadId) {
    if (!UPLOAD_ID.test(String(uploadId ?? ''))) throw new AssetError('上传标识无效。', 'INVALID_ID')
    return join(this.uploadsDir(id), uploadId)
  }

  /** Per-sentence voice status, shared by status/upload/delete. */
  async voiceView(episodeDir, plan) {
    const rows = []
    for (const row of plan.rows) {
      let voice = null
      try {
        const bytes = await readFile(join(episodeDir, 'voice', `${row.stableId}.wav`))
        const wav = parseWav(bytes)
        if (wav.channels === 1 && wav.bits === 16 && wav.rate === 24_000) {
          voice = { duration: Math.round(wav.frames / wav.rate * 1000) / 1000, bytes: bytes.length }
        }
      } catch { /* missing or unreadable is simply "not voiced yet" */ }
      rows.push({
        stableId: row.stableId,
        index: row.index,
        chapter: row.chapter,
        chapterIndex: row.chapterIndex,
        sub: row.sub,
        chars: row.chars,
        voice,
      })
    }
    return { rows, total: rows.length, voiced: rows.filter((row) => row.voice).length, complete: rows.length > 0 && rows.every((row) => row.voice) }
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
  'saveAssets',
  'saveNumbers',
  'analyzeEpisode',
  'episodeMedia',
  'beginUpload',
  'putUpload',
  'finishUpload',
  'cancelUpload',
  'importLibrary',
  'auditLibrary',
  'updateEpisode',
  'plan',
  'factCheck',
  'library',
  'checkEnvironment',
  'voiceStatus',
  'voiceAccount',
  'startDraft',
  'suggestStoryboard',
  'applyStoryboardSuggestion',
  'discardStoryboardSuggestion',
  'proposal',
  'approveChapter',
  'approveAll',
  'discardProposal',
  'testVoice',
  'startVoiceover',
  'continueProduction',
  'uploadVoice',
  'deleteVoice',
  'produce',
  'previewChapter',
  'previewImage',
  'readMedia',
  'runStatus',
  'listRuns',
  'cancelRun',
  'buildCovers',
  'readCover',
  'archiveEpisode',
  'checkArchive',
])

export default ReviewFilmGateway

/** Newest `review-beats.jpg` under a chapter's `.hyperframes` folder, as a data URL. */
async function newestReviewImage(filmDir) {
  let newest = null
  const walk = async (dir) => {
    for (const entry of await readdir(dir, { withFileTypes: true })) {
      const path = join(dir, entry.name)
      if (entry.isDirectory()) {
        await walk(path)
      } else if (entry.name === 'review-beats.jpg') {
        const info = await stat(path)
        if (!newest || info.mtimeMs > newest.mtimeMs) newest = { path, mtimeMs: info.mtimeMs }
      }
    }
  }
  try {
    await walk(filmDir)
  } catch { /* no snapshot yet */ }
  if (!newest) throw new AssetError('预览没有生成图片，请查看任务日志。', 'PREVIEW_MISSING')
  return `data:image/jpeg;base64,${(await readFile(newest.path)).toString('base64')}`
}
