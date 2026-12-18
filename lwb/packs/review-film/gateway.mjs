import { LwbPackGateway, declareRemotes } from '@scitiger-ai/lwb-pack-sdk/gateway'
import { planProject } from './engine/project.mjs'
import { randomUUID } from 'node:crypto'
import { appendFile, mkdir, open, readFile, readdir, rename, rm, stat, writeFile } from 'node:fs/promises'
import { basename, extname, join } from 'node:path'
import { writeAtomic } from '../../pack-sdk/store.mjs'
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
import { synthesizeVoiceover, TTS_MODEL } from './engine/tts.mjs'
import {
  DEFAULT_VOICE,
  VOICE_ACTIONS,
  VoiceApprovalError,
  accountUserId,
  assertQuoteUsable,
  claimQuote,
  clearVoiceWords,
  finishVoiceQuote,
  knownMinimumPoints,
  knownPointsBalance,
  makeVoiceQuote,
  normalizeVoiceSettings,
  publicVoiceQuote,
  readVoiceFingerprints,
  readVoiceQuote,
  voiceBindings,
  voiceMismatch,
  withVoiceApproval,
  writeVoiceQuote,
} from './engine/voice-approval.mjs'
import { validateStoryboard } from './engine/storyboard.mjs'
import { makePreview, renderEpisode } from './engine/render.mjs'
import { verifyFinal } from './engine/verify.mjs'
import { buildVoiceTimeline, parseWav } from './engine/timeline.mjs'
import { EditError, buildEditCandidate, editAfterProject, materializeEdit } from './engine/edit.mjs'
import { previewProofOf } from './engine/preview-proof.mjs'
import { RevisionConflictError } from './store.mjs'
import { buildCovers as runCovers, readCover as runReadCover } from './engine/cover.mjs'
import { archiveEpisode as runArchive, checkArchive as runCheckArchive } from './engine/archive.mjs'
import {
  linkManualFootage,
  unlinkManualFootage,
} from './engine/link-footage.mjs'
import {
  RECORD_LIMITS,
  RecordingError,
  adoptRecording,
  appendRecording,
  findChromeExecutable,
  normalizeRecordingRequest,
  readRecordings,
  recordPage,
  recordingFileName,
  uniqueRecordingName,
} from './engine/record.mjs'

const UPLOAD_CHUNK_LIMIT = 8 * 1024 * 1024
const MAX_UPLOAD_BYTES = 2 * 1024 * 1024 * 1024
const MAX_VOICE_BYTES = 20 * 1024 * 1024
const MAX_PREVIEW_BYTES = 80 * 1024 * 1024
const MAX_EDIT_CLIP_BYTES = 80 * 1024 * 1024
const UPLOAD_ID = /^[a-f0-9-]{36}$/iu

function normalizeVoiceAction(value) {
  const action = String(value ?? 'preview')
  if (!Object.hasOwn(VOICE_ACTIONS, action)) {
    throw new AssetError('未知的配音操作。', 'VOICE_ACTION')
  }
  return action
}

