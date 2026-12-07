/**
 * The LWB account services, in the one shape this pack uses them.
 *
 * Three services matter here — `cover-image` (a picture), `tts` (a voice),
 * `subtitle` (a timeline) — and they disagree about almost everything: whether
 * the answer is synchronous or a job id, whether the payload is wrapped in
 * `{ code, data }`, whether the file arrives as a URL or a base64 field. Left
 * alone, each caller grows its own parser and they drift. So every parser lives
 * here, deliberately tolerant, and every failure comes back as one readable
 * Chinese sentence instead of an HTTP status.
 *
 * Two rules shape it:
 *
 * **Never throw for "not now".** A fish that cannot speak or draw is a quiet
 * fish, not a broken page. Callers get `{ ok: false, reason }` where they can,
 * and a `MediaError` carrying a sentence where a throw is the only sane shape.
 *
 * **Never invent a field.** Every reader accepts the two or three spellings the
 * service has actually used (`audio_url` / `result.audio_url`, `job_id` /
 * `task_id` / `id`) and returns `null` rather than a guess. A made-up asset id
 * turns one failed request into two.
 *
 * @module yuchi/media-services
 */

import { ATS_V2 } from '../../pack-sdk/ats-endpoints.mjs'

/** Services this pack is allowed to open; mirrors `requiredServices` in the manifest. */
export const MEDIA_SERVICES = Object.freeze(['tts', 'subtitle', 'cover-image'])

/** How long a submitted job may take before we stop waiting. */
export const JOB_TIMEOUT_MS = 180_000

/** How often a submitted job is asked about. */
export const JOB_POLL_MS = 1_200

/** One readable sentence per failure, whatever shape the error arrived in. */
export function readable(error, fallback) {
  if (typeof error === 'string' && error.trim()) return error.trim()
  if (error instanceof Error && error.message) return error.message
  return fallback
}

/** A failure a person can read. `code` exists for tests and for the page, not for the user. */
export class MediaError extends Error {
  constructor(message, code = 'yuchi-media') {
    super(message)
    this.name = 'MediaError'
    this.code = code
  }
}

/**
 * Unwrap the two payload shapes the ATS family answers with.
 *
 * The older services wrap everything: `{ code: 200, data: {...} }`, and a
 * non-200 code arrives with HTTP 200. The newer ones answer bare JSON. Reading
 * both here is why no caller has to know which service it is talking to.
 */
export function payloadOf(body) {
  if (!body || typeof body !== 'object') return null
  // ATS v2: `{ requestId, code: "ok", message, data }`. The host transport already
  // unwraps it for packs, so this mainly keeps fixtures and older call sites working.
  if (body.code === 'ok' && body.data && typeof body.data === 'object') return body.data
  if (typeof body.code === 'number') {
    if (body.code !== 200) {
      throw new MediaError(typeof body.message === 'string' && body.message.trim() ? body.message : 'LWB 服务没有返回成功结果。', 'yuchi-media-service')
    }
    return body.data && typeof body.data === 'object' ? body.data : {}
  }
  return body
}

/** The first non-empty string among the given paths; `null` when none is usable. */
export function firstString(source, paths) {
  for (const path of paths) {
    let value = source
    for (const key of path.split('.')) value = value?.[key]
    if (typeof value === 'string' && value.trim()) return value.trim()
  }
  return null
}

/** `completed` / `running` / `failed`, lowercase, or `''` when the service said nothing. */
/**
 * `completed` / `running` / `failed`, lowercase, or `''` when the service said nothing.
 *
 * ATS v2 words the same states as `queued | running | succeeded | failed | canceled`;
 * both vocabularies stay in the completed/failed sets below, so callers do not
 * branch on which generation of the service answered.
 */
export function jobStateOf(body) {
  const data = payloadOf(body) || {}
  return String(data.status ?? body?.status ?? '').trim().toLowerCase()
}

/** The finer-grained phase (`enrolling` / `synthesizing`), for the waiting sentence. */
export function jobStageOf(body) {
  const data = payloadOf(body) || {}
  return String(data.stage ?? body?.stage ?? '').trim().toLowerCase()
}

/** A submitted job's id, whatever this service calls it. */
export function jobIdOf(body) {
  const data = payloadOf(body) || {}
  return firstString(data, ['jobId', 'job_id', 'task_id', 'id', 'taskId'])
    || firstString(body || {}, ['jobId', 'job_id', 'task_id', 'id'])
}

const COMPLETED = new Set(['completed', 'succeeded', 'success', 'done', 'finished'])
const FAILED = new Set(['failed', 'cancelled', 'canceled', 'error', 'unknown'])

/** True when this payload is the finished result rather than a receipt. */
export function isComplete(state) {
  return !state || COMPLETED.has(state)
}

/**
 * Open one service, or say why not.
 *
 * The host is the one that knows whether the account is signed in, whether the
 * catalog lists the service and whether the manifest declared it; this only
 * turns its refusal into a sentence a person can act on.
 *
 * @param {object} scope - the pack scope.
 * @param {string} service - one of {@link MEDIA_SERVICES}.
 * @param {{ signal?: AbortSignal }} [options]
 * @returns {Promise<{ handle: object, request: Function }>}
 */
export async function openService(scope, service, { signal } = {}) {
  if (!MEDIA_SERVICES.includes(service)) throw new MediaError(`能力包没有声明「${service}」服务。`, 'yuchi-media-undeclared')
  if (!scope?.account?.open) throw new MediaError('这个版本的工作台没有 LWB 账号服务。', 'yuchi-media-unavailable')
  let handle = null
  try {
    handle = await scope.account.open(service, signal ? { signal } : {})
  } catch (error) {
    throw new MediaError(readable(error, `打不开${labelOf(service)}。`), 'yuchi-media-open')
  }
  if (!handle?.request) throw new MediaError(`打不开${labelOf(service)}。`, 'yuchi-media-open')
  return { handle, request: (path, init) => handle.request(path, init) }
}

