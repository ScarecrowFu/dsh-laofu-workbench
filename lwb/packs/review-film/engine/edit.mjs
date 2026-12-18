/**
 * Non-destructive sentence and shot edits.
 *
 * One review-film episode is a script plus a storyboard plus per-sentence voice
 * files. An edit here is deliberately narrow: replace one sentence's body,
 * nudge one shot's start, or change when a number appears. Everything else —
 * the other chapters, the confirmed storyboard entries that were not touched,
 * the delivered cut and any frozen draft — must survive unchanged.
 *
 * The stable sentence id is the contract that ties the script, the storyboard,
 * the voice file and the number provenance together. Replacing one sentence
 * therefore rebuilds the whole `lineIds` mapping *by position*: every line keeps
 * the stable id it had before, even when identical text later in the script
 * would otherwise shift the occurrence counter. If that cannot be guaranteed
 * the edit is rejected instead of silently re-binding a shot or a voice file.
 *
 * This module is pure with respect to the episode directory: it reads the old
 * voice file to report a duration, but only the store writes script,
 * storyboard, voice, words and episode metadata.
 */

import { randomUUID } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { keyOf } from './script.mjs'
import { parseWav } from './timeline.mjs'
import { planProject } from './project.mjs'
import { decodeBase64Strict } from './assets.mjs'

export const EDIT_TEXT_LIMIT = 2000
export const EDIT_VOICE_LIMIT = 20 * 1024 * 1024
export const NUMBER_DELAY_DEFAULT = 0.18
export const NUMBER_DELAY_MAX = 30
export const SHOT_OFF_LIMIT = 30

export class EditError extends Error {
  constructor(message, code = 'EDIT') {
    super(message)
    this.name = 'EditError'
    this.code = code
  }
}

const EXPLICIT = /^\[([\p{L}\p{N}_-]+)\]\s*(.+)$/u
const NUMBER = /\d|[零一二三四五六七八九十百千万亿]+(?:万|亿|元|分|秒|倍|圈|次)/u

function isObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function round(value, digits = 3) {
  const factor = 10 ** digits
  return Math.round(value * factor) / factor
}

function numberOr(value, fallback) {
  const number = Number(value)
  return Number.isFinite(number) ? number : fallback
}

function hasNumberText(value) {
  return NUMBER.test(String(value ?? ''))
}

function planOf(project) {
  try {
    return planProject(project)
  } catch (error) {
    throw new EditError(`当前工程无法读取，暂不能改稿：${error?.message ?? error}`, 'EDIT_PROJECT')
  }
}

/** Raw script segments, keeping the exact line ending of every untouched line. */
function scriptSegments(text) {
  const source = String(text ?? '')
  const segments = []
  let start = 0
  for (let index = 0; index < source.length; index += 1) {
    if (source[index] === '\n') {
      segments.push({ start, end: index + 1, raw: source.slice(start, index) })
      start = index + 1
    }
  }
  segments.push({ start, end: source.length, raw: source.slice(start) })
  return segments
}

function withoutCarriageReturn(raw) {
  return raw.endsWith('\r') ? { content: raw.slice(0, -1), eol: '\r' } : { content: raw, eol: '' }
}

/**
 * Locate one spoken line in the raw Markdown by its stable id.
 *
 * Returns the exact byte offsets and the explicit-id prefix so a replacement
 * touches one line and leaves every other character alone.
 */
function locateLine(script, lineId, plan) {
  const targetIndex = plan.rows.findIndex((row) => row.stableId === lineId)
  if (targetIndex < 0) throw new EditError('这句口播不属于当前稿件，请刷新后重试。', 'EDIT_LINE')
  const target = plan.rows[targetIndex]
  let rowCursor = 0
  let chapterIndex = -1
  for (const segment of scriptSegments(script)) {
    const { content } = withoutCarriageReturn(segment.raw)
    const trimmed = content.trim()
    if (!trimmed) continue
    if (trimmed.startsWith('### ')) {
      chapterIndex += 1
      continue
    }
    if (trimmed.startsWith('#')) continue
    if (rowCursor !== targetIndex) {
      rowCursor += 1
      continue
    }
    if (chapterIndex !== target.chapterIndex) {
      throw new EditError('章节结构和句子映射不一致，请刷新后再改。', 'EDIT_CHAPTER')
    }
    const indent = content.slice(0, content.length - content.trimStart().length)
    const match = EXPLICIT.exec(trimmed)
    return {
      segment,
      chapterIndex,
      indent,
      prefix: match ? trimmed.slice(0, trimmed.length - match[2].length) : '',
      body: match ? match[2] : trimmed,
      targetIndex,
    }
  }
  throw new EditError('没有找到这句口播在稿件中的位置，请刷新后再改。', 'EDIT_LINE')
}

