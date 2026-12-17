/**
 * One copy in, six platform-ready copies out.
 *
 * A person writes the title, the body and a few tags once. Every console wants
 * something slightly different — 30 characters here, five hashtags there, a
 * 10-character hook with no title box at all — and asking the user to retype it
 * six times is the part of this product that was wrong. This module produces
 * the six versions, says what it changed, and never publishes anything.
 *
 * Two paths: `adaptByRules` is deterministic and always available; the model
 * path uses a tool-less pack session and is clamped by the same rules, so a
 * creative answer can never exceed a platform's limit.
 */
import { createUserMessage } from '@deepseek-ai/dsh-llm'
import {
  PLATFORM_ORDER, PLATFORMS, lengthOf, platformTitle, platformDescription, platformHashtags,
} from './auto-publish-constraints.mjs'

const PACK_MESSAGE_SOURCE = Object.freeze({ kind: 'lwb' })
const TURN_END_ATTEMPTS = 20

/** Sentence-ish boundary: after one of these, cutting reads like an edit, not a truncation. */
const SENTENCE_END = /[。！？；.!?;]/u

/**
 * Cut to `max` characters without leaving half a word or a dangling comma.
 * Prefers a sentence end in the last 40%, then a comma, then a hard cut.
 */
export function clipText(value, max) {
  const text = String(value == null ? '' : value).trim()
  if (!max || lengthOf(text) <= max) return { text, clipped: false }
  const chars = [...text]
  const head = chars.slice(0, max)
  const window = Math.max(0, Math.floor(max * 0.6))
  for (let index = head.length - 1; index >= window; index -= 1) {
    if (SENTENCE_END.test(head[index])) return { text: head.slice(0, index + 1).join(''), clipped: true }
  }
  for (let index = head.length - 1; index >= window; index -= 1) {
    if (/[，,、：:]/u.test(head[index])) return { text: head.slice(0, index).join(''), clipped: true }
  }
  return { text: head.join('').trimEnd(), clipped: true }
}

/** 抖音 wants the title to end with punctuation, or the list view runs it into the body. */
function withTerminalPunctuation(title) {
  const value = String(title || '').trim()
  if (!value) return value
  return /[。？！?!.…]$/u.test(value) ? value : `${value}。`
}

