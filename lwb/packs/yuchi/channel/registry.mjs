/**
 * Every channel the pack can speak through, in the order the page shows them.
 *
 * Adding a channel means adding an entry module and one line here — no change to
 * the page, the RPC surface, or the pond. That is the whole point of the table:
 * the alternative is what this pack had before, where the channel name was
 * written into six files and a second channel meant a sixth copy of a class.
 *
 * Each platform module owns its own record (`FEISHU_ENTRY` and friends), because
 * a platform's limits are facts about that platform and belong next to the code
 * that honours them. This file only decides who is in the catalogue.
 *
 * ## Admissible versus shipped
 *
 * A channel this build ships is not automatically a channel this host accepts:
 * `sessions.inbound` validates the name against the host's own list, and a host
 * without that name drops every message that arrives through it. The failure is
 * invisible from the pack's side — "connected, she never answers".
 *
 * The answer used to be "refuse to load the whole pack". That is the wrong
 * blast radius: one channel the owner may never have configured would take the
 * fish, the tank and the working Feishu connection with it. So the host's list
 * arrives once through {@link setHostChannels} and everything below filters:
 *
 * - {@link keys} — what actually works here. Lists and loops use this.
 * - {@link allKeys} — what this build ships, workable or not. The settings page
 *   uses this, so an unsupported channel shows as a disabled card with a reason
 *   instead of silently vanishing.
 * - {@link entryFor} — refuses an unadmitted key with the reason, not just
 *   "unknown channel".
 *
 * @module yuchi/channel/registry
 */

import { FEISHU_ENTRY } from './feishu.mjs'
import { WECOM_ENTRY } from './wecom.mjs'

/**
 * The channels this build ships, in page order.
 *
 * Two kinds live in here and the difference is not cosmetic. A **baseline**
 * channel is one every host this pack still runs on admits, because it was in
 * the original whitelist. A channel marked `requiresNewerHost` is one this
 * build ships but the oldest hosts reject — with no marker, that channel would
 * be the first thing anyone added without noticing the host half was missing,
 * and the symptom is "连上了，她从来不回". The marker is what the test reads to
 * keep the two groups apart.
 */
export const CHANNELS = Object.freeze([FEISHU_ENTRY, WECOM_ENTRY])

/**
 * What this host admits, or `null` when nobody has asked it yet.
 *
 * `null` means "no host has spoken", which is the state every unit test and any
 * direct `new Pond()` runs in; treating that as "everything is fine" keeps the
 * catalogue usable without a host. Only `apply()` sets it, once per process.
 */
let admitted = null

/**
 * Record which channel names the host will accept.
 *
 * Called from `apply()` with `scope.channels`; see {@link hostChannels} there
 * for the fallback when a host is too old to publish one.
 */
export function setHostChannels(list) {
  // An empty array is a real answer ("this host admits nothing") and is kept as
  // one; only "no list at all" means the host was never asked.
  admitted = Array.isArray(list) ? new Set(list) : null
}

/** Whether this host will carry one channel. */
export function isAdmitted(key) {
  return admitted === null || admitted.has(key)
}

/** The reason a shipped channel cannot be used here, in the owner's words. */
export function unsupportedReason(entry) {
  return `这个工作台还不支持${entry.label}渠道，升级工作台后就能用。`
}

/** Channel keys that work here, in registry order. */
export function keys() {
  return CHANNELS.filter((entry) => isAdmitted(entry.key)).map((entry) => entry.key)
}

/**
 * Channel keys this build ships, whether or not this host accepts them.
 *
 * The settings page renders one card per shipped channel and marks the
 * unusable ones, because a card that disappears reads as "this product does not
 * have that channel" — which is a different and wrong story.
 */
export function allKeys() {
  return CHANNELS.map((entry) => entry.key)
}

/** The record for one key, or undefined when this build does not ship it. */
export function byKey(key) {
  return CHANNELS.find((entry) => entry.key === key)
}

/**
 * The record for one key, or a thrown error naming what is available.
 *
 * Used on the RPC path, where a caller passing an unknown key is a bug in the
 * page rather than a user mistake — so it fails loudly and says what exists.
 * An unadmitted key gets the upgrade reason instead: it is not a bug, and the
 * owner can act on it.
 */
export function entryFor(key) {
  const entry = byKey(key)
  if (!entry) throw new Error(`这个渠道不可用：${key || '（空）'}。可选：${keys().join('、')}。`)
  if (!isAdmitted(key)) throw new Error(unsupportedReason(entry))
  return entry
}

/**
 * The key to act on when a caller names none.
 *
 * First that is switched on, else the first usable. "Switched on" is the honest
 * answer for the idle clock: she speaks through whichever channel the owner
 * actually connected, and with one channel the two rules agree anyway. An
 * unadmitted channel never wins here — the heartbeat would otherwise pick a
 * channel that can only fail.
 */
export function defaultKey(channels) {
  return keys().find((key) => channels?.[key]?.enabled) || keys()[0]
}

/** A registry entry reduced to what the browser needs; functions do not cross the wire. */
export function publicEntry(entry) {
  const available = isAdmitted(entry.key)
  return {
    key: entry.key,
    label: entry.label,
    glyph: entry.glyph,
    fields: entry.fields.map((field) => ({ name: field.name, label: field.label, placeholder: field.placeholder || '' })),
    secrets: entry.secrets.map((secret) => ({ purpose: secret.purpose, label: secret.label, placeholder: secret.placeholder || '' })),
    supports: { ...entry.supports },
    setup: [...entry.setup],
    setupNote: entry.setupNote || '',
    available,
    // Only present when it is false: a page that always receives the field has
    // to branch on it everywhere, and the common case is usable.
    ...(available ? {} : { reason: unsupportedReason(entry) }),
  }
}