/** What a person calls each service. */
export function labelOf(service) {
  return ({ tts: '语音服务', subtitle: '字幕服务', 'cover-image': '生图服务' })[service] || 'LWB 服务'
}

/**
 * One JSON round trip.
 *
 * A FormData body is passed through untouched: the audio upload endpoint only
 * accepts multipart and rejects JSON with `file is required`.
 */
export async function callJson(request, path, { method = 'GET', body, label = 'LWB 服务', signal } = {}) {
  signal?.throwIfAborted()
  const init = { method, ...(signal ? { signal } : {}) }
  if (body instanceof FormData) init.body = body
  else if (body !== undefined) init.body = JSON.stringify(body)
  let response = null
  try {
    response = await request(path, init)
  } catch (error) {
    throw new MediaError(readable(error, `${label}请求失败。`), 'yuchi-media-request')
  }
  if (!response || typeof response !== 'object') throw new MediaError(`${label}返回了无效数据。`, 'yuchi-media-protocol')
  return response
}

/**
 * Wait for a submitted job to finish, and hand back its last payload.
 *
 * The services answer `202 + id` and finish in the background, so every job is
 * a submit followed by a poll. `stage` is not decoration: "还在准备声音" and
 * "还在合成" are different kinds of waiting, and the first is the one a user
 * mistakes for broken.
 *
 * @returns {Promise<object>} the completed payload.
 */
export async function pollJob(request, pathOf, { label, timeoutMs = JOB_TIMEOUT_MS, pollMs = JOB_POLL_MS, signal, onStage } = {}) {
  const deadline = Date.now() + timeoutMs
  let stage = ''
  while (Date.now() < deadline) {
    signal?.throwIfAborted()
    if (pollMs > 0) await delay(pollMs, signal)
    const body = await callJson(request, pathOf(), { label, signal })
    const state = jobStateOf(body)
    stage = jobStageOf(body) || stage
    if (onStage && stage) onStage(stage)
    if (FAILED.has(state)) {
      const data = payloadOf(body) || {}
      const detail = firstString(data, ['error_message', 'error.message', 'error'])
      throw new MediaError(`${label}任务失败了${detail ? `：${detail}` : '，服务没有给出原因'}。`, 'yuchi-media-failed')
    }
    if (isComplete(state)) return body
  }
  throw new MediaError(`${label}等太久了（${stage === 'enrolling' ? '还在准备声音' : '还在处理'}），先当这次没做完。`, 'yuchi-media-timeout')
}

/** A cancellable sleep: `AbortSignal` must stop a poll loop, not just be checked between them. */
export function delay(ms, signal) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) { reject(new MediaError('已经取消了。', 'yuchi-media-aborted')); return }
    const timer = setTimeout(() => { signal?.removeEventListener?.('abort', onAbort); resolve() }, ms)
    function onAbort() { clearTimeout(timer); reject(new MediaError('已经取消了。', 'yuchi-media-aborted')) }
    signal?.addEventListener?.('abort', onAbort, { once: true })
  })
}

/**
 * Fetch the bytes behind a signed URL.
 *
 * Deliberately without the ATS authorization header: these URLs are signed and
 * a foreign `authorization` on a bucket request is a rejection, not a help.
 */
export async function downloadBytes(scope, url, { maxBytes = 24 * 1024 * 1024, label = '媒体文件', signal } = {}) {
  let response = null
  try {
    response = await scope.fetch(url, { redirect: 'error', ...(signal ? { signal } : {}) })
  } catch (error) {
    throw new MediaError(`下载${label}失败了：${readable(error, '网络不通')}`, 'yuchi-media-download')
  }
  if (!response?.ok) throw new MediaError(`下载${label}失败了（HTTP ${response?.status ?? '未知'}）。`, 'yuchi-media-download')
  const declared = Number(response.headers?.get?.('content-length'))
  if (Number.isFinite(declared) && declared > maxBytes) throw new MediaError(`${label}超过 ${Math.round(maxBytes / 1024 / 1024)} MB，不下载了。`, 'yuchi-media-too-large')
  const bytes = Buffer.from(await response.arrayBuffer())
  if (!bytes.length) throw new MediaError(`下载到的${label}是空的。`, 'yuchi-media-download')
  if (bytes.length > maxBytes) throw new MediaError(`${label}超过 ${Math.round(maxBytes / 1024 / 1024)} MB，不下载了。`, 'yuchi-media-too-large')
  return bytes
}

/**
 * Upload bytes as a media asset and return its id.
 *
 * Multipart only — the endpoint rejects JSON with `file is required`. The id
 * expires (observed: 24 h), so callers cache it and re-upload when stale.
 */
export async function uploadAsset(request, bytes, { filename, mime, label = '媒体上传' } = {}) {
  const form = new FormData()
  form.append('file', new Blob([bytes], { type: mime || 'application/octet-stream' }), filename || 'asset')
  const body = await callJson(request, ATS_V2.audioUploads, { method: 'POST', body: form, label })
  const data = payloadOf(body) || {}
  const assetId = firstString(data, ['assetId', 'asset_id'])
  if (!assetId) throw new MediaError(`${label}没有返回资产 id。`, 'yuchi-media-protocol')
  const declared = Date.parse(String(data.expiresAt ?? data.expires_at ?? ''))
  // No expiry means we do not know when it dies; assume a few hours rather than
  // caching it forever and failing a later request on an opaque 400.
  return { assetId, expiresAt: Number.isFinite(declared) ? declared : Date.now() + 6 * 60 * 60_000 }
}
