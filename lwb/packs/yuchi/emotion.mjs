/**
 * Emotion: one key, three outputs.
 *
 * The fish does not get a separate emotion-classification call. The model marks
 * its own line with an inline tag, and this module translates that tag into the
 * three things downstream need: the TTS tag, the sprite file, and the delivery
 * parameters. One vocabulary, three consumers — so P3 adding artwork changes no
 * code, only files.
 *
 * Only the 30 official tags survive. Anything else is stripped: an unknown tag is
 * not rejected by the provider, it silently becomes a hesitant 「嗯」 and stretches
 * the audio, so the whitelist has to be enforced here.
 *
 * @module yuchi/emotion
 */

/** Control tags: set the emotion of the text that follows, until the next one. */
export const CONTROL_TAGS = Object.freeze([
  'sad', 'amazed', 'deep and loud shouting', 'trembling', 'angry', 'excited',
  'sarcastic', 'curious', 'like dracula', 'bored', 'tired', 'scornful', 'shouting',
  'asmr', 'panicked', 'mischievously', 'empathetic', 'whispers', 'reluctantly',
  'crying', 'serious', 'very slowly', 'very fast',
])

/** Paralanguage tags: insert a sound here without changing the surrounding emotion. */
export const PARALANGUAGE_TAGS = Object.freeze([
  'gasp', 'sighing', 'clears throat', 'giggles', 'laughing', 'cough', 'snorts',
])

const WHITELIST = new Set([...CONTROL_TAGS, ...PARALANGUAGE_TAGS])

/** A tag is short and has no nesting; anything longer is text, not a tag. */
const TAG_PATTERN = /\[([^[\]]{1,40})\]/gu

/**
 * The internal vocabulary. Deliberately twelve, not thirty: the TTS list and the
 * conventional sprite list do not line up, so both ends get mapped onto this.
 */
export const EMOTIONS = Object.freeze({
  neutral: { label: '平常', tags: [], instruction: '语气放松，像随口应一声', rate: 1, pitch: 1 },
  happy: { label: '高兴', tags: ['giggles'], instruction: '轻快一点，尾音上扬', rate: 1.05, pitch: 1.05 },
  excited: { label: '兴奋', tags: ['excited'], instruction: '语速略快，藏不住的雀跃', rate: 1.15, pitch: 1.1 },
  shy: { label: '害羞', tags: ['whispers'], instruction: '语速慢，尾音有点黏', rate: 0.9, pitch: 1.1 },
  sad: { label: '委屈', tags: ['sad'], instruction: '声音压低，语速慢，有点闷', rate: 0.8, pitch: 0.9 },
  lonely: { label: '孤单', tags: ['sad', 'sighing'], instruction: '很轻，像自言自语', rate: 0.85, pitch: 0.92 },
  angry: { label: '炸毛', tags: ['angry'], instruction: '语速快，语气冲，带点不服气', rate: 1.3, pitch: 1.15 },
  tired: { label: '困倦', tags: ['tired'], instruction: '含混，句子之间停顿长', rate: 0.8, pitch: 0.88 },
  worried: { label: '担心', tags: ['serious', 'sighing'], instruction: '认真但不凶，像在劝', rate: 1, pitch: 0.95 },
  proud: { label: '得意', tags: ['sarcastic'], instruction: '尾音拖长，带着炫耀', rate: 1.05, pitch: 1.08 },
  curious: { label: '好奇', tags: ['curious'], instruction: '语速稍快，句尾往上挑', rate: 1.1, pitch: 1.12 },
  sulky: { label: '闹别扭', tags: ['sarcastic', 'whispers'], instruction: '前半句冲，后半句软下来', rate: 1.15, pitch: 1.05 },
})

export const EMOTION_KEYS = Object.freeze(Object.keys(EMOTIONS))

/**
 * Which key a single tag points at.
 *
 * Several keys share a tag family (sad is used by both 委屈 and 孤单), so the
 * mapping is by primary tag and the first match wins in declaration order.
 */
const TAG_TO_KEY = (() => {
  const map = new Map()
  for (const key of EMOTION_KEYS) {
    for (const tag of EMOTIONS[key].tags) if (!map.has(tag)) map.set(tag, key)
  }
  return map
})()

function tagOf(name) {
  return `[${name}]`
}

/** The display name for a key, falling back to 平常 for anything unknown. */
export function labelOf(key) {
  return EMOTIONS[key]?.label || EMOTIONS.neutral.label
}

/** The sprite path for a key; P1 stores it, P3 renders it. */
export function spriteOf(key) {
  return `emotion/${EMOTION_KEYS.includes(key) ? key : 'neutral'}.webp`
}

/** Voice delivery parameters for a key. */
export function voiceOf(key) {
  const emotion = EMOTIONS[key] || EMOTIONS.neutral
  return { instruction: emotion.instruction, rate: emotion.rate, pitch: emotion.pitch }
}

/**
 * Strip everything the provider would mispronounce and find the line's emotion.
 *
 * A model that invents `[smug]` gets it silently dropped rather than sent on to
 * become a stray 「嗯」 in the audio.
 * @param {string} text - raw model output, possibly tagged.
 * @returns {{ text: string, key: string, tag: string|null, dropped: string[] }}
 */
export function parseTagged(text) {
  const raw = typeof text === 'string' ? text : ''
  const dropped = []
  let key = 'neutral'
  let first = null
  const cleaned = raw.replace(TAG_PATTERN, (whole, name) => {
    const tag = String(name).trim().toLowerCase()
    if (!WHITELIST.has(tag)) {
      if (tag) dropped.push(tag)
      return ''
    }
    if (!first) {
      first = tag
      key = TAG_TO_KEY.get(tag) || 'neutral'
    }
    return whole
  })
  return {
    text: cleaned.replace(/[ \t]{2,}/gu, ' ').trim(),
    key,
    tag: first,
    dropped,
  }
}

/**
 * Put a key's tags in front of the text and return everything TTS needs.
 *
 * The input is assumed to be already cleaned by {@link parseTagged}; any tag the
 * model wrote itself is removed first so the output never carries two emotions.
 */
export function speakFrom(key, text) {
  const resolved = EMOTION_KEYS.includes(key) ? key : 'neutral'
  const emotion = EMOTIONS[resolved]
  const bare = String(text ?? '').replace(TAG_PATTERN, '').trim()
  const prefix = emotion.tags.map(tagOf).join('')
  return {
    key: resolved,
    sprite: spriteOf(resolved),
    text: `${prefix}${bare}`,
    tags: [...emotion.tags],
    ...voiceOf(resolved),
  }
}

/** True when the tag list holds nothing the provider would choke on. */
export function isWhitelisted(tags) {
  return Array.isArray(tags) && tags.every((tag) => WHITELIST.has(String(tag).trim().toLowerCase()))
}

/**
 * Read a classifier's answer back into a key.
 *
 * Accepts either the English key or the Chinese label, because a model asked to
 * "output one word" will sometimes answer 委屈 instead of sad. First match wins,
 * and anything unreadable falls back to neutral rather than throwing — the sprite
 * is decoration, it must never be able to break the page.
 * @param {string} raw - classifier output.
 * @returns {string} one of {@link EMOTION_KEYS}.
 */
export function parseMood(raw) {
  const text = String(raw ?? '').toLowerCase()
  if (!text) return 'neutral'
  for (const key of EMOTION_KEYS) if (text.includes(key)) return key
  for (const key of EMOTION_KEYS) if (text.includes(EMOTIONS[key].label)) return key
  return 'neutral'
}
