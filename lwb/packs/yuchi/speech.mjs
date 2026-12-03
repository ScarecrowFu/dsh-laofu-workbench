/**
 * Saying it out loud, through the LWB voice service.
 *
 * Three things have to line up before a sound comes out, and they come from three
 * different places, which is why this module exists at all:
 *
 *   1. **What she says** — `emotion.speakFrom` turns a mood key plus a line into
 *      provider-tagged text and delivery numbers (rate, pitch, instruction).
 *   2. **Whose voice** — the pack ships nineteen recordings. There are two ways to
 *      get one of them spoken, and which one applies depends on the service, not on
 *      the pack: a voice the service has registered is addressed by `voice_id`, and
 *      one it has not is sent as **reference audio with the job itself** — the
 *      service clones it on the fly, keys the clone by the audio's content hash, and
 *      shares it across accounts. The second path needs no registration step and no
 *      voice quota, which is why it is the default here. A service voice remains the
 *      last resort: a fish that cannot speak at all is worse than a fish in the
 *      wrong voice.
 *   3. **Whether we may** — login, service availability, and points. There is no
 *      per-day line budget: the account balance is the budget, the service bills
 *      against it, and a second counter in the pack could only disagree with it.
 *      It also had the wrong shape — counted per fish, while the balance is per
 *      account, so with six fish it bounded nothing — and it fired on new
 *      sentences, which is exactly the moment the product is supposed to work.
 *
 * Two rules shape the code more than anything else:
 *
 * **Never throw for a "not now".** A fish that cannot speak is a quiet fish, not a
 * broken page. Everything that can be awaited returns `{ ok: false, reason }` with
 * a sentence a person can read.
 *
 * **Never pay twice for the same sentence.** Synthesis is metered. The cache key is
 * a hash of everything that reaches the provider (model, voice, instruction, rate,
 * pitch, tagged text), so the same line in the same mood is free the second time
 * and a different mood is correctly a different file.
 *
 * **Two containers, one bill.** The page plays `mp3` because every browser does;
 * a Feishu voice bubble is Ogg/Opus and will not take anything else. The service
 * speaks both (`output_format`), so the pack never transcodes: it asks for the
 * container the destination needs and checks the bytes it got back. Asking for
 * `opus` and receiving an mp3 anyway is a service that ignored the field, and
 * uploading those bytes as a voice bubble produces a bubble nobody can play — so
 * that case is a refused line, not a silent format swap.
 *
 * @module yuchi/speech
 */