/** Replace only the located line, keeping the file's newline style. */
function replaceScriptLine(script, located, body) {
  const eol = withoutCarriageReturn(located.segment.raw).eol
  const newline = located.segment.end > located.segment.start + located.segment.raw.length ? '\n' : ''
  const replacement = `${located.indent}${located.prefix}${body}${eol}${newline}`
  return script.slice(0, located.segment.start) + replacement + script.slice(located.segment.end)
}

/**
 * The `baseKey + occurrence` of every spoken line, in order.
 *
 * This repeats the id *key* half of `parseScript` without filling fact
 * variables: only the key is needed to pair each new line with the stable id
 * it already had.
 */
function scanLineKeys(text) {
  const chapters = []
  const used = new Map()
  const keys = []
  let current = null
  for (const segment of scriptSegments(text)) {
    const { content } = withoutCarriageReturn(segment.raw)
    const trimmed = content.trim()
    if (!trimmed) continue
    if (trimmed.startsWith('### ')) {
      chapters.push(trimmed.slice(4).trim())
      current = chapters.length - 1
      continue
    }
    if (trimmed.startsWith('#')) continue
    if (current === null) throw new EditError('稿件正文前缺少章节标题。', 'EDIT_SCRIPT')
    const match = EXPLICIT.exec(trimmed)
    const body = match ? match[2] : trimmed
    const base = keyOf([chapters[current], body])
    const occurrence = (used.get(base) ?? 0) + 1
    used.set(base, occurrence)
    keys.push(`${base}${occurrence}`)
  }
  return keys
}

/**
 * Keep every line's previous stable id after one body changed.
 *
 * Pairing by position is the safe choice: keying by `(body, occurrence)` would
 * let an occurrence-counter shift hand one line's old id to another line.
 */
function rebuildLineIds(scriptText, previousRows) {
  const keys = scanLineKeys(scriptText)
  if (keys.length !== previousRows.length) {
    throw new EditError('改稿会改变句子数量，当前只支持原地改一句。', 'EDIT_LINE_COUNT')
  }
  const lineIds = {}
  keys.forEach((key, index) => {
    lineIds[key] = previousRows[index].stableId
  })
  return lineIds
}

function normalizeText(value) {
  if (typeof value !== 'string') throw new EditError('句子正文必须是文字。', 'EDIT_TEXT')
  const text = value
  if (/[\r\n]/u.test(text)) throw new EditError('一次只能改一句，不能包含换行。', 'EDIT_TEXT')
  if (text.includes('\u0000')) throw new EditError('句子包含无效字符。', 'EDIT_TEXT')
  const trimmed = text.trim()
  if (!trimmed) throw new EditError('句子不能为空。', 'EDIT_TEXT')
  if ([...trimmed].length > EDIT_TEXT_LIMIT) {
    throw new EditError(`一句话最多 ${EDIT_TEXT_LIMIT} 个字符。`, 'EDIT_TEXT')
  }
  if (/^\[[\p{L}\p{N}_-]+\]\s+/u.test(trimmed)) {
    throw new EditError('正文里不要包含显式句子编号。', 'EDIT_TEXT')
  }
  return trimmed
}

function normalizeVoiceBytes(bytes) {
  if (!bytes || bytes.length === 0) return null
  if (bytes.length > EDIT_VOICE_LIMIT) {
    throw new EditError(`新配音不能超过 ${Math.floor(EDIT_VOICE_LIMIT / 1024 / 1024)} MiB。`, 'EDIT_VOICE_FORMAT')
  }
  let wav
  try {
    wav = parseWav(bytes)
  } catch (error) {
    throw new EditError(error.message, 'EDIT_VOICE_FORMAT')
  }
  if (wav.channels !== 1 || wav.bits !== 16 || wav.rate !== 24_000 || wav.code !== 1) {
    throw new EditError('新配音需要 24 kHz、16bit、单声道 PCM WAV。', 'EDIT_VOICE_FORMAT')
  }
  return { bytes, duration: round(wav.frames / wav.rate, 3) }
}

