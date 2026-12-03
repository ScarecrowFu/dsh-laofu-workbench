/**
 * Sprite delivery.
 *
 * The artwork ships with the pack, not with the user's workspace: it is pack
 * content, and putting it in the workspace would make it editable, copyable and
 * syncable for no reason. Files are read from the pack directory and handed to
 * the page as data URLs, because the browser cannot reach the pack's filesystem —
 * an `<img src="…">` pointing at a host path would simply fail.
 *
 * Two layouts coexist on purpose:
 *
 * - `persona/<id>/…` — the current one. Six personas × (a portrait, a chibi and two
 *   sets of twelve emotion frames). The face has to match the persona, otherwise
 *   changing emotion on the 侍从 would swap her for the 室友 mid-sentence.
 * - the old flat `portrait.webp` / `emotion/<key>.webp` — kept as a fallback, so a
 *   pack installed before the persona art landed still renders instead of showing
 *   eleven empty boxes.
 *
 * @module yuchi/assets
 */

import { readFile } from 'node:fs/promises'

import { PERSONA_IDS } from './personas.mjs'

const ROOT = new URL('./assets/', import.meta.url)

/** Sprite keys the pack ships. Kept explicit so a missing file is a loud 404. */
export const SPRITE_KEYS = Object.freeze([
  'neutral', 'happy', 'excited', 'shy', 'sad', 'lonely',
  'angry', 'tired', 'worried', 'proud', 'curious', 'sulky',
])

/**
 * Q-version poses some tank behaviours have of their own; every other moment uses
 * the emotion frame. Kept in step with `CHIBI_ACTION` in `looks.mjs`.
 */
export const CHIBI_ACTIONS = Object.freeze(['sleep', 'knock', 'play', 'eat'])

const MIME = 'image/webp'
const PERSONA_SET = new Set(PERSONA_IDS)

/** One read per file per process; artwork never changes at runtime. */
const cache = new Map()

/**
 * A persona id, or null.
 *
 * This is the only place a browser-supplied value turns into a path segment, so it
 * goes through a whitelist rather than a sanitiser: an unknown id must fall back to
 * the shared art, never build `persona/../../etc/passwd`.
 *
 * @param {unknown} value
 */
function personaId(value) {
  const id = String(value ?? '').trim()
  return PERSONA_SET.has(id) ? id : null
}

async function readAsDataUrl(relative) {
  if (cache.has(relative)) return cache.get(relative)
  try {
    const bytes = await readFile(new URL(relative, ROOT))
    const value = `data:${MIME};base64,${bytes.toString('base64')}`
    cache.set(relative, value)
    return value
  } catch {
    return null
  }
}

/**
 * The full-body portrait, for the birth screen and any large presentation.
 * @param {string} [persona] - a persona id; unknown or missing falls back to the shared art.
 * @returns {Promise<string|null>} a data URL, or null when the asset is absent.
 */
export async function portraitDataUrl(persona) {
  const id = personaId(persona)
  if (id) {
    const own = await readAsDataUrl(`persona/${id}/portrait.webp`)
    if (own) return own
  }
  return readAsDataUrl('portrait.webp')
}

/**
 * One emotion frame.
 *
 * Unknown keys fall back to `neutral` rather than failing: a model that invents an
 * emotion must not be able to break the page that draws her.
 *
 * @param {string} key - one of {@link SPRITE_KEYS}.
 * @param {string} [persona] - a persona id; unknown or missing falls back to the shared art.
 * @returns {Promise<string|null>} a data URL, or null when the asset is absent.
 */
export async function spriteDataUrl(key, persona) {
  const resolved = SPRITE_KEYS.includes(key) ? key : 'neutral'
  const id = personaId(persona)
  if (id) {
    const own = await readAsDataUrl(`persona/${id}/emotion/${resolved}.webp`)
    if (own) return own
  }
  return readAsDataUrl(`emotion/${resolved}.webp`)
}

