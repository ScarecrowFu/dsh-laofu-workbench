// Local creator accounts and evidence-based history learning for the studio.
//
// A creator is a local preference profile, never a platform identity: it stores
// a name, audience, style and the accounts the user expects to publish with. It
// deliberately has no credentials, cookies or verification state.
//
// History learning is deterministic and local-only. The caller passes text the
// user explicitly picked in this browser; nothing is read from a server path,
// no model is called, no Skill is executed and raw text is never persisted.
// Suggestions carry the derived habit, its evidence and how many documents
// supported it, so the user can preview the source count before adopting.
import { randomUUID } from 'node:crypto'

export const CREATOR_MAX = 12
export const CREATOR_NAME_MAX = 60
export const CREATOR_AUDIENCE_MAX = 300
export const CREATOR_STYLE_MAX = 500
export const CREATOR_CHANNELS_MAX = 8
export const CREATOR_CHANNEL_PLATFORM_MAX = 40
export const CREATOR_CHANNEL_EXPECTED_MAX = 120

export const LIBRARY_MIN_SOURCES = 2
export const LIBRARY_MAX_SOURCES = 20
export const LIBRARY_MAX_SOURCE_CHARS = 120_000
export const LIBRARY_MAX_TOTAL_CHARS = 400_000
export const LIBRARY_MIN_SOURCE_CHARS = 20
export const LIBRARY_SUGGESTION_MAX = 40
export const LIBRARY_IMPORT_MAX = 20

export const SUGGESTION_KINDS = Object.freeze(['style', 'structure', 'topic'])
export const SUGGESTION_STATUSES = Object.freeze(['suggested', 'adopted', 'ignored'])

function text(value, max = 200) {
  return typeof value === 'string' ? value.trim().slice(0, max) : ''
}

function integer(value, min = 0, max = Number.MAX_SAFE_INTEGER) {
  const n = Number(value)
  if (!Number.isFinite(n)) return min
  return Math.min(max, Math.max(min, Math.trunc(n)))
}

export function normalizeChannels(raw) {
  const out = []
  const seen = new Set()
  for (const item of Array.isArray(raw) ? raw : []) {
    const platform = text(item?.platform, CREATOR_CHANNEL_PLATFORM_MAX).toLowerCase()
    if (!platform) continue
    const expected = text(item?.expected, CREATOR_CHANNEL_EXPECTED_MAX)
    // One platform can host several accounts. Only an identical
    // platform+expected pair is the same stored expectation; different
    // identities on the same platform must never be silently merged.
    const key = `${platform}\u0000${expected}`
    if (seen.has(key)) continue
    seen.add(key)
    out.push({ platform, expected })
    if (out.length >= CREATOR_CHANNELS_MAX) break
  }
  return out
}

/** Keep the persisted shape stable without inventing an id for a broken row. */
export function normalizeCreators(raw) {
  const out = []
  const seen = new Set()
  for (const item of Array.isArray(raw) ? raw : []) {
    const id = text(item?.id, 60)
    if (!id || seen.has(id)) continue
    seen.add(id)
    out.push({
      id,
      name: text(item?.name, CREATOR_NAME_MAX),
      audience: text(item?.audience, CREATOR_AUDIENCE_MAX),
      style: text(item?.style, CREATOR_STYLE_MAX),
      channels: normalizeChannels(item?.channels),
      createdAt: text(item?.createdAt, 40),
      updatedAt: text(item?.updatedAt, 40),
    })
    if (out.length >= CREATOR_MAX) break
  }
  return out
}

/** An active account must still exist; otherwise the studio has no active account. */
export function normalizeActiveCreatorId(raw, creators) {
  const id = text(raw, 60)
  return creators.some(creator => creator.id === id) ? id : ''
}

export function makeCreator(input, now) {
  const name = text(input?.name, CREATOR_NAME_MAX)
  if (!name) throw new Error('请填写创作账号名称。')
  return {
    id: randomUUID(),
    name,
    audience: text(input?.audience, CREATOR_AUDIENCE_MAX),
    style: text(input?.style, CREATOR_STYLE_MAX),
    channels: normalizeChannels(input?.channels),
    createdAt: now,
    updatedAt: now,
  }
}

/** Editing never changes the id. An explicitly blank name is rejected. */
export function updateCreator(creator, input, now) {
  const next = { ...creator }
  if (input && Object.hasOwn(input, 'name')) {
    const name = text(input.name, CREATOR_NAME_MAX)
    if (!name) throw new Error('创作账号名称不能为空。')
    next.name = name
  }
  if (input && Object.hasOwn(input, 'audience')) next.audience = text(input.audience, CREATOR_AUDIENCE_MAX)
  if (input && Object.hasOwn(input, 'style')) next.style = text(input.style, CREATOR_STYLE_MAX)
  if (input && Object.hasOwn(input, 'channels')) next.channels = normalizeChannels(input.channels)
  next.updatedAt = now
  return next
}

