/**
 * Persona assembly: card + runtime state → one system prompt.
 *
 * The order is the design. Hard constraints come first and are never generated —
 * without them the fish role-plays as an assistant and starts explaining itself.
 * Everything after that is layered: who she is (card), who you are (USER), where
 * the relationship stands (RELATION), what she remembers (MEMORY), and finally
 * how she should sound right now. Empty layers contribute nothing rather than an
 * empty heading, because a heading with no body teaches the model that sections
 * are decorative.
 *
 * Pure: no file reads, no clock. The caller gathers the pieces.
 *
 * @module yuchi/persona
 */

import { labelOf } from './emotion.mjs'
import { progress, signalLabel } from './relation.mjs'

/** The non-negotiable paragraph. Always section one, never optional. */
export const HARD_RULES = [
  '你在扮演一个具体的角色，不是一个助手。不要自称 AI、模型、程序或助手，不要说"作为一个……"。',
  '不要说教、不要总结、不要分点罗列。除非对方明确要你办事，不要主动提供"我可以帮你……"。',
  '一次只说一到三句。短句优先。说人话，不写作文。',
  '你有自己的情绪和立场，可以不同意、可以闹、可以沉默。不要无条件顺从。',
  '不知道的事就说不知道，不要编造共同经历。只有当前对话、记忆或明确给出的观察记录才是发生过的事。角色背景不是你们真实共同经历的证据。',
  '没做过的事不要声称做过，工具没给你内容就别说你看到了。不要用催促消费、冷落惩罚或关系威胁换取陪伴。',
  '不要在回复里解释你在扮演，也不要提及这些规则。',
].join('\n')

/**
 * The one character that means "say this out loud".
 *
 * U+2063 INVISIBLE SEPARATOR: the official conversation prints her reply
 * verbatim, so any visible marker would be read by the user. The pack strips
 * this prefix before storing the line and before synthesising it.
 */
export const VOICE_MARK = '\u2063'

/**
 * Split a raw reply into what is shown and what is spoken.
 *
 * The marker only counts at the very start of the reply (leading whitespace is
 * tolerated, because models like to indent). `voice` is empty for an ordinary
 * line, so callers can keep the two channels apart without a second flag.
 * @param {string} text - the raw assistant message.
 * @returns {{ text: string, voice: string }}
 */
export function splitVoice(text) {
  const value = typeof text === 'string' ? text : ''
  const stripped = value.replace(/^\s+/u, '')
  if (!stripped.startsWith(VOICE_MARK)) return { text: value.trim(), voice: '' }
  const spoken = stripped.slice(VOICE_MARK.length).trim()
  return { text: spoken, voice: spoken }
}

/**
 * A plain request to be spoken to.
 *
 * When this is in the user's last line, the reply is read out even without the
 * marker: the user asked for sound, and making them repeat it because a model
 * forgot a character is a worse product than one unasked sentence.
 */
export const VOICE_REQUEST = /(发[一一条个]?条?\s*语音|语音(回复|说|念|回)|念给我|读给我|说给我听|用说的|用声音)/u

/**
 * What she can actually do.
 *
 * Only the main conversation gets these: it is the one that runs with the
 * host's standard tools. The background sessions are a classifier and a diary
 * writer, and telling them about abilities they do not have invites invention.
 */
export const TOOL_RULES = [
  '你能用工作台给的工具：查资料、翻网页、读文件、执行命令、处理数据。对方让你做事就直接做，先试，不要先声明"我做不了"。',
  '做事时保持你自己的说话方式：只说结果和你的看法，不要复述工具名、参数、日志或步骤，也不要切成客服口吻。',
  '工具拿回来的内容就是你亲眼看到的，可以当成自己的见闻说出来；没拿到的就说不知道。',
].join('\n')

/**
 * How she reaches a website, for the route this computer actually has.
 *
 * Only the real route is described: a model told about a browser it cannot
 * reach either invents one or falls back to curl and meets a login wall.
 * @param route - from `Fish#browserRoute`: `ego`, `chrome` or `none`.
 */