import { createHash } from 'node:crypto'
import { access, mkdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'

import { voiceManifest, voiceReferenceUrl } from './assets.mjs'
import { parseTagged, speakFrom } from './emotion.mjs'
import { defaultVoiceId } from './voices.mjs'

/**
 * The two models the service will accept from a capability pack.
 *
 * Both are wired upstream; `plus` is billed per character and sounds better,
 * `flash` is billed per token and is cheaper for short everyday lines. Anything
 * else is rejected by the service, so the whitelist lives here too rather than
 * letting a corrupted state file produce a 400 at the far end.
 */
export const SPEECH_MODELS = Object.freeze(['qwen-audio-3.1-tts-plus', 'qwen-audio-3.1-tts-flash'])

export const DEFAULT_SPEECH_MODEL = 'qwen-audio-3.1-tts-plus'

/**
 * Past this a line is not a line.
 *
 * The product rule is "short replies, long content stays text". A 500-character
 * answer read aloud is 90 seconds nobody listens to, and it is billed.
 */
export const MAX_SPEECH_CHARS = 240

/**
 * What the service will hand back, and what each container is for.
 *
 * `mp3` is the default because the tank's only requirement is "a browser can play
 * it". `opus` exists for one destination: Feishu voice bubbles are Ogg/Opus and
 * reject every other container, so that path asks for opus and never converts.
 */
export const SPEECH_FORMATS = Object.freeze(['mp3', 'opus'])

export const DEFAULT_SPEECH_FORMAT = 'mp3'

const FORMATS = {
  mp3: { extension: 'mp3', mime: 'audio/mpeg' },
  // The service answers `audio/ogg` holding an Opus stream — the same container
  // Feishu calls "opus", so the file keeps that extension rather than `.ogg`:
  // the name is what a human reads in the upload log.
  opus: { extension: 'opus', mime: 'audio/ogg' },
}

/** Anything unknown is mp3: a typo must not make her mute. */
export function normalizeFormat(value) {
  return SPEECH_FORMATS.includes(value) ? value : DEFAULT_SPEECH_FORMAT
}

const CACHE_DIR = 'speech'

/** The service's own default when no pack recording can be used at all. */
const SERVICE_FALLBACK_VOICE = 'longanhuan_v3.1'

/** `my-xxxx` ids are the user's own uploads, kept in the workspace, not the pack. */
const CUSTOM_VOICE = /^my-/u

/** A self-made voice has to be exactly the name the upload path produced. */
const CUSTOM_VOICE_FILE = /^my-[a-f0-9]{10}$/u

/**
 * Where the uploaded reference of each voice lives, and until when it is usable.
 *
 * Sending reference audio means uploading it first, and the service hands back an
 * asset id that expires after a day. Re-uploading 500 KB before every sentence
 * would be silly, so the id is kept next to the audio cache and reused until the
 * service says it is nearly stale. Losing this file costs one upload, nothing
 * else — which is why every write here is best-effort.
 */
const ASSET_CACHE_FILE = 'voice-assets.json'

/** Re-upload this long before the asset actually expires, so a slow line cannot land late. */
const ASSET_REUSE_MARGIN_MS = 10 * 60_000

/**
 * The hash that decides whether we already have this sentence.
 *
 * Every field that reaches the provider is in it. Leaving `rate` out, for example,
 * would make a whispered line reuse the normal delivery of the same words — the
 * kind of bug that sounds like a style choice and is impossible to debug later.
 *
 * The container is in it too, but only when it is not the default: mp3 keys are
 * already on disk from before this field existed, and an upgrade that orphans
 * paid-for audio would re-bill every line the first time it is played again.
 * @param {{ model: string, voice: string, instruction: string, rate: number, pitch: number, text: string, format?: string }} input
 */
export function cacheKeyOf(input) {
  const format = normalizeFormat(input.format)
  const canonical = [
    input.model,
    input.voice,
    input.instruction,
    String(input.rate),
    String(input.pitch),
    ...(format === DEFAULT_SPEECH_FORMAT ? [] : [format]),
    input.text,
  ].join('\u0000')
  return createHash('sha256').update(canonical, 'utf8').digest('hex')
}

/**
 * True when these bytes are an Ogg container carrying Opus.
 *
 * Checked rather than assumed: `output_format` is a request, and a service that
 * ignores it answers 200 with whatever it likes. A Feishu bubble uploaded with
 * mp3 bytes is accepted by the API and unplayable in the client, which is worse
 * than not sending audio at all.
 * @param {Buffer} bytes
 */
export function looksLikeOpus(bytes) {
  return Buffer.isBuffer(bytes)
    && bytes.length > 32
    && bytes.subarray(0, 4).toString('latin1') === 'OggS'
    && bytes.includes(Buffer.from('OpusHead', 'latin1'))
}

/**
 * Duration in milliseconds from the Ogg page granule positions, or null.
 *
 * Feishu needs `duration` on upload or the bubble shows 0:00; Opus granules are
 * always 48 kHz regardless of the sample rate the audio was encoded at. The last
 * page's granule is the total, so the largest wins.
 * @param {Buffer} bytes
 */
export function opusDurationMs(bytes) {
  if (!looksLikeOpus(bytes)) return null
  let offset = 0
  let granule = 0
  while (offset + 27 <= bytes.length) {
    if (bytes.subarray(offset, offset + 4).toString('latin1') !== 'OggS') break
    const value = bytes.readUInt32LE(offset + 10) * 2 ** 32 + bytes.readUInt32LE(offset + 6)
    if (Number.isFinite(value) && value > granule) granule = value
    const segments = bytes[offset + 26]
    let size = 27 + segments
    for (let index = 0; index < segments; index += 1) size += bytes[offset + 27 + index]
    if (size <= 27) break
    offset += size
  }
  return granule > 0 ? Math.round((granule / 48_000) * 1000) : null
}

/**
 * Turn a model's line into everything the service needs.
 *
 * The line may already carry tags the model wrote itself. Those are parsed first
 * and then re-emitted from the mood key, so a line can never end up with two
 * competing control tags — `[happy][sad]…` is two people talking.
 *
 * @param {string} text - the raw line, possibly tagged.
 * @param {string} [emotion] - a mood key from the twelve; wins over the line's own tag.
 * @returns {{ text: string, key: string, instruction: string, rate: number, pitch: number }|null}
 *   null when there is nothing to say.
 */
export function lineFor(text, emotion) {
  const raw = typeof text === 'string' ? text.trim() : ''
  if (!raw) return null
  const parsed = parseTagged(raw)
  // The caller usually knows better than the tag: the tank classifies the whole
  // reply, while the tag covers only the opening clause.
  const key = emotion || parsed.key
  const spoken = speakFrom(key, parsed.text)
  const value = spoken.text.trim()
  if (!value) return null
  return { text: value, key: spoken.key, instruction: spoken.instruction, rate: spoken.rate, pitch: spoken.pitch }
}

/** The last resort, and the shape every branch returns. */
function serviceVoice(packVoiceId) {
  return {
    kind: 'service',
    voiceId: SERVICE_FALLBACK_VOICE,
    cacheVoice: SERVICE_FALLBACK_VOICE,
    referenceFile: null,
    registered: false,
    packVoiceId: packVoiceId || null,
  }
}

/** A user's own recording, as it sits in the workspace. */
function customVoiceFile(store, id) {
  if (!store?.root || !CUSTOM_VOICE_FILE.test(id)) return null
  return join(store.root, 'voice', `${id}.wav`)
}

/** The reference route: we have the recording, so the request carries the audio. */
function referenceVoice(packVoiceId, referenceFile) {
  return {
    kind: 'reference',
    // There is no service-side id to report — the clone only exists as a side
    // effect of the job — so `voiceId` stays null rather than inventing one.
    voiceId: null,
    // Distinct from any service id, so switching voices always switches the cache.
    cacheVoice: `ref:${packVoiceId}`,
    referenceFile,
    registered: false,
    packVoiceId,
  }
}

/** True when the file is there. An asset without its recording is not an asset. */
async function exists(file) {
  try {
    await access(file)
    return true
  } catch {
    return false
  }
}

/**
 * Which voice to use, and by which of the two routes.
 *
 * Three answers, tried in this order:
 *
 * 1. `registered` — the manifest carries an `atsVoiceId`, so the id is enough.
 *    Cheapest request, so it wins whenever it exists.
 * 2. `reference` — we have the recording itself. The service clones it per the
 *    audio's content hash, which needs no registration and takes no voice quota;
 *    this is how all nineteen shipped voices work today.
 * 3. `service` — nothing usable, so the service's own default speaks. A wrong
 *    voice is a bad afternoon; silence reads as broken.
 *
 * @param {string|null} packVoiceId
 * @param {{ store?: object }} [options] - `store` for the workspace voice folder.
 * @returns {Promise<{ kind: 'registered'|'reference'|'service', voiceId: string|null, cacheVoice: string, referenceFile: string|URL|null, registered: boolean, packVoiceId: string|null }>}
 */
export async function resolveVoice(packVoiceId, { store } = {}) {
  const id = typeof packVoiceId === 'string' ? packVoiceId.trim() : ''
  if (!id) return serviceVoice(null)

  if (CUSTOM_VOICE.test(id)) {
    const file = customVoiceFile(store, id)
    return file && await exists(file) ? referenceVoice(id, file) : serviceVoice(id)
  }

  const manifest = await voiceManifest()
  if (!manifest[id]) return serviceVoice(id)

  const registered = manifest[id].atsVoiceId
  if (typeof registered === 'string' && registered.trim()) {
    const voiceId = registered.trim()
    return { kind: 'registered', voiceId, cacheVoice: voiceId, referenceFile: null, registered: true, packVoiceId: id }
  }

  const url = voiceReferenceUrl(id)
  return url && await exists(url) ? referenceVoice(id, url) : serviceVoice(id)
}

/**
 * Get the recording behind a voice onto the service, and return its asset id.
 *
 * The service will not take audio inline in the job body by URL, so it is upload
 * first, then name the asset. The id is reused while it is valid — one upload a
 * day per voice, not one per sentence.
 *
 * @param {{ scope: object, store: object, voice: { packVoiceId: string, referenceFile: string|URL }, signal?: AbortSignal, now?: () => Date }} options
 * @returns {Promise<{ ok: true, assetId: string, cached: boolean }|{ ok: false, reason: string }>}
 */
export async function ensureReferenceAsset({ scope, store, voice, signal, now = () => new Date() }) {
  const packVoiceId = String(voice?.packVoiceId || '').trim()
  if (!packVoiceId || !voice?.referenceFile) return { ok: false, reason: '这条音色没有可用的参考录音。' }

  const cachePath = join(store.root, CACHE_DIR, ASSET_CACHE_FILE)
  let cache = {}
  try {
    const parsed = JSON.parse(await readFile(cachePath, 'utf8'))
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) cache = parsed
  } catch { /* first run, or the file was lost: one extra upload, nothing more */ }

  const known = cache[packVoiceId]
  const expiresAt = Date.parse(known?.expiresAt ?? '')
  if (known?.assetId && Number.isFinite(expiresAt) && expiresAt - now().getTime() > ASSET_REUSE_MARGIN_MS) {
    return { ok: true, assetId: known.assetId, cached: true }
  }

  let bytes = null
  try {
    bytes = await readFile(voice.referenceFile)
  } catch {
    return { ok: false, reason: '这条音色的参考录音读不出来了。' }
  }
  if (!bytes?.length) return { ok: false, reason: '这条音色的参考录音是空的。' }

  let service = null
  try {
    service = await scope.account.open('tts', signal ? { signal } : {})
  } catch (error) {
    return { ok: false, reason: error instanceof Error ? error.message : '打不开语音服务。' }
  }

  let payload = null
  try {
    const form = new FormData()
    form.append('file', new Blob([bytes], { type: 'audio/wav' }), `${packVoiceId}.wav`)
    payload = await service.request('/api/v1/media/audio-uploads', { method: 'POST', body: form })
  } catch (error) {
    return { ok: false, reason: error instanceof Error ? error.message : '上传参考录音失败了。' }
  }

  const data = payload?.data && typeof payload.data === 'object' ? payload.data : payload
  const assetId = [data?.assetId, data?.asset_id].find((value) => typeof value === 'string' && value.trim())
  if (!assetId) return { ok: false, reason: '上传参考录音后没拿到资产 id。' }

  // No `expiresAt` means we do not know when it dies; assume a few hours rather
  // than caching it forever and failing the next line with an opaque 400.
  const expiry = typeof data?.expiresAt === 'string' && Number.isFinite(Date.parse(data.expiresAt))
    ? data.expiresAt
    : new Date(now().getTime() + 6 * 60 * 60_000).toISOString()

  try {
    await mkdir(join(store.root, CACHE_DIR), { recursive: true })
    await writeFile(
      cachePath,
      JSON.stringify({ ...cache, [packVoiceId]: { assetId, expiresAt: expiry } }),
      { mode: 0o600 },
    )
  } catch { /* the upload already happened; only the shortcut is lost */ }

  return { ok: true, assetId, cached: false }
}

