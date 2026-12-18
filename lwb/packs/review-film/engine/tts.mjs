/**
 * LWB voiceover, one sentence at a time.
 *
 * Per-line synthesis is deliberate: the scene compiler needs the exact start of
 * every sentence to place shots and captions. A single long track would have to
 * be re-segmented by ASR, which is both slower and less exact.
 *
 * Every line is cached by text + voice + settings, so editing one sentence
 * re-synthesizes one sentence. The audio is normalized to the pack's 24 kHz
 * mono PCM16 contract before it is allowed into the timeline.
 */

import { createHash } from 'node:crypto'
import { copyFile, mkdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { runCommand } from './scene-compiler.mjs'
import { parseWav } from './timeline.mjs'
import { VOICE_TEXT_LIMIT } from './voice-approval.mjs'

export const TTS_PATH = '/api/v2/audio/speech'
export const TTS_MODEL = 'qwen-audio-3.1-tts-plus'
const POLL_MS = 1500
const LINE_TIMEOUT_MS = 180_000
const MAX_AUDIO_BYTES = 20 * 1024 * 1024
const CONCURRENCY = 3
const SUBMIT_GAP_MS = 1200
const MAX_SUBMIT_ATTEMPTS = 4

export class TtsError extends Error {
  constructor(message, code = 'TTS') {
    super(message)
    this.name = 'TtsError'
    this.code = code
  }
}

function delay(milliseconds, signal) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(signal.reason ?? new Error('aborted'))
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', abort)
      resolve()
    }, milliseconds)
    const abort = () => {
      clearTimeout(timer)
      reject(signal.reason ?? new Error('aborted'))
    }
    signal?.addEventListener('abort', abort, { once: true })
  })
}

function throwIfAborted(signal) {
  if (!signal?.aborted) return
  throw signal.reason instanceof Error ? signal.reason : new TtsError('配音已取消。', 'TTS_ABORTED')
}

/**
 * Only a structured 429 is a clear rate-limit rejection. Arbitrary error text
 * that happens to contain "429" must not trigger a paid resubmission.
 */
function rateLimited(value) {
  const codes = [value?.code, value?.status, value?.error?.code, value?.error?.status]
  return codes.some((code) => code === 429 || code === '429')
}

function stringAt(value, paths) {
  for (const path of paths) {
    let current = value
    for (const key of path) current = current?.[key]
    if (typeof current === 'string' && current.trim()) return current.trim()
  }
  return null
}

/** Unwrap the ATS envelope, or report what the service said. */
export function serviceData(body, label) {
  if (body?.success === true && body.data && typeof body.data === 'object') return body.data
  if (body?.code === 'ok' && body.data && typeof body.data === 'object') return body.data
  if (body && typeof body === 'object' && body.code === undefined && body.success === undefined) return body
  const detail = body?.message || body?.error?.message || `${label}没有返回有效数据。`
  throw new TtsError(String(detail), rateLimited(body) ? 'TTS_RATE_LIMIT' : 'TTS_SERVICE')
}

async function request(service, path, init, label) {
  if (!service?.request) throw new TtsError('LWB 配音服务不可用，请先登录 LWB 账号。', 'TTS_ACCOUNT')
  try {
    return serviceData(await service.request(path, init), label)
  } catch (error) {
    if (error instanceof TtsError) throw error
    const message = String(error?.message ?? error)
    if (rateLimited(error)) throw new TtsError(`${label}被限流：${message}`, 'TTS_RATE_LIMIT')
    if (/abort|timeout/iu.test(message)) throw new TtsError(`${label}超时，请稍后重试。`, 'TTS_TIMEOUT')
    throw new TtsError(`${label}失败：${message}`, 'TTS_SERVICE')
  }
}

/** Global pacing for submissions: a burst of 120 lines trips the service rate limit. */
async function pace(gate, signal, gapMs) {
  const now = Date.now()
  const at = Math.max(now, gate.next, gate.blockedUntil)
  gate.next = at + gapMs
  if (at > now) await delay(at - now, signal)
}

async function submitTts({ service, body, signal, gate, gapMs, label, assertTarget, row, target }) {
  for (let attempt = 1; attempt <= MAX_SUBMIT_ATTEMPTS; attempt += 1) {
    await pace(gate, signal, gapMs)
    // The target may change while this line waits for its submission slot.
    // These are the last checks before the paid POST, on every attempt.
    throwIfAborted(signal)
    await assertWritable(assertTarget, row, target)
    try {
      return await request(service, TTS_PATH, { method: 'POST', body: JSON.stringify(body), signal }, label)
    } catch (error) {
      if (error?.code !== 'TTS_RATE_LIMIT' || attempt === MAX_SUBMIT_ATTEMPTS) throw error
      const seconds = Number(/retry after (\d+)/iu.exec(String(error.message))?.[1] ?? 15)
      gate.blockedUntil = Date.now() + (seconds + 1) * 1000
    }
  }
  throw new TtsError(`${label}提交失败。`, 'TTS_SUBMIT')
}

