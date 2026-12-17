/**
 * 选手音色与 logo。素材随包分发，运行时不读个人目录。
 *
 * 0.4.0 起选手音色全部换成鱼池（yuchi）的 19 条参考音色：
 * `assets/voices/yuchi/<id>.wav`，24kHz 单声道，TTS 上传前会归一化成 mp3。
 * 模型 → 音色的固定映射在 `models.mjs` 的 `MODEL_FAMILIES.voice`；这里只负责
 * 「音色 ID → 参考音频文件」与兜底分配。
 *
 * 主持人另有一条独立音色（`assets/voices/host.mp3`），由百炼 `bl speech voice design`
 * 设计并用 `bl speech synthesize` 生成参考音频，不参与选手匹配。
 */
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { MODEL_FAMILIES, familyOf, logoKey, matchFamily } from './models.mjs'
import { MODEL_ART } from './model-art.mjs'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), 'assets')

/** 19 条鱼池参考音色；顺序与鱼池 `voices.json` 一致，便于对照。 */
const VOICE_CATALOG = Object.freeze([
  { key: 'ex-pet', label: '小兽低鸣' },
  { key: 'ex-daughter', label: '偏幼少女音' },
  { key: 'ex-roommate', label: '隔壁的人' },
  { key: 'ex-sister', label: '温润中低' },
  { key: 'ex-childhood', label: '熟络清透' },
  { key: 'ex-attendant', label: '近身侍从' },
  { key: 'lib-genki', label: '元气直球' },
  { key: 'lib-milk', label: '奶音软甜' },
  { key: 'lib-breathy', label: '软糯气声' },
  { key: 'lib-sweet', label: '清甜少女' },
  { key: 'lib-rasp', label: '元气带沙' },
  { key: 'lib-neutral', label: '中性偏哑' },
  { key: 'lib-lazy', label: '慵懒慢拖' },
  { key: 'lib-crisp', label: '清楚克制' },
  { key: 'lib-gentle', label: '温柔稳' },
  { key: 'lib-low', label: '冷静低音' },
  { key: 'lib-mature', label: '成熟微沙' },
  { key: 'lib-cold', label: '清冷执事' },
  { key: 'lib-child', label: '童声清亮' },
])

const VOICE_FILE = Object.freeze(Object.fromEntries(VOICE_CATALOG.map(({ key }) => [
  key, { file: `voices/yuchi/${key}.wav`, mediaType: 'audio/wav' },
])))

/** 19 条完整音色目录。模型家族通过 `voice` 字段引用其中一条。 */
export const VOICE_PROFILES = Object.freeze(VOICE_CATALOG.map(({ key, label }) => Object.freeze({
  key,
  label,
  family: familyOf(MODEL_FAMILIES.find(item => item.voice === key)?.family || '')?.family || null,
  file: VOICE_FILE[key].file,
  mediaType: VOICE_FILE[key].mediaType,
})))

/**
 * 兜底音色池：19 条全部可轮转。`assignVoices` 会先排除已被模型家族占用的音色，
 * 再按顺序挑未使用的，保证一桌未知模型也不会撞声。
 */
export const GENERIC_VOICES = VOICE_PROFILES

/** 主持人音色：独立文件，不参与选手匹配，也不与任何选手共用。 */
export const HOST_VOICE_KEY = 'host'
const HOST_VOICE = Object.freeze({ key: HOST_VOICE_KEY, file: 'voices/host.mp3', mediaType: 'audio/mpeg' })

export function genericLogo() { return MODEL_ART.logos.generic }

/** 选手 → 音色键。优先使用落盘的 voice（若有），否则按模型家族匹配。 */
export function matchVoiceKey(player) {
  if (typeof player?.voice === 'string' && player.voice) return player.voice
  return familyOf(matchFamily(player))?.voice || null
}

/**
 * 为每名选手分配音色。同一模型/同一家族仍共用同一条（固定人设）；
 * 未命中的选手从 19 条里挑未使用的，保证同场不重复。
 */
export function assignVoices(players = []) {
  const matched = players.map(matchVoiceKey)
  const reserved = new Set(matched.filter(Boolean))
  const used = new Set()
  return matched.map(key => {
    if (key) { used.add(key); return key }
    const fallback = GENERIC_VOICES.find(profile => !reserved.has(profile.key) && !used.has(profile.key))
      || GENERIC_VOICES.find(profile => !used.has(profile.key))
      || GENERIC_VOICES[0]
    used.add(fallback.key)
    return fallback.key
  })
}

export function voiceProfile(key) {
  if (key === HOST_VOICE_KEY) return HOST_VOICE
  return VOICE_PROFILES.find(profile => profile.key === key) || null
}

export function voiceFile(key) {
  const profile = voiceProfile(key)
  if (!profile) throw new Error('音色不存在。')
  const path = join(ROOT, profile.file)
  const bytes = readFileSync(path)
  return { key: profile.key, mediaType: profile.mediaType, path, bytes, sha256: createHash('sha256').update(bytes).digest('hex') }
}

/** 选手展示用的圆形 logo。未收录的模型用通用图。 */
export function playerLogo(player) {
  return MODEL_ART.logos[logoKey(player)] || MODEL_ART.logos.generic
}