const TIMECODE = /^(\d{2}):(\d{2}):(\d{2}),(\d{3})$/u

function timeToMs(value) {
  const match = TIMECODE.exec(String(value || '').trim())
  if (!match) return null
  return ((Number(match[1]) * 60 + Number(match[2])) * 60 + Number(match[3])) * 1000 + Number(match[4])
}

/** 解析 SRT 文本，返回 cues 与结构性错误列表。 */
export function parseSrt(srt) {
  const cues = []
  const errors = []
  const blocks = String(srt || '').replace(/\r\n/gu, '\n').split(/\n{2,}/u).map((block) => block.trim()).filter(Boolean)
  if (!blocks.length) {
    errors.push('未包含任何字幕条目。')
    return { cues, errors }
  }
  blocks.forEach((block, position) => {
    const label = `第 ${position + 1} 条`
    const lines = block.split('\n')
    let offset = 0
    if (/^\d+$/u.test(String(lines[0] || '').trim())) offset = 1
    else errors.push(`${label}缺少数字序号。`)
    const [start, end] = String(lines[offset] || '').split('-->').map((part) => part?.trim())
    const startMs = timeToMs(start)
    const endMs = timeToMs(end)
    if (startMs === null || endMs === null) {
      errors.push(`${label}时间码格式无效，应为 00:00:00,000 --> 00:00:02,000。`)
      return
    }
    if (endMs <= startMs) {
      errors.push(`${label}结束时间必须晚于开始时间。`)
      return
    }
    const text = lines.slice(offset + 1).join('\n').trim()
    if (!text) {
      errors.push(`${label}缺少字幕文本。`)
      return
    }
    cues.push({ startMs, endMs, durationMs: endMs - startMs, text })
  })
  return { cues, errors }
}

/** 校验 SRT 的结构性错误。 */
export function validateSrt(srt) {
  const { cues, errors } = parseSrt(srt)
  return { cues, errors }
}

/**
 * How a subtitle cue should look and read.
 *
 * A cue is a reading unit, not a sentence: two lines of at most 18 characters,
 * under 3.5 seconds, at a comfortable reading speed. These limits are used both
 * when writing subtitles and when QC rejects an old artifact.
 */
export const SUBTITLE_STYLE = Object.freeze({
  maxCharsPerLine: 18,
  maxLinesPerCue: 2,
  maxCharsPerCue: 34,
  maxDurationMs: 4_500,
  maxCharsPerSecond: 12,
})

const SUBTITLE_PUNCTUATION = '，。！？；、：,.!?;:'
const TRAILING_PUNCTUATION = new RegExp(`[${SUBTITLE_PUNCTUATION}\\s]+$`, 'u')
const TRAILING_TEST = new RegExp(`[${SUBTITLE_PUNCTUATION}]$`, 'u')
const CLAUSE_PATTERN = new RegExp(`[^${SUBTITLE_PUNCTUATION}]+[${SUBTITLE_PUNCTUATION}]?`, 'gu')

function visibleChars(text) {
  return Array.from(String(text).replace(/\s+/gu, ' ').trim()).length
}

function stripTrailing(text) {
  return String(text).replace(TRAILING_PUNCTUATION, '').trim()
}

function clausesOf(text) {
  const normalized = String(text || '').replace(/\r?\n/gu, ' ').trim()
  return (normalized.match(CLAUSE_PATTERN) || []).map((part) => part.trim()).filter(Boolean)
}

/** Break one over-long clause, keeping ASCII words and numbers together. */
function hardSplit(text, limit) {
  const chars = Array.from(text)
  const pieces = []
  let start = 0
  while (start < chars.length) {
    let end = Math.min(chars.length, start + limit)
    if (end < chars.length) {
      for (let index = end - 1; index > start + Math.floor(limit * 0.6); index -= 1) {
        if (/\s/u.test(chars[index]) && /[A-Za-z0-9]/u.test(chars[index - 1] || '') && /[A-Za-z0-9]/u.test(chars[end] || '')) {
          end = index
          break
        }
      }
    }
    pieces.push(chars.slice(start, end).join('').trim())
    start = end
    while (chars[start] === ' ') start += 1
  }
  return pieces.filter(Boolean)
}