/**
 * A number, or null.
 *
 * `Number(null)` is 0, which would read as "no points at all" and lock speech for
 * everyone whose account query returned an empty field. Absence and zero are
 * different answers here, so absence must stay absent.
 */
function numeric(value) {
  if (value === null || value === undefined || value === '') return null
  const parsed = Number(value)
  return Number.isFinite(parsed) ? parsed : null
}

/**
 * Why she cannot speak right now, in one sentence, or null when she can.
 *
 * Checked before synthesis so the common cases — not logged in, service not
 * configured, out of points — cost nothing and say what to do about it.
 */
export async function speechReadiness(scope) {
  const account = scope?.account
  if (!account?.status) return { ok: false, reason: '这个版本的宿主没有语音服务。' }
  let status = null
  try {
    status = await account.status('tts')
  } catch (error) {
    return { ok: false, reason: error instanceof Error ? error.message : '查不到语音服务的状态。' }
  }
  if (!status?.authenticated) return { ok: false, reason: status?.reason || '请先登录 LWB 账号。' }
  if (!status.configured) return { ok: false, reason: status?.reason || '语音服务暂不可用。' }
  const minimum = numeric(status.minimumPoints) ?? 0
  if (minimum > 0 && account.points) {
    const points = await account.points().catch(() => null)
    const available = numeric(points?.availablePoints)
    // 只有真的拿到了余额才拦。拿不到余额不等于没有余额。
    if (available !== null && available < minimum) {
      return { ok: false, reason: `积分不足，语音需要至少 ${minimum} 分，现在有 ${available} 分。` }
    }
  }
  return { ok: true, reason: null, minimumPoints: minimum }
}

