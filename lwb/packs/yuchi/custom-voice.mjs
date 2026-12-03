/**
 * Custom reference audio: validation, loudness normalisation, digest.
 *
 * Why this exists at all: a user may bring their own recording instead of picking
 * one of the five candidates. That recording becomes the fish's voice for every
 * later synthesis, so the three things that can quietly ruin it are checked here
 * rather than trusted to the file picker:
 *
 * 1. **Format.** Only 16-bit PCM WAV. Decoding mp3/flac/ogg needs a codec the pack
 *    does not ship, and pretending to accept them would fail later inside the TTS
 *    call with a much less useful error.
 * 2. **Length.** Too short and the clone is unstable; too long is pointless. The
 *    reference audio is the only sample the server ever gets.
 * 3. **Loudness.** The recording's volume floor gets replicated along with the
 *    timbre — a quiet phone memo makes a permanently quiet fish. Normalised up
 *    front, once, instead of compensating on every later synthesis.
 *
 * @module yuchi/custom-voice
 */

import { createHash } from 'node:crypto'

/** Reference audio outside this range is rejected. */
export const MIN_SECONDS = 8
export const MAX_SECONDS = 20

/** -20 dBFS: loud enough to clone cleanly, quiet enough to leave peak headroom. */
const TARGET_RMS = 0.1
const PEAK_CEILING = 32000
const MAX_GAIN = 4
const MIN_GAIN = 0.25

/**
 * Read a RIFF/WAVE header.
 *
 * Returns the offsets instead of a decoded float array: callers either normalise in
 * place (cheap) or only need the duration (cheaper). Throws with a user-facing
 * message, because these strings reach the settings UI verbatim.
 *
 * @param {Buffer} bytes
 */
export function parseWav(bytes) {
  // Magic first, length second. A 29-byte mp3 should be told "this is not a WAV",
  // not "unreadable" — the two messages send the user to different fixes.
  if (!Buffer.isBuffer(bytes) || bytes.length < 12) throw new Error('这段音频读不出来，换一段试试。')
  if (bytes.toString('ascii', 0, 4) !== 'RIFF' || bytes.toString('ascii', 8, 12) !== 'WAVE') {
    throw new Error('只支持 WAV 文件。用 16k 以上的单声道 WAV 最稳。')
  }
  if (bytes.length < 44) throw new Error('这个 WAV 太短了，换一段试试。')
  let offset = 12
  let fmt = null
  let data = null
  while (offset + 8 <= bytes.length) {
    const id = bytes.toString('ascii', offset, offset + 4)
    const size = bytes.readUInt32LE(offset + 4)
    const body = offset + 8
    if (id === 'fmt ') {
      fmt = {
        format: bytes.readUInt16LE(body),
        channels: bytes.readUInt16LE(body + 2),
        sampleRate: bytes.readUInt32LE(body + 4),
        byteRate: bytes.readUInt32LE(body + 8),
        bitsPerSample: bytes.readUInt16LE(body + 14),
      }
    } else if (id === 'data') {
      data = { offset: body, length: Math.min(size, bytes.length - body) }
      break
    }
    if (size <= 0 || body + size > bytes.length) break
    offset = body + size + (size % 2)
  }
  if (!fmt || !data) throw new Error('这个 WAV 缺 fmt 或 data 块，换一段试试。')
  if (fmt.format !== 1 || fmt.bitsPerSample !== 16) {
    throw new Error('只支持 16 位未压缩 PCM 的 WAV。手机录音请先导出成 WAV。')
  }
  if (!fmt.channels || !fmt.sampleRate || !fmt.byteRate) throw new Error('这个 WAV 的参数不完整。')
  const duration = data.length / fmt.byteRate
  return { ...fmt, dataOffset: data.offset, dataLength: data.length, duration }
}

/**
 * Scale 16-bit PCM to {@link TARGET_RMS}, keeping peaks under the ceiling.
 *
 * A copy is always returned: the caller may still hold the original bytes (for the
 * digest), and mutating a buffer someone else owns is the kind of bug that only
 * shows up as "the second upload sounds different".
 *
 * @param {Buffer} bytes
 * @param {ReturnType<typeof parseWav>} header
 */
export function normalizeLoudness(bytes, header) {
  const out = Buffer.from(bytes)
  const count = Math.floor(header.dataLength / 2)
  if (count === 0) return out

  const sampleAt = (index) => out.readInt16LE(header.dataOffset + index * 2)

  let sum = 0
  let peak = 0
  for (let i = 0; i < count; i += 1) {
    const value = sampleAt(i)
    sum += value * value
    const magnitude = Math.abs(value)
    if (magnitude > peak) peak = magnitude
  }
  const rms = Math.sqrt(sum / count) / 32768
  if (!Number.isFinite(rms) || rms <= 0 || peak === 0) return out

  let gain = TARGET_RMS / rms
  gain = Math.max(MIN_GAIN, Math.min(MAX_GAIN, gain))
  if (peak * gain > PEAK_CEILING) gain = PEAK_CEILING / peak
  if (!Number.isFinite(gain) || Math.abs(gain - 1) < 0.02) return out

  const clamp = (value) => (value > 32767 ? 32767 : value < -32768 ? -32768 : value)
  for (let i = 0; i < count; i += 1) {
    out.writeInt16LE(clamp(Math.round(sampleAt(i) * gain)), header.dataOffset + i * 2)
  }
  return out
}

/** Content digest, so the same recording is stored once even if renamed. */
export function digestOf(bytes) {
  return createHash('sha256').update(bytes).digest('hex')
}

