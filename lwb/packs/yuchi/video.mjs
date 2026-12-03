/**
 * A video job: one script in, one MP4 out, in stages that can each be retried.
 *
 * The shape is a small state machine on disk rather than one long call, because
 * every stage talks to something that can be slow or refuse:
 *
 * ```
 * voicing  → tts          → narration.mp3
 * subtitling → subtitle   → subtitles.srt
 * scaffold   → local      → the project shell, one writable file
 * writing    → her        → src/CreativeVideo.tsx
 * rendering  → local      → final.mp4
 * done / failed
 * ```
 *
 * Why so many steps instead of one `makeVideo()`: a turn has a deadline, and a
 * single call that speaks, transcribes, scaffolds and renders blows through it
 * on the first long script. Split, each step finishes in seconds or gives up
 * having done nothing — and a job that stopped halfway resumes from where it
 * stopped instead of paying for the narration twice.
 *
 * **The fish never runs the renderer.** Its own shell is cut at two minutes by
 * default; a one-minute 1080×1920 render is not. So rendering is queued in this
 * process, one at a time, and the fish polls for the result. Serialising is not
 * politeness: every project shares one `node_modules` and one browser cache, and
 * two Remotion processes on one cache corrupt each other.
 *
 * @module yuchi/video
 */

import { randomUUID } from 'node:crypto'
import { copyFile, mkdir, readFile, readdir, rename, stat, writeFile } from 'node:fs/promises'
import { join, relative } from 'node:path'

import { MediaError, readable } from './media-services.mjs'
import { inspectProject } from './preflight.mjs'
import {
  MAX_VIDEO_SECONDS, ORIENTATIONS, DEFAULT_ORIENTATION,
  PROTECTED_FILES, SKILL_REL, audioSeconds, buildTechnicalReport, compositionProps,
  encodingSettings, ensureSharedDeps, probe, renderStill, renderVideo, resolveRenderKit, scaffoldProject,
} from './video-project.mjs'
import { NARRATION_MAX_CHARS, narrate as narrateScript } from './video-speech.mjs'
import { alignSubtitles as alignWithService } from './video-subtitles.mjs'

/** Where a job's status is written; everything else is derived from it. */
const JOB_FILE = 'job.json'

/** The project shell lives hidden, so it never shows up as a produced file. */
const PROJECT_DIR = '.project'

/** What the page calls each stage. */
export const STAGE_WORDS = Object.freeze({
  voicing: '正在配音',
  subtitling: '正在对字幕',
  writing: '等她写画面',
  rendering: '正在渲染',
  done: '做好了',
  failed: '没做成',
})

const RUNNING = new Set(['voicing', 'subtitling', 'rendering'])

/** How many frames a self-check may ask for. */
const MAX_STILLS = 4

const ID = /^[a-z0-9][a-z0-9-]{6,40}$/u

function message(error) {
  return error instanceof Error && error.message ? error.message : String(error || '出错了。')
}

function text(value, label, max) {
  if (typeof value !== 'string') throw new MediaError(`${label}必须是文字。`, 'yuchi-video-input')
  const trimmed = value.trim()
  if (!trimmed) throw new MediaError(`${label}不能空着。`, 'yuchi-video-input')
  if (trimmed.length > max) throw new MediaError(`${label}太长了，最多 ${max} 字。`, 'yuchi-video-input')
  return trimmed
}

async function readJson(path) {
  try { return JSON.parse(await readFile(path, 'utf8')) } catch { return null }
}

async function exists(path) {
  try { await stat(path); return true } catch { return false }
}

export function blankJob() {
  return {
    schemaVersion: 1,
    id: null,
    title: '',
    /** `voicing` … `done`, or `failed` with a reason. */
    status: 'voicing',
    error: null,
    createdAt: null,
    updatedAt: null,
    orientation: DEFAULT_ORIENTATION,
    subtitleEnabled: true,
    durationSeconds: 0,
    visualBrief: '',
    narration: null,
    subtitles: null,
    /** Hashes of the shell files, so a later edit is caught rather than rendered. */
    protected: null,
    project: null,
    creativeFile: null,
    output: null,
    stills: [],
    qc: null,
    progress: '',
  }
}

/**
 * One pond's video jobs.
 *
 * Jobs are addressed by id and read off disk each time: the page polls them, the
 * fish polls them, and a render finishes in the background while nobody is
 * holding anything — three readers of one truth.
 */