/** Exactly the sentences one confirmed action will send to LWB. */
function rowsForVoiceAction(plan, action, fingerprints) {
  if (action === 'preview') return plan.rows.slice(0, 1)
  if (action === 'full') return [...plan.rows]
  const present = new Set(fingerprints.filter((entry) => entry.sha256).map((entry) => entry.stableId))
  return plan.rows.filter((row) => !present.has(row.stableId))
}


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
        recordings: await readRecordings(this.store.episodeDir(request.id)),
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

  /**
   * Manually attach one video that already belongs to this episode to one
   * question/model run of a multi-question handoff. The browser only names the
   * three ids; the path, bytes and hash are read from this episode's assets and
   * verified on disk. The existing revision guard still decides conflicts.
   */
  async linkFootage(request) {
    return this.scope.request(async (context) => {
      this.store.assertWorkspace(context)
      const project = await this.store.readProject(request?.id)
      const outcome = await linkManualFootage({
        episodeDir: project.dir,
        facts: project.facts,
        assets: project.assets,
        selection: { taskId: request?.taskId, runId: request?.runId, alias: request?.alias },
        signal: this.scope.signal,
      })
      return this.persistFootage(request, project, outcome)
    })
  }

  /** Remove one manual reference only; asset files and automatic entries stay. */
  unlinkFootage(request) {
    return this.scope.request(async (context) => {
      this.store.assertWorkspace(context)
      const project = await this.store.readProject(request?.id)
      const outcome = unlinkManualFootage({
        facts: project.facts,
        selection: { taskId: request?.taskId, runId: request?.runId, alias: request?.alias },
      })
      return this.persistFootage(request, project, outcome)
    })
  }

  /** Save the manual evidence change under the caller's revision, then re-plan. */
  async persistFootage(request, project, outcome) {
    const episode = outcome.changed
      ? await this.store.saveFacts(
        request?.id,
        `${JSON.stringify(outcome.facts, null, 2)}\n`,
        request?.expectedRevision ?? project.episode.revision,
      )
      : (await this.store.getEpisode(request?.id)).episode
    return {
      episode,
      media: outcome.media,
      changed: outcome.changed,
      plan: await this.planFor(request?.id),
    }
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

  // ---------------------------------------------------------------------------
  // Non-destructive edits: candidate, preview, apply, discard, undo.
  //
  // Staging and previewing never change the episode revision. Apply and undo
  // each bump it once through the store's serial queue, so two pages cannot
  // commit the same candidate twice or interleave a half-written script.
  // ---------------------------------------------------------------------------

  editState(request) {
    return this.scope.request(async (context) => {
      this.store.assertWorkspace(context)
      return this.store.readEditState(request?.id)
    })
  }

  async stageEdit(request) {
    return this.scope.request(async (context) => {
      this.store.assertWorkspace(context)
      const id = request?.id
      this.assertEditIdle(id)
      const expectedRevision = this.editRevision(request?.expectedRevision)
      const previousCandidateId = this.previousCandidateId(request?.previousCandidateId)
      const reuseVoiceFrom = this.reuseVoiceCandidateId(request?.reuseVoiceFrom)
      const project = await this.store.readProject(id)
      if (expectedRevision !== Number(project.episode.revision)) {
        throw new RevisionConflictError()
      }
      let baseline
      try {
        baseline = await this.store.readEditSource(id, String(request?.lineId ?? '').trim())
      } catch (error) {
        if (error?.code === 'INVALID_INPUT') throw new EditError('句子编号无效。', 'EDIT_LINE')
        throw error
      }
      let built
      try {
        built = await buildEditCandidate({ project, request: request ?? {} })
        if (reuseVoiceFrom && !request?.voiceData) {
          const previous = await this.store.readCandidate(id)
          if (!previous || previous.id !== reuseVoiceFrom) {
            throw new EditError('要沿用配音的候选已不在，请刷新后重试。', 'EDIT_CANDIDATE_STALE')
          }
          if (previous.lineId !== built.candidate.lineId
            || previous.after?.text !== built.candidate.after?.text) {
            throw new EditError('正文已变更，不能沿用上一版候选的配音。', 'EDIT_VOICE_REUSE')
          }
          const reused = await this.store.readCandidateVoice(id, reuseVoiceFrom)
          if (!reused) {
            throw new EditError('上一版候选没有可沿用的配音。', 'EDIT_VOICE_REUSE')
          }
          built = await buildEditCandidate({ project, request: request ?? {}, voiceBytes: reused })
        }
      } catch (error) {
        throw this.editFailure(error)
      }
      const candidate = await this.store.stageEditCandidate(
        id,
        expectedRevision,
        built.candidate,
        built.voiceBytes,
        { previousCandidateId, expectedSource: baseline },
      )
      const state = await this.store.readEditState(id)
      return { candidate, undo: state.undo }
    })
  }

  /**
   * Render one before/after clip pair for the current candidate.
   *
   * The renderer is injected for tests; in production it is the separately
   * delivered `engine/edit-preview.mjs`. The operation writes only its own
   * output directory, and a finished preview is attached only if the candidate
   * is still current.
   */
  previewEdit(request) {
    return this.scope.request(async (context) => {
      this.store.assertWorkspace(context)
      const id = request?.id
      this.assertEditIdle(id)
      const expectedRevision = this.editRevision(request?.expectedRevision)
      const project = await this.store.readProject(id)
      if (expectedRevision !== Number(project.episode.revision)) {
        throw new RevisionConflictError()
      }
      const candidate = await this.store.readCandidate(id)
      if (!candidate || candidate.id !== request?.candidateId) {
        throw new EditError('没有这份改动候选，请刷新后重新修改。', 'EDIT_CANDIDATE')
      }
      if (Number(candidate.baseRevision) !== Number(project.episode.revision)) {
        throw new EditError('这一期已经更新，这份改动已过期，请刷新后重新修改。', 'EDIT_STALE')
      }
      try {
        await this.store.assertEditBaseline(id, candidate.id)
      } catch (error) {
        throw this.editFailure(error)
      }
      const voiceBytes = await this.store.readCandidateVoice(id, candidate.id)
      let materialized
      try {
        materialized = materializeEdit({ project, candidate, voiceBytes })
      } catch (error) {
        throw this.editFailure(error)
      }
      const after = editAfterProject(project, materialized)
      const voiceData = voiceBytes ? voiceBytes.toString('base64') : null
      const needsSilence = !voiceData
        && String(candidate.after?.text ?? '') !== String(candidate.before?.text ?? '')
      const outputDir = this.store.editPreviewDir(id, randomUUID())
      // A per-episode, cleanable cache outside the project. The renderer may
      // reuse the previous before clip only while this revision's inputs hash
      // the same; discard/undo/apply remove it with the candidate artifacts.
      const cacheDir = this.store.editPreviewCacheDir(id)
      return this.runs.start('edit-preview', id, async ({ signal, progress }) => {
        await mkdir(outputDir, { recursive: true, mode: 0o700 })
        progress({
          phase: 'preview',
          label: voiceData
            ? '渲染改动前后的局部片段'
            : needsSilence
              ? '现状片段 + 等长静音占位（需补配新声）'
              : '渲染改动前后的局部片段',
        })
        let result
        try {
          const renderer = await this.editPreviewRenderer()
          result = await renderer({
            before: project,
            after,
            candidate,
            outputDir,
            cacheDir,
            voiceData,
            signal,
            progress,
          })
        } catch (error) {
          await rm(outputDir, { recursive: true, force: true }).catch(() => {})
          throw this.editFailure(error)
        }
        // Cancellation can land while the renderer is finishing. Such a run
        // must neither attach the clips nor keep them on disk.
        if (signal?.aborted) {
          await rm(outputDir, { recursive: true, force: true }).catch(() => {})
          signal.throwIfAborted()
        }
        let preview
        try {
          preview = normalizeEditPreview(result)
        } catch (error) {
          await rm(outputDir, { recursive: true, force: true }).catch(() => {})
          throw this.editFailure(error)
        }
        // Evidence is internal to the renderer result and names aliases/ids,
        // never paths. The store resolves and re-checks it in its write queue.
        const proof = previewProofOf(result)
        try {
          const saved = await this.store.recordEditPreview(
            id, candidate.id, candidate.baseRevision, preview, outputDir, { proof, signal },
          )
          if (signal?.aborted) {
            // The record finished, but the run was cancelled before it could be
            // reported. Detach it so it cannot be previewed or adopted.
            await this.store.detachEditPreview(id, candidate.id).catch(() => {})
            await rm(outputDir, { recursive: true, force: true }).catch(() => {})
            signal.throwIfAborted()
          }
          return { candidate: saved, preview }
        } catch (error) {
          await rm(outputDir, { recursive: true, force: true }).catch(() => {})
          throw this.editFailure(error)
        }
      })
    })
  }

  editClip(request) {
    return this.scope.request(async (context) => {
      this.store.assertWorkspace(context)
      return this.store.readEditClip(request?.id, request?.candidateId, request?.side, MAX_EDIT_CLIP_BYTES)
    })
  }

  async applyEdit(request) {
    return this.scope.request(async (context) => {
      this.store.assertWorkspace(context)
      const id = request?.id
      this.assertEditIdle(id)
      let result
      try {
        result = await this.store.applyEdit(id, request?.expectedRevision, request?.candidateId)
      } catch (error) {
        throw this.editFailure(error)
      }
      return { ...result, plan: await this.planFor(id) }
    })
  }

  async discardEdit(request) {
    return this.scope.request(async (context) => {
      this.store.assertWorkspace(context)
      const id = request?.id
      this.assertEditIdle(id)
      try {
        return await this.store.discardEdit(id, request?.expectedRevision, request?.candidateId)
      } catch (error) {
        throw this.editFailure(error)
      }
    })
  }

  async undoEdit(request) {
    return this.scope.request(async (context) => {
      this.store.assertWorkspace(context)
      const id = request?.id
      this.assertEditIdle(id)
      let result
      try {
        result = await this.store.undoEdit(id, request?.expectedRevision, request?.undoId)
      } catch (error) {
        throw this.editFailure(error)
      }
      return { ...result, plan: await this.planFor(id) }
    })
  }

  /** Edits and production must not write the same episode at the same time. */
  assertEditIdle(id) {
    if (this.runs?.active?.(id)) {
      throw new EditError('这一期还有任务在运行，完成后再改稿。', 'EDIT_BUSY')
    }
  }

  /** Every edit mutation names the revision it saw; a missing number is refused. */
  editRevision(value) {
    const revision = Number(value)
    if (value === undefined || value === null || value === ''
      || !Number.isInteger(revision) || revision < 0) {
      throw new EditError('缺少当前版本号，请刷新后再改稿。', 'EDIT_REVISION_REQUIRED')
    }
    return revision
  }

  /** `undefined` = create-only, `null` = no candidate, an id = replace that one. */
  previousCandidateId(value) {
    if (value === undefined) return undefined
    if (value === null) return null
    const id = String(value)
    if (!UPLOAD_ID.test(id)) throw new EditError('改动标识无效。', 'INVALID_ID')
    return id
  }

  reuseVoiceCandidateId(value) {
    if (value === undefined || value === null || value === '') return null
    const id = String(value)
    if (!UPLOAD_ID.test(id)) throw new EditError('改动标识无效。', 'INVALID_ID')
    return id
  }

  /** Normalize an engine error into the wire-facing type. */
  editFailure(error) {
    if (error instanceof EditError) return error
    if (error?.name === 'EditError') return new EditError(error.message, error.code)
    return error
  }

  /** Production always uses the engine renderer; tests override this method on the instance. */
  async editPreviewRenderer() {
    let module
    try {
      module = await import('./engine/edit-preview.mjs')
    } catch {
      throw new EditError('预览引擎尚未就绪，暂时不能生成改动片段。', 'EDIT_PREVIEW_UNAVAILABLE')
    }
    if (typeof module?.renderEditPreview !== 'function') {
      throw new EditError('预览引擎没有导出 renderEditPreview。', 'EDIT_PREVIEW_UNAVAILABLE')
    }
    return module.renderEditPreview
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

  /**
   * Which browser automatic page recording would use, if any.
   *
   * The host's `scope.browser.status()` is the first answer (it is the same
   * browser the pack may drive on the owner's behalf); a local Chrome search is
   * only the fallback so a host without that seam can still record.
   */
  recordingEnvironment() {
    return this.scope.request(async () => {
      const browser = await this.recordingBrowser()
      return {
        available: Boolean(browser.executable),
        name: browser.name ?? null,
        source: browser.source,
        mode: 'cdp-viewport',
        maxSeconds: RECORD_LIMITS.maxSeconds,
        maxFps: RECORD_LIMITS.maxFps,
        defaultSeconds: RECORD_LIMITS.defaultSeconds,
        defaultFps: RECORD_LIMITS.defaultFps,
        reason: browser.executable ? null : browser.reason,
      }
    })
  }

  async recordingBrowser() {
    const status = await this.scope.browser?.status?.().catch(() => null)
    const chromium = status?.chromium
    if (chromium?.available && typeof chromium.executable === 'string' && chromium.executable) {
      return { executable: chromium.executable, name: chromium.name || 'Chrome', source: 'scope.browser' }
    }
    const local = findChromeExecutable()
    if (local) return { executable: local, name: 'Chrome', source: 'local' }
    return {
      executable: null,
      name: null,
      source: 'none',
      reason: '没有找到 Chrome/Chromium，自动录屏不可用。安装 Chrome，或用 LWB_CHROME_PATH 指定可执行文件。',
    }
  }

  /**
   * Record a loopback page's viewport and register it as this episode's asset.
   *
   * Validation happens before a run is created, so a remote URL or a bad
   * duration is a plain, immediate error rather than a failed job. The capture
   * itself is a background run: progress is visible, `cancelRun` aborts the
   * browser and leaves no media or ledger entry behind.
   */
  async startRecording(request) {
    const spec = normalizeRecordingRequest(request ?? {})
    return this.scope.request(async (context) => {
      this.store.assertWorkspace(context)
      const id = request?.id
      if (this.runs.active(id)) throw new AssetError('这一期已经有任务在跑。', 'RUN_BUSY')
      const project = await this.store.readProject(id)
      const browser = await this.recordingBrowser()
      if (!browser.executable) throw new RecordingError(browser.reason, 'RECORD_NO_BROWSER')
      const baseRevision = project.episode.revision
      return this.runs.start('record', id, ({ signal, progress }) => this.recordProject(id, spec, {
        signal, progress, chromePath: browser.executable, baseRevision,
      }))
    })
  }

  /** The operation behind `startRecording`: capture → register → analyze → ledger. */
  async recordProject(id, spec, { signal, progress, chromePath, baseRevision }) {
    progress({ phase: 'record', label: '打开本机页面并录制' })
    const workDir = join(this.store.episodeDir(id), 'build', 'recordings', randomUUID())
    let recorded
    try {
      recorded = await recordPage({ ...spec, workDir, chromePath, signal, onProgress: (update) => progress(update) })
    } catch (error) {
      await rm(workDir, { recursive: true, force: true }).catch(() => {})
      throw error
    }
    progress({ phase: 'register', label: '登记为素材并分析' })
    const fresh = await this.store.readProject(id)
    if (Number(fresh.episode.revision) !== Number(baseRevision)) {
      await rm(workDir, { recursive: true, force: true }).catch(() => {})
      throw new AssetError('录制期间这一期被修改了，这次录屏没有登记；请重新开始。', 'RECORD_STALE')
    }
    const mediaDir = join(fresh.dir, 'media')
    const name = await uniqueRecordingName(mediaDir, recordingFileName(new Date(recorded.endedAt)))
    let targetRel
    try {
      targetRel = await adoptRecording(recorded.file, mediaDir, name)
    } catch (error) {
      await rm(workDir, { recursive: true, force: true }).catch(() => {})
      throw new AssetError(`录屏已生成，但移入素材目录失败：${error?.message ?? error}`, 'RECORD_MOVE')
    }
    const alias = aliasForPath(targetRel, new Set(Object.keys(fresh.assets ?? {})))
    const stamp = new Date(recorded.endedAt)
    const title = spec.title || `自动录屏 ${String(stamp.getMonth() + 1).padStart(2, '0')}-${String(stamp.getDate()).padStart(2, '0')} ${String(stamp.getHours()).padStart(2, '0')}:${String(stamp.getMinutes()).padStart(2, '0')}`
    const origin = {
      kind: 'page-recording',
      mode: recorded.mode,
      url: recorded.url,
      recordedAt: recorded.endedAt,
      duration: recorded.duration,
      requestedSeconds: spec.seconds,
      fps: recorded.fps,
      width: recorded.width,
      height: recorded.height,
      frames: recorded.frames,
      sha256: recorded.sha256,
      browser: recorded.browser,
    }
    const assets = { ...(fresh.assets ?? {}), [alias]: { file: targetRel, title, marks: {}, origin } }
    try {
      await this.store.saveAssets(id, JSON.stringify(assets, null, 2), baseRevision)
    } catch (error) {
      await rm(join(fresh.dir, targetRel), { force: true }).catch(() => {})
      await rm(workDir, { recursive: true, force: true }).catch(() => {})
      if (error?.code === 'REVISION_CONFLICT') {
        throw new AssetError('录制期间这一期被修改了，这次录屏没有登记；请重新开始。', 'RECORD_STALE')
      }
      throw error
    }
    let analyzed
    try {
      analyzed = await this.analyzeEpisode({ id })
    } catch (error) {
      await rm(workDir, { recursive: true, force: true }).catch(() => {})
      throw new AssetError(`录屏已保存为素材，但分析失败：${error?.message ?? error}`, 'RECORD_ANALYZE')
    }
    await rm(workDir, { recursive: true, force: true }).catch(() => {})
    const info = analyzed.media?.[alias] ?? null
    const record = {
      id: recorded.id,
      alias,
      file: targetRel,
      title,
      url: recorded.url,
      mode: recorded.mode,
      width: recorded.width,
      height: recorded.height,
      fps: recorded.fps,
      frames: recorded.frames,
      requestedSeconds: spec.seconds,
      duration: recorded.duration,
      bytes: recorded.bytes,
      sha256: recorded.sha256,
      browser: recorded.browser,
      startedAt: recorded.startedAt,
      endedAt: recorded.endedAt,
      autoMarks: Object.keys(info?.autoMarks ?? {}).length,
      ...(info?.error ? { analyzeError: info.error } : {}),
    }
    await appendRecording(fresh.dir, record)
    return { recording: record, alias, autoMarks: record.autoMarks, analysisError: info?.error ?? null }
  }

  listRecordings(request) {
    return this.scope.request(async (context) => {
      this.store.assertWorkspace(context)
      return { recordings: await readRecordings(this.store.episodeDir(request?.id)) }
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
      const id = request?.id
      this.assertEditIdle(id)
      const project = await this.store.readProject(id)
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
      // Goes through the store queue so a staged edit and a manual upload can
      // never both decide the same sentence's sound for one revision.
      await this.store.saveVoice(id, row.stableId, bytes)
      return this.voiceView(project.dir, plan)
    })
  }

  deleteVoice(request) {
    return this.scope.request(async (context) => {
      this.store.assertWorkspace(context)
      const id = request?.id
      this.assertEditIdle(id)
      const project = await this.store.readProject(id)
      const plan = planProject(project)
      if (!plan.rows.some((item) => item.stableId === request?.stableId)) throw new AssetError('未知的句子编号。', 'VOICE_INPUT')
      await this.store.removeVoice(id, request?.stableId)
      return this.voiceView(project.dir, plan)
    })
  }

  voiceAccount() {
    return this.scope.request(async () => {
      const status = await this.scope.account.status('tts')
      const points = await this.voicePoints()
      return {
        authenticated: Boolean(status?.authenticated),
        configured: Boolean(status?.configured),
        accountBound: Boolean(status?.authenticated && accountUserId(status?.userId)),
        reason: status?.reason ?? null,
        points,
        minimumPoints: knownMinimumPoints(status?.minimumPoints),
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

  /** Read-only range preview persisted as a short-lived, single-use consent. */
  voiceQuote(request) {
    return this.scope.request(async (context) => {
      this.store.assertWorkspace(context)
      const id = request?.id
      // A live run may still be using its claimed quote (a run can outlast the
      // 3-minute window). Do not overwrite the approval file underneath it.
      if (this.runs.active(id)) {
        throw new AssetError('这一期已经有任务在跑；请等任务结束后再查看或确认配音范围。', 'RUN_BUSY')
      }
      const action = normalizeVoiceAction(request?.action)
      const project = await this.store.readProject(id)
      const plan = planProject(project)
      if (!plan.rows.length) throw new AssetError('还没有句子，先保存口播稿。', 'TTS_INPUT')
      const fingerprints = await readVoiceFingerprints(project.dir, plan.rows)
      const rows = rowsForVoiceAction(plan, action, fingerprints)
      if (rows.length === 0) {
        return { action, needed: false, quote: null }
      }
      const status = await this.scope.account.status('tts')
      const balance = await this.voicePoints()
      const model = this.voiceModel()
      const voice = normalizeVoiceSettings(DEFAULT_VOICE)
      const userId = status?.authenticated ? accountUserId(status.userId) : null
      const route = { provider: 'lwb', service: 'tts', model, userId }
      const quote = makeVoiceQuote({
        project: project.episode,
        action,
        rows,
        allRows: plan.rows,
        fingerprints,
        model,
        voice,
        route,
        service: status ?? {},
        balance,
      })
      // A quote is only a read-only range until it is claimed. Do not replace
      // one that a run is already using: the claim's file identity is how a
      // failed run and the UI agree on what happened.
      await withVoiceApproval(project.dir, async () => {
        const existing = await readVoiceQuote(project.dir)
        if (existing?.status === 'claimed' && Date.parse(existing.expiresAt) > Date.now()) {
          throw new VoiceApprovalError(
            '这次配音确认正在使用，暂时不能重新报价；请等任务结束或确认过期后再试。',
            'VOICE_APPROVAL_BUSY',
          )
        }
        await writeVoiceQuote(project.dir, quote)
      })
      return { action, needed: true, quote: publicVoiceQuote(quote) }
    })
  }

  /** The model this pack will use for LWB voice; bound into every confirmation. */
  voiceModel() {
    return process.env.LWB_REVIEW_FILM_TTS_MODEL?.trim() || TTS_MODEL
  }

  async voicePoints() {
    if (typeof this.scope.account?.points !== 'function') return null
    try {
      return knownPointsBalance(await this.scope.account.points())
    } catch {
      return null
    }
  }

  /**
   * Claim the displayed quote once. Everything the quote binds is re-read here:
   * the episode revision, exact sentences, route/model, account identity and
   * each existing WAV. A concurrent or repeated claim loses before any call.
   */
  async voiceClaimFor(id, action, input = {}) {
    const initial = await this.store.readProject(id)
    if (!planProject(initial).rows.length) throw new AssetError('还没有句子，先保存口播稿。', 'TTS_INPUT')
    return withVoiceApproval(initial.dir, async () => {
      const project = await this.store.readProject(id)
      const plan = planProject(project)
      if (!plan.rows.length) throw new AssetError('还没有句子，先保存口播稿。', 'TTS_INPUT')
      const fingerprints = await readVoiceFingerprints(project.dir, plan.rows)
      const rows = rowsForVoiceAction(plan, action, fingerprints)
      // A fill quote is unnecessary once every sentence is voiced; the caller
      // then continues fully locally.
      if (rows.length === 0 && action === 'fill') return null
      if (rows.length === 0) throw new AssetError('没有需要提交的句子。', 'VOICE_INPUT')
      const status = await this.scope.account.status('tts')
      const model = this.voiceModel()
      const voice = normalizeVoiceSettings(DEFAULT_VOICE)
      const userId = status?.authenticated ? accountUserId(status.userId) : null
      const route = { provider: 'lwb', service: 'tts', model, userId }
      const quote = await readVoiceQuote(project.dir)
      assertQuoteUsable(quote, {
        quoteId: input?.quoteId,
        expectedRevision: input?.expectedRevision,
        now: Date.now(),
      })
      if (quote.action !== action) {
        throw new VoiceApprovalError(
          `这次确认是「${VOICE_ACTIONS[quote.action]?.label ?? quote.action}」，不是当前操作；请重新确认。`,
          'VOICE_APPROVAL_ACTION',
        )
      }
      if (quote.blocked) throw new VoiceApprovalError(quote.blockReason || '当前不能使用 LWB 配音。', 'VOICE_APPROVAL_BLOCKED')
      if (quote.route?.provider !== 'lwb' || quote.route?.service !== 'tts') {
        throw new VoiceApprovalError('这次确认的配音服务路由无效；请重新查看范围后再确认。', 'VOICE_APPROVAL_ROUTE')
      }
      const mismatch = voiceMismatch(quote, voiceBindings({
        project: project.episode,
        action,
        rows,
        fingerprints,
        model,
        voice,
        route,
      }))
      if (mismatch) throw new VoiceApprovalError(mismatch, 'VOICE_APPROVAL_STALE')
      if (!status?.authenticated) throw new AssetError(status?.reason || '请先登录 LWB 账号。', 'TTS_ACCOUNT')
      if (!userId) {
        throw new AssetError(
          '无法确认当前登录的 LWB 账号身份，不能开配音服务；请重新登录并重新确认，或逐句上传本地 WAV。',
          'VOICE_ACCOUNT',
        )
      }
      if (!status?.configured) throw new AssetError(status?.reason || 'LWB 配音服务暂不可用。', 'TTS_UNAVAILABLE')
      // The quote may have been shown while the balance was healthy. Re-read
      // the real points field at confirmation; a null/empty field stays unknown
      // and does not by itself block, but a known zero or sub-minimum balance
      // is refused here, not only in the card.
      const balance = await this.voicePoints()
      const minimum = knownMinimumPoints(status.minimumPoints)
      if (Number.isFinite(balance) && balance <= 0) {
        throw new VoiceApprovalError(
          'LWB 积分余额已不足，不能提交配音；请先充值，或改为逐句上传本地 WAV。',
          'VOICE_APPROVAL_BALANCE',
        )
      }
      if (Number.isFinite(balance) && minimum !== null && balance < minimum) {
        throw new VoiceApprovalError(
          `LWB 积分不足：当前 ${balance}，配音服务至少需要 ${minimum}。请先充值，或改为逐句上传本地 WAV。`,
          'VOICE_APPROVAL_BALANCE',
        )
      }
      // Status, identity and points reads take time; the confirmation must
      // still be inside its 3-minute window and unused when it is claimed.
      assertQuoteUsable(quote, {
        quoteId: input?.quoteId,
        expectedRevision: input?.expectedRevision,
        now: Date.now(),
      })
      claimQuote(quote)
      await writeVoiceQuote(project.dir, quote)
      return { quote, dir: project.dir, project, plan, rows, fingerprints, status }
    })
  }

  /**
   * Open the TTS service only after re-checking the account the quote bound.
   * ATS `openService` also takes that user id, so a switched session cannot
   * spend from a different account even if the status call raced.
   */
  async voiceServiceFor(claim) {
    if (!claim?.quote || claim.quote.status !== 'claimed') {
      throw new AssetError('这次配音没有已确认的一次性范围，已停止。请重新查看范围并确认。', 'VOICE_APPROVAL_REQUIRED')
    }
    const bound = accountUserId(claim.quote.route?.userId)
    if (!bound) {
      throw new AssetError(
        '这次配音没有绑定可信的 LWB 账号身份，不能开配音服务；请重新登录并确认范围，或逐句上传本地 WAV。',
        'VOICE_ACCOUNT',
      )
    }
    if (claim.quote.route?.provider !== 'lwb' || claim.quote.route?.service !== 'tts') {
      throw new AssetError('这次确认的配音服务路由无效，已停止；请重新确认。', 'VOICE_APPROVAL_ROUTE')
    }
    const model = this.voiceModel()
    if (claim.quote.route?.model !== model) {
      throw new AssetError(
        `配音模型已从 ${claim.quote.route?.model || '未知'} 变为 ${model}，原确认不再适用；请重新确认。`,
        'VOICE_APPROVAL_STALE',
      )
    }
    const status = await this.scope.account.status('tts')
    if (!status?.authenticated) throw new AssetError(status?.reason || '请先登录 LWB 账号。', 'TTS_ACCOUNT')
    if (!status?.configured) throw new AssetError(status?.reason || 'LWB 配音服务暂不可用。', 'TTS_UNAVAILABLE')
    const current = accountUserId(status.userId)
    if (!current) {
      throw new AssetError(
        '无法确认当前登录的 LWB 账号身份，不能开配音服务；请重新登录并确认。',
        'VOICE_ACCOUNT',
      )
    }
    if (current !== bound) {
      throw new AssetError('登录的 LWB 账号已变化，原配音确认不再适用；请重新确认。', 'VOICE_ACCOUNT_CHANGED')
    }
    const balance = await this.voicePoints()
    const minimum = knownMinimumPoints(status.minimumPoints)
    if (Number.isFinite(balance) && (balance <= 0 || (minimum !== null && balance < minimum))) {
      throw new AssetError(
        'LWB 积分余额已不足，不能提交配音；请先充值后再重新确认。',
        'VOICE_APPROVAL_BALANCE',
      )
    }
    const service = await this.scope.account.open('tts', { userId: bound })
    if (accountUserId(service?.userId) !== bound) {
      throw new AssetError('配音服务打开的账号与确认不一致，已停止；请重新登录并确认。', 'VOICE_ACCOUNT_CHANGED')
    }
    return service
  }

  /**
   * Re-check one sentence immediately before submission and before it lands in
   * the episode. A manual upload after the quote makes both checks refuse; a
   * later recording is never overwritten by a stale synthesis.
   */
  voiceGuardFor(claim) {
    return async ({ row }) => {
      let record
      try {
        record = JSON.parse(await readFile(join(claim.dir, 'episode.json'), 'utf8'))
      } catch {
        throw new Error('无法读取作品版本，配音已停止；请重新确认。')
      }
      if (Number(record.revision) !== Number(claim.quote.project.revision)) {
        throw new Error(`作品在配音期间已更新到 r${record.revision}，本次配音已停止；请重新确认。`)
      }
      const [fingerprint] = await readVoiceFingerprints(claim.dir, [row])
      const expected = claim.quote.bindings?.existing?.find((entry) => entry.stableId === row.stableId)?.sha256 ?? null
      if (claim.quote.action === 'fill') {
        if (fingerprint.sha256) {
          throw new Error(`第 ${row.index} 句在确认后已有新录音，已保留它；请重新查看范围后再补配。`)
        }
      } else if (fingerprint.sha256 !== expected) {
        throw new Error(`第 ${row.index} 句的已有声音在确认后发生变化，已停止以免覆盖；请重新确认。`)
      }
    }
  }

  /**
   * Copy staged audio into the episode only after every guard passes. On a
   * failure it restores what this run replaced, unless a newer manual upload
   * has already taken the sentence over.
   */
  async commitProjectVoice(claim, stagedDir, signal) {
    // The same queue as saveVoice/removeVoice: a manual WAV that lands during
    // the final guards either makes the guards refuse or wins afterwards. It
    // can never be half-overwritten by a stale synthesis.
    return this.store.writes.run('review-film:store', async () => {
      signal?.throwIfAborted?.()
      const backupDir = join(stagedDir, '.backup')
      await mkdir(backupDir, { recursive: true, mode: 0o700 })
      const written = []
      try {
        for (const row of claim.rows) {
          signal?.throwIfAborted?.()
          const target = join(claim.dir, 'voice', `${row.stableId}.wav`)
          await this.voiceGuardFor(claim)({ row, target })
          const staged = await readFile(join(stagedDir, `${row.stableId}.wav`))
          let previous = null
          try {
            previous = await readFile(target)
          } catch (error) {
            if (error?.code !== 'ENOENT') throw error
          }
          if (previous) await writeFile(join(backupDir, `${row.stableId}.wav`), previous, { mode: 0o600 })
          if (claim.quote.action === 'fill') {
            try {
              await writeFile(target, staged, { mode: 0o600, flag: 'wx' })
            } catch (error) {
              if (error?.code === 'EEXIST') {
                throw new Error(`第 ${row.index} 句在配音期间已有新录音，已保留现有配音；请重新确认。`)
              }
              throw error
            }
          } else {
            await writeAtomic(target, staged)
          }
          written.push({ row, target, staged, hadPrevious: Boolean(previous) })
        }
        await clearVoiceWords(claim.dir, claim.rows.map((row) => row.stableId))
        return written
      } catch (error) {
        for (const item of written.reverse()) {
          try {
            const current = await readFile(item.target)
            if (!current.equals(item.staged)) continue
            const previous = await readFile(join(backupDir, `${item.row.stableId}.wav`)).catch(() => null)
            if (previous) await writeAtomic(item.target, previous)
            else await rm(item.target, { force: true })
          } catch { /* a competing manual upload wins */ }
        }
        throw error
      }
    })
  }

  /** Synthesize the first sentence only: a cheap way to verify login and billing. */
  testVoice(request) {
    return this.scope.request(async (context) => {
      this.store.assertWorkspace(context)
      const id = request?.id
      if (this.runs.active(id)) throw new AssetError('这一期已经有任务在跑。', 'RUN_BUSY')
      const project = await this.store.readProject(id)
      if (!planProject(project).rows.length) throw new AssetError('还没有句子，先保存口播稿。', 'TTS_INPUT')
      const claim = await this.voiceClaimFor(id, 'preview', {
        quoteId: request?.quoteId,
        expectedRevision: request?.expectedRevision,
      })
      const service = await this.voiceServiceFor(claim)
      const row = claim.rows[0]
      const dir = join(claim.dir, 'voice', '.smoke')
      const result = await synthesizeVoiceover({
        service,
        fetchImpl: this.scope.fetch,
        rows: [row],
        voice: claim.quote.voice,
        model: claim.quote.route.model,
        voiceDir: dir,
        cacheDir: join(claim.dir, 'voice', 'tts'),
        signal: this.scope.signal,
        pollMs: 1000,
      })
      if (result.errors.length > 0) throw new AssetError(result.errors[0].message, 'TTS_FAILED')
      const after = await this.store.readProject(id)
      if (planProject(after).rows[0]?.text !== row.text) {
        throw new AssetError('这一句在试听期间已改动，试听结果已作废；请重新确认。', 'VOICE_APPROVAL_STALE')
      }
      const bytes = await readFile(join(dir, `${row.stableId}.wav`))
      await finishVoiceQuote(claim.dir, claim.quote.id, 'consumed')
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
      const claim = await this.voiceClaimFor(id, 'full', {
        quoteId: request?.quoteId,
        expectedRevision: request?.expectedRevision,
      })
      return this.runs.start('voice', id, ({ signal, progress }) => this.synthesizeProject(id, { signal, progress, claim }))
    })
  }

  /**
   * One click after the storyboard is approved: voice (if missing) then cut.
   * Complete voice is entirely local. Missing voice sends only those sentences
   * and only after the one-shot consent that named exactly that range.
   */
  continueProduction(request) {
    return this.scope.request(async (context) => {
      this.store.assertWorkspace(context)
      const id = request?.id
      if (this.runs.active(id)) throw new AssetError('这一期已经有任务在跑。', 'RUN_BUSY')
      const project = await this.store.readProject(id)
      const plan = planProject(project)
      if (!plan.shots.length) throw new AssetError('分镜还没有确认。', 'PRODUCTION_NO_STORYBOARD')
      assertNumbersSourced(plan)
      const fingerprints = await readVoiceFingerprints(project.dir, plan.rows)
      const missing = rowsForVoiceAction(plan, 'fill', fingerprints)
      const localProduction = () => this.runs.start('production', id, async ({ signal, progress }) => {
        const current = await this.store.readProject(id)
        const currentPlan = planProject(current)
        const currentMissing = rowsForVoiceAction(currentPlan, 'fill', await readVoiceFingerprints(current.dir, currentPlan.rows))
        if (currentMissing.length > 0) {
          throw new AssetError(`还有 ${currentMissing.length} 句没有配音，未开始出片；请先在声音页补齐。`, 'VOICE_MISSING')
        }
        return this.produceProject(id, { signal, progress })
      })
      if (missing.length === 0) return localProduction()
      const claim = await this.voiceClaimFor(id, 'fill', {
        quoteId: request?.quoteId,
        expectedRevision: request?.expectedRevision,
      })
      if (!claim) return localProduction()
      return this.runs.start('production', id, async ({ signal, progress }) => {
        progress({ phase: 'voice', label: '生成缺失配音', missing: claim.rows.length })
        const voice = await this.synthesizeProject(id, { signal, progress, claim })
        if (voice.errors.length > 0) {
          throw new AssetError(`还有 ${voice.errors.length} 句配音失败：${voice.errors[0].message}`, 'VOICE_FAILED')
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

  /**
   * Synthesize only the rows named by a claimed quote. There is deliberately no
   * default row set: a missing claim fails before any service call.
   */
  async synthesizeProject(id, { signal, progress, claim }) {
    if (!claim?.quote || !claim.rows?.length) {
      throw new AssetError('这次配音没有一次性确认，已停止。请重新查看范围并确认。', 'VOICE_APPROVAL_REQUIRED')
    }
    const project = await this.store.readProject(id)
    const plan = planProject(project)
    if (!plan.shots.length) throw new AssetError('分镜还没有确认。', 'PRODUCTION_NO_STORYBOARD')
    assertNumbersSourced(plan)
    const fingerprints = await readVoiceFingerprints(project.dir, plan.rows)
    const rows = rowsForVoiceAction(plan, claim.quote.action, fingerprints)
    const expectedIds = claim.rows.map((row) => row.stableId)
    if (rows.length !== expectedIds.length || rows.some((row, index) => row.stableId !== expectedIds[index])) {
      throw new AssetError('配音范围在确认后已变化，已停止；请重新查看范围并确认。', 'VOICE_APPROVAL_STALE')
    }
    const mismatch = voiceMismatch(claim.quote, voiceBindings({
      project: project.episode,
      action: claim.quote.action,
      rows,
      fingerprints,
      model: claim.quote.route.model,
      voice: claim.quote.voice,
      route: claim.quote.route,
    }))
    if (mismatch) throw new AssetError(mismatch, 'VOICE_APPROVAL_STALE')
    const service = await this.voiceServiceFor(claim)
    const stagedDir = join(project.dir, 'voice', '.pending', claim.quote.id)
    await rm(stagedDir, { recursive: true, force: true })
    progress({ phase: 'voice', label: '生成配音', done: 0, total: rows.length })
    try {
      const result = await synthesizeVoiceover({
        service,
        fetchImpl: this.scope.fetch,
        rows,
        voice: claim.quote.voice,
        model: claim.quote.route.model,
        voiceDir: stagedDir,
        cacheDir: join(project.dir, 'voice', 'tts'),
        signal,
        onProgress: (update) => progress({ phase: 'voice', ...update }),
        assertTarget: this.voiceGuardFor(claim),
      })
      if (result.errors.length > 0) return { ...result, timeline: null }
      // The episode revision and the exact text read must still be the ones
      // that were confirmed; otherwise the staged audio is discarded.
      const after = await this.store.readProject(id)
      const afterPlan = planProject(after)
      if (Number(after.episode.revision) !== Number(claim.quote.project.revision)) {
        throw new AssetError(`作品在配音期间已更新到 r${after.episode.revision}，本次配音已作废；请重新确认。`, 'VOICE_APPROVAL_STALE')
      }
      const afterById = new Map(afterPlan.rows.map((row) => [row.stableId, row]))
      for (const row of claim.rows) {
        if (afterById.get(row.stableId)?.text !== row.text) {
          throw new AssetError('要朗读的文字在配音期间已变化，本次配音已作废；请重新确认。', 'VOICE_APPROVAL_STALE')
        }
      }
      await this.commitProjectVoice(claim, stagedDir, signal)
      const timeline = await buildVoiceTimeline({
        episodeDir: project.dir,
        rows: afterPlan.rows,
        episode: after.episode,
        signal,
      })
      await finishVoiceQuote(claim.dir, claim.quote.id, 'consumed')
      return { ...result, timeline }
    } finally {
      await rm(stagedDir, { recursive: true, force: true }).catch(() => {})
    }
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
  'linkFootage',
  'unlinkFootage',
  'saveStoryboard',
  'saveAssets',
  'saveNumbers',
  'analyzeEpisode',
  'episodeMedia',
  'recordingEnvironment',
  'startRecording',
  'listRecordings',
  'beginUpload',
  'putUpload',
  'finishUpload',
  'cancelUpload',
  'importLibrary',
  'auditLibrary',
  'updateEpisode',
  'editState',
  'stageEdit',
  'previewEdit',
  'editClip',
  'applyEdit',
  'discardEdit',
  'undoEdit',
  'plan',
  'factCheck',
  'library',
  'checkEnvironment',
  'voiceStatus',
  'voiceAccount',
  'voiceQuote',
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

/** One side of a rendered edit preview, in seconds. */
function editPreviewWindow(value, label) {
  if (!value || typeof value !== 'object') {
    throw new EditError(`预览引擎没有返回${label}片段的起止时间。`, 'EDIT_PREVIEW_RESULT')
  }
  const start = Number(value.start)
  const duration = Number(value.duration)
  if (!Number.isFinite(start) || start < 0 || !Number.isFinite(duration) || duration <= 0) {
    throw new EditError(`预览引擎返回的${label}片段时长无效。`, 'EDIT_PREVIEW_RESULT')
  }
  return { start, duration }
}

function normalizeEditPreview(result) {
  if (!result || typeof result !== 'object') {
    throw new EditError('预览引擎没有返回改动前后的片段。', 'EDIT_PREVIEW_RESULT')
  }
  return {
    before: editPreviewWindow(result.before, '改前'),
    after: editPreviewWindow(result.after, '改后'),
  }
}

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
