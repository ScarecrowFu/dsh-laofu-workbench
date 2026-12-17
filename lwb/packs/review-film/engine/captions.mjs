/**
 * Subtitle segmentation and timing, ported from the source engine's build.py.
 *
 * Two things here are load-bearing editorial rules: one caption is short (≤15
 * display units, where a CJK character is 1 and a Latin alphanumeric is 0.55)
 * and it never breaks a decimal like `4.1`. Both change how the film reads, so
 * the algorithms are kept behaviour-identical rather than "improved".
 */

export const CAP_MAX = 15.0
const CAP_PIECE = /[^，。、；：！？,.;:!?]+[！？!?]?/gu
const DECIMAL = /(?<=\d)\.(?=\d)/gu

export function isCjk(character) {
  return character >= '\u4e00' && character <= '\u9fff'
}

function isAlnum(character) {
  return /[\p{L}\p{N}]/u.test(character)
}

/** Display width in caption units (CJK=1, other alphanumerics=0.55). */
export function capWidth(text) {
  let width = 0
  for (const character of text) {
    if (!isAlnum(character)) continue
    width += isCjk(character) ? 1 : 0.55
  }
  return width
}

export function capNorm(text) {
  return String(text).toLowerCase().replace(/[^0-9a-z\u4e00-\u9fff]/gu, '')
}

function splitLong(chunk, cuts) {
  if (capWidth(chunk) <= CAP_MAX) return [chunk]
  if (cuts && chunk in cuts) {
    const [left, right] = String(cuts[chunk]).split('|')
    return [...splitLong(left, cuts), ...splitLong(right, cuts)]
  }
  const total = capWidth(chunk)
  let acc = 0
  let best = null
  let boundary = null
  for (let index = 0; index < chunk.length - 1; index += 1) {
    const character = chunk[index]
    if (isAlnum(character)) acc += isCjk(character) ? 1 : 0.55
    const next = chunk[index + 1]
    if (character === ' ') continue
    const particle = character === '的' || character === '了'
    if (!(particle || isCjk(character) !== isCjk(next))) continue
    if (acc < 3 || total - acc < 3) continue
    const score = Math.abs(acc - total / 2) - (particle ? 0.8 : 0)
    if (best === null || score < best) {
      best = score
      boundary = index + 1
    }
  }
  if (boundary === null) boundary = Math.floor(chunk.length / 2)
  return [...splitLong(chunk.slice(0, boundary).trim(), cuts), ...splitLong(chunk.slice(boundary).trim(), cuts)]
}

/** Split one sentence into caption chunks; question marks stay, other punctuation does not. */
export function captionChunks(text, cuts = {}) {
  const protectedText = String(text).replace(DECIMAL, '\u0000')
  const chunks = []
  for (const match of protectedText.matchAll(CAP_PIECE)) {
    chunks.push(...splitLong(String(match[0]).trim().replace(/\u0000/g, '.'), cuts))
  }
  const out = []
  for (const chunk of chunks) {
    if (out.length && (capWidth(chunk) < 3 || capWidth(out[out.length - 1]) < 3) && capWidth(out[out.length - 1]) + capWidth(chunk) <= CAP_MAX) {
      out[out.length - 1] += ` ${chunk}`
    } else {
      out.push(chunk)
    }
  }
  return out.filter((chunk) => chunk && chunk.length > 0)
}

/** When each caption chunk starts: the opening time of its first characters in the word table. */
export function captionTimes(line, chunks) {
  let all = ''
  const map = []
  for (const word of line.words ?? []) {
    const normalized = capNorm(word.w)
    all += normalized
    for (let i = 0; i < normalized.length; i += 1) map.push(word.t)
  }
  const times = []
  const miss = []
  let cursor = 0
  for (const chunk of chunks) {
    const normalized = capNorm(chunk)
    let position = -1
    let used = 0
    for (const size of [4, 3, 2]) {
      if (normalized.length < size) continue
      position = all.indexOf(normalized.slice(0, size), cursor)
      used = size
      if (position >= 0) break
    }
    if (position < 0) {
      position = all.indexOf(normalized, cursor)
      used = normalized.length
    }
    if (position >= 0 && position < map.length) {
      times.push(map[position])
      cursor = position + used
    } else {
      times.push(line.start + cursor / Math.max(1, all.length) * line.dur)
      cursor += normalized.length
      miss.push(chunk)
    }
  }
  return { times, miss }
}

/**
 * Build the full caption list for one chapter timeline.
 *
 * @param lines - chapter-local timeline lines (`start`/`dur` relative to the chapter).
 * @returns `{ captions: [{text,start,end,stableId}], missed: [chunk] }`
 */
export function buildCaptions(lines, cuts = {}) {
  const captions = []
  const missed = []
  for (const line of lines) {
    const chunks = captionChunks(line.sub, cuts)
    const { times, miss } = captionTimes(line, chunks)
    for (const chunk of miss) missed.push({ stableId: line.stable_id, chunk })
    for (let index = 0; index < chunks.length; index += 1) {
      const text = chunks[index]
      const start = times[index] - 0.04
      let end = index + 1 < chunks.length
        ? times[index + 1] - 0.04 - 0.03
        : line.start + line.dur + 0.15
      const last = captions[captions.length - 1]
      if (end - start < 0.55 && last && last.stableId === line.stable_id && capWidth(last.text + ' ' + text) <= CAP_MAX + 2) {
        last.text += ` ${text}`
        last.end = end
      } else {
        captions.push({ text, start, end, stableId: line.stable_id })
      }
    }
  }
  for (let index = 0; index < captions.length; index += 1) {
    const caption = captions[index]
    if (index + 1 < captions.length) caption.end = Math.min(caption.end, captions[index + 1].start - 0.03)
    caption.start = Math.max(caption.start, 0)
    if (caption.end - caption.start < 0.25) caption.end = caption.start + 0.25
  }
  return {
    captions: captions.map((caption, index) => ({
      id: `cap-${index}`,
      text: caption.text,
      start: Math.round(caption.start * 1000) / 1000,
      end: Math.round(caption.end * 1000) / 1000,
      stableId: caption.stableId,
    })),
    missed,
  }
}