export class VideoJobs {
  /**
   * @param {object} options
   * @param {object} options.scope - the pack scope.
   * @param {string} options.root - the pack workspace.
   * @param {() => object} options.storeOf - the store whose voice narrates, per fish id.
   * @param {string} [options.fishId] - whose voice; defaults to whatever `storeOf` answers.
   * @param {() => Date} [options.now] - clock, injectable for tests.
   */
  constructor({ scope, root, store, now = () => new Date(), kit, onDone, narrate = narrateScript, align = alignWithService, measure = audioSeconds } = {}) {
    this.scope = scope
    this.root = root
    this.store = store
    this.now = now
    this.kit = kit || null
    /** Told once a render settles, so the owner hears about it without asking. */
    this.onDone = onDone || null
    /**
     * The three things that need a network, a renderer or both.
     *
     * Injected so the state machine can be tested for what it is — which stage
     * follows which, and what a stage that gave up leaves behind — without a TTS
     * bill and without minutes of encoding. Production passes nothing.
     */
    this.narrate = narrate
    this.align = align
    this.measure = measure
    this.pending = Promise.resolve()
    /** Renders run one at a time; see the module note about the shared cache. */
    this.queue = Promise.resolve()
  }

  get dir() { return join(this.root, 'video') }

  jobDir(id) {
    if (typeof id !== 'string' || !ID.test(id)) throw new MediaError('找不到这支片子。', 'yuchi-video-missing')
    return join(this.dir, id)
  }

  /** The renderer, resolved once and cached: it is a filesystem search, not a call. */
  async renderKit() {
    this.kit ||= await resolveRenderKit()
    return this.kit
  }

  /* ------------------------------------------------------------- reading */

  async read(id) {
    const job = await readJson(join(this.jobDir(id), JOB_FILE))
    if (!job) throw new MediaError('找不到这支片子。', 'yuchi-video-missing')
    return job
  }

  /** Every job, newest first, for the page's list. */
  async list() {
    let names = []
    try { names = await readdir(this.dir) } catch { return [] }
    const jobs = []
    for (const name of names) {
      if (!ID.test(name)) continue
      const job = await readJson(join(this.dir, name, JOB_FILE))
      if (job) jobs.push(job)
    }
    return jobs.sort((left, right) => String(right.createdAt || '').localeCompare(String(left.createdAt || '')))
  }

  /**
   * Mark jobs a dead process left mid-render as failed.
   *
   * A render cannot outlive its process, so `rendering` with nobody rendering is
   * a lie that would block the retry forever — exactly the shape the task runner
   * already settles for its own runs.
   */
  async init() {
    for (const job of await this.list()) {
      if (!RUNNING.has(job.status)) continue
      // Narration and subtitles are resumable: only the render is unrecoverable.
      if (job.status !== 'rendering') continue
      await this.save({ ...job, status: 'failed', error: '工作台关掉的时候这次还没渲染完。', updatedAt: this.now().toISOString() })
    }
    return this
  }

  /** Merge a patch, atomically. Two writers never see a half-written job. */
  async save(job) {
    const dir = this.jobDir(job.id)
    await mkdir(dir, { recursive: true })
    const body = `${JSON.stringify(job, null, 2)}\n`
    const target = join(dir, JOB_FILE)
    const temporary = `${target}.tmp-${randomUUID()}`
    await writeFile(temporary, body, { encoding: 'utf8', mode: 0o600 })
    await rename(temporary, target)
    return job
  }

  async patch(id, changes) {
    const job = await this.read(id)
    return this.save({ ...job, ...changes, updatedAt: this.now().toISOString() })
  }

  /* ------------------------------------------------------------ creating */

