/**
 * The voice of a video, which is her voice.
 *
 * Chat and narration want opposite things from the same service. A chat line is
 * one short sentence read in a mood; a narration is a whole script, read evenly,
 * and it has to be a file on disk that a renderer can mux. So `speech.mjs`
 * enforces a 240-character limit and returns a data URL, and this module does
 * neither: it asks for the same voice, with a narration instruction, and hands
 * back bytes.
 *
 * What it does share is everything that costs money — `resolveVoice`,
 * `ensureReferenceAsset`, `cacheKeyOf` and `synthesize` all come from there. The
 * consequence worth stating: the fish's own voice, including a recording the
 * owner uploaded, narrates the video, and a script that was already spoken is
 * free the second time.
 *
 * @module yuchi/video-speech
 */

import { createHash } from 'node:crypto'
import { access, mkdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'

import {
  DEFAULT_SPEECH_MODEL, SPEECH_MODELS, cacheKeyOf, ensureReferenceAsset,
  resolveVoice, speechReadiness, synthesize,
} from './speech.mjs'

/**
 * How much script one narration may carry.
 *
 * A minute of speech is roughly 230 Chinese characters, so 2000 is over eight
 * minutes — past that the request is a mistake, not a video.
 */
export const NARRATION_MAX_CHARS = 2_000

/**
 * How a script should be read.
 *
 * Not an emotion: the twelve chat moods are for a line aimed at one person.
 * This is a narrator, and it is part of the cache key, so changing this sentence
 * correctly invalidates every cached narration.
 */
export const NARRATION_INSTRUCTION = '平稳地把这段话讲清楚，语速适中，句与句之间留一点停顿'

/** Rate and pitch for a narration: neutral on both, the words carry the tone. */
const NARRATION_RATE = 1
const NARRATION_PITCH = 1

/** Where narration bytes are cached, below the fish's own directory. */
const CACHE_DIR = 'speech/video'

/** Everything that reaches the provider, hashed: the same script is free the second time. */
export function narrationKey({ model, voice, text }) {
  return cacheKeyOf({
    model,
    voice,
    instruction: NARRATION_INSTRUCTION,
    rate: NARRATION_RATE,
    pitch: NARRATION_PITCH,
    format: 'mp3',
    text,
  })
}

/** The text as it should be spoken: no control tags, no markdown, no blank lines. */
export function spokenScript(script) {
  return String(script ?? '')
    .replace(/\[[^[\]]{1,40}\]/gu, '')
    .replace(/^#{1,6}\s*/gmu, '')
    .replace(/[*_`>]/gu, '')
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean)
    .join('\n')
}

async function exists(path) {
  try { await access(path); return true } catch { return false }
}

/**
 * Read a script out loud and give back the audio.
 *
 * Returns `{ ok: false, reason }` for every "not now" — not logged in, no
 * points, no voice — because the caller is a tool whose answer a fish has to
 * repeat to a person.
 *
 * @param {object} options
 * @param {object} options.scope - the pack scope.
 * @param {object} options.store - her workspace store; owns the cache and the voice.
 * @param {string} options.text - the script.
 * @param {string} [options.voiceId] - a pack voice id; defaults to the one she speaks with.
 * @param {string} [options.model] - one of `SPEECH_MODELS`.
 * @param {AbortSignal} [options.signal]
 * @returns {Promise<{ ok: boolean, reason?: string, bytes?: Buffer, cached?: boolean, characters?: number|null, model?: string, voiceMode?: string, packVoiceId?: string|null }>}
 */
export async function narrate({ scope, store, text, voiceId, model, signal }) {
  const spoken = spokenScript(text)
  if (!spoken) return { ok: false, reason: '稿子是空的，没什么可念的。' }
  if (spoken.length > NARRATION_MAX_CHARS) {
    return { ok: false, reason: `旁白最多 ${NARRATION_MAX_CHARS} 字，这段 ${spoken.length} 字，先删一些。` }
  }

  const state = store.stateOf()
  const chosenModel = SPEECH_MODELS.includes(model) ? model : (
    SPEECH_MODELS.includes(state.voice?.model) ? state.voice.model : DEFAULT_SPEECH_MODEL
  )
  const voice = await resolveVoice(voiceId || state.voice?.voiceId || null, { store })
  const key = narrationKey({ model: chosenModel, voice: voice.cacheVoice, text: spoken })
  const path = join(store.root, CACHE_DIR, `${key}.mp3`)

  // The cache is checked before readiness: audio that was already paid for must
  // still render for a user who is offline or out of points.
  try {
    const cached = await readFile(path)
    if (cached?.length) return { ok: true, bytes: cached, cached: true, characters: null, model: chosenModel, voiceMode: voice.kind, packVoiceId: voice.packVoiceId }
  } catch { /* not cached yet; the normal first time */ }

  const ready = await speechReadiness(scope)
  if (!ready.ok) return { ok: false, reason: ready.reason }

  let referenceAssetId = null
  if (voice.kind === 'reference') {
    const asset = await ensureReferenceAsset({ scope, store, voice, signal })
    if (!asset.ok) return { ok: false, reason: asset.reason }
    referenceAssetId = asset.assetId
  }

  const result = await synthesize({
    scope,
    signal,
    // Longer than a chat line waits: a whole script is enrolled and read in one
    // job, and giving up at three minutes would throw away work already billed.
    timeoutMs: 300_000,
    request: {
      text: spoken,
      voiceId: voice.voiceId,
      referenceAssetId,
      model: chosenModel,
      instruction: NARRATION_INSTRUCTION,
      rate: NARRATION_RATE,
      pitch: NARRATION_PITCH,
      format: 'mp3',
    },
  })
  if (!result.ok) return { ok: false, reason: result.reason }

  try {
    await mkdir(join(store.root, CACHE_DIR), { recursive: true })
    await writeFile(path, result.bytes, { mode: 0o600 })
  } catch { /* the audio is still returned; only the cache is lost */ }

  return {
    ok: true,
    bytes: result.bytes,
    cached: false,
    characters: result.characters,
    model: chosenModel,
    voiceMode: voice.kind,
    packVoiceId: voice.packVoiceId,
  }
}

/** A stable digest for a script, so two takes of the same words land on one file. */
export function scriptDigest(script) {
  return createHash('sha256').update(spokenScript(script), 'utf8').digest('hex')
}