/** Pull the audio URL out of either the synchronous or the polled shape. */
function audioUrlOf(payload) {
  const data = payload?.data && typeof payload.data === 'object' ? payload.data : payload
  const candidates = [data?.result?.audio_url, data?.audio_url, data?.result?.url]
  return candidates.find((value) => typeof value === 'string' && /^https?:\/\//u.test(value)) || ''
}

function jobStatusOf(payload) {
  const data = payload?.data && typeof payload.data === 'object' ? payload.data : payload
  return String(data?.status ?? '').trim().toLowerCase()
}

function jobIdOf(payload) {
  const data = payload?.data && typeof payload.data === 'object' ? payload.data : payload
  return [data?.job_id, data?.task_id, data?.id]
    .map((value) => (typeof value === 'string' ? value.trim() : ''))
    .find(Boolean) || ''
}

/**
 * `enrolling` / `synthesizing` / `completed` / `failed`.
 *
 * Only used for the timeout sentence: "还在准备声音" and "还在合成" are different
 * kinds of waiting, and the first one is the one a user is most likely to think
 * is broken.
 */
function jobStageOf(payload) {
  const data = payload?.data && typeof payload.data === 'object' ? payload.data : payload
  return String(data?.stage ?? '').trim().toLowerCase()
}

function charactersOf(payload) {
  const data = payload?.data && typeof payload.data === 'object' ? payload.data : payload
  const value = Number(data?.result?.characters)
  return Number.isFinite(value) ? value : null
}

/**
 * Ask the service for one line and bring the bytes back.
 *
 * The service answers `202 + job_id` and finishes the synthesis in the
 * background, so every line is a submit followed by a poll. The polling branch
 * used to be a courtesy for a not-yet-asynchronous service; since 2026-10-28 it
 * is the only path. `stage` tells us whether it is still enrolling a voice
 * (`enrolling`) or already speaking (`synthesizing`).
 *
 * @param {{ scope: object, request: { text: string, voiceId?: string|null, referenceAssetId?: string|null, model: string, instruction: string, rate: number, pitch: number, format?: string }, signal?: AbortSignal, pollMs?: number, timeoutMs?: number }} options
 * @returns {Promise<{ ok: true, bytes: Buffer, characters: number|null }|{ ok: false, reason: string }>}
 */
export async function synthesize({ scope, request, signal, pollMs = 1200, timeoutMs = 180_000 }) {
  let service = null
  try {
    service = await scope.account.open('tts', signal ? { signal } : {})
  } catch (error) {
    return { ok: false, reason: error instanceof Error ? error.message : '打不开语音服务。' }
  }

  const body = {
    text: request.text,
    // A voice the service has registered is named; one it has not is sent as
    // audio and cloned on the way in. The two fields are mutually exclusive at
    // the far end, so exactly one of them is ever set.
    //
    // `consent_accepted` is a legal assertion, not a formality: the service only
    // clones audio the caller vouches for. Everything the pack ships is a
    // **synthesized** recording — designed with the provider's own voice design,
    // then read by that designed voice — so there is no real person's voiceprint in
    // it and no third party to consent. A user's own upload (`my-*`) is the one case
    // where the answer is not ours to give; the upload hint says "only your own
    // voice, or a recording you have permission to use", and we assert on that.
    ...(request.referenceAssetId
      ? { reference_audio_asset_id: request.referenceAssetId, consent_accepted: true }
      : { voice_id: request.voiceId }),
    model: request.model,
    instruction: request.instruction,
    output_format: normalizeFormat(request.format),
    // Only send the two we actually use; a volume we do not set must stay the
    // provider's decision rather than become an implicit 1.
    voice_settings: { rate: request.rate, pitch: request.pitch },
  }

  let payload = null
  try {
    payload = await service.request('/api/v1/tts/jobs', { method: 'POST', body: JSON.stringify(body) })
  } catch (error) {
    return { ok: false, reason: error instanceof Error ? error.message : '语音服务拒绝了这次合成。' }
  }

  let url = audioUrlOf(payload)
  const status = jobStatusOf(payload)
  if (!url && status && !['completed', 'succeeded', 'success'].includes(status)) {
    const id = jobIdOf(payload)
    if (!id) return { ok: false, reason: '语音服务没有返回音频地址。' }
    const deadline = Date.now() + timeoutMs
    let stage = jobStageOf(payload)
    while (Date.now() < deadline) {
      if (signal?.aborted) return { ok: false, reason: '已经取消了。' }
      await new Promise((resolve) => setTimeout(resolve, pollMs))
      let polled = null
      try {
        polled = await service.request(`/api/v1/tts/jobs/${encodeURIComponent(id)}`, { method: 'GET' })
      } catch (error) {
        return { ok: false, reason: error instanceof Error ? error.message : '查不到合成进度。' }
      }
      const state = jobStatusOf(polled)
      stage = jobStageOf(polled) || stage
      url = audioUrlOf(polled)
      if (url && (!state || ['completed', 'succeeded', 'success'].includes(state))) {
        payload = polled
        break
      }
      if (['failed', 'cancelled', 'canceled'].includes(state)) {
        const data = polled?.data && typeof polled.data === 'object' ? polled.data : polled
        return { ok: false, reason: `合成失败：${data?.error_message || data?.error?.message || '没有给出原因'}` }
      }
    }
    if (!url) return { ok: false, reason: `合成超时了（${stage === 'enrolling' ? '还在准备声音' : '还在合成'}）。` }
  }
  if (!url) return { ok: false, reason: '语音服务没有返回音频地址。' }

  let bytes = null
  try {
    const response = await scope.fetch(url, { redirect: 'error' })
    if (!response.ok) return { ok: false, reason: '下载语音失败了。' }
    bytes = Buffer.from(await response.arrayBuffer())
  } catch (error) {
    return { ok: false, reason: error instanceof Error ? error.message : '下载语音失败了。' }
  }
  if (!bytes?.length) return { ok: false, reason: '下载到的语音是空的。' }
  return { ok: true, bytes, characters: charactersOf(payload) }
}

/**
 * The whole path: mood and text in, playable audio out, cached on disk.
 *
 * The cache is checked **before** readiness: a sentence we already paid for must
 * still play for a user who is offline, logged out, or out of points. That is the
 * difference between "her last line" and "a service outage".
 *
 * @param {object} options
 * @param {object} options.scope - the pack scope (needs `account` and `fetch`).
 * @param {import('./store.mjs').YuchiStore} options.store - workspace and audio cache.
 * @param {string} options.text - the line to say.
 * @param {string} [options.emotion] - a mood key; defaults to the line's own tag.
 * @param {string} [options.voiceId] - a pack voice id; defaults to the stored one.
 * @param {string} [options.model] - one of {@link SPEECH_MODELS}.
 * @param {string} [options.format] - `mp3` (page playback) or `opus` (Feishu bubble).
 * @param {() => Date} [options.now] - clock, injectable for tests.
 * @param {AbortSignal} [options.signal]
 * @returns {Promise<{ ok: boolean, reason?: string, dataUrl?: string, bytes?: Buffer, format?: string, durationMs?: number|null, cached?: boolean, characters?: number|null, model?: string, voiceId?: string|null, voiceMode?: 'registered'|'reference'|'service', packVoiceId?: string|null, registered?: boolean }>}
 */
export async function speak({
  scope,
  store,
  text,
  emotion,
  voiceId,
  model,
  format,
  now = () => new Date(),
  signal,
}) {
  const line = lineFor(text, emotion)
  if (!line) return { ok: false, reason: '没有内容要念。' }
  if (line.text.length > MAX_SPEECH_CHARS) {
    return { ok: false, reason: `太长了，语音只念 ${MAX_SPEECH_CHARS} 字以内的短句。` }
  }

  const chosenFormat = normalizeFormat(format)
  const { extension, mime } = FORMATS[chosenFormat]
  const state = store.stateOf()
  const chosenModel = SPEECH_MODELS.includes(model) ? model : (
    SPEECH_MODELS.includes(state.voice?.model) ? state.voice.model : DEFAULT_SPEECH_MODEL
  )
  const wantedPackVoice = voiceId || state.voice?.voiceId || defaultVoiceId(state.profile?.template) || null
  const voice = await resolveVoice(wantedPackVoice, { store })

  const key = cacheKeyOf({
    model: chosenModel,
    voice: voice.cacheVoice,
    instruction: line.instruction,
    rate: line.rate,
    pitch: line.pitch,
    format: chosenFormat,
    text: line.text,
  })
  const dir = join(store.root, CACHE_DIR)
  const path = join(dir, `${key}.${extension}`)

  const pack = (bytes, extra) => ({
    ok: true,
    model: chosenModel,
    voiceId: voice.voiceId,
    voiceMode: voice.kind,
    packVoiceId: voice.packVoiceId,
    registered: voice.registered,
    format: chosenFormat,
    bytes,
    durationMs: chosenFormat === 'opus' ? opusDurationMs(bytes) : null,
    dataUrl: `data:${mime};base64,${bytes.toString('base64')}`,
    ...extra,
  })

  try {
    const cached = await readFile(path)
    // A cached opus file that is not opus can only come from an older build or a
    // bad download; re-synthesizing is cheaper than a bubble nobody can play.
    if (cached?.length && (chosenFormat !== 'opus' || looksLikeOpus(cached))) {
      return pack(cached, { cached: true, characters: null })
    }
  } catch { /* not cached yet; that is the normal first time */ }

  const ready = await speechReadiness(scope)
  if (!ready.ok) return { ok: false, reason: ready.reason }

  // The recording has to be on the service before the job can name it. Done after
  // the readiness check so a voice we are not allowed to use costs no upload.
  let referenceAssetId = null
  if (voice.kind === 'reference') {
    const asset = await ensureReferenceAsset({ scope, store, voice, signal, now })
    if (!asset.ok) return { ok: false, reason: asset.reason }
    referenceAssetId = asset.assetId
  }

  const result = await synthesize({
    scope,
    signal,
    request: {
      text: line.text,
      voiceId: voice.voiceId,
      referenceAssetId,
      model: chosenModel,
      instruction: line.instruction,
      rate: line.rate,
      pitch: line.pitch,
      format: chosenFormat,
    },
  })
  if (!result.ok) return { ok: false, reason: result.reason }

  // The service is allowed to ignore `output_format`. Saying so is the only
  // honest answer: the alternative is uploading the wrong container and letting
  // the destination fail where the user cannot see why.
  if (chosenFormat === 'opus' && !looksLikeOpus(result.bytes)) {
    return { ok: false, reason: '语音服务没有按 opus 返回音频，飞书语音条发不出去。' }
  }

  // Cache before returning: the audio is already paid for, and the next play of
  // this line has to be a disk read. A write failure only costs the cache.
  try {
    await mkdir(dir, { recursive: true })
    await writeFile(path, result.bytes, { mode: 0o600 })
  } catch { /* the audio is still returned; only the cache is lost */ }

  return pack(result.bytes, { cached: false, characters: result.characters })
}