/** Two balanced lines, both within the line limit, breaking at punctuation when possible. */
function balanceLines(text, maxLine = SUBTITLE_STYLE.maxCharsPerLine) {
  const chars = Array.from(text)
  if (chars.length <= maxLine) return [text]
  const middle = Math.ceil(chars.length / 2)
  const candidates = [middle]
  for (let offset = 1; offset <= 8; offset += 1) candidates.push(middle - offset, middle + offset)
  let breakAt = middle
  for (const candidate of candidates) {
    if (candidate <= 0 || candidate >= chars.length) continue
    const first = chars.slice(0, candidate).join('').trim()
    const second = chars.slice(candidate).join('').trim()
    if (Array.from(first).length <= maxLine && Array.from(second).length <= maxLine
      && /[，。！？；、：,;: ]/u.test(chars[candidate - 1])) {
      breakAt = candidate
      break
    }
  }
  const first = chars.slice(0, breakAt).join('').trim()
  const second = chars.slice(breakAt).join('').trim()
  return [first, second].filter(Boolean)
}

/**
 * A short line that stays on screen for six seconds looks frozen. Split it at the
 * line break so the subtitle changes while the sentence is still being spoken.
 */
function splitLongCues(cues) {
  const output = []
  for (const cue of cues) {
    const queue = [cue]
    while (queue.length) {
      const item = queue.shift()
      const text = stripTrailing(item.raw)
      const chars = Array.from(text)
      if (item.endMs - item.startMs <= SUBTITLE_STYLE.maxDurationMs || chars.length < 8) {
        output.push(item)
        continue
      }
      const lines = balanceLines(text)
      if (lines.length < 2) {
        output.push(item)
        continue
      }
      const splitAt = Array.from(lines[0]).length
      const secondText = chars.slice(splitAt).join('')
      if (Array.from(secondText).length < 4) {
        output.push(item)
        continue
      }
      const middle = item.startMs + Math.round((item.endMs - item.startMs) * splitAt / chars.length)
      queue.push({ ...item, endMs: middle, raw: lines[0] })
      queue.push({ ...item, startMs: middle, raw: secondText })
    }
  }
  return output
}

/** Pack a sentence into subtitle-sized pieces, keeping internal punctuation. */
function packPieces(text) {
  const pieces = []
  let current = ''
  const flush = () => {
    if (current.trim()) pieces.push(current.trim())
    current = ''
  }
  for (const clause of clausesOf(text)) {
    const body = stripTrailing(clause)
    if (!body) continue
    if (visibleChars(body) > SUBTITLE_STYLE.maxCharsPerCue) {
      flush()
      pieces.push(...hardSplit(body, SUBTITLE_STYLE.maxCharsPerCue))
      continue
    }
    const candidate = current ? `${current}${clause}` : clause
    if (current && visibleChars(stripTrailing(candidate)) > SUBTITLE_STYLE.maxCharsPerCue) {
      flush()
      current = clause
    } else {
      current = candidate
    }
  }
  flush()
  return pieces
}

function mergeShortCues(cues) {
  const merged = []
  for (const cue of cues) {
    const previous = merged[merged.length - 1]
    const tooShort = cue.endMs - cue.startMs < 900 || visibleChars(stripTrailing(cue.raw)) < 6
    // Never merge across the original cue: two sentences are two subtitle units
    // even when both are short, and joining them would recreate the long block.
    if (previous && previous.group === cue.group && tooShort
      && visibleChars(stripTrailing(previous.raw)) + visibleChars(stripTrailing(cue.raw)) <= SUBTITLE_STYLE.maxCharsPerCue
      && cue.endMs - previous.startMs <= SUBTITLE_STYLE.maxDurationMs) {
      previous.endMs = cue.endMs
      previous.raw = `${previous.raw}${cue.raw}`
      continue
    }
    merged.push({ ...cue })
  }
  return merged
}

/**
 * Re-cut sentence-level cues into subtitle cues.
 *
 * Timing is redistributed by character weight inside the original cue, so a
 * subtitle never drifts past the sentence it belongs to. Texts already short
 * enough keep their timing and only get balanced line breaks.
 */