function normalizeEvidence(raw) {
  return (Array.isArray(raw) ? raw : [])
    .slice(0, 6)
    .map(item => ({ label: text(item?.label, 40), value: text(item?.value, 120) }))
    .filter(item => item.label && item.value)
}

export function normalizeLibrary(raw, creators = []) {
  const ids = new Set((Array.isArray(creators) ? creators : []).map(creator => creator.id))
  const seen = new Set()
  const suggestions = []
  for (const item of Array.isArray(raw?.suggestions) ? raw.suggestions : []) {
    const id = text(item?.id, 60)
    const creatorId = text(item?.creatorId, 60)
    if (!id || seen.has(id) || !ids.has(creatorId)) continue
    const kind = SUGGESTION_KINDS.includes(item?.kind) ? item.kind : 'style'
    const status = SUGGESTION_STATUSES.includes(item?.status) ? item.status : 'suggested'
    seen.add(id)
    suggestions.push({
      id,
      creatorId,
      kind,
      title: text(item?.title, 120),
      detail: text(item?.detail, 500),
      evidence: normalizeEvidence(item?.evidence),
      sourceCount: integer(item?.sourceCount, 0, LIBRARY_MAX_SOURCES),
      confidence: item?.confidence === 'high' ? 'high' : 'medium',
      status,
      createdAt: text(item?.createdAt, 40),
      updatedAt: text(item?.updatedAt, 40),
      ...(status === 'adopted' ? {
        previousStyle: text(item?.previousStyle, CREATOR_STYLE_MAX),
        appliedStyle: text(item?.appliedStyle, CREATOR_STYLE_MAX),
        adoptedAt: text(item?.adoptedAt, 40),
      } : {}),
    })
    if (suggestions.length >= LIBRARY_SUGGESTION_MAX * CREATOR_MAX) break
  }
  const imports = []
  for (const item of Array.isArray(raw?.imports) ? raw.imports : []) {
    const creatorId = text(item?.creatorId, 60)
    if (!ids.has(creatorId)) continue
    imports.push({
      id: text(item?.id, 60) || randomUUID(),
      creatorId,
      at: text(item?.at, 40),
      accepted: integer(item?.accepted, 0, LIBRARY_MAX_SOURCES),
      skipped: integer(item?.skipped, 0, LIBRARY_MAX_SOURCES),
      chars: integer(item?.chars, 0, LIBRARY_MAX_TOTAL_CHARS),
      suggestions: integer(item?.suggestions, 0, LIBRARY_SUGGESTION_MAX),
    })
    if (imports.length >= LIBRARY_IMPORT_MAX) break
  }
  return {
    suggestions,
    imports,
    updatedAt: text(raw?.updatedAt, 40),
  }
}

/**
 * Two copies of the same manuscript are one piece of evidence. Line endings and
 * spacing may differ between exports, so compare the collapsed text instead of
 * the raw bytes; the fingerprint is only used in memory and is never persisted.
 */
function sourceFingerprint(value) {
  return value.replace(/\s+/gu, ' ').trim()
}

/**
 * The browser has already filtered hidden/sensitive/non-text/oversized files.
 * The host re-checks only what it can see: text shape, per-source and total
 * size. It never touches `name` as a path.
 */
export function prepareHistorySources(rawSources, {
  maxSources = LIBRARY_MAX_SOURCES,
  maxSourceChars = LIBRARY_MAX_SOURCE_CHARS,
  maxTotalChars = LIBRARY_MAX_TOTAL_CHARS,
  minSourceChars = LIBRARY_MIN_SOURCE_CHARS,
} = {}) {
  if (!Array.isArray(rawSources) || !rawSources.length) throw new Error('请选择要学习的历史文稿。')
  if (rawSources.length > maxSources) throw new Error(`一次最多学习 ${maxSources} 篇历史稿，请减少选择后再试。`)
  const sources = []
  const skipped = []
  const seen = new Set()
  let chars = 0
  let exhausted = false
  for (const item of rawSources) {
    const value = typeof item?.text === 'string' ? item.text.replace(/\r\n?/gu, '\n').trim() : ''
    const size = value.length
    if (!size) { skipped.push({ reason: '空文件' }); continue }
    if (size < minSourceChars) { skipped.push({ reason: '内容过短' }); continue }
    if (size > maxSourceChars) { skipped.push({ reason: `单篇超过 ${maxSourceChars} 字` }); continue }
    // A duplicate copy must not become a second independent document: that
    // would let one manuscript satisfy the two-document evidence rule.
    const fingerprint = sourceFingerprint(value)
    if (seen.has(fingerprint)) { skipped.push({ reason: '重复稿' }); continue }
    seen.add(fingerprint)
    if (exhausted || chars + size > maxTotalChars) {
      exhausted = true
      skipped.push({ reason: `总字数超过 ${maxTotalChars}` })
      continue
    }
    chars += size
    sources.push({ text: value, chars: size })
  }
  if (sources.length < LIBRARY_MIN_SOURCES) {
    throw new Error(`至少需要两篇有内容的纯文本历史稿，才能归纳有依据的习惯（当前有效 ${sources.length} 篇，已跳过 ${skipped.length} 个文件）。`)
  }
  return { sources, skipped, chars }
}

