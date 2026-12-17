/**
 * The ATS HTTP surface this product talks to, in one place.
 *
 * This file exists because the surface moved once already and the paths were
 * spread over ten files: when ATS retired its whole v1 namespace, every hard
 * coded string had to be found by hand, and a single miss was a feature that
 * only failed in front of a user. The rule from here on is that a path is
 * written down exactly once — here — and read by the host transport, the web
 * router and every capability pack.
 *
 * Two namespaces, on purpose:
 *
 * - `/api/v2/**` is the public capability surface, authenticated with the LWB
 *   account's managed API key. Every native answer is wrapped in
 *   `{ requestId, code, message, data }`; `code: "ok"` means `data` is the
 *   payload.
 * - `/api/lwb/**` used to hold the client bootstrap channels. Its v2 aliases
 *   (`/api/v2/lwb/catalog`, `/bootstrap`, `/cover-images`) are now the only
 *   paths this build calls. The cover-image route deliberately answers with the
 *   upstream body and **not** an envelope, so the generic unwrap must never
 *   touch it.
 *
 * @module pack-sdk/ats-endpoints
 */

/** Paths shared by the host transport and the packs. */
export const ATS_V2 = Object.freeze({
  /** Base URL an OpenAI-compatible client appends `/chat/completions` to. */
  chatBase: '/api/v2',
  chatCompletions: '/api/v2/chat/completions',
  /** Client lifecycle channels (JWT), now on their v2 aliases. */
  catalog: '/api/v2/lwb/catalog',
  bootstrap: '/api/v2/lwb/bootstrap',
  /** Synchronous cover generation; answers the upstream body bare. */
  coverImages: '/api/v2/lwb/cover-images',
  /** Async media: create on a resource path, poll the one job resource. */
  ttsJobs: '/api/v2/audio/speech',
  subtitleJobs: '/api/v2/audio/transcriptions',
  audioUploads: '/api/v2/media/audio-uploads',
  /** The account's own voice library: list, enroll from a reference asset, delete. */
  voices: '/api/v2/voices',
  voicePattern: /^\/api\/v2\/voices\/[^/]+$/u,
  /**
   * One voice resource.
   * @param {string} id - the `voice_id` a list or enroll call answered with.
   * @returns {string} an absolute path on the ATS host.
   */
  voice: id => `/api/v2/voices/${encodeURIComponent(id)}`,
  webSearch: '/api/v2/web/search',
  webFetch: '/api/v2/web/fetch',
  /** Unauthenticated capability probe; its 200 is this build's gate. */
  operations: '/api/v2/web/operations',
  /** One job resource for every async capability. */
  jobPattern: /^\/api\/v2\/jobs\/[A-Za-z0-9_-]+$/u,
  /**
   * The job resource for one id.
   * @param {string} id - the `jobId` a create call answered with.
   * @returns {string} an absolute path on the ATS host.
   */
  job: id => `/api/v2/jobs/${encodeURIComponent(id)}`,
})

/**
 * A path's pathname without its query string, for comparisons against the
 * constants above. Requests this product makes never carry a query on the
 * upload route, but a caller-supplied path may, and a false negative there
 * would silently fall back to the short timeout.
 * @param {string} path - a request path.
 * @returns {string} the same path without `?...`.
 */
export function pathnameOf(path) {
  const value = typeof path === 'string' ? path : ''
  const index = value.indexOf('?')
  return index === -1 ? value : value.slice(0, index)
}