export function segmentCues(cues, options = {}) {
  const style = { ...SUBTITLE_STYLE, ...options }
  const drafted = []
  for (const [group, cue] of (Array.isArray(cues) ? cues : []).entries()) {
    if (!cue || !Number.isFinite(cue.startMs) || !Number.isFinite(cue.endMs) || cue.endMs <= cue.startMs) continue
    const pieces = packPieces(cue.text)
    if (!pieces.length) continue
    const total = pieces.reduce((sum, piece) => sum + visibleChars(stripTrailing(piece)), 0)
    const window = cue.endMs - cue.startMs
    let cursor = 0
    pieces.forEach((piece, index) => {
      const weight = visibleChars(stripTrailing(piece))
      const startMs = cue.startMs + Math.round(window * cursor / total)
      cursor += weight
      const endMs = index === pieces.length - 1 ? cue.endMs : cue.startMs + Math.round(window * cursor / total)
      drafted.push({ startMs, endMs, raw: piece, group })
    })
  }
  const merged = mergeShortCues(drafted)
  const timed = splitLongCues(merged)
  return timed.map((cue) => {
    const text = stripTrailing(cue.raw)
    return {
      startMs: cue.startMs,
      endMs: cue.endMs,
      durationMs: cue.endMs - cue.startMs,
      text,
      lines: balanceLines(text, style.maxCharsPerLine),
    }
  }).filter((cue) => cue.text)
}

function timestamp(milliseconds) {
  const total = Math.max(0, Math.round(milliseconds))
  const hours = Math.floor(total / 3_600_000)
  const minutes = Math.floor((total % 3_600_000) / 60_000)
  const seconds = Math.floor((total % 60_000) / 1_000)
  return `${String(hours).padStart(2, '0')}:${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')},${String(total % 1_000).padStart(3, '0')}`
}

/** Serialize cues into SRT. `lines` keeps the two-line balance the renderer expects. */
export function srtFromCues(cues) {
  return `${(Array.isArray(cues) ? cues : []).map((cue, index) => {
    const lines = Array.isArray(cue.lines) && cue.lines.length ? cue.lines : [cue.text]
    return `${index + 1}\n${timestamp(cue.startMs)} --> ${timestamp(cue.endMs)}\n${lines.join('\n')}`
  }).join('\n\n')}\n`
}

/** Whole-artifact segmentation: parse, re-cut, serialize, measure. */
export function segmentSrt(srt, options = {}) {
  const { cues, errors } = parseSrt(srt)
  if (errors.length) return { srt, cues, errors, changed: false, metrics: subtitleMetrics(cues) }
  const segmented = segmentCues(cues, options)
  const next = srtFromCues(segmented)
  return { srt: next, cues: segmented, errors: [], changed: next.trim() !== String(srt).trim(), metrics: subtitleMetrics(segmented) }
}

/** The numbers QC needs: length, line count, duration and reading speed. */
export function subtitleMetrics(cues) {
  const rows = (Array.isArray(cues) ? cues : []).map((cue) => {
    const lines = Array.isArray(cue.lines) && cue.lines.length ? cue.lines : String(cue.text || '').split('\n')
    const text = lines.join('')
    const chars = Array.from(text).length
    const durationSeconds = Math.max(0.001, (cue.endMs - cue.startMs) / 1000)
    return {
      chars,
      lines: lines.length,
      lineChars: Math.max(0, ...lines.map((line) => Array.from(line).length)),
      durationSeconds,
      charsPerSecond: chars / durationSeconds,
      trailing: TRAILING_TEST.test(text),
    }
  })
  return {
    count: rows.length,
    maxChars: Math.max(0, ...rows.map((row) => row.chars)),
    maxLines: Math.max(0, ...rows.map((row) => row.lines)),
    maxLineChars: Math.max(0, ...rows.map((row) => row.lineChars)),
    maxDurationMs: Math.round(Math.max(0, ...rows.map((row) => row.durationSeconds)) * 1000),
    maxCharsPerSecond: Number(Math.max(0, ...rows.map((row) => row.charsPerSecond)).toFixed(2)),
    longCues: rows.filter((row) => row.chars > SUBTITLE_STYLE.maxCharsPerCue).length,
    wideLines: rows.filter((row) => row.lineChars > SUBTITLE_STYLE.maxCharsPerLine).length,
    trailingPunctuation: rows.filter((row) => row.trailing).length,
    slowCues: rows.filter((row) => row.charsPerSecond > SUBTITLE_STYLE.maxCharsPerSecond).length,
  }
}

