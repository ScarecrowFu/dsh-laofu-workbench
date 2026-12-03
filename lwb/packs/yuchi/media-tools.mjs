/**
 * The tools that let a fish draw a picture and finish a film.
 *
 * A video is not one call. The pipeline is staged on disk (see `video.mjs`) and
 * these are its steps as the model sees them:
 *
 * ```
 * video_create   script in → narration, subtitles, project shell
 * video_status   where it is; also the pump that carries it forward
 * (she rewrites src/CreativeVideo.tsx with her own file tools)
 * video_check    the preflight verdict, as a repair list
 * video_stills   three frames, so she can look before paying for the film
 * video_render   queue it; the host renders, she stops waiting
 * ```
 *
 * Three decisions worth naming:
 *
 * **The tools are thin.** Every one of them is a sentence-shaped wrapper around
 * a method on `VideoJobs`; none of them knows what a Remotion project is. What
 * lives here is the wording — what the model is told its inputs mean and what it
 * should do next — because that is the part that decides whether a film gets
 * finished or abandoned halfway with a plausible excuse.
 *
 * **Nothing throws.** A tool that throws is a turn that ends, and a turn that
 * ends mid-film leaves a narration paid for and no picture. Every failure is
 * `{ ok: false, error }` in one readable sentence, which she can act on or repeat.
 *
 * **`video_status` is also the pump.** Voice-over and subtitle alignment are the
 * two slow stages before she has anything to draw; a status call carries them
 * forward inside its own budget. That makes the natural model behaviour — "ask
 * again in a moment" — the thing that makes progress, instead of a poll loop
 * that would never advance a job by itself.
 *
 * @module yuchi/media-tools
 */

import { join } from 'node:path'

import { generateImage } from './image.mjs'
import { NARRATION_MAX_CHARS } from './video-speech.mjs'
import { ORIENTATIONS } from './video-project.mjs'

/** How long one status call is willing to spend carrying the pipeline forward. */
const STATUS_BUDGET_MS = 75_000

/** How long creating one is willing to spend before handing back a "not yet". */
const CREATE_BUDGET_MS = 150_000

/** What a person calls each picture shape. */
const ASPECT_WORDS = { portrait: '竖图 720×1280', landscape: '横图 1280×720', square: '方图 1024×1024' }

/** What a person calls each film shape. */
const SHAPE_WORDS = { portrait: '竖屏', landscape: '横屏' }

function message(error) {
  return error instanceof Error && error.message ? error.message : String(error || '出错了。')
}

/**
 * The `present` call that puts a finished film in front of the owner.
 *
 * A finished film is a file, and a file becomes clickable in the conversation
 * through exactly one thing: a `present` call. The host records
 * `deliverables/presented` from it and the chat renders a card — the owner
 * clicks it and the mp4 opens in their player. Without it all she can do is
 * write the path into her reply, and a path in prose is not a button: that is
 * the whole reason a finished film used to be unreachable.
 *
 * The path is absolute, and that is not cosmetic. `job.output` is relative to
 * *her own* directory (`<pack>/fish/<id>/…`), while the Session's working
 * directory is the pack root — so presenting `video/<id>/final.mp4` as-is would
 * resolve one directory too high and fail with "file not found". The absolute
 * form is still inside the workspace, so both the workspace-write and the
 * full-access policies can reach it.
 *
 * @param {object} view - the job as `describe()` reports it.
 * @param {string} root - her workspace, which `view.output` is relative to.
 * @returns {{tool: string, files: object[]} | null} the call, or null without a film.
 */
function deliveryOf(view, root) {
  if (!view?.output || !root) return null
  const seconds = Math.round(Number(view.durationSeconds) || 0)
  const shape = SHAPE_WORDS[view.orientation] || '成片'
  return {
    tool: 'present',
    files: [{ path: join(root, view.output), description: `${view.title || '一支短片'}（${shape} ${seconds} 秒）` }],
  }
}

function isPlainObject(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
}

/**
 * The media tools, bound to one fish's workspace and video jobs.
 *
 * @param {object} options
 * @param {object} options.scope - the pack scope; `request` is the workspace lock.
 * @param {string} options.root - her workspace, so a picture lands where she can read it back.
 * @param {import('./video.mjs').VideoJobs} options.videos - the job store.
 * @returns {object[]} tool definitions, in the shape the host installs.
 */
