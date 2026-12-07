/**
 * Talking to the LWB media services from inside a capability pack.
 *
 * Three packs asked the same service the same three questions — submit a job,
 * wait for it, download the result — and each answered them in its own file,
 * with its own field names, its own terminal-state list and its own timeout
 * message. The endpoints are the service's, not ours, so the answers belong in
 * one place: when the service renames a field or adds a state, there is one
 * function to change rather than three to find.
 *
 * Packs import this relatively (`../../pack-sdk/media.mjs`), the same way they
 * import `store.mjs`: the product tree ships `lwb/packs/<id>` beside
 * `lwb/pack-sdk`, and a packaged build has the same layout.
 *
 * Not every poller belongs here. `spoken-video` keeps its own, because it serves
 * subtitle jobs too — where success is a terminal status rather than an audio URL
 * — and maps failures onto that pack's own error codes for the page to show.
 * `yuchi` keeps one for the same reason: its image and subtitle jobs finish
 * without an audio URL and surface `yuchi-media-*` codes. Folding either in
 * would mean passing predicates and losing those codes, which is a worse trade
 * than one remaining copy with a different job.
 *
 * @module pack-sdk/media
 */

/** The states a finished job reports. Compared lower-cased. */
const DONE = new Set(['completed', 'succeeded', 'success'])
/** The states that end a job without a result. */
const FAILED = new Set(['failed', 'cancelled', 'canceled'])
/** Longer than this is not a voice clip, whatever the response claimed. */
const DEFAULT_MAX_AUDIO_BYTES = 8 * 1024 * 1024

/** A media job that ended without a result, carrying the service's reason. */
export class LwbJobError extends Error {
  constructor(message, { code = 'LWB_JOB_FAILED', stage = null } = {}) {
    super(message)
    this.name = 'LwbJobError'
    this.code = code
    this.stage = stage
  }
}

/**
 * Unwrap one service envelope, or report what the service said instead.
 *
 * The submit endpoint answers 202 and polling answers 200, so anything in the
 * 2xx range counts — accepting only 200 would read a successful submission as a
 * failure.
 */
export function serviceData(body, label) {
  if (body?.success === true && body.data && typeof body.data === 'object') return body.data
  // ATS v2 answers `{ requestId, code: "ok", message, data }`. The host unwraps
  // it, so normally this receives the payload already; read the envelope too and
  // a bare payload passes straight through.
  if (body?.code === 'ok' && body.data && typeof body.data === 'object') return body.data
  const code = Number(body?.code)
  if (Number.isInteger(code) && code >= 200 && code < 300 && body.data && typeof body.data === 'object') return body.data
  if (body && typeof body === 'object' && body.code === undefined && body.success === undefined) return body
  const detail = body?.message || body?.error?.message || `${label}没有返回有效数据。`
  throw new LwbJobError(String(detail))
}

/** The job body itself, whether the service nested it under `data` or not. */
export function jobData(payload) {
  return payload?.data && typeof payload.data === 'object' ? payload.data : payload
}

/** The service has used all three names for this at some point. */
export function jobId(payload) {
  const data = jobData(payload)
  return [data?.jobId, data?.job_id, data?.task_id, data?.id]
    .map((value) => (typeof value === 'string' ? value.trim() : ''))
    .find(Boolean) || ''
}

/** Lower-cased status, empty when the service has not reported one yet. */
export function jobStatus(payload) {
  return String(jobData(payload)?.status ?? '').trim().toLowerCase()
}

/** Lower-cased stage, for saying *what* is slow instead of just "slow". */
export function jobStage(payload) {
  return String(jobData(payload)?.stage ?? '').trim().toLowerCase()
}

/**
 * The finished audio's URL.
 * @param payload - one service response.
 * @param options.httpsOnly - refuse plain http (a clip URL carries a credential in
 *   its query, and leaving it on a plain connection hands it to the network).
 */
export function audioUrl(payload, { httpsOnly = false } = {}) {
  const data = jobData(payload)
  const pattern = httpsOnly ? /^https:\/\//u : /^https?:\/\//u
  return [data?.result?.audio_url, data?.audio_url, data?.result?.url, data?.url]
    .find((value) => typeof value === 'string' && pattern.test(value)) || ''
}

/**
 * Wait for one submitted job to finish, and return the response that carries the
 * result.
 *
 * An unrecognised status counts as "still working": the service adds states, and
 * failing a real job because a new word appeared is worse than waiting until the
 * deadline. `onPoll` sees every response, so a caller can report the stage.
 *
 * @param options.request - `(path, init) => Promise<object>`, bound to the pack's
 *   service client (credentials and abort signal already applied).
 * @param options.path - job resource to poll.
 * @param options.signal - abort signal; the timeout is a separate deadline.
 * @param options.pollMs - gap between polls.
 * @param options.timeoutMs - how long the whole job may take.
 * @param options.onPoll - called with each response, before the status is judged.
 * @param options.label - service name for messages.
 * @returns the last response, whose audio URL is non-empty.
 */
export async function awaitLwbJob({
  request, path, signal, pollMs = 1500, timeoutMs = 180_000, onPoll, label = 'LWB 媒体任务',
}) {
  const deadline = Date.now() + timeoutMs
  let stage = ''
  while (Date.now() < deadline) {
    signal?.throwIfAborted?.()
    await new Promise((resolve) => setTimeout(resolve, pollMs))
    const payload = await request(path, { method: 'GET' })
    onPoll?.(payload)
    stage = jobStage(payload) || stage
    const status = jobStatus(payload)
    if (audioUrl(payload) && (!status || DONE.has(status))) return payload
    if (FAILED.has(status)) {
      // v2 reports a failed job as `error: { code, message }`; the older shape put
      // the sentence at the top level. Read both, or the user gets no reason.
      const data = jobData(payload)
      const error = data?.error && typeof data.error === 'object' ? data.error : null
      const reason = error?.message || data?.error_message || (typeof data?.error === 'string' ? data.error : null) || data?.message || '没有给出原因'
      throw new LwbJobError(`${label}失败：${reason}`)
    }
  }
  throw new LwbJobError(`${label}超时（${stage === 'enrolling' ? '还在准备声音' : '还在合成'}）。`, { code: 'LWB_JOB_TIMEOUT', stage })
}

/**
 * Download a finished clip.
 *
 * `redirect: 'error'` is deliberate: the URL is a signed one, and a redirect is
 * a request to send that signature somewhere the service did not name.
 */
export async function downloadAudio({ fetch: fetchImpl = globalThis.fetch, url, signal, maxBytes = DEFAULT_MAX_AUDIO_BYTES }) {
  const response = await fetchImpl(url, { signal, redirect: 'error' })
  if (!response.ok) throw new LwbJobError('下载语音失败了。')
  const bytes = Buffer.from(await response.arrayBuffer())
  if (!bytes.length || bytes.length > maxBytes) throw new LwbJobError('语音文件无效。')
  return bytes
}