const STOPWORDS = new Set([
  '我们', '你们', '他们', '她们', '它们', '自己', '大家', '这个', '那个', '这些', '那些', '这种', '那种',
  '一个', '一些', '一样', '一起', '一直', '一定', '一下', '一切', '没有', '不是', '就是', '还有', '只是',
  '可以', '可能', '应该', '需要', '觉得', '知道', '看到', '发现', '开始', '最后', '第一', '第二', '第三',
  '如果', '因为', '所以', '但是', '然后', '而且', '不过', '或者', '以及', '其实', '已经', '还是', '比较',
  '非常', '什么', '怎么', '这样', '那样', '时候', '事情', '感觉', '进行', '内容', '视频', '今天', '这里',
  '那里', '现在', '以后', '之前', '之后', '东西', '问题', '方法', '方式', '部分', '方面', '过程', '结果',
  '时间', '地方', '喜欢', '真的', '很多', '起来', '出来', '下来', '上去', '还有', '看到', '来到', '成为',
])
const OPENING_SCENE = /^(?:想象|假如|如果|试想|当|你有没有|有没有|还记得|那天|去年|最近|前两天)/u
const CALL_TO_ACTION = /(?:关注|点赞|收藏|评论|订阅|私信|留言|转发|分享|在看)/u
const EMOJI = /[\u{1F000}-\u{1FAFF}\u{2600}-\u{27BF}\u{2B00}-\u{2BFF}]/gu
const HEADING_LINE = /^(?:#{1,6}\s|[一二三四五六七八九十]+[、.．]|\d+[、.．]\s)/mu
const LIST_LINE = /^\s*(?:[-*•·]|\d+[、.．)）])\s*/mu
const SENTENCE_BREAK = /[。！？!?；;\n]+/u

function measure(text) {
  const normalized = text.replace(/\r\n?/gu, '\n').trim()
  const sentences = normalized.split(SENTENCE_BREAK).map(item => item.trim()).filter(Boolean)
  const paragraphs = normalized.split(/\n\s*\n/u).map(item => item.trim()).filter(Boolean)
  const chars = normalized.replace(/\s+/gu, '').length
  const lengths = sentences.map(item => item.replace(/\s+/gu, '').length).filter(Boolean)
  const short = lengths.filter(length => length <= 22).length
  const questions = (normalized.match(/[？?]/gu) || []).length
  const secondPerson = (normalized.match(/你们?|大家/gu) || []).length
  const emojis = (normalized.match(EMOJI) || []).length
  const firstSentence = sentences[0] || ''
  const firstParagraph = paragraphs[0] || firstSentence
  return {
    chars,
    charsPerSentence: sentences.length ? chars / sentences.length : chars,
    shortRatio: lengths.length ? short / lengths.length : 0,
    questionRate: chars ? questions * 1000 / chars : 0,
    secondPersonRate: chars ? secondPerson * 1000 / chars : 0,
    emojis,
    paragraphCount: paragraphs.length,
    charsPerParagraph: paragraphs.length ? chars / paragraphs.length : chars,
    firstSentence,
    firstParagraph,
    openingQuestion: /[？?]\s*$/u.test(firstSentence),
    openingScene: OPENING_SCENE.test(firstParagraph),
    hasHeading: HEADING_LINE.test(normalized),
    hasList: LIST_LINE.test(normalized),
    closingCta: CALL_TO_ACTION.test(normalized.slice(-240)),
  }
}

function support(metrics, predicate) {
  const hits = metrics.filter(predicate).length
  const total = metrics.length
  return { hits, total, ratio: total ? hits / total : 0, ok: total >= 2 && hits >= 2 && hits / total >= 0.6 }
}

