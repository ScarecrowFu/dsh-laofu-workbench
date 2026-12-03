/**
 * Where a host failure becomes a line a person can act on.
 *
 * Most failures should keep their own words: a stack-adjacent sentence is what
 * a bug report needs, and paraphrasing it would cost more than it gives. One
 * class of failure is different — the session write lease. It is a kernel lock
 * with exactly one owner, so a second workbench over the same product home
 * keeps everybody else out, and the raw text (`session "lwb-yuchi-main-…" is
 * already owned by an active write handle`) names an internal id and reads like
 * a bug instead of an instruction.
 *
 * The host lock (`lwb/host-lock.mjs` in the product repository) is what stops
 * that from happening by accident; this module is what a person sees when it
 * happens on purpose, with `LWB_ALLOW_MULTI_HOST=1`.
 *
 * @module packs/yuchi/wording
 */

/** What the pond says when another workbench holds the conversation. */
export const SESSION_BUSY = '这段对话被另一个工作台占着（是不是开了两份？），关掉多余的那个再叫我一声。'

/**
 * Whether a failure is the session write lease changing hands.
 * @param error - whatever the host threw.
 * @returns true when the message came from another live write handle.
 */
export function isSessionBusy(error) {
  if (error?.code === 'session/writer-held') return true
  const message = typeof error?.message === 'string' ? error.message : ''
  return /already owned by an active write handle/u.test(message)
}

/**
 * Turn a host failure into a line the person can read.
 * @param error - whatever the host threw.
 * @param fallback - what to say when the failure carries no message at all.
 * @returns a sentence fit for a chat bubble or an error strip.
 */
export function humanReason(error, fallback = '没回上来') {
  if (isSessionBusy(error)) return SESSION_BUSY
  const message = typeof error?.message === 'string' ? error.message.trim() : ''
  return message === '' ? fallback : message
}
