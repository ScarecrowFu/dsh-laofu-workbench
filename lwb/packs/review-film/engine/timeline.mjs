/**
 * Voice timeline: per-sentence WAVs → one track plus the exact cue table the
 * picture compiler uses.
 *
 * Same layout contract as the source engine's `build_voice.py`: the first line
 * starts at `lead`, sentences inside a chapter butt together (their pauses are
 * in the audio), chapters are separated by `gapSec`, and the last sentence is
 * followed by the episode's `tail`. Every line start is rounded up to a whole
 * millisecond so a cue never lands half a sample early.
 */

import { copyFile, mkdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'

export const DEFAULT_LEAD = 0.15
export const DEFAULT_GAP_SEC = 0.9
export const REQUIRED_RATE = 24_000

export class VoiceError extends Error {
  constructor(message, code = 'VOICE') {
    super(message)
    this.name = 'VoiceError'
    this.code = code
  }
}

/** Parse a RIFF/WAVE header. PCM16 only, which is what the voice contract keeps. */
export function parseWav(buffer) {
  if (buffer.length < 44 || buffer.toString('ascii', 0, 4) !== 'RIFF' || buffer.toString('ascii', 8, 12) !== 'WAVE') {
    throw new VoiceError('不是有效的 WAV 文件。', 'VOICE_FORMAT')
  }
  let offset = 12
  let format = null
  let data = null
  while (offset + 8 <= buffer.length) {
    const id = buffer.toString('ascii', offset, offset + 4)
    const size = buffer.readUInt32LE(offset + 4)
    const body = offset + 8
    if (id === 'fmt ') {
      format = {
        code: buffer.readUInt16LE(body),
        channels: buffer.readUInt16LE(body + 2),
        rate: buffer.readUInt32LE(body + 4),
        bits: buffer.readUInt16LE(body + 14),
      }
    } else if (id === 'data') {
      data = { offset: body, size: Math.min(size, buffer.length - body) }
      break
    }
    offset = body + size + (size % 2)
  }
  if (!format || !data) throw new VoiceError('WAV 缺少 fmt 或 data 块。', 'VOICE_FORMAT')
  return { ...format, data, frames: Math.floor(data.size / (format.channels * format.bits / 8)) }
}

/**
 * Build the voice timeline from `<voiceDir>/<stableId>.wav`.
 *
 * `voiceOverrides` lets an isolated edit preview substitute one sentence's
 * audio without touching the project: `{ [stableId]: { buffer, words?,
 * ignoreWords? } }`. A replaced or placeholder voice must never inherit the
 * previous sentence's word timings, so callers set `ignoreWords: true` and the
 * words are distributed across the new audio instead.
 *
 * `buildDir` and `copyLines` keep preview work inside a temporary directory;
 * the original `voice/build` is only the default.
 *
 * @returns `{ total, lines }` where `lines[i]` is
 *   `{ stable_id, start, dur, sub, words: [{t, w}], cues: [], sec, name, file }`
 *   with absolute times in seconds.
 */
export async function buildVoiceTimeline({
  episodeDir,
  rows,
  episode,
  signal,
  voiceDir = join(episodeDir, 'voice'),
  buildDir = join(voiceDir, 'build'),
  voiceOverrides = {},
  copyLines = true,
  writeFullTrack = true,
}) {
  const wordsPath = join(voiceDir, 'words.json')
  let wordsMap = {}
  try {
    wordsMap = JSON.parse(await readFile(wordsPath, 'utf8'))
    if (!wordsMap || typeof wordsMap !== 'object' || Array.isArray(wordsMap)) wordsMap = {}
  } catch (error) {
    if (error?.code !== 'ENOENT') throw new VoiceError('voice/words.json 不是有效 JSON。', 'VOICE_WORDS')
  }

  const missing = rows.filter((row) => !row.stableId)
  if (missing.length) throw new VoiceError('有句子缺少稳定 ID。', 'VOICE_INPUT')
  const files = []
  for (const row of rows) {
    signal?.throwIfAborted?.()
    const override = voiceOverrides?.[row.stableId]
    const path = join(voiceDir, `${row.stableId}.wav`)
    let buffer
    if (override?.buffer) {
      buffer = override.buffer
    } else {
      try {
        buffer = await readFile(path)
      } catch {
        throw new VoiceError(`缺少第 ${row.index} 句的配音：voice/${row.stableId}.wav`, 'VOICE_MISSING')
      }
    }
    const wav = parseWav(buffer)
    if (wav.channels !== 1 || wav.bits !== 16 || wav.code !== 1) {
      throw new VoiceError(`voice/${row.stableId}.wav 需要 16bit 单声道 PCM。`, 'VOICE_FORMAT')
    }
    if (wav.rate !== REQUIRED_RATE) {
      throw new VoiceError(`voice/${row.stableId}.wav 需要 24 kHz，当前 ${wav.rate} Hz。`, 'VOICE_FORMAT')
    }
    const duration = wav.frames / wav.rate
    // A substituted voice (new WAV or a silence placeholder) has no reliable
    // word table. Reusing the old one would put the old words' timing under
    // the new sound, so callers ask for an even distribution instead.
    const sourceWords = override?.ignoreWords ? null : (override?.words ?? wordsMap[row.stableId])
    const words = normalizeWords(sourceWords, row.text, duration, row.stableId)
    files.push({ row, buffer, wav, duration, words })
  }

  const perMs = REQUIRED_RATE / 1000
  const lead = DEFAULT_LEAD
  const tail = Math.min(10, Math.max(0, Number(episode?.tail ?? 1)))
  let position = Math.round(lead * REQUIRED_RATE)
  const lines = []
  for (let index = 0; index < files.length; index += 1) {
    const { row, duration, words } = files[index]
    const start = position / REQUIRED_RATE
    lines.push({
      stable_id: row.stableId,
      start: round(start, 3),
      dur: round(duration, 3),
      sub: row.sub,
      words: words.map((word) => ({ t: round(start + word.t, 3), w: word.w })),
      cues: [],
      sec: row.chapterIndex + 1,
      name: row.chapter,
      file: `${row.stableId}.wav`,
    })
    const next = files[index + 1]
    let gap = tail
    if (next) gap = next.row.chapterIndex === row.chapterIndex ? 0 : DEFAULT_GAP_SEC
    const nextPosition = position + files[index].wav.frames + Math.round(gap * REQUIRED_RATE)
    position = Math.ceil(nextPosition / perMs) * perMs
  }
  const total = round(position / REQUIRED_RATE, 3)

  // One track: each sentence placed at its start; a peak over int16 is a hard error.
  let samples = null
  if (writeFullTrack) {
    samples = new Int16Array(Math.round(total * REQUIRED_RATE))
    for (let index = 0; index < files.length; index += 1) {
      const { buffer, wav } = files[index]
      const start = Math.round(lines[index].start * REQUIRED_RATE)
      const source = new Int16Array(buffer.buffer, buffer.byteOffset + wav.data.offset, wav.frames)
      for (let i = 0; i < source.length && start + i < samples.length; i += 1) {
        const value = samples[start + i] + source[i]
        if (value > 32767 || value < -32768) throw new VoiceError('整轨削波了', 'VOICE_CLIP')
        samples[start + i] = value
      }
    }
  }

  await mkdir(join(buildDir, 'lines'), { recursive: true, mode: 0o700 })
  if (samples) await writeFile(join(buildDir, 'voice_full.wav'), encodeWav(samples, REQUIRED_RATE), { mode: 0o600 })
  if (copyLines) {
    for (let index = 0; index < files.length; index += 1) {
      const { row, buffer } = files[index]
      const dest = join(buildDir, 'lines', `${row.stableId}.wav`)
      const override = voiceOverrides?.[row.stableId]
      if (override?.buffer) {
        // The project may still hold the old WAV for this sentence. Copying it
        // would silently put the previous take back under the new timing, so an
        // override is always written from the exact buffer that was timed.
        await writeFile(dest, buffer, { mode: 0o600 })
      } else {
        await copyFile(join(voiceDir, `${row.stableId}.wav`), dest)
      }
    }
  }
  const timeline = { total, lines }
  await writeFile(join(buildDir, 'timeline.json'), JSON.stringify(timeline, null, 2), { mode: 0o600 })
  await writeFile(join(buildDir, 'voice_report.json'), JSON.stringify({
    params: { lead, gap_sec: DEFAULT_GAP_SEC, tail, sample_rate: REQUIRED_RATE },
    total,
    sections: chaptersOf(timeline, rows),
    lines: lines.map((line) => ({
      stable_id: line.stable_id,
      sec: line.sec,
      secName: line.name,
      start: line.start,
      end: round(line.start + line.dur, 3),
      dur: line.dur,
      text: line.sub,
      words: line.words.length,
    })),
  }, null, 2), { mode: 0o600 })
  return timeline
}

function round(value, digits) {
  const factor = 10 ** digits
  return Math.round(value * factor) / factor
}

function normalizeWords(words, text, duration, stableId) {
  if (Array.isArray(words) && words.length > 0) {
    const normalized = words.map((word) => ({ w: String(word.w ?? ''), t: Number(word.t) }))
    if (normalized.some((word) => !Number.isFinite(word.t) || word.t < 0 || word.t > duration + 0.02)) {
      throw new VoiceError(`voice/words.json 里 ${stableId} 的词时间超出音频。`, 'VOICE_WORDS')
    }
    return normalized
  }
  const chars = Array.from(text)
  return chars.map((character, index) => ({ w: character, t: round(index * duration / Math.max(1, chars.length), 4) }))
}

/**
 * Chapter spans on the 30 fps grid, exactly as `buildEpisodeScenes` derives
 * them: the first chapter starts at 0, every later chapter starts at the
 * rounded first line, and the last one ends at the rounded timeline total.
 *
 * Keeping this in one place matters for reuse: a sentence-length change that
 * is not a whole number of frames may move a later chapter by one frame, but
 * the chapter's own relative rows stay identical and its master remains valid
 * apart from a one-frame fit.
 */
export function chapterFrameBounds(lines, total, fps = 30) {
  const chapters = [...new Set(lines.map((line) => line.sec))].sort((left, right) => left - right)
  return chapters.map((sec, index) => {
    const chapterLines = lines.filter((line) => line.sec === sec)
    const next = index + 1 < chapters.length
      ? lines.find((line) => line.sec === chapters[index + 1])
      : null
    const startFrame = index === 0 ? 0 : Math.round(chapterLines[0].start * fps)
    const endFrame = next ? Math.round(next.start * fps) : Math.round(total * fps)
    return {
      sec,
      name: `h${sec}`,
      startFrame,
      endFrame,
      frames: endFrame - startFrame,
      start: startFrame / fps,
      end: endFrame / fps,
      first: chapterLines[0]?.stable_id ?? null,
      last: chapterLines[chapterLines.length - 1]?.stable_id ?? null,
    }
  })
}

function chaptersOf(timeline, rows) {
  const map = new Map()
  for (const line of timeline.lines) {
    const list = map.get(line.sec) ?? []
    list.push(line)
    map.set(line.sec, list)
  }
  return [...map.entries()].map(([sec, list]) => ({
    id: `h${sec}`,
    name: list[0].name,
    n: list.length,
    first: list[0].stable_id,
    last: list[list.length - 1].stable_id,
    start: list[0].start,
    end: round(list[list.length - 1].start + list[list.length - 1].dur, 3),
    chars: rows.filter((row) => row.chapterIndex + 1 === sec).reduce((sum, row) => sum + row.chars, 0),
  }))
}

export function encodeWav(samples, rate = REQUIRED_RATE) {
  const data = Buffer.from(samples.buffer, samples.byteOffset, samples.byteLength)
  const header = Buffer.alloc(44)
  header.write('RIFF', 0, 'ascii')
  header.writeUInt32LE(36 + data.length, 4)
  header.write('WAVE', 8, 'ascii')
  header.write('fmt ', 12, 'ascii')
  header.writeUInt32LE(16, 16)
  header.writeUInt16LE(1, 20)
  header.writeUInt16LE(1, 22)
  header.writeUInt32LE(rate, 24)
  header.writeUInt32LE(rate * 2, 28)
  header.writeUInt16LE(2, 32)
  header.writeUInt16LE(16, 34)
  header.write('data', 36, 'ascii')
  header.writeUInt32LE(data.length, 40)
  return Buffer.concat([header, data])
}