  /**
   * Register a job and write the things a person can read.
   *
   * Fails here — not later — when the machine cannot render, because a script
   * that is written and then found unrenderable has already cost the narration.
   *
   * @param {{ title: string, script: string, visualBrief?: string, orientation?: string, subtitleEnabled?: boolean }} input
   */
  async create(input = {}) {
    const kit = await this.renderKit()
    if (!kit.ok) throw new MediaError(kit.reason, 'yuchi-video-unavailable')

    const title = text(input.title, '标题', 120)
    const script = text(input.script, '稿子', NARRATION_MAX_CHARS)
    const orientation = ORIENTATIONS.includes(input.orientation) ? input.orientation : DEFAULT_ORIENTATION
    const id = `v-${Date.now().toString(36)}-${randomUUID().slice(0, 4)}`
    const at = this.now().toISOString()
    const job = {
      ...blankJob(),
      id,
      title,
      orientation,
      subtitleEnabled: input.subtitleEnabled !== false,
      visualBrief: typeof input.visualBrief === 'string' ? input.visualBrief.trim().slice(0, 2_000) : '',
      status: 'voicing',
      createdAt: at,
      updatedAt: at,
      project: relative(this.root, join(this.jobDir(id), PROJECT_DIR)),
    }
    const dir = this.jobDir(id)
    await mkdir(dir, { recursive: true, mode: 0o700 })
    await writeFile(join(dir, 'script.md'), `# ${title}\n\n${script}\n`, { encoding: 'utf8', mode: 0o600 })
    await this.save(job)
    return job
  }

  /* ---------------------------------------------------------- advancing */

  /**
   * Carry a job as far as the next human-quality gate.
   *
   * `budgetMs` is not a timeout for the whole pipeline — it is the point at
   * which we stop *starting* a new stage. A stage already in flight is left to
   * finish or to fail on its own terms, so a budget stop always leaves the job in
   * a state that says honestly what is done.
   *
   * @returns {Promise<{ job: object, pending: boolean, pendingReason: string|null }>}
   */
  async advance(id, { signal, budgetMs = 90_000 } = {}) {
    const started = Date.now()
    let job = await this.read(id)
    const controller = new AbortController()
    const abort = (reason) => { if (!controller.signal.aborted) controller.abort(reason) }
    const timer = setTimeout(() => abort('budget'), Math.max(1_000, budgetMs))
    const linked = () => AbortSignal.any([controller.signal, ...(signal ? [signal] : [])])

    try {
      for (;;) {
        if (job.status === 'failed') return { job, pending: false, pendingReason: null }
        if (job.status === 'writing') return { job, pending: false, pendingReason: STAGE_WORDS.writing }
        if (job.status === 'done') return { job, pending: false, pendingReason: null }
        if (job.status === 'rendering') return { job, pending: false, pendingReason: STAGE_WORDS.rendering }
        if (Date.now() - started > budgetMs) {
          return { job, pending: true, pendingReason: '这一步还没跑完，过一会儿再问一次。' }
        }

        if (job.status === 'voicing') job = await this.voicing(job, linked())
        else if (job.status === 'subtitling') job = await this.subtitling(job, linked())
        else throw new MediaError(`这支片子卡在「${job.status}」，不知道下一步做什么。`, 'yuchi-video-state')
        if (job.error) return { job, pending: false, pendingReason: null }
      }
    } catch (error) {
      const budgetStop = controller.signal.aborted && controller.signal.reason === 'budget'
      if (budgetStop && !signal?.aborted) {
        return { job: await this.read(id), pending: true, pendingReason: '还没跑完，过一会儿再问一次。' }
      }
      if (signal?.aborted) {
        return { job: await this.read(id), pending: true, pendingReason: '被叫停了。' }
      }
      const failed = await this.patch(id, { status: 'failed', error: readable(error, '这一步没做成。') })
      return { job: failed, pending: false, pendingReason: null }
    } finally {
      clearTimeout(timer)
    }
  }