/** A canonical 44-byte-header WAV around raw frames, so a cut clip is still a WAV. */
function wavFrom(pcm, { sampleRate, channels }) {
  const blockAlign = channels * 2
  const head = Buffer.alloc(44)
  head.write('RIFF', 0, 'ascii')
  head.writeUInt32LE(36 + pcm.length, 4)
  head.write('WAVE', 8, 'ascii')
  head.write('fmt ', 12, 'ascii')
  head.writeUInt32LE(16, 16)
  head.writeUInt16LE(1, 20)
  head.writeUInt16LE(channels, 22)
  head.writeUInt32LE(sampleRate, 24)
  head.writeUInt32LE(sampleRate * blockAlign, 28)
  head.writeUInt16LE(blockAlign, 32)
  head.writeUInt16LE(16, 34)
  head.write('data', 36, 'ascii')
  head.writeUInt32LE(pcm.length, 40)
  return Buffer.concat([head, pcm])
}

/**
 * How many frames of near-silence the recording opens with.
 *
 * A phone memo usually starts with a second of room tone and a breath. Taking the
 * first 20 seconds of a 21-second memo would spend 1 of them on nothing, so the
 * window starts after the quiet part — but never so late that less than
 * {@link MIN_SECONDS} would remain.
 */
function leadingSilence(bytes, header, maxFrames) {
  const frameBytes = header.channels * 2
  const totalFrames = Math.floor(header.dataLength / frameBytes)
  let peak = 0
  for (let frame = 0; frame < totalFrames; frame += 1) {
    for (let channel = 0; channel < header.channels; channel += 1) {
      const magnitude = Math.abs(bytes.readInt16LE(header.dataOffset + frame * frameBytes + channel * 2))
      if (magnitude > peak) peak = magnitude
    }
  }
  if (!peak) return 0

  const threshold = Math.max(300, peak * 0.04)
  const block = Math.max(1, Math.round(header.sampleRate * 0.02))
  let frame = 0
  while (frame < Math.min(maxFrames, totalFrames)) {
    const end = Math.min(frame + block, totalFrames)
    let loud = false
    for (let index = frame; index < end && !loud; index += 1) {
      for (let channel = 0; channel < header.channels; channel += 1) {
        if (Math.abs(bytes.readInt16LE(header.dataOffset + index * frameBytes + channel * 2)) >= threshold) { loud = true; break }
      }
    }
    if (loud) break
    frame = end
  }
  return frame
}

/**
 * Cut an over-long recording down to `limitSeconds`.
 *
 * Sending a 40-second memo back with "too long" is a chore for the user and a
 * rejection we can avoid: the extra seconds carry nothing a clone needs. Silence
 * at the head is dropped first, so the kept window is speech.
 *
 * When the head silence alone is longer than the overflow, the clip is allowed to
 * come out **shorter** than the limit rather than padded with more silence: a
 * 25-second take that opens with 12 quiet seconds becomes 13 seconds of speech,
 * which is still a better sample than 20 seconds half full of room tone. It never
 * goes below {@link MIN_SECONDS} — a take that is mostly silence has nothing more
 * to give.
 *
 * @returns {{bytes: Buffer, droppedSilence: number}|null} null when already short enough.
 */
export function trimToLimit(bytes, header, limitSeconds) {
  const frameBytes = header.channels * 2
  const totalFrames = Math.floor(header.dataLength / frameBytes)
  const limitFrames = Math.floor(limitSeconds * header.sampleRate)
  if (totalFrames <= limitFrames) return null

  const floorFrames = Math.round(MIN_SECONDS * header.sampleRate)
  const maxStart = Math.max(0, totalFrames - floorFrames)
  const start = Math.min(leadingSilence(bytes, header, maxStart), maxStart)
  const frames = Math.min(limitFrames, totalFrames - start)
  const pcm = bytes.subarray(header.dataOffset + start * frameBytes, header.dataOffset + (start + frames) * frameBytes)
  return {
    bytes: wavFrom(pcm, header),
    droppedSilence: Math.round((start / header.sampleRate) * 100) / 100,
  }
}

/**
 * Validate a user-supplied recording and return the bytes worth keeping.
 *
 * Too short is still refused — nothing can be invented to fill it. Too long is
 * not: it is cut to {@link MAX_SECONDS} and reported back, because "20.5 秒"
 * is not a mistake worth making a person fix.
 *
 * @param {Buffer} bytes
 * @returns {{bytes: Buffer, seconds: number, sourceSeconds: number, trimmed: boolean, droppedSilence: number, sampleRate: number, channels: number, digest: string, gainApplied: boolean}}
 */
export function prepareCustomVoice(bytes) {
  const header = parseWav(bytes)
  const sourceSeconds = Math.round(header.duration * 100) / 100
  if (sourceSeconds < MIN_SECONDS) {
    throw new Error(`这段只有 ${sourceSeconds} 秒，至少要 ${MIN_SECONDS} 秒，不然复刻不稳。`)
  }

  const trimmed = trimToLimit(bytes, header, MAX_SECONDS)
  const kept = trimmed ? trimmed.bytes : bytes
  const keptHeader = trimmed ? parseWav(kept) : header
  const normalized = normalizeLoudness(kept, keptHeader)
  return {
    bytes: normalized,
    seconds: Math.round(keptHeader.duration * 100) / 100,
    sourceSeconds,
    trimmed: Boolean(trimmed),
    droppedSilence: trimmed ? trimmed.droppedSilence : 0,
    sampleRate: keptHeader.sampleRate,
    channels: keptHeader.channels,
    digest: digestOf(normalized),
    gainApplied: !normalized.equals(kept),
  }
}