/** Human-readable reasons subtitle style is still wrong; empty means publishable. */
export function subtitleStyleIssues(metrics) {
  const issues = []
  if (!metrics || !metrics.count) return ['没有可用字幕。']
  if (metrics.longCues) issues.push(`${metrics.longCues} 条字幕超过 ${SUBTITLE_STYLE.maxCharsPerCue} 字。`)
  if (metrics.wideLines) issues.push(`${metrics.wideLines} 条字幕有一行超过 ${SUBTITLE_STYLE.maxCharsPerLine} 字。`)
  if (metrics.maxLines > SUBTITLE_STYLE.maxLinesPerCue) issues.push(`${metrics.maxLines} 行字幕超过两行上限。`)
  if (metrics.maxDurationMs > SUBTITLE_STYLE.maxDurationMs) issues.push(`最长一条字幕停留 ${(metrics.maxDurationMs / 1000).toFixed(1)} 秒，超过 ${SUBTITLE_STYLE.maxDurationMs / 1000} 秒。`)
  if (metrics.slowCues) issues.push(`${metrics.slowCues} 条字幕阅读速度超过 ${SUBTITLE_STYLE.maxCharsPerSecond} 字/秒。`)
  if (metrics.trailingPunctuation) issues.push(`${metrics.trailingPunctuation} 条字幕末尾带标点。`)
  return issues
}

/** Flags cues whose words are not in the script — usually ASR homophones. */
export function subtitleScriptMismatches(cues, script) {
  const normalize = (value) => String(value || '').toLowerCase().replace(/[^\p{Script=Han}a-z0-9]/gu, '')
  const source = normalize(script)
  const samples = []
  let total = 0
  let mismatched = 0
  for (const cue of Array.isArray(cues) ? cues : []) {
    const text = normalize(cue.text)
    if (Array.from(text).length < 4) continue
    total += 1
    if (source && source.includes(text)) continue
    mismatched += 1
    if (samples.length < 3) samples.push(String(cue.text).slice(0, 40))
  }
  return { total, mismatched, ratio: total ? mismatched / total : 0, samples }
}

/* ------------------------------------------------------------------------- *
 * Script proofreading
 *
 * ASR is good at when a word was spoken and bad at which homophone it was.
 * The script knows both the wording and (via the transcript) roughly where the
 * sentence sits, so the deterministic fix is: keep the ASR timings, find the
 * matching passage of the script, and take the script's exact characters.
 *
 * This is deliberately not a model call: it runs in milliseconds, it cannot
 * invent new wording, and a cue that cannot be matched is left visibly
 * unresolved instead of being silently "corrected".
 * ------------------------------------------------------------------------- */

const SUBTITLE_CHAR = /[\p{Script=Han}a-z0-9]/u
const LEADING_PUNCTUATION = /^[，。！？；、：,.!?;:\s]+/u

function normalizedChars(value) {
  const chars = []
  for (const char of String(value || '').toLowerCase()) if (SUBTITLE_CHAR.test(char)) chars.push(char)
  return chars
}

function normalizedScript(value) {
  const display = Array.from(String(value || ''))
  const normalized = []
  const origins = []
  for (const [index, char] of display.entries()) {
    const lower = char.toLowerCase()
    if (!SUBTITLE_CHAR.test(lower)) continue
    normalized.push(lower)
    origins.push(index)
  }
  return { display, normalized, origins }
}

/** Levenshtein distance with an upper bound, so a bad window is abandoned early. */
function boundedDistance(left, right, limit) {
  if (Math.abs(left.length - right.length) > limit) return limit + 1
  if (!left.length) return right.length
  let previous = new Array(right.length + 1)
  for (let index = 0; index <= right.length; index += 1) previous[index] = index
  for (let row = 1; row <= left.length; row += 1) {
    const current = new Array(right.length + 1)
    current[0] = row
    let rowMinimum = row
    for (let column = 1; column <= right.length; column += 1) {
      const substitution = previous[column - 1] + (left[row - 1] === right[column - 1] ? 0 : 1)
      const value = Math.min(previous[column] + 1, current[column - 1] + 1, substitution)
      current[column] = value
      if (value < rowMinimum) rowMinimum = value
    }
    if (rowMinimum > limit) return limit + 1
    previous = current
  }
  return previous[right.length]
}

/**
 * The script passage that best matches one cue, near where the previous cue
 * ended. A local search is enough because subtitle order follows speech order.
 */