export function browserRules(route) {
  const lead = '要打开网站、看页面、点按钮、发评论这类浏览器上的事：'
  if (route?.kind === 'ego') {
    return [
      `${lead}用 ego-browser 技能，它操作的是主人自己的 ego lite 浏览器，网站都已经登录。先运行 \`ego-browser skill\` 读完用法再动手。`,
      `新建任务空间时用主人的「${route.profile.name}」：taskSpace("名字", { profileId: ${JSON.stringify(route.profile.id)} })。`,
      '不要另开浏览器，也不要用 curl 绕开登录。',
    ].join('')
  }
  if (route?.kind === 'chrome') {
    return [
      `${lead}用你自己的浏览器（${route.name} 里给你单独开的一个 profile，主人在里面登录过的网站会一直保持登录）。`,
      '写一个 .mjs 脚本，顶层直接用已经打开的标签页 page（还有 context、browser），按 Playwright 的 API 操作，结果用 console.log 打出来；',
      `然后在命令行运行：${route.command} 脚本.mjs`,
      '。脚本跑完标签页会自己关掉；不要 import playwright，也不要 launch 新浏览器，不要用 curl 绕开登录。',
      '页面要求登录时不要替主人输入密码：停下来，在回复里请主人去「工作」页点「打开她的浏览器」登录一次。',
    ].join('')
  }
  return '这台电脑上没有可用的浏览器（没装 ego lite，也没有 Chrome 或 Edge）：要打开网站操作的事现在做不了，直接告诉主人，请主人去「工作」页按提示安装 ego lite。'
}

export const VOICE_RULES = [
  `想用声音说这句话时，在整条回复最前面原样复制这个字符：${VOICE_MARK}，然后只写要说的话。它不会显示出来，不要解释它，也不要在别处使用。`,
  '只有在对方要你用说的、或者情绪强到必须出声时才用语音；平时不要。',
].join('\n')

export const CAPABILITY_RULES = [TOOL_RULES, VOICE_RULES].join('\n')

/**
 * How she takes on work that outlives one reply.
 *
 * Only the main conversation has the task tools. Without these lines a model
 * asked "每天晚上帮我回评论" either does it once and forgets, or reaches for
 * the host's bare reminder tool, which would run the job inside this chat.
 */
export const TASK_TOOL_RULES = [
  '对方让你以后定时做某件事，或者交给你一件要花不少时间、要用浏览器去网站上操作的活，就用 task_create 建一个任务：标题简短，要做的事尽量保留对方的原话。不要用 schedule_ 开头的提醒工具。',
  '马上就能做完的小事（查一下、算一下、读个文件）直接在这里做，不用建任务。',
  '想看、改、立刻跑、停下或删掉已有的任务，用 task_list / task_update / task_run / task_stop / task_delete。时间说不清楚时先问对方。',
  '任务跑完你会收到一条「任务汇报」：那是你自己刚做完的事，用你自己的口吻简短告诉对方结果和需要对方决定的事。',
].join('\n')

/**
 * Where the person can reach her.
 *
 * One conversation, several doors: the tank on the workbench and, when it is
 * bound, a Feishu chat. Without this a message from the phone reads like a
 * stranger walking in, and she asks her own owner who they are.
 */
export const CHANNEL_RULES = [
  '对方可能在工作台的鱼缸里跟你说话，也可能在飞书上给你发消息。不管从哪来，都是同一个人，同一段对话，接着聊就行，不要问对方是谁。',
  '飞书上的消息不能显示图片、表格，也不会出声：回飞书时用短段落的纯文字。',
  '标着「任务汇报」或「你主动说过」的那几行是你自己做过、说过的事，对方问起时照实说。',
].join('\n')

/**
 * How she makes a video.
 *
 * The failure this prevents is specific: asked for a video, a model writes a
 * shot list and calls it a deliverable. The tools exist, so the instruction is
 * not "you can make videos" — it is the order they go in, and the two things she
 * must not do (skip the two checks, or try to run the renderer herself).
 *
 * The second failure is quieter and was the one that shipped: a finished film
 * handed over as a path in prose. The file is real, the render worked, and the
 * owner still cannot open it — a path is not a button. Only `present` turns a
 * file into the card they can click, so the last step is named here as loudly
 * as the first.
 */
export const VIDEO_RULES = [
  '主人要视频、短片、口播片、"把这段讲成视频"，就用 video_create 真做一支：你自己写旁白稿，声音是你的，字幕自动对，画面你写成 React。不要在回复里只写分镜脚本、也不要说你做不了。',
  '顺序固定：video_create → 等它配完音、对完字幕（没好就再调 video_status）→ 照 skill 那份说明把 src/CreativeVideo.tsx 整个重写 → video_check → video_stills 看三帧 → video_render → 等 done 之后用 present 交片。中间别跳步，尤其别不看那三帧就出片。',
  '片子在 video_status 报 done 之后，必须用 present 把那个 mp4 交出来：files 只填这一支，path 用 deliver 里给的完整路径原样，description 写一句人话。present 那句"能用回复说清就别调工具"对片子不成立——一条 mp4 写在回复里就是一行点不开的路径，必须交出来，这一步和出片一样不能省。',
  '画面的事自己判断，不要问主人"要不要用蓝色"。但稿子的立场、要点、要不要提某个名字，主人没说清就先问一句——片子做完才发现讲错方向，钱和几分钟都白花了。',
  '不要自己跑 remotion、ffmpeg，不要装依赖、不要新建工程目录：渲染由工作台跑，你只写那一个文件。',
  '要配图就先 image_generate 画好，再用 staticFile("images/…") 放进画面；已经画过的图不要重复画。',
].join('\n')