function tagToHashtag(tag) {
  const clean = String(tag || '').trim().replace(/^#+/u, '')
  return clean ? `#${clean}` : ''
}

function uniqueList(items, max) {
  const out = []
  for (const item of items) {
    const clean = String(item || '').trim()
    if (!clean || out.includes(clean)) continue
    out.push(clean)
    if (out.length >= max) break
  }
  return out
}

/**
 * Deterministic adaptation. This is the floor: even with no model configured,
 * a task still becomes six compliant inputs and tells the user what changed.
 *
 * @param task - the stored task.
 * @param accounts - account defaults, used to fill 归档 / 分区 / 课程.
 * @returns `{ platforms, notes }` where platforms is a patch, not the whole task.
 */
export function adaptByRules(task, accounts = { defaults: {} }) {
  const initial = Object.fromEntries(PLATFORM_ORDER.map(id => {
    const current = task.platforms?.[id] || {}
    if (current.locked || !task.adapt?.at) return [id, current]
    return [id, { ...current, title: '', description: '', hashtags: [], tags: [] }]
  }))
  const contract = {
    title: task.copy?.title || '',
    description: task.copy?.description || '',
    tags: task.copy?.tags || [],
    hashtags: task.copy?.hashtags || [],
    covers: task.covers || {},
    platforms: initial,
  }
  const platforms = {}
  const notes = {}

  for (const platform of PLATFORM_ORDER) {
    const rule = PLATFORMS[platform]
    const current = initial[platform]
    const say = (line) => { (notes[platform] = notes[platform] || []).push(line) }
    const patch = {}

    if (current.locked) {
      platforms[platform] = {}
      say('沿用已确认的平台专稿')
      continue
    }

    // Title: clamp. 抖音 also wants it to end with punctuation, which must be
    // paid for out of the same budget — otherwise "裁到 30 字" becomes 31.
    const baseTitle = platformTitle(contract, platform) || contract.title || ''
    let title = baseTitle
    if (rule.titleLabel) {
      const needsStop = platform === 'douyin' && baseTitle && !/[。？！?!.…]$/u.test(baseTitle.trim())
      const cut = clipText(baseTitle, needsStop && rule.titleMax ? rule.titleMax - 1 : rule.titleMax)
      title = needsStop ? withTerminalPunctuation(cut.text) : cut.text
      if (cut.clipped) say(`标题裁到 ${lengthOf(title)} 字（${rule.name}上限 ${rule.titleMax}）`)
      if (needsStop) say('标题末尾补了句号，否则会和描述连成一行')
    } else {
      // No title box: the platform shows the body, so the title rides in its first line.
      title = ''
    }
    patch.title = title

    // Body: clamp to the platform's own ceiling.
    let description = platformDescription(contract, platform)
    // 视频号 has no title field and its driver does not prepend one; 快手's driver
    // composes 「title + body」 itself, so only 视频号 needs the first line here.
    if (platform === 'wechat' && rule.titleInFirstLine) {
      const first = clipText(baseTitle, 60).text
      if (first && description.split('\n')[0] !== first) description = `${first}\n\n${description}`.trim()
      say('视频号没有标题框，标题写进了正文第一行')
    }
    if (rule.descriptionMax) {
      const cut = clipText(description, rule.descriptionMax)
      description = cut.text
      if (cut.clipped) say(`正文裁到 ${lengthOf(description)} 字（${rule.name}上限 ${rule.descriptionMax}）`)
    }
    patch.description = description

    // Hashtags / tags: fill up to the platform's cap from the task's own tags.
    const wantsTags = platform === 'bilibili'
    const existing = wantsTags ? (current.tags?.length ? current.tags : contract.tags) : platformHashtags(contract, platform)
    const pool = wantsTags
      ? contract.tags
      : uniqueList([...contract.hashtags, ...contract.tags.map(tagToHashtag)], 60)
    const cap = rule.hashtagRule?.max || 10
    const filled = uniqueList([...existing, ...pool], cap)
    if (platform === 'kuaishou' || platform === 'wechat') {
      const overhead = lengthOf(filled.join(' ')) + (platform === 'kuaishou' ? lengthOf(contract.title) + 4 : 2)
      const budget = Math.max(1, rule.descriptionMax - overhead)
      const body = description.replace(/(?:^|\n)\s*(?:#[^\s#]+\s*)+$/u, '').trim()
      patch.description = clipText(body, budget).text
      if (patch.description !== description) say('已为标题和话题预留字数')
    }
    if (wantsTags) patch.tags = filled
    else patch.hashtags = filled
    // YouTube has no tag cap worth reporting (60), so "凑到 5 个" there would be noise.
    if (filled.length > existing.length && platform !== 'youtube') {
      say(`补了 ${filled.length - existing.length} 个${wantsTags ? '标签' : '话题'}，凑到 ${filled.length} 个`)
    }

    // 视频号's hook is its own 10 characters, and it is the only title-like field.
    if (rule.shortTitle) {
      const seed = String(current.shortTitle || '').trim()
      if (!seed) {
        const hook = clipText(platformTitle(contract, 'wechat') || contract.title, rule.shortTitle.max).text
        patch.shortTitle = hook
        say(`没有短标题，从标题里取了「${hook}」`)
      } else if (lengthOf(seed) > rule.shortTitle.max) {
        patch.shortTitle = clipText(seed, rule.shortTitle.max).text
        say(`短标题裁到 ${rule.shortTitle.max} 字`)
      }
    }

    // Fill the account-level defaults the task left empty.
    const defaults = accounts.defaults?.[platform] || {}
    for (const key of Object.keys(rule.defaults)) {
      if (patch[key] !== undefined) continue
      const value = current[key]
      if ((value === undefined || value === null || value === '') && defaults[key]) {
        patch[key] = defaults[key]
        if (typeof defaults[key] === 'string') say(`用了账号默认的「${defaults[key]}」`)
      }
    }

    platforms[platform] = patch
  }

  return { platforms, notes }
}

/** Merge a patch into the stored per-platform records, keeping user overrides. */
export function mergeAdaptation(task, patch) {
  const next = { ...task, platforms: { ...task.platforms } }
  for (const platform of PLATFORM_ORDER) {
    if (!patch.platforms?.[platform]) continue
    next.platforms[platform] = { ...next.platforms[platform], ...patch.platforms[platform] }
  }
  return next
}

/* ------------------------------------------------------------------- model */

const SYSTEM_PROMPT = `你是短视频发布文案适配助手。用户会给你一份基础文案（标题、正文、标签、话题）和六个平台各自的规则。
你的任务是把这一份文案，改写成六个平台可以直接发布的样子，并说明你改了什么。

规则：
- 不许编造事实。用户没写的内容不要凭空补。
- 每个平台的标题不得超过它自己的字数上限；没有标题框的平台（视频号、快手）标题留空，标题会写进正文第一行。
- 话题/标签数量不得超过上限；不够时可以用户给的标签补，但只能补用户本来就有的词。
- 抖音标题结尾要有标点。
- 视频号另给一个 6–10 字的短标题，是钩子，不是标题的缩写。
- 只输出一个 JSON 对象，不要代码块，不要解释。`

function limitsByPlatform() {
  return PLATFORM_ORDER.map((platform) => {
    const rule = PLATFORMS[platform]
    return {
      platform,
      name: rule.name,
      titleMax: rule.titleMax,
      descriptionMax: rule.descriptionMax,
      hashtagMax: rule.hashtagRule?.max ?? null,
      shortTitle: rule.shortTitle || null,
      titleInFirstLine: rule.titleInFirstLine,
    }
  })
}

export function buildAdaptPrompt(task) {
  const payload = {
    copy: {
      title: task.copy?.title || '',
      description: task.copy?.description || '',
      tags: task.copy?.tags || [],
      hashtags: task.copy?.hashtags || [],
    },
    platforms: limitsByPlatform(),
    schema: {
      youtube: { title: 'string', description: 'string', hashtags: ['#…'] },
      douyin: { title: 'string', description: 'string', hashtags: ['#…'] },
      bilibili: { title: 'string', description: 'string', tags: ['不带 # 的词'] },
      wechat: { description: 'string（第一行是标题）', shortTitle: 'string（6-10 字）', hashtags: ['#…'] },
      xiaohongshu: { title: 'string', description: 'string', hashtags: ['#…'] },
      kuaishou: { description: 'string（仅正文，驱动会另加标题）', hashtags: ['#…'] },
    },
  }
  return `请按下面的输入完成适配，输出一个 JSON 对象，键是六个平台 id，值符合 schema。\n\n${JSON.stringify(payload, null, 2)}`
}

/** Pull the first JSON object out of a model answer; tolerate a stray code fence. */
export function parseAdaptAnswer(text) {
  const raw = String(text || '').replace(/^```(?:json)?/gmu, '').replace(/```$/gmu, '').trim()
  const start = raw.indexOf('{')
  const end = raw.lastIndexOf('}')
  if (start < 0 || end <= start) throw new Error('适配结果不是 JSON。')
  const value = JSON.parse(raw.slice(start, end + 1))
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('适配结果不是对象。')
  return value
}

function messageText(content) {
  if (typeof content === 'string') return content.trim()
  if (!Array.isArray(content)) return ''
  return content
    .filter((item) => typeof item === 'string' || !item?.type || item.type === 'text')
    .map((item) => (typeof item === 'string' ? item : item?.text || ''))
    .join('')
    .trim()
}

function lastAssistantText(captured) {
  const last = captured.messages[captured.messages.length - 1]
  return messageText(last)
}

function lastTurnEnd(captured, boundary) {
  return captured.ends.findLast((event) => Number(event?.seq) >= boundary) || null
}

async function runTurn(agent, text, captured) {
  const boundary = Number(agent.session?.seq) || 0
  agent.followup(createUserMessage({ content: [{ type: 'text', text }], source: PACK_MESSAGE_SOURCE }))
  await agent.whenIdle()
  let end = lastTurnEnd(captured, boundary)
  for (let attempt = 0; !end && attempt < TURN_END_ATTEMPTS; attempt += 1) {
    await new Promise((resolvePromise) => setTimeout(resolvePromise, 0))
    end = lastTurnEnd(captured, boundary)
  }
  if (end) {
    const reason = end?.data?.reason?.kind ?? 'unknown'
    if (reason !== 'completed') throw new Error(`适配没有正常结束（${reason}）。`)
  }
}

/**
 * Build the pack's adapter. The model path is optional: any failure falls back
 * to the rules, and the task records which one produced the text.
 *
 * @param ctx - the pack's Cordis context.
 * @param packId - capability pack id.
 */
export function createAdapter({ ctx, packId }) {
  return async function adapt(task, { signal } = {}) {
    const scope = ctx?.lwbPackServices?.forPack?.(packId)
    const rules = adaptByRules(task, ctx?.autoPublishStore?.getAccounts?.())
    if (!scope || typeof scope.withAgent !== 'function' || typeof ctx?.on !== 'function') return { ...rules, source: 'rules' }
    const captured = { messages: [], ends: [] }
    let childSessionId = null
    const observe = (session, event) => {
      if (!childSessionId || session?.id !== childSessionId) return
      if (event?.type === 'assistant/message') captured.messages.push(event.data?.message?.content ?? [])
      else if (event?.type === 'turn/end') captured.ends.push(event)
    }
    const disposeObserver = ctx.on('session/event', observe, { global: true })
    try {
      const answer = await scope.withAgent(async (agent) => {
        childSessionId = String(agent.id)
        await runTurn(agent, buildAdaptPrompt(task), captured)
        return lastAssistantText(captured)
      }, signal || scope.signal, { policy: { system: SYSTEM_PROMPT, tools: 'none' } })
      const parsed = parseAdaptAnswer(answer)
      // The model's answer goes through the same clamps: it may phrase things
      // better, but it cannot exceed a platform's limit.
      const merged = rules
      for (const platform of PLATFORM_ORDER) {
        const own = parsed[platform]
        if (task.platforms[platform]?.locked || !own || typeof own !== 'object') continue
        const rule = PLATFORMS[platform]
        if (rule.titleLabel && typeof own.title === 'string' && own.title.trim()) {
          merged.platforms[platform].title = clipText(own.title, rule.titleMax).text
        }
        if (typeof own.description === 'string' && own.description.trim()) {
          merged.platforms[platform].description = clipText(own.description, rule.descriptionMax).text
        }
        const tags = Array.isArray(own.tags) ? own.tags.filter((item) => typeof item === 'string') : null
        const hashtags = Array.isArray(own.hashtags) ? own.hashtags.filter((item) => typeof item === 'string') : null
        if (platform === 'bilibili' && tags) merged.platforms[platform].tags = uniqueList(tags, rule.hashtagRule.max)
        else if (hashtags) merged.platforms[platform].hashtags = uniqueList(hashtags.map(tagToHashtag), rule.hashtagRule.max)
        if (rule.shortTitle && typeof own.shortTitle === 'string' && own.shortTitle.trim()) {
          merged.platforms[platform].shortTitle = clipText(own.shortTitle, rule.shortTitle.max).text
        }
      }
      const normalized = adaptByRules({ ...mergeAdaptation(task, merged), adapt: { at: null } })
      for (const id of PLATFORM_ORDER) {
        if (task.platforms[id]?.locked) continue
        const row = normalized.platforms[id]
        normalized.notes[id] = [
          row.title && row.title !== task.copy.title && '标题已调整',
          row.description !== task.copy.description && '正文已调整',
          JSON.stringify(row.tags ?? row.hashtags) !== JSON.stringify(row.tags ? task.copy.tags : task.copy.hashtags) && '标签或话题已调整',
        ].filter(Boolean)
      }
      return { ...normalized, source: 'model' }
    } catch {
      // No model configured, model error, or an unusable answer: the rules are
      // still a complete result, so a task never blocks on this.
      return { ...rules, source: 'rules' }
    } finally {
      disposeObserver()
    }
  }
}