function matchScriptWindow(query, reference, cursor) {
  const total = reference.normalized.length
  if (total === 0 || query.length < 2) return null
  /* A short cue has very little evidence: "自动字幕" must not be rewritten to a
     four-character script word that merely looks similar ("自动媒体"). Long
     cues can absorb a homophone or two; short ones need a near-exact match. */
  const threshold = query.length <= 6
    ? Math.max(1, Math.floor(query.length * 0.25))
    : Math.max(2, Math.floor(query.length * 0.4))
  const minLength = Math.max(2, Math.floor(query.length * 0.55))
  const maxLength = Math.min(total, Math.ceil(query.length * 1.5) + 4)
  const searchFrom = Math.max(0, cursor - 12)
  const searchTo = Math.min(total - minLength, cursor + 320)
  if (searchTo < searchFrom) return null

  // Exact matches are the common case and should not pay for edit distance.
  const exact = reference.normalized.join('').indexOf(query.join(''), searchFrom)
  if (exact >= 0 && exact <= cursor + 320) return { start: exact, length: query.length, distance: 0 }

  let best = null
  for (let start = searchFrom; start <= searchTo; start += 1) {
    const remaining = total - start
    const upper = Math.min(maxLength, remaining)
    for (let length = minLength; length <= upper; length += 1) {
      const distance = boundedDistance(query, reference.normalized.slice(start, start + length), best ? best.distance : threshold)
      if (best && distance > best.distance) continue
      if (!best || distance < best.distance
        || (distance === best.distance && Math.abs(length - query.length) < Math.abs(best.length - query.length))) {
        best = { start, length, distance }
      }
    }
  }
  return best && best.distance <= threshold ? best : null
}

/**
 * Replace ASR text with the authored script, keeping every cue's timing.
 *
 * @param {Array<{startMs:number,endMs:number,text:string}>} cues - parsed ASR cues.
 * @param {string} script - the authored script that was sent to TTS.
 * @returns {{cues: Array, corrected: number, unresolved: string[], before: object, after: object}}
 */
export function proofreadCues(cues, script) {
  const before = subtitleScriptMismatches(cues, script)
  const reference = normalizedScript(script)
  const proofed = []
  const unresolved = []
  let corrected = 0
  let cursor = 0
  for (const cue of Array.isArray(cues) ? cues : []) {
    const query = normalizedChars(cue.text)
    if (query.length < 2) { proofed.push({ ...cue }); continue }
    const match = matchScriptWindow(query, reference, cursor)
    if (!match) {
      proofed.push({ ...cue })
      if (unresolved.length < 5) unresolved.push(String(cue.text).slice(0, 40))
      continue
    }
    const start = reference.origins[match.start]
    const end = reference.origins[match.start + match.length - 1]
    const text = reference.display.slice(start, end + 1).join('').replace(/\s+/gu, ' ').replace(LEADING_PUNCTUATION, '').trim()
    if (!text) { proofed.push({ ...cue }); continue }
    if (text !== String(cue.text || '').trim()) corrected += 1
    proofed.push({ ...cue, text })
    cursor = match.start + match.length
  }
  return { cues: proofed, corrected, unresolved, before, after: subtitleScriptMismatches(proofed, script) }
}

/**
 * Whole-artifact proofread, then re-cut into subtitle-sized cues.
 *
 * Segmentation is only kept when it does not reintroduce a mismatch. If it
 * would (for example because a merged cue crosses a punctuation boundary),
 * the proofread cue list wins: correct wording is more important than the
 * cosmetic split, and the style check still reports what remains.
 * @param {string} srt - ASR SRT.
 * @param {string} script - authored script.
 * @returns {{srt:string,cues:Array,metrics:object,corrected:number,unresolved:string[],before:object,after:object,segmented:boolean}}
 */
export function proofreadSrt(srt, script) {
  const { cues, errors } = parseSrt(srt)
  if (errors.length || !String(script || '').trim()) {
    return {
      srt, cues, metrics: subtitleMetrics(cues), corrected: 0, unresolved: [], segmented: false,
      before: { total: cues.length, mismatched: 0, ratio: 0, samples: [] },
      after: { total: cues.length, mismatched: 0, ratio: 0, samples: [] },
    }
  }
  const proofed = proofreadCues(cues, script)
  const proofedSrt = srtFromCues(proofed.cues.map((cue, group) => ({ ...cue, group })))
  const segmented = segmentSrt(proofedSrt)
  const kept = !segmented.errors.length && subtitleScriptMismatches(segmented.cues, script).mismatched <= proofed.after.mismatched
  const finalCues = kept ? segmented.cues : proofed.cues
  return {
    srt: kept ? segmented.srt : proofedSrt,
    cues: finalCues,
    metrics: subtitleMetrics(finalCues),
    corrected: proofed.corrected,
    unresolved: proofed.unresolved,
    before: proofed.before,
    after: subtitleScriptMismatches(finalCues, script),
    segmented: kept,
  }
}