function normalizeVoiceData(value, limit = EDIT_VOICE_LIMIT) {
  if (value === undefined || value === null || value === '') return null
  let bytes
  try {
    bytes = decodeBase64Strict(value, limit)
  } catch (error) {
    throw new EditError(error?.message ?? '配音数据无效。', 'EDIT_VOICE_FORMAT')
  }
  return normalizeVoiceBytes(bytes)
}

async function readOldVoiceDuration(project, lineId) {
  try {
    const bytes = await readFile(join(project.dir, 'voice', `${lineId}.wav`))
    const wav = parseWav(bytes)
    return round(wav.frames / wav.rate, 3)
  } catch {
    return null
  }
}

function firstShotOfChapter(project, plan, chapterIndex) {
  const chapterOfLine = new Map(plan.rows.map((row) => [row.stableId, row.chapterIndex]))
  const shots = project.storyboard?.shots ?? []
  for (let index = 0; index < shots.length; index += 1) {
    if (chapterOfLine.get(shots[index]?.line) === chapterIndex) return index + 1
  }
  return null
}

function resolveShot({ project, plan, targetRow, lineId, shotIndex, off, numberDelay, numberEffect }) {
  if (shotIndex === undefined || shotIndex === null) {
    if (off !== undefined) {
      throw new EditError('调整镜头入点需要先选择一个镜头。', 'EDIT_SHOT_REQUIRED')
    }
    // Number controls are shown for any numeric sentence; without a chosen
    // shot there is nothing to attach them to, so they do not count as change.
    return {
      shotIndex: null,
      hasNumber: false,
      before: { off: null, numberDelay: null, numberEffect: null },
      after: { off: null, numberDelay: null, numberEffect: null },
      offChanged: false,
      numberApplied: false,
      shotChanged: false,
    }
  }
  const index = Number(shotIndex)
  const shots = project.storyboard?.shots ?? []
  if (!Number.isInteger(index) || index < 1 || index > shots.length) {
    throw new EditError('镜头编号超出本期分镜范围。', 'EDIT_SHOT_INDEX')
  }
  const shot = shots[index - 1]
  if (!isObject(shot)) throw new EditError('这个镜头无效，请刷新后重试。', 'EDIT_SHOT_INDEX')
  if (shot.line !== lineId) {
    throw new EditError('只能调整从这句口播开始的镜头。', 'EDIT_SHOT_LINE')
  }
  const beforeOff = numberOr(shot.off, 0)
  const beforeDelay = numberOr(shot.numberDelay, NUMBER_DELAY_DEFAULT)
  const beforeEffect = shot.numberEffect === 'pop' ? 'pop' : 'roll'
  const hasNumber = shot.number !== undefined

  let afterOff = beforeOff
  if (off !== undefined) {
    afterOff = Number(off)
    if (!Number.isFinite(afterOff) || Math.abs(afterOff) > SHOT_OFF_LIMIT) {
      throw new EditError(`镜头入点偏移需要在 ±${SHOT_OFF_LIMIT} 秒以内。`, 'EDIT_OFF')
    }
  }
  let afterDelay = beforeDelay
  if (numberDelay !== undefined) {
    afterDelay = Number(numberDelay)
    if (!Number.isFinite(afterDelay) || afterDelay < 0 || afterDelay > NUMBER_DELAY_MAX) {
      throw new EditError(`数字入场需要在 0–${NUMBER_DELAY_MAX} 秒之间。`, 'EDIT_NUMBER_DELAY')
    }
  }
  let afterEffect = beforeEffect
  if (numberEffect !== undefined) {
    if (!['roll', 'pop'].includes(numberEffect)) {
      throw new EditError('数字效果只能是 roll 或 pop。', 'EDIT_NUMBER_EFFECT')
    }
    afterEffect = numberEffect
  }
  const numberChanged = afterDelay !== beforeDelay || afterEffect !== beforeEffect
  // Number timing only exists on a shot that already carries a number element.
  // The editor shows the controls whenever the sentence contains a number, so
  // the candidate keeps the intent but only an annotated shot is rewritten.

  const chapterFirst = firstShotOfChapter(project, plan, targetRow.chapterIndex)
  const offChanged = afterOff !== beforeOff
  if (chapterFirst === index && offChanged) {
    throw new EditError('章节第一个镜头的入点不能单独调整。', 'EDIT_OFF_CHAPTER_FIRST')
  }

  const numberApplied = hasNumber && numberChanged
  return {
    shotIndex: index,
    hasNumber,
    before: { off: beforeOff, numberDelay: beforeDelay, numberEffect: beforeEffect },
    after: { off: afterOff, numberDelay: afterDelay, numberEffect: afterEffect },
    offChanged,
    numberApplied,
    shotChanged: offChanged || numberApplied,
  }
}