async function pollJob(service, jobId, signal, label, pollMs = POLL_MS) {
  const deadline = Date.now() + LINE_TIMEOUT_MS
  while (Date.now() < deadline) {
    signal?.throwIfAborted?.()
    const job = await request(service, `/api/v2/jobs/${encodeURIComponent(jobId)}`, { method: 'GET', signal }, `${label}状态`)
    const status = String(job.status ?? job.job_status ?? '').toLowerCase()
    if (['succeeded', 'success', 'completed'].includes(status)) return job
    if (['failed', 'cancelled', 'canceled'].includes(status)) {
      const reason = stringAt(job, [['error', 'message'], ['error_message'], ['message']]) || '没有给出原因'
      throw new TtsError(`${label}失败：${reason}`, 'TTS_FAILED')
    }
    if (!['queued', 'pending', 'processing', 'running', 'in_progress', ''].includes(status)) {
      throw new TtsError(`${label}返回了未知状态：${status}`, 'TTS_STATUS')
    }
    await delay(pollMs, signal)
  }
  throw new TtsError(`${label}超时（${LINE_TIMEOUT_MS / 60_000} 分钟）。`, 'TTS_TIMEOUT')
}

async function download(fetchImpl, url, signal) {
  if (!/^https:\/\//u.test(url)) throw new TtsError('配音地址不是 HTTPS，已拒绝下载。', 'TTS_DOWNLOAD')
  const response = await fetchImpl(url, { redirect: 'error', signal })
  if (!response.ok) throw new TtsError(`下载配音失败（HTTP ${response.status}）。`, 'TTS_DOWNLOAD')
  const bytes = Buffer.from(await response.arrayBuffer())
  if (!bytes.length || bytes.length > MAX_AUDIO_BYTES) throw new TtsError('下载的配音文件无效或过大。', 'TTS_DOWNLOAD')
  return bytes
}

function cacheKey(row, voice, model) {
  return createHash('sha256').update(JSON.stringify([
    model, voice.source, voice.voiceId ?? null, voice.rate ?? 1, voice.volume ?? 1, voice.pitch ?? 1, row.text,
  ])).digest('hex').slice(0, 40)
}

async function convertToContract(source, destination, signal) {
  await runCommand(process.env.LWB_FFMPEG?.trim() || 'ffmpeg', [
    '-nostdin', '-v', 'error', '-y', '-i', source,
    '-ac', '1', '-ar', '24000', '-c:a', 'pcm_s16le', '-f', 'wav', destination,
  ], { signal })
  const wav = parseWav(await readFile(destination))
  if (wav.channels !== 1 || wav.bits !== 16 || wav.rate !== 24_000) {
    throw new TtsError('配音转码后不是 24 kHz 单声道 PCM。', 'TTS_FORMAT')
  }
}

async function assertWritable(assertTarget, row, target) {
  if (!assertTarget) return
  try {
    await assertTarget({ row, target })
  } catch (error) {
    throw error instanceof TtsError
      ? error
      : new TtsError(String(error?.message ?? error), 'TTS_TARGET_CHANGED')
  }
}

async function synthesizeOne({
  service, fetchImpl, row, voice, model, cacheDir, voiceDir, signal, pollMs, gate, submitGapMs,
  assertTarget, exclusiveTarget,
}) {
  const key = cacheKey(row, voice, model)
  const cached = join(cacheDir, `${key}.wav`)
  const target = join(voiceDir, `${row.stableId}.wav`)
  let duration = null
  try {
    const info = await stat(cached)
    if (info.size > 44) duration = parseWav(await readFile(cached)).frames / 24_000
  } catch { /* not cached */ }

  if (duration === null) {
    const body = {
      text: row.text,
      model,
      output_format: 'wav',
      voice_settings: {
        rate: Number(voice.rate ?? 1),
        volume: Number(voice.volume ?? 1),
        pitch: Number(voice.pitch ?? 1),
      },
      ...(voice.source === 'system' || voice.source === 'preset' ? { voice_source: voice.source } : {}),
      ...(voice.voiceId ? { voice_id: voice.voiceId } : {}),
    }
    const submitted = await submitTts({
      service, body, signal, gate, gapMs: submitGapMs, label: `第 ${row.index} 句配音提交`,
      assertTarget, row, target,
    })
    const jobId = stringAt(submitted, [['jobId'], ['job_id'], ['task_id'], ['id']])
    if (!jobId) throw new TtsError('LWB 配音没有返回任务标识。', 'TTS_SUBMIT')
    const job = await pollJob(service, jobId, signal, `第 ${row.index} 句配音`, pollMs)
    const url = stringAt(job, [['result', 'audio_url'], ['audio_url'], ['result', 'url'], ['url']])
    if (!url) throw new TtsError('LWB 配音没有返回音频地址。', 'TTS_SUBMIT')
    const bytes = await download(fetchImpl, url, signal)
    const raw = join(cacheDir, `${key}.raw`)
    await writeFile(raw, bytes, { mode: 0o600 })
    const temporary = join(cacheDir, `${key}.wav.tmp`)
    try {
      await convertToContract(raw, temporary, signal)
      await rename(temporary, cached)
    } finally {
      await rm(raw, { force: true })
      await rm(temporary, { force: true })
    }
    duration = parseWav(await readFile(cached)).frames / 24_000
  }

  // The last check runs after the audio is ready, so a manual upload made while
  // the job was pending still wins. `exclusiveTarget` then refuses to truncate
  // an existing file at all when filling a missing sentence.
  await assertWritable(assertTarget, row, target)
  if (exclusiveTarget) {
    const bytes = await readFile(cached)
    try {
      await writeFile(target, bytes, { mode: 0o600, flag: 'wx' })
    } catch (error) {
      if (error?.code === 'EEXIST') {
        throw new TtsError('这句在配音期间已经有新录音，已保留现有配音；请重新确认后再补配。', 'TTS_TARGET_CHANGED')
      }
      throw error
    }
  } else {
    await copyFile(cached, target)
  }
  return { stableId: row.stableId, file: `${row.stableId}.wav`, duration: Math.round(duration * 1000) / 1000 }
}

/**
 * Synthesize every row. Returns per-line results instead of throwing on the
 * first failure, so one bad sentence does not throw away the other 123.
 */
export async function synthesizeVoiceover({
  service, fetchImpl = globalThis.fetch, rows, voice = {}, model = process.env.LWB_REVIEW_FILM_TTS_MODEL?.trim() || TTS_MODEL,
  voiceDir, cacheDir, signal, onProgress, concurrency = CONCURRENCY, pollMs = POLL_MS, submitGapMs = SUBMIT_GAP_MS,
  assertTarget, exclusiveTarget = false,
}) {
  if (!service?.request) throw new TtsError('LWB 配音服务不可用，请先登录 LWB 账号。', 'TTS_ACCOUNT')
  if (!Array.isArray(rows) || rows.length === 0) throw new TtsError('没有可配音的句子。', 'TTS_INPUT')
  // The service rejects an over-limit request with a raw 400. Stop before any
  // submission so a long sentence cannot half-spend a batch.
  const tooLong = rows.find((row) => String(row?.text ?? '').length > VOICE_TEXT_LIMIT)
  if (tooLong) {
    throw new TtsError(
      `第 ${tooLong.index ?? tooLong.stableId ?? '?'} 句有 ${String(tooLong.text).length} 字，超过 LWB 单次配音上限 ${VOICE_TEXT_LIMIT} 字；请先拆分或缩短这句。`,
      'TTS_TEXT_LIMIT',
    )
  }
  await mkdir(voiceDir, { recursive: true, mode: 0o700 })
  await mkdir(cacheDir, { recursive: true, mode: 0o700 })
  const settings = { source: 'system', rate: 1, volume: 1, pitch: 1, ...voice }
  const results = new Array(rows.length)
  const gate = { next: 0, blockedUntil: 0 }
  let cursor = 0
  const workers = Array.from({ length: Math.min(concurrency, rows.length) }, async () => {
    for (;;) {
      const index = cursor
      cursor += 1
      if (index >= rows.length) return
      signal?.throwIfAborted?.()
      const row = rows[index]
      try {
        results[index] = await synthesizeOne({
          service, fetchImpl, row, voice: settings, model, cacheDir, voiceDir, signal, pollMs, gate, submitGapMs,
          assertTarget, exclusiveTarget,
        })
      } catch (error) {
        results[index] = {
          stableId: row.stableId,
          error: error instanceof TtsError ? error.message : String(error?.message ?? error),
        }
      }
      onProgress?.({
        done: results.filter(Boolean).length,
        total: rows.length,
        stableId: row.stableId,
        error: results[index].error ?? null,
      })
    }
  })
  await Promise.all(workers)
  const errors = results.map((result, index) => (result?.error ? { stableId: rows[index].stableId, message: result.error } : null)).filter(Boolean)
  return {
    results,
    errors,
    total: rows.length,
    voiced: results.filter((result) => result && !result.error).length,
    model,
    voice: { source: settings.source, voiceId: settings.voiceId ?? null },
  }
}