function median(values) {
  if (!values.length) return 0
  const sorted = [...values].sort((a, b) => a - b)
  return sorted[Math.floor(sorted.length / 2)]
}

function suggestion(kind, title, detail, evidence, stats, now) {
  return {
    id: randomUUID(),
    kind,
    title,
    detail,
    evidence,
    sourceCount: stats.total,
    confidence: stats.ratio >= 0.8 ? 'high' : 'medium',
    status: 'suggested',
    createdAt: now,
    updatedAt: now,
  }
}

function containsStopword(term) {
  if (STOPWORDS.has(term)) return true
  // Every stopword is a two-character word here; checking adjacent pairs is
  // O(1) per term and catches longer phrases such as “我们的”.
  for (let index = 0; index + 2 <= term.length; index += 1) {
    if (STOPWORDS.has(term.slice(index, index + 2))) return true
  }
  return false
}

function topicTerms(sources) {
  const terms = new Map()
  for (const source of sources) {
    const seen = new Set()
    for (const run of source.text.match(/[㐀-鿿]{2,}/gu) || []) {
      for (let size = 2; size <= 4; size += 1) {
        for (let index = 0; index + size <= run.length; index += 1) {
          const term = run.slice(index, index + size)
          if (containsStopword(term)) continue
          const entry = terms.get(term) || { term, count: 0, docs: 0 }
          entry.count += 1
          if (!seen.has(term)) { entry.docs += 1; seen.add(term) }
          terms.set(term, entry)
        }
      }
    }
  }
  const ranked = [...terms.values()]
    .filter(entry => entry.docs >= 2 && entry.count >= 3)
    .sort((left, right) => right.docs - left.docs || right.term.length - left.term.length || right.count - left.count)
  const picked = []
  for (const entry of ranked) {
    if (picked.some(item => item.term.includes(entry.term) || entry.term.includes(item.term))) continue
    picked.push(entry)
    if (picked.length >= 3) break
  }
  return picked
}

/**
 * Derive habits only when at least two documents support them (and 60% of the
 * selected documents do). Each suggestion states its support and derived
 * evidence; no original sentence is copied into the result.
 */