function applyShotChange(project, shotIndex, after, hasNumber) {
  const storyboard = isObject(project.storyboard) ? JSON.parse(JSON.stringify(project.storyboard)) : { shots: [] }
  const shot = Array.isArray(storyboard.shots) ? storyboard.shots[shotIndex - 1] : null
  if (!isObject(shot)) throw new EditError('分镜在改稿期间被修改，请刷新后重试。', 'EDIT_SHOT_INDEX')
  shot.off = after.off
  if (hasNumber) {
    shot.numberDelay = after.numberDelay
    shot.numberEffect = after.numberEffect
  }
  return storyboard
}

function omitNumber(numbers, lineId) {
  if (!isObject(numbers)) return {}
  const next = { ...numbers }
  delete next[lineId]
  return next
}

function errorSignatures(plan) {
  return new Set((plan.diagnostics ?? [])
    .filter((item) => item.level === 'error')
    .map((item) => `${item.code}:${item.message}`))
}

function assertNoNewErrors(before, after) {
  const previous = errorSignatures(before)
  const added = [...errorSignatures(after)].filter((signature) => !previous.has(signature))
  if (added.length > 0) {
    const first = (after.diagnostics ?? []).find((item) => added.includes(`${item.code}:${item.message}`))
    throw new EditError(`改后未通过校验：${first?.message ?? added[0]}`, 'EDIT_INVALID')
  }
}

function assertStableIds(previousRows, nextRows) {
  if (previousRows.length !== nextRows.length) {
    throw new EditError('改稿会改变句子数量，当前只支持原地改一句。', 'EDIT_LINE_COUNT')
  }
  for (let index = 0; index < previousRows.length; index += 1) {
    if (previousRows[index].stableId !== nextRows[index].stableId) {
      throw new EditError('改稿会影响其他句子的编号，已拒绝。', 'EDIT_LINE_IDS')
    }
  }
}

/**
 * Build the modified script, mapping, storyboard and number table in memory.
 *
 * Nothing is written here. The caller uses the result for a candidate snapshot
 * or for the transactional apply.
 */
export function planEdit({ project, lineId, shotIndex, text, off, numberDelay, numberEffect }) {
  const plan = planOf(project)
  const located = locateLine(project.script, lineId, plan)
  const targetRow = plan.rows[located.targetIndex]
  const beforeText = located.body
  const afterText = text === undefined || text === null ? beforeText : normalizeText(text)

  const shot = resolveShot({ project, plan, targetRow, lineId, shotIndex, off, numberDelay, numberEffect })
  const before = { text: beforeText, ...shot.before }
  const after = { text: afterText, ...shot.after }
  const textChanged = after.text !== before.text

  const script = textChanged ? replaceScriptLine(project.script, located, after.text) : project.script
  const lineIds = textChanged ? rebuildLineIds(script, plan.rows) : { ...(project.episode.lineIds ?? {}) }
  const numbers = textChanged ? omitNumber(project.episode.numbers, lineId) : { ...(project.episode.numbers ?? {}) }
  const storyboard = shot.shotChanged ? applyShotChange(project, shot.shotIndex, shot.after, shot.hasNumber) : project.storyboard

  const afterProject = {
    ...project,
    script,
    storyboard,
    episode: { ...project.episode, lineIds, numbers },
  }
  const afterPlan = planOf(afterProject)
  assertStableIds(plan.rows, afterPlan.rows)
  assertNoNewErrors(plan, afterPlan)
  if (afterPlan.rows[located.targetIndex].stableId !== lineId) {
    throw new EditError('改稿后句子编号发生变化，已拒绝。', 'EDIT_LINE_IDS')
  }

  return {
    plan,
    afterPlan,
    located,
    targetRow,
    afterRow: afterPlan.rows[located.targetIndex],
    textChanged,
    shotChanged: shot.shotChanged,
    offChanged: shot.offChanged,
    numberApplied: shot.numberApplied,
    shotIndex: shot.shotIndex,
    hasNumber: shot.hasNumber,
    before,
    after,
    script,
    storyboard,
    lineIds,
    numbers,
    afterProject,
  }
}