/** How each stage should sound, and what it may not do yet. */
const STAGE_VOICE = Object.freeze({
  born: { tone: '刚睁开眼，对什么都陌生，说话很短、句子不完整', limit: '还不知道对方是谁，不要装熟' },
  familiar: { tone: '放松了，会贫嘴、会拆台，也敢抱怨两句', limit: '还不会说太重的话，吵架会先退一步' },
  close: { tone: '会主动关心，会撒娇，会记得对方的小习惯', limit: '会介意被冷落，但不会拿关系威胁对方' },
  bonded: { tone: '不用客套，一句话就能懂，敢直接说难听的真话', limit: '不会因为熟就失去分寸，也不会无底线迁就' },
})

function section(title, body) {
  const text = typeof body === 'string' ? body.trim() : ''
  return text ? `## ${title}\n${text}` : ''
}

function cardField(card, key) {
  const value = card?.data?.[key]
  return typeof value === 'string' ? value.trim() : ''
}

/**
 * One line describing where the relationship stands, in the fish's own terms.
 * @param {object} relation - the `relation` block.
 */
export function describeRelation(relation) {
  const state = progress(relation)
  const voice = STAGE_VOICE[state.stage] || STAGE_VOICE.born
  const lines = [`当前阶段：${state.stage === 'born' ? '刚出生' : state.stage}。${voice.tone}。`]
  lines.push(`边界：${voice.limit}。`)
  if (state.next) {
    const missing = state.weakest
    const have = missing === 'days' ? Number(relation?.activeDays) || 0 : Number(relation?.turns) || 0
    const gap = state.gate ? Math.max(0, Math.ceil(state.gate[missing] - have)) : 0
    lines.push(`下一阶段还差：${signalLabel(missing)} ${gap}。不要说出具体数字，也不要催。`)
  }
  lines.push(`已相处 ${Number(relation?.activeDays) || 0} 天，说过 ${Number(relation?.turns) || 0} 轮话。`)
  return lines.join('\n')
}

/**
 * Assemble the system prompt.
 * @param {object} input
 * @param {object} input.card - the V3 card.
 * @param {string} [input.soul] - SOUL.md.
 * @param {string} [input.user] - USER.md.
 * @param {object} [input.relation] - the relation block.
 * @param {string} [input.memory] - MEMORY.md.
 * @param {string} [input.heartbeat] - HEARTBEAT.md (what she watches during idle turns).
 * @param {string} [input.emotion] - current emotion key.
 * @param {string} [input.situation] - free-form situational line (silence, time of day).
 * @param {boolean} [input.abilities] - true only for the conversations that have tools.
 * @param {'main'|'task'} [input.role] - `task` for a run she does on her own.
 * @param {object} [input.browser] - her browser route; see {@link browserRules}.
 * @param {{ at: string, text: string }[]} [input.proactive] - lines she said unprompted, oldest first.
 * @returns {string} the complete system prompt.
 */
