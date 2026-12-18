/**
 * 口播稿 → 句子表。
 *
 * One line is one spoken sentence. `### 章节` groups them. The stable id is the
 * contract every other artefact uses (storyboard `line`, voice file name, cue
 * ids), so the algorithm must match the source engine byte for byte:
 *
 *   base = sha256(json([chapter, line])) + occurrence
 *   id   = explicit id / previously saved id / "l" + sha256(json(base))[:10]
 *
 * The `pythonJson` helper exists only for that hash. It reproduces
 * `json.dumps(..., ensure_ascii=False)` spacing for arrays and objects; it is
 * not a general serializer.
 */

import { createHash } from 'node:crypto'
import { fill } from './facts.mjs'

export class ScriptError extends Error {
  constructor(message, path = null) {
    super(message)
    this.name = 'ScriptError'
    this.path = path
  }
}

function pythonJson(value) {
  if (Array.isArray(value)) return `[${value.map((item) => pythonJson(item)).join(', ')}]`
  if (value !== null && typeof value === 'object') {
    return `{${Object.keys(value).sort().map((key) => `${JSON.stringify(key)}: ${pythonJson(value[key])}`).join(', ')}}`
  }
  if (typeof value === 'string') return JSON.stringify(value)
  if (typeof value === 'boolean') return value ? 'true' : 'false'
  if (value === null) return 'null'
  if (typeof value === 'number' && Number.isFinite(value)) return String(value)
  throw new ScriptError('无法参与稳定 ID 计算的值。')
}

/** sha256(json.dumps(value, ensure_ascii=False, sort_keys=True)). */
export function keyOf(value) {
  return createHash('sha256').update(pythonJson(value), 'utf8').digest('hex')
}

/** The id a sentence would get if no saved mapping and no explicit id existed. */
export function derivedStableId(chapter, line, occurrence = 1) {
  return `l${keyOf(`${keyOf([chapter, line])}${occurrence}`).slice(0, 10)}`
}

export function validateCuts(cuts = {}) {
  if (cuts === null || typeof cuts !== 'object' || Array.isArray(cuts)) {
    throw new ScriptError('cuts 必须是对象。', 'cuts')
  }
  for (const [original, cut] of Object.entries(cuts)) {
    const value = String(cut)
    const parts = value.split('|')
    if (
      parts.length !== 2
      || !parts[0]
      || !parts[1]
      || value.replace('|', '') !== original
    ) {
      throw new ScriptError('字幕断句需与原字一致', 'cuts')
    }
  }
}

export function validatePronounce(pronounce = {}) {
  if (pronounce === null || typeof pronounce !== 'object' || Array.isArray(pronounce)) {
    throw new ScriptError('pronounce 必须是对象。', 'pronounce')
  }
  for (const [from, to] of Object.entries(pronounce)) {
    if (!from) throw new ScriptError('朗读替换的原字不能为空。', 'pronounce')
    if (typeof to !== 'string' && typeof to !== 'number') {
      throw new ScriptError('朗读替换的值必须是文字。', 'pronounce')
    }
  }
}

const NUMBER = /\d|[零一二三四五六七八九十百千万亿]+(?:万|亿|元|分|秒|倍|圈|次)/u
const EXPLICIT = /^\[([\p{L}\p{N}_-]+)\]\s*(.+)$/u

/**
 * Parse the script.
 *
 * @param text - raw Markdown.
 * @param options.facts - computed facts used by `{{name}}`.
 * @param options.pronounce - display → spoken replacements.
 * @param options.knownIds - previously saved `baseKey → stableId` mapping.
 * @returns `{ chapters, rows, numbers, nextIds, warnings }`.
 */
export function parseScript(text, options = {}) {
  const facts = options.facts ?? {}
  const pronounce = options.pronounce ?? {}
  const knownIds = options.knownIds ?? {}
  validatePronounce(pronounce)
  if (knownIds === null || typeof knownIds !== 'object' || Array.isArray(knownIds)) {
    throw new ScriptError('lineIds 必须是对象。', 'lineIds')
  }

  const chapters = []
  const rows = []
  const numbers = []
  const warnings = []
  const used = new Map()
  const ids = new Set()
  const nextIds = {}
  let current = null

  for (const rawLine of String(text ?? '').split(/\r?\n/u)) {
    const line = rawLine.trim()
    if (!line) continue
    if (line.startsWith('### ')) {
      const name = line.slice(4).trim()
      if (!name) warnings.push('存在没有名字的章节标题。')
      chapters.push(name)
      current = chapters.length - 1
      continue
    }
    if (line.startsWith('#')) continue
    if (current === null) throw new ScriptError('正文前需要 ### 章节名')

    let body = line
    let explicit = null
    const match = EXPLICIT.exec(body)
    if (match) {
      explicit = match[1]
      body = match[2]
    }

    const base = keyOf([chapters[current], body])
    const occurrence = (used.get(base) ?? 0) + 1
    used.set(base, occurrence)
    const key = `${base}${occurrence}`
    const stableId = explicit || knownIds[key] || derivedStableId(chapters[current], body, occurrence)
    if (ids.has(stableId)) throw new ScriptError(`口播编号重复 ${stableId}`, stableId)
    ids.add(stableId)
    nextIds[key] = stableId

    const sub = fill(body, facts)
    let spoken = sub
    for (const [from, to] of Object.entries(pronounce)) spoken = spoken.split(from).join(String(to))
    const row = {
      index: rows.length + 1,
      stableId,
      chapterIndex: current,
      chapter: chapters[current],
      // `raw` is the sentence exactly as written: fact variables stay
      // unresolved and pronounce replacements are not applied. The editor
      // starts from this text so saving an untouched sentence cannot bake a
      // filled value into the script.
      raw: body,
      sub,
      text: spoken,
      chars: sub.length,
      hasNumber: NUMBER.test(sub),
    }
    rows.push(row)
    if (row.hasNumber) numbers.push({ stableId, chapter: row.chapter, text: sub })
  }

  if (rows.length === 0 || new Set(rows.map((row) => row.chapterIndex)).size !== chapters.length) {
    throw new ScriptError('口播稿不能为空章')
  }

  return { chapters, rows, numbers, nextIds, warnings }
}