/**
 * Shots whose picture window changes in the edited chapter.
 *
 * - a duration change shifts every later sentence in the same chapter, so all
 *   shots bound to the edited sentence or a later one are affected
 * - moving one shot's start also moves the previous shot's end (the previous
 *   segment ends where this one begins)
 * - a pure number change only redraws the selected shot
 *
 * Shots in other chapters are untouched: the preview places those chapters at
 * the new boundary and reuses their masters.
 */
function affectedShots({
  plan, targetRow, selectedShot, offChanged, numberApplied, timingShift, editedLine,
}) {
  if (selectedShot === null || selectedShot === undefined) {
    if (!timingShift && !editedLine) return []
  }
  const chapterByLine = new Map(plan.rows.map((row) => [row.stableId, row.chapterIndex]))
  const selected = new Set()
  const shotIndex = selectedShot === null || selectedShot === undefined ? null : Number(selectedShot)
  if (shotIndex !== null && (timingShift || editedLine || offChanged || numberApplied)) selected.add(shotIndex)
  if (shotIndex !== null && offChanged) {
    const previous = plan.shots.find((shot) => shot.index === shotIndex - 1)
    if (previous && chapterByLine.get(previous.line) === targetRow.chapterIndex) {
      selected.add(previous.index)
    }
  }
  if (timingShift) {
    const position = new Map(plan.rows.map((row, index) => [row.stableId, index]))
    const targetPosition = position.get(targetRow.stableId) ?? 0
    for (const shot of plan.shots) {
      if (chapterByLine.get(shot.line) !== targetRow.chapterIndex) continue
      const at = position.get(shot.line)
      if (at !== undefined && at >= targetPosition) selected.add(shot.index)
    }
  } else if (editedLine) {
    // Same total duration, but new words can still move a shot anchored to one
    // of them. Only the edited sentence's own shots can shift.
    for (const shot of plan.shots) {
      if (shot.line === targetRow.stableId) selected.add(shot.index)
    }
  }
  return [...selected].filter((index) => Number.isInteger(index) && index > 0).sort((left, right) => left - right)
}

/** Chapters the preview can reuse: every chapter except the one being edited. */
function reusableChapters(plan, chapterIndex) {
  return plan.chapters.filter((chapter) => chapter.index !== chapterIndex).map((chapter) => chapter.name)
}

/**
 * Stage one edit as a candidate. It reads the old voice duration only to report
 * an honest `deltaSec`; it never writes anything.
 *
 * `voiceBytes` is the candidate-scoped WAV resolved from `reuseVoiceFrom`; it
 * is only honoured when the caller asks for no explicit `voiceData`.
 */
export async function buildEditCandidate({ project, request, voiceBytes = null }) {
  const lineId = String(request?.lineId ?? '').trim()
  if (!lineId || /[\\/]/u.test(lineId)) throw new EditError('句子编号无效。', 'EDIT_LINE')
  const explicitVoice = normalizeVoiceData(request?.voiceData)
  const voiceInput = explicitVoice ?? normalizeVoiceBytes(voiceBytes)
  const change = planEdit({
    project,
    lineId,
    shotIndex: request?.shotIndex,
    text: request?.text,
    off: request?.off,
    numberDelay: request?.numberDelay,
    numberEffect: request?.numberEffect,
  })

  const oldDuration = await readOldVoiceDuration(project, lineId)
  const voice = change.textChanged
    ? (voiceInput ? 'replaced' : 'missing')
    : (voiceInput ? 'replaced' : 'unchanged')
  const deltaSec = voiceInput
    ? (oldDuration === null ? null : round(voiceInput.duration - oldDuration, 3))
    : (change.textChanged ? null : 0)
  // Without a new WAV an edited sentence is provisionally treated as a timing
  // change: the replacement recording has not been made yet, so every later
  // shot in the chapter must be shown as affected. A known equal duration does
  // not move any shot.
  const timingShift = deltaSec === null
    ? (change.textChanged || voice === 'replaced')
    : deltaSec !== 0
  const numberReview = change.textChanged
    && (change.targetRow.hasNumber || change.afterRow.hasNumber || hasNumberText(change.after.text))
  const effective = change.textChanged || change.shotChanged || Boolean(voiceInput)

  const candidate = {
    id: randomUUID(),
    baseRevision: Number(project.episode.revision ?? 0),
    lineId,
    chapterIndex: change.targetRow.chapterIndex,
    lineIndex: change.targetRow.index,
    shotIndex: change.shotIndex,
    before: change.before,
    after: change.after,
    impact: {
      voice,
      subtitle: change.textChanged || voice === 'replaced',
      shots: effective
        ? affectedShots({
          plan: change.plan,
          targetRow: change.targetRow,
          selectedShot: change.shotIndex,
          offChanged: change.offChanged,
          numberApplied: change.numberApplied,
          timingShift,
          editedLine: change.textChanged || voice === 'replaced',
        })
        : [],
      reuseChapters: reusableChapters(change.plan, change.targetRow.chapterIndex),
      deltaSec,
      numberReview,
    },
    preview: null,
  }
  return { candidate, voiceBytes: voiceInput?.bytes ?? null }
}