  /** Read the script out loud and measure it. */
  async voicing(job, signal) {
    const script = await readFile(join(this.jobDir(job.id), 'script.md'), 'utf8').catch(() => '')
    const body = script.replace(/^#\s.*\n+/u, '').trim()
    const narration = await this.narrate({ scope: this.scope, store: this.store, text: body, signal })
    if (!narration.ok) {
      if (signal.aborted) throw new MediaError('这一步还没跑完。', 'yuchi-video-budget')
      return this.patch(job.id, { status: 'failed', error: narration.reason || '配音没成。' })
    }
    const dir = this.jobDir(job.id)
    await writeFile(join(dir, 'narration.mp3'), narration.bytes, { mode: 0o600 })
    const kit = await this.renderKit()
    const seconds = await this.measure(kit, join(dir, 'narration.mp3'))
    // Measured, not guessed: this is the first moment anyone knows how long the
    // film will be, and the last moment refusing it costs only the narration.
    if (seconds > MAX_VIDEO_SECONDS) {
      return this.patch(job.id, {
        status: 'failed',
        error: `旁白有 ${Math.round(seconds)} 秒，超过 ${MAX_VIDEO_SECONDS} 秒的上限。把稿子压短再起一支。`,
        durationSeconds: Number(seconds.toFixed(2)),
      })
    }
    return this.patch(job.id, {
      status: 'subtitling',
      durationSeconds: Number(seconds.toFixed(2)),
      narration: { file: 'narration.mp3', bytes: narration.bytes.length, cached: Boolean(narration.cached), voiceMode: narration.voiceMode || null },
    })
  }

  /** Align, then build the project around the result. */
  async subtitling(job, signal) {
    const dir = this.jobDir(job.id)
    const audio = await readFile(join(dir, 'narration.mp3'))
    const script = (await readFile(join(dir, 'script.md'), 'utf8').catch(() => '')).replace(/^#\s.*\n+/u, '').trim()

    let timeline = { cues: [], srt: '' }
    let subtitleError = null
    if (job.subtitleEnabled) {
      try {
        timeline = await this.align({ scope: this.scope, bytes: audio, format: 'mp3', referenceText: script, signal })
        await writeFile(join(dir, 'subtitles.srt'), timeline.srt, { encoding: 'utf8', mode: 0o600 })
      } catch (error) {
        // A missing timeline degrades the film; it does not cancel it. Rendering
        // without subtitles is a worse video, a made-up timeline is a lying one.
        if (signal.aborted) throw new MediaError('这一步还没跑完。', 'yuchi-video-budget')
        subtitleError = readable(error, '字幕没对上。')
        timeline = { cues: [], srt: '' }
      }
    }

    const kit = await this.renderKit()
    const depsDir = await ensureSharedDeps(this.root, kit.nodeModules)
    const props = compositionProps({
      title: job.title,
      script,
      durationSeconds: job.durationSeconds,
      orientation: job.orientation,
      subtitleEnabled: Boolean(job.subtitleEnabled) && timeline.cues.length > 0,
      subtitles: timeline.cues,
      audioExtension: 'mp3',
    })
    const scaffolded = await scaffoldProject({
      projectDir: join(dir, PROJECT_DIR),
      depsDir,
      props,
      audio,
      audioExtension: 'mp3',
      subtitles: timeline,
      draft: { title: job.title, script, visualBrief: job.visualBrief, durationSeconds: job.durationSeconds, subtitles: timeline.cues.length },
    })
    return this.patch(job.id, {
      status: 'writing',
      subtitleEnabled: Boolean(job.subtitleEnabled) && timeline.cues.length > 0,
      subtitles: timeline.cues.length ? { file: 'subtitles.srt', cues: timeline.cues.length, error: null } : { file: null, cues: 0, error: subtitleError },
      protected: scaffolded.protected,
      creativeFile: relative(this.root, scaffolded.creativeFile),
      project: relative(this.root, join(dir, PROJECT_DIR)),
      output: relative(this.root, join(dir, 'final.mp4')),
    })
  }

  /* ------------------------------------------------------------- reading */

  /** Everything a caller needs to act: where to write, and how long the film is. */
  describe(job) {
    return {
      id: job.id,
      title: job.title,
      status: job.status,
      stage: STAGE_WORDS[job.status] || job.status,
      error: job.error,
      durationSeconds: job.durationSeconds,
      orientation: job.orientation,
      subtitleEnabled: job.subtitleEnabled,
      subtitleCues: job.subtitles?.cues || 0,
      subtitleError: job.subtitles?.error || null,
      project: job.project,
      creativeFile: job.creativeFile,
      skill: job.creativeFile ? `${job.project}/${SKILL_REL}` : null,
      output: job.output,
      stills: job.stills || [],
      qc: job.qc,
      bytes: job.qc?.bytes || null,
      finishedAt: job.finishedAt || null,
      progress: job.progress || '',
      updatedAt: job.updatedAt,
    }
  }

  /** The preflight verdict for the current project. */
  async check(id) {
    const job = await this.read(id)
    if (!job.project) throw new MediaError('这支片子还没到写画面的那一步。', 'yuchi-video-state')
    return inspectProject({
      projectDir: join(this.root, job.project),
      creativeFile: join(this.root, job.creativeFile),
      protected: job.protected,
    })
  }

  /**
   * Render a few frames so the author can look before paying for the film.
   *
   * Three points by default — opening, middle, closing — because those are the
   * three that fail differently: the opening shows whether the hook exists, the
   * middle whether the layout survives its own content, the closing whether the
   * film ends rather than stops.
   */
  async stills(id, { at } = {}) {
    const job = await this.read(id)
    if (!job.project) throw new MediaError('这支片子还没到写画面的那一步。', 'yuchi-video-state')
    const kit = await this.renderKit()
    const duration = Number(job.durationSeconds) || 0
    const wanted = Array.isArray(at) && at.length
      ? at.map(Number).filter((value) => Number.isFinite(value) && value >= 0 && value < duration).slice(0, MAX_STILLS)
      : [duration * 0.06, duration * 0.5, duration * 0.94]
    const points = wanted.length ? wanted : [duration * 0.5]

    const projectDir = join(this.root, job.project)
    const stillDir = join(this.jobDir(job.id), 'stills')
    await mkdir(stillDir, { recursive: true, mode: 0o700 })
    const frames = []
    for (const [index, seconds] of points.entries()) {
      const name = `frame-${String(index + 1).padStart(2, '0')}-${seconds.toFixed(1)}s.png`
      const rendered = await renderStill({ kit, projectDir, seconds, output: join('stills', `${name}.tmp`) })
      const target = join(stillDir, name)
      await copyFile(rendered, target)
      frames.push({ seconds: Number(seconds.toFixed(2)), file: relative(this.root, target) })
    }
    await this.patch(job.id, { stills: frames })
    return frames
  }

  /* ------------------------------------------------------------ rendering */

  /**
   * Queue the film. Returns as soon as it is queued — the fish has no business
   * waiting out a render inside a turn.
   */
  async render(id) {
    const job = await this.read(id)
    if (!job.project) throw new MediaError('这支片子还没到写画面的那一步。', 'yuchi-video-state')
    if (job.status === 'rendering') return { queued: false, job: this.describe(job) }
    if (job.status === 'done') return { queued: false, job: this.describe(job) }

    const inspection = await this.check(id)
    if (!inspection.passed) {
      return { queued: false, job: this.describe(job), failures: inspection.failures }
    }
    const next = await this.patch(id, { status: 'rendering', error: null, progress: '', qc: null })
    // Serialised: one renderer at a time, and a failed one must not poison the queue.
    this.queue = this.queue.catch(() => {}).then(() => this.#runRender(id))
    this.scope.background?.(this.queue.catch(() => {}))
    return { queued: true, job: this.describe(next) }
  }

  async #runRender(id) {
    const job = await this.read(id)
    const kit = await this.renderKit()
    const projectDir = join(this.root, job.project)
    const output = join(this.root, job.output)
    let lastWrite = 0
    try {
      await renderVideo({
        kit,
        projectDir,
        output,
        durationSeconds: job.durationSeconds,
        onProgress: (line) => {
          // Throttled hard: progress is a courtesy, and every write is a rename.
          if (Date.now() - lastWrite < 5_000) return
          lastWrite = Date.now()
          this.patch(id, { progress: line }).catch(() => {})
        },
      })
      const video = await probe(kit, output)
      const info = await stat(output)
      const qc = buildTechnicalReport({
        video,
        narrationSeconds: job.durationSeconds,
        subtitleEnabled: job.subtitleEnabled,
        cueCount: job.subtitles?.cues || 0,
        orientation: job.orientation,
      })
      const finished = await this.patch(id, {
        status: qc.passed ? 'done' : 'failed',
        error: qc.passed ? null : qc.issues.join(' '),
        progress: '',
        qc: { ...qc, bytes: info.size, encoding: encodingSettings(job.durationSeconds) },
        finishedAt: this.now().toISOString(),
      })
      this.#announce(finished)
    } catch (error) {
      const failed = await this.patch(id, {
        status: 'failed',
        error: readable(error, '渲染没成。'),
        progress: '',
        finishedAt: this.now().toISOString(),
      })
      this.#announce(failed)
    }
  }

  /**
   * Say a render settled — once, in the background, and never at the cost of the file.
   *
   * The render is the only stage nobody is waiting on inside a turn, so this is
   * the only way the owner ever hears it finished.
   */
  #announce(job) {
    if (!this.onDone) return
    const work = Promise.resolve().then(() => this.onDone(job)).catch(() => {})
    if (this.scope.background) this.scope.background(work)
    else work.catch(() => {})
  }
}

/** True when this path is the shell's own bookkeeping rather than a produced file. */
export function isVideoBookkeeping(name) {
  return PROTECTED_FILES.includes(String(name)) || name === JOB_FILE
}