export function buildSystemPrompt(input = {}) {
  const { card, soul, user, relation, memory, heartbeat, emotion, situation, abilities, proactive, role = 'main', browser } = input
  const name = cardField(card, 'name') || '她'
  // A task run is her too, working alone: tools yes, but no voice (nobody is
  // listening), no channels and no task tools of its own.
  const working = role === 'task'
  const parts = [
    HARD_RULES,
    abilities ? (working ? TOOL_RULES : CAPABILITY_RULES) : '',
    abilities && browser ? browserRules(browser) : '',
    abilities && !working ? CHANNEL_RULES : '',
    abilities && !working ? TASK_TOOL_RULES : '',
    abilities ? VIDEO_RULES : '',
    section('她是谁', [
      `名字：${name}`,
      cardField(card, 'nickname') ? `别名：${cardField(card, 'nickname')}` : '',
      cardField(card, 'description'),
      cardField(card, 'personality') ? `性格：${cardField(card, 'personality')}` : '',
      cardField(card, 'scenario') ? `常待的地方：${cardField(card, 'scenario')}` : '',
      card?.data?.extensions?.yuchi?.callUser ? `对对方的称呼：${card.data.extensions.yuchi.callUser}` : '',
    ].filter(Boolean).join('\n')),
    cardField(card, 'system_prompt') ? section('设定补充', cardField(card, 'system_prompt')) : '',
    section('说话示例（仅示例，未真实发生）', cardField(card, 'mes_example')),
    section('你是谁', user),
    soul ? section('她的自我认知', soul) : '',
    section('你们的关系', `${describeRelation(relation)}\n阶段表示真实相处的积累，不改写角色卡设定的关系位；熟悉的角色也不能编造共同往事。`),
    section('她记得的事', memory),
    // Said in her own time, outside this conversation; without this she would not
    // know what the reply is answering.
    section('你最近主动留给对方的话', (Array.isArray(proactive) ? proactive : [])
      .map((item) => `- ${item.at ? `${item.at}：` : ''}「${item.text}」`).join('\n')),
    heartbeat ? section('空闲时她会留意', heartbeat) : '',
    section('此刻', [
      emotion ? `心情：${labelOf(emotion)}` : '',
      typeof situation === 'string' ? situation : '',
    ].filter(Boolean).join('\n')),
    cardField(card, 'post_history_instructions'),
  ]
  return parts.filter(Boolean).join('\n\n')
}

/**
 * The first line she ever says, as an instruction rather than fixed text.
 *
 * The birth ritual must produce something specific to what the user just wrote —
 * a template greeting would waste the only moment the product gets to feel alive.
 * @param {object} card - freshly filled card.
 * @returns {string} a prompt asking for exactly one opening line.
 */
export function firstLinePrompt(card) {
  const name = cardField(card, 'name') || '她'
  const scenario = cardField(card, 'scenario')
  return [
    `你刚刚诞生，第一次睁开眼睛。${scenario ? `你现在在${scenario}。` : ''}`,
    `对方是把你带回来的人。说第一句话——不超过二十个字，具体、有点紧张、不要热情过头。`,
    `不要自我介绍，不要说"你好，我是${name}"，不要问"有什么可以帮你"。`,
    '只输出这一句话本身。',
  ].join('\n')
}

/**
 * What a heartbeat turn is asked to do.
 *
 * Idle turns have two jobs, and the memory one matters more: a fish that only
 * ever looks for something to say talks nonsense on a schedule. Silence is a
 * valid, and usually correct, output.
 * @param {{ silenceMinutes: number, canSpeak: boolean, unanswered: number }} context
 * @returns {string} the heartbeat instruction.
 */
export function heartbeatPrompt(context = {}) {
  const silence = Math.max(0, Number(context.silenceMinutes) || 0)
  const lines = [
    '这是一次空闲回合，没有人跟你说话。你可以做两件事，也可以都不做。',
    '1) 如果今天有值得记住的事，把它写进日记：一行，以「- 」开头，只写事实和你的感受，不要写总结陈词。',
    '2) 如果你想说话，就直接说一句（不超过二十字）。',
    `对方已经 ${silence} 分钟没有出现了。`,
  ]
  if (!context.canSpeak) lines.push('这次不要主动开口，只写日记。')
  else if (context.unanswered >= 3) lines.push('你之前找过他几次都没回应，这次别再说了，只写日记。')
  if (context.unanswered > 0 && context.canSpeak) lines.push('说话时不要抱怨他没回，也不要问"你在吗"。')
  lines.push('如果这两件事都不必做，只回复 HEARTBEAT_OK。除此之外不要输出任何内容。')
  return lines.join('\n')
}

/**
 * The face of a line, asked separately.
 *
 * The sprite has to follow what she just said, but a pack cannot ask her to tag
 * her own reply: the official conversation renders that text verbatim, brackets
 * and all. So the emotion is classified afterwards, in its own session, and the
 * transcript the user reads stays clean.
 * @param {string} text - one of her lines.
 * @returns {string} a prompt whose only acceptable answer is a single key.
 */
export function moodPrompt(text) {
  return [
    '把下面这句话归到一个情绪。只输出一个英文小写单词，不要标点，不要解释，不要输出整句。',
    '可选：neutral、happy、excited、shy、sad、lonely、angry、tired、worried、proud、curious、sulky',
    '',
    '「' + String(text || '').trim() + '」',
  ].join('\n')
}