function validateCandidate(candidate) {
  if (!isObject(candidate) || typeof candidate.id !== 'string' || !/^[a-f0-9-]{36}$/iu.test(candidate.id)) {
    throw new EditError('改动候选已损坏，请重新修改。', 'EDIT_CANDIDATE')
  }
  if (!isObject(candidate.before) || !isObject(candidate.after)) {
    throw new EditError('改动候选缺少修改前后内容，请重新修改。', 'EDIT_CANDIDATE')
  }
  if (typeof candidate.lineId !== 'string' || !candidate.lineId) {
    throw new EditError('改动候选缺少句子编号，请重新修改。', 'EDIT_CANDIDATE')
  }
  return candidate
}

/**
 * Recompute the edit against the current project. Used by apply and preview so
 * a candidate saved earlier is never trusted as file content.
 */
export function materializeEdit({ project, candidate, voiceBytes = null }) {
  validateCandidate(candidate)
  if (Number(candidate.baseRevision) !== Number(project.episode.revision ?? 0)) {
    throw new EditError('这一期已经更新，这份改动已过期，请刷新后重新修改。', 'EDIT_STALE')
  }
  const shotIndex = candidate.shotIndex ?? null
  const change = planEdit({
    project,
    lineId: candidate.lineId,
    shotIndex,
    text: candidate.after.text,
    off: shotIndex === null ? undefined : candidate.after.off,
    numberDelay: shotIndex === null ? undefined : candidate.after.numberDelay,
    numberEffect: shotIndex === null ? undefined : candidate.after.numberEffect,
  })
  if (change.located.body !== candidate.before.text) {
    throw new EditError('稿件在改动后又有变化，这份候选已过期。', 'EDIT_STALE')
  }
  if (Number(change.targetRow.chapterIndex) !== Number(candidate.chapterIndex)
    || Number(change.targetRow.index) !== Number(candidate.lineIndex)) {
    throw new EditError('句子位置在改动后发生了变化，这份候选已过期。', 'EDIT_STALE')
  }
  let voice = null
  if (voiceBytes) {
    let wav
    try {
      wav = parseWav(voiceBytes)
    } catch (error) {
      throw new EditError(error.message, 'EDIT_VOICE_FORMAT')
    }
    if (wav.channels !== 1 || wav.bits !== 16 || wav.rate !== 24_000 || wav.code !== 1) {
      throw new EditError('新配音需要 24 kHz、16bit、单声道 PCM WAV。', 'EDIT_VOICE_FORMAT')
    }
    voice = { bytes: voiceBytes, duration: round(wav.frames / wav.rate, 3) }
  }
  return { ...change, voice, textChanged: change.textChanged }
}

/** The in-memory `readProject` shape a preview renderer needs for the "after" side. */
export function editAfterProject(project, materialized) {
  const lineIds = materialized.textChanged ? materialized.lineIds : (project.episode.lineIds ?? {})
  const numbers = materialized.textChanged ? materialized.numbers : (project.episode.numbers ?? {})
  return {
    ...project,
    script: materialized.script,
    storyboard: materialized.storyboard,
    episode: {
      ...project.episode,
      lineIds,
      numbers,
      revision: project.episode.revision,
    },
  }
}