/**
 * The Q-version sprite, for the desktop pet and the compact switcher.
 *
 * No shared fallback: a chibi of some other persona would be worse than an empty
 * slot, so this returns null and the page draws its own placeholder.
 *
 * @param {string} [persona] - a persona id.
 * @returns {Promise<string|null>} a data URL, or null when the asset is absent.
 */
export async function chibiDataUrl(persona) {
  const id = personaId(persona)
  if (!id) return null
  return readAsDataUrl(`persona/${id}/chibi.webp`)
}

/**
 * One emotion frame of the Q version.
 * @param {string} key - one of {@link SPRITE_KEYS}.
 * @param {string} [persona] - a persona id.
 * @returns {Promise<string|null>} a data URL, or null when the asset is absent.
 */
export async function chibiSpriteDataUrl(key, persona) {
  const id = personaId(persona)
  if (!id) return null
  const resolved = SPRITE_KEYS.includes(key) ? key : 'neutral'
  return readAsDataUrl(`persona/${id}/chibi-emotion/${resolved}.webp`)
}

/**
 * One Q-version pose, or null when this persona has none yet.
 *
 * No fallback here on purpose: the page keeps showing the emotion frame when a pose
 * is missing, which is the right picture — a neutral chibi would drop her mood.
 * @param {string} action - one of {@link CHIBI_ACTIONS}.
 * @param {string} [persona] - a persona id.
 */
export async function chibiActionDataUrl(action, persona) {
  const id = personaId(persona)
  if (!id || !CHIBI_ACTIONS.includes(action)) return null
  return readAsDataUrl(`persona/${id}/chibi-action/${action}.webp`)
}

/* ------------------------------------------------------------------ 音色 */

/**
 * The voice manifest that ships with the pack.
 *
 * Written by `scripts/yuchi-install-voices.mjs`, so it only lists voices that were
 * actually listened to and installed — a half-generated set must not reach the
 * page. Returns an empty map when the pack was built without audio, which keeps
 * the adopt screen usable instead of crashing.
 *
 * @returns {Promise<Record<string, {id: string, label: string, kind: string, persona: string|null, voiceId: string, seconds: number|null}>>}
 */
export async function voiceManifest() {
  try {
    const raw = await readFile(new URL('voice/voices.json', ROOT), 'utf8')
    const parsed = JSON.parse(raw)
    return parsed?.voices && typeof parsed.voices === 'object' ? parsed.voices : {}
  } catch {
    return {}
  }
}

/**
 * The recording behind a manifest voice, as a path the caller can read.
 *
 * The one place where an id from outside turns into a file path, so the shape
 * check lives here rather than being restated by every caller. Returns null for
 * anything that is not a plain lowercase slug — `../` and friends never reach
 * the filesystem.
 *
 * Used by speech synthesis, which sends the recording itself to the voice
 * service instead of asking for a pre-registered voice id.
 *
 * @param {string} id - a key of the voice manifest.
 * @returns {URL|null}
 */
export function voiceReferenceUrl(id) {
  const key = String(id || '').trim()
  if (!/^[a-z][a-z0-9-]{2,32}$/u.test(key)) return null
  return new URL(`voice/${key}/reference.wav`, ROOT)
}

/**
 * One reference recording, as a data URL the page can hand to an `<audio>`.
 *
 * Read on demand rather than up front: five candidates at ~500 KB each would put
 * megabytes of base64 into the first render for recordings the user may never
 * play.
 *
 * @param {string} id - a key of the voice manifest.
 * @returns {Promise<string|null>} a data URL, or null when the asset is absent.
 */
export async function voiceDataUrl(id) {
  const url = voiceReferenceUrl(id)
  if (!url) return null
  const key = String(id).trim()
  const manifest = await voiceManifest()
  if (!manifest[key]) return null
  try {
    if (cache.has(`voice:${key}`)) return cache.get(`voice:${key}`)
    const bytes = await readFile(url)
    const value = `data:audio/wav;base64,${bytes.toString('base64')}`
    cache.set(`voice:${key}`, value)
    return value
  } catch {
    return null
  }
}