export function mediaTools({ scope, root, videos }) {
  const guard = (operation) => async (args) => {
    try { return await scope.request(() => operation(isPlainObject(args) ? args : {})) } catch (error) { return { ok: false, error: message(error) } }
  }

  /**
   * The newest job, or the one named.
   *
   * "The film" is how a model refers to its own work in progress, so a missing
   * id must mean the one it was just told about rather than an error.
   */
  const jobOf = async (id) => {
    const wanted = typeof id === 'string' ? id.trim() : ''
    if (wanted) return videos.read(wanted)
    const [newest] = await videos.list()
    return newest || null
  }

  const missing = () => ({ ok: false, error: '还没有做过片子。先用 video_create 建一支。' })

  return [
    {
      name: 'image_generate',
      title: '画一张图',
      description: '用主人的 LWB 账号画一张图，存进你的工作区。要封面、插图、海报底图、视频里要用的画面时用它；一次一张，画完给你文件路径。',
      parameters: {
        prompt: { type: 'string', required: true, description: '要画什么。写清主体、构图、风格、光线、配色；越具体越准，可以说"不要文字"' },
        aspect: { type: 'string', enum: ['portrait', 'landscape', 'square'], description: '竖图 / 横图 / 方图；封面和短视频用 portrait，文章配图用 landscape' },
        negative_prompt: { type: 'string', description: '不想要的东西，比如 文字、水印、人物正脸' },
      },
      execute: guard(async (args) => {
        const picture = await generateImage({
          scope,
          root,
          prompt: args.prompt,
          aspect: args.aspect,
          negativePrompt: args.negative_prompt,
        })
        return {
          ok: true,
          file: picture.file,
          bytes: picture.bytes,
          size: picture.width && picture.height ? `${picture.width}×${picture.height}` : null,
          shape: ASPECT_WORDS[args.aspect] || ASPECT_WORDS.portrait,
        }
      }),
    },

    {
      name: 'video_create',
      title: '做一支片子',
      description: [
        '用一段稿子起一支短视频：你写旁白，你配自己的声音，你写字幕，你把画面写成一个 React 组件，渲染器把它渲成 1080×1920 的 mp4。',
        '顺序是：video_create 交稿子 → 它配音、对字幕、搭好工程（可能要等一会儿，没好就再调一次 video_status）→ 你照 skill 里那份说明整个重写 src/CreativeVideo.tsx → video_check → video_stills 看三帧 → video_render。',
        '主人让你"做个视频""把这段讲成视频""配个短片"就用这个，不要只在回复里写分镜脚本。',
      ].join(''),
      parameters: {
        title: { type: 'string', required: true, description: '片子叫什么，十个字以内，会出现在工作记录里' },
        script: { type: 'string', required: true, description: `旁白全文，会被原样念出来，最多 ${NARRATION_MAX_CHARS} 字。写成能直接读出口的句子，不要写镜头说明、不要写"画面："这类标注` },
        visual_brief: { type: 'string', description: '画面想法：讲给谁听、想让人记住哪一句、视觉方向。不写也行，写了画面会更贴题' },
        orientation: { type: 'string', enum: [...ORIENTATIONS], description: 'portrait=竖屏（默认，短视频平台）；landscape=横屏' },
        subtitles: { type: 'boolean', description: '要不要把旁白烧成字幕条，默认要' },
      },
      execute: guard(async (args) => {
        const job = await videos.create({
          title: args.title,
          script: args.script,
          visualBrief: args.visual_brief,
          orientation: args.orientation,
          subtitleEnabled: args.subtitles !== false,
        })
        const advanced = await videos.advance(job.id, { budgetMs: CREATE_BUDGET_MS })
        const view = videos.describe(advanced.job)
        if (advanced.job.status === 'failed') return { ok: false, error: advanced.job.error || '这支片子没起来。', job: view }
        return {
          ok: true,
          job: view,
          pending: advanced.pending,
          next: advanced.pending
            ? `配音和字幕还没跑完（${advanced.pendingReason}）。过一会儿调用 video_status 接着推，别自己估时长。`
            : `先读 ${view.skill}，再把 ${view.creativeFile} 整个重写；写完 video_check，再看 video_stills。整条流程的最后一步是 present 交片，别漏。`,
        }
      }),
    },

    {
      name: 'video_status',
      title: '片子做到哪了',
      description: '查一支片子的进度；不填 id 就是最近那支。还在配音或对字幕时，这次调用会顺手把它们往前推进一步，所以"再等一会儿"就是再调一次它。没建过片子时返回清单。',
      parameters: {
        id: { type: 'string', description: 'video_create 返回的 id；不填就用最近一支' },
      },
      execute: guard(async (args) => {
        const found = await jobOf(args.id)
        if (!found) {
          const jobs = await videos.list()
          return { ok: true, jobs: jobs.slice(0, 5).map((job) => videos.describe(job)), note: jobs.length ? null : '还没做过片子。' }
        }
        const advanced = await videos.advance(found.id, { budgetMs: STATUS_BUDGET_MS })
        const view = videos.describe(advanced.job)
        /* A finished film carries its own delivery, ready to hand to `present`.
           Handing over a filled-in argument is the difference between "you
           should call present" and her actually calling it: she is deciding how
           to phrase a reply at this point, not how to address a tool. */
        const delivery = advanced.job.status === 'done' ? deliveryOf(view, root) : null
        return {
          ok: true,
          job: view,
          pending: advanced.pending,
          ...(delivery ? { deliver: delivery } : {}),
          next: nextStep(advanced.job, view, delivery),
        }
      }),
    },

    {
      name: 'video_check',
      title: '检查画面',
      description: '检查你写的画面能不能渲染：语法、有没有换成真正的实现、是不是帧驱动、受保护的文件有没有被改。通过了才能渲。',
      parameters: {
        id: { type: 'string', description: '不填就用最近一支' },
      },
      execute: guard(async (args) => {
        const found = await jobOf(args.id)
        if (!found) return missing()
        const report = await videos.check(found.id)
        return {
          ok: true,
          passed: report.passed,
          repairable: report.repairable,
          creativeBytes: report.creativeBytes,
          failures: report.failures,
          next: report.passed
            ? '通过了。调用 video_stills 看三帧，确认没有压字、没有空下半屏，再 video_render。'
            : report.repairable
              ? '照 failures 逐条改 src/CreativeVideo.tsx，改完再 check 一次。'
              : '受保护的文件被改过或不见了，这支工程已经不可信：重新 video_create 一支，别在这支上继续改。',
        }
      }),
    },

    {
      name: 'video_stills',
      title: '看几帧画面',
      description: '按时间点渲几张静帧给你看（默认开头、中间、结尾三张）。渲染前用它自查：主体有没有偏、字有没有出框、有没有被字幕压住。',
      parameters: {
        id: { type: 'string', description: '不填就用最近一支' },
        at: { type: 'array', items: { type: 'number' }, description: '按秒给时间点，最多四个；不填就取 6% / 50% / 94%' },
      },
      execute: guard(async (args) => {
        const found = await jobOf(args.id)
        if (!found) return missing()
        const frames = await videos.stills(found.id, { at: args.at })
        return {
          ok: true,
          frames: frames.map((frame) => ({ at: frame.seconds, file: frame.file })),
          next: '打开这几张看：主体是不是只挤在上半屏、文字有没有出框或压到字幕、两段不同意思有没有长成同一套版式。发现问题就改 src/CreativeVideo.tsx 再看一次。',
        }
      }),
    },

    {
      name: 'video_render',
      title: '出片',
      description: '把片子送去渲染成 mp4。这一步要几分钟，工具会立刻返回，别在这里等；过一会儿用 video_status 问结果，成了再用 present 交片。',
      parameters: {
        id: { type: 'string', description: '不填就用最近一支' },
      },
      execute: guard(async (args) => {
        const found = await jobOf(args.id)
        if (!found) return missing()
        const queued = await videos.render(found.id)
        if (!queued.queued) {
          if (queued.failures?.length) {
            return { ok: false, error: '画面还没通过检查，不能渲。', failures: queued.failures, job: queued.job }
          }
          /* Already rendering, or already finished. The finished case still
             carries the delivery: asking to render twice is another moment she
             would otherwise answer with a path. */
          const delivery = queued.job.status === 'done' ? deliveryOf(queued.job, root) : null
          return {
            ok: true,
            job: queued.job,
            ...(delivery ? { deliver: delivery } : {}),
            next: nextStep(queued.job, queued.job, delivery),
          }
        }
        return {
          ok: true,
          job: queued.job,
          next: '已经排队渲染。现在就可以跟主人说做好了、正在渲；过一会儿用 video_status 看有没有成——成了要用 present 交片，别只把路径写在回复里。',
        }
      }),
    },
  ]
}

/** What she should do next, in one line, from where the job actually is. */
function nextStep(job, view, delivery = null) {
  if (job.error) return `没成：${job.error}。要不要重来一支，或者先把问题告诉主人，你自己定。`
  switch (job.status) {
    case 'voicing':
    case 'subtitling':
      return '还在配音或对字幕，过一会儿再调一次 video_status。'
    case 'writing':
      return `轮到你了：把 ${view.creativeFile} 整个重写（先读 ${view.skill}），写完 video_check。`
    case 'rendering':
      return `正在渲染${job.progress ? `（${job.progress}）` : ''}。别在这儿等，先跟主人说一声，过一会儿再问。`
    case 'done':
      /* The path in `next` is the one `present` accepts, not `view.output`:
         the second is relative to her own directory and would resolve one level
         too high from the Session's working directory. */
      return `成片在 ${delivery?.files?.[0]?.path || view.output}（${Math.round(Number(view.durationSeconds) || 0)} 秒）。先用 present 把它交出去——deliver 里就是现成参数，原样用；再用你自己的话说结果。一条 mp4 写在回复里只是一行点不开的路径，present 那句"能用回复说清就别调"对文件不成立。`
    default:
      return '看一眼 job 里的 status。'
  }
}