export function analyzeHistory(sources, { now = new Date().toISOString() } = {}) {
  const list = Array.isArray(sources) ? sources.filter(item => typeof item?.text === 'string' && item.text.trim()) : []
  // Direct callers can still pass the same manuscript twice. Count unique
  // documents only, otherwise support would claim two independent witnesses.
  const unique = []
  const seen = new Set()
  for (const item of list) {
    const fingerprint = sourceFingerprint(item.text)
    if (seen.has(fingerprint)) continue
    seen.add(fingerprint)
    unique.push(item)
  }
  if (unique.length < LIBRARY_MIN_SOURCES) throw new Error('至少需要两篇历史稿才能归纳习惯。')
  const metrics = unique.map(item => measure(item.text))
  const out = []

  const shortSentences = support(metrics, item => item.charsPerSentence <= 28 || item.shortRatio >= 0.6)
  if (shortSentences.ok) {
    const average = Math.round(metrics.reduce((sum, item) => sum + item.charsPerSentence, 0) / metrics.length)
    out.push(suggestion('style', '短句为主',
      `多数句子较短（平均约 ${average} 字/句），阅读节奏偏快。`,
      [{ label: '支持文稿', value: `${shortSentences.hits}/${shortSentences.total}` }, { label: '平均句长', value: `${average} 字` }],
      shortSentences, now))
  }
  const longSentences = support(metrics, item => item.charsPerSentence >= 38)
  if (longSentences.ok) {
    const average = Math.round(metrics.reduce((sum, item) => sum + item.charsPerSentence, 0) / metrics.length)
    out.push(suggestion('style', '长句展开',
      `习惯用较长的句子展开细节（平均约 ${average} 字/句），信息密度较高。`,
      [{ label: '支持文稿', value: `${longSentences.hits}/${longSentences.total}` }, { label: '平均句长', value: `${average} 字` }],
      longSentences, now))
  }
  const directAddress = support(metrics, item => item.secondPersonRate >= 8)
  if (directAddress.ok) {
    out.push(suggestion('style', '直接称呼读者',
      '会直接对“你/大家”说话，拉近与观众的距离。',
      [{ label: '支持文稿', value: `${directAddress.hits}/${directAddress.total}` }],
      directAddress, now))
  }
  const questions = support(metrics, item => item.questionRate >= 4)
  if (questions.ok) {
    out.push(suggestion('style', '用提问推进',
      '时常抛出问题带动节奏，让读者跟着思考。',
      [{ label: '支持文稿', value: `${questions.hits}/${questions.total}` }],
      questions, now))
  }
  const emoji = support(metrics, item => item.emojis > 0)
  if (emoji.ok) {
    out.push(suggestion('style', '使用表情符号',
      '部分文稿会用表情符号补充语气；可按平台习惯少量保留。',
      [{ label: '支持文稿', value: `${emoji.hits}/${emoji.total}` }],
      emoji, now))
  }
  const shortParagraphs = support(metrics, item => item.charsPerParagraph <= 160)
  if (shortParagraphs.ok) {
    out.push(suggestion('style', '短段落推进',
      '段落普遍较短，适合在手机上快速阅读。',
      [{ label: '支持文稿', value: `${shortParagraphs.hits}/${shortParagraphs.total}` }],
      shortParagraphs, now))
  }

  const questionOpening = support(metrics, item => item.openingQuestion)
  if (questionOpening.ok) {
    out.push(suggestion('structure', '提问式开场',
      '多篇文稿用问题开场，先制造好奇再展开。',
      [{ label: '支持文稿', value: `${questionOpening.hits}/${questionOpening.total}` }],
      questionOpening, now))
  }
  const sceneOpening = support(metrics, item => item.openingScene)
  if (sceneOpening.ok) {
    out.push(suggestion('structure', '场景式开场',
      '常用具体场景或假设开头，把读者带进情境。',
      [{ label: '支持文稿', value: `${sceneOpening.hits}/${sceneOpening.total}` }],
      sceneOpening, now))
  }
  const headings = support(metrics, item => item.hasHeading || item.hasList)
  if (headings.ok) {
    out.push(suggestion('structure', '分点或小标题',
      '会用小标题或分点组织信息，结构清晰。',
      [{ label: '支持文稿', value: `${headings.hits}/${headings.total}` }],
      headings, now))
  }
  const cta = support(metrics, item => item.closingCta)
  if (cta.ok) {
    out.push(suggestion('structure', '结尾行动号召',
      '结尾常引导关注、评论或收藏，形成下一步动作。',
      [{ label: '支持文稿', value: `${cta.hits}/${cta.total}` }],
      cta, now))
  }
  const multiParagraph = support(metrics, item => item.paragraphCount >= 3 && item.paragraphCount <= 6)
  if (multiParagraph.ok) {
    out.push(suggestion('structure', '三段至六段推进',
      '常用三到六个段落完成一次表达，适合口播或图文短稿。',
      [{ label: '支持文稿', value: `${multiParagraph.hits}/${multiParagraph.total}` }],
      multiParagraph, now))
  }

  const terms = topicTerms(unique)
  for (const entry of terms) {
    const stats = { hits: entry.docs, total: unique.length, ratio: entry.docs / unique.length, ok: true }
    out.push(suggestion('topic', `围绕「${entry.term}」`,
      `在 ${entry.docs} 篇历史稿中反复出现（共 ${entry.count} 次），可作为系列或选题方向参考；这只是本地文稿观察，不是平台热度证据。`,
      [{ label: '出现篇数', value: `${entry.docs}/${unique.length}` }, { label: '出现次数', value: String(entry.count) }],
      stats, now))
  }
  return { suggestions: out, metrics: { documents: unique.length, medianSentence: Math.round(median(metrics.map(item => item.charsPerSentence))) } }
}

/** The line an adopted suggestion adds to the creator's style. */
export function styleLineFor(suggestion) {
  return `${suggestion.title}：${suggestion.detail}`.replace(/\s+/gu, ' ').slice(0, CREATOR_STYLE_MAX)
}

export function composeCreatorStyle(existing, suggestion) {
  const line = styleLineFor(suggestion)
  const base = text(existing, CREATOR_STYLE_MAX)
  if (!base) return line
  return `${base}；${line}`.slice(0, CREATOR_STYLE_MAX)
}

/** Keep adopted suggestions even when a later import generates a new batch. */
export function mergeCreatorSuggestions(current, creatorId, generated, now) {
  const others = current.filter(item => item.creatorId !== creatorId)
  const mine = current.filter(item => item.creatorId === creatorId && item.status !== 'suggested')
  const adopted = mine.filter(item => item.status === 'adopted')
  const rest = mine
    .filter(item => item.status === 'ignored')
    .sort((left, right) => String(right.updatedAt).localeCompare(String(left.updatedAt)))
    .slice(0, Math.max(0, LIBRARY_SUGGESTION_MAX - adopted.length - generated.length))
  return [...others, ...adopted, ...rest, ...generated.map(item => ({ ...item, creatorId, updatedAt: now }))]
}