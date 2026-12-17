/**
 * 模型家族表：**一个模型 = 一个家族 = 一个 logo + 一个音色 + 一个形象**。
 *
 * 从 0.4.0 起，`family`（历史键、logo、匹配）与 `character`（ai-videos 的角色目录）
 * 分开：chatgpt 家族仍叫 chatgpt，但角色目录是 gpt；zhipu 家族的角色目录是 glm。
 * 这样历史家族键、logo、测试都不会因为素材改名而整体错位。
 *
 * 两个键的区别是历史包袱，不要合并：
 *   - `family`：logo 与历史兼容键
 *   - `character`：形象素材目录（`assets/models/<档位>/<character>.webp`）
 *   - `voice` ：鱼池音色 ID（`assets/voices/yuchi/<voice>.wav`）与配音缓存键的一部分
 *
 * 浏览器安全：不 import `node:*`，观战页、离线回放与视频三处共用。
 */

/**
 * 家族表。`needles` 是各消费点原有 needle 的**并集**，顺序不影响匹配——
 * 但 `seed` 必须排在 `deepseek` 之后，否则 deepseek 会先命中 seed。
 */
export const MODEL_FAMILIES = Object.freeze([
  Object.freeze({ family: 'claude', character: 'claude', characterName: 'Claude 娘', voice: 'ex-sister', voiceLabel: '温润中低', logo: 'claude', needles: Object.freeze(['claude']) }),
  Object.freeze({ family: 'deepseek', character: 'deepseek', characterName: 'DeepSeek 娘', voice: 'lib-genki', voiceLabel: '元气直球', logo: 'deepseek', needles: Object.freeze(['deepseek']) }),
  Object.freeze({ family: 'chatgpt', character: 'gpt', characterName: 'GPT 娘', voice: 'lib-crisp', voiceLabel: '清楚克制', logo: 'chatgpt', needles: Object.freeze(['chatgpt', 'openai', 'gpt']) }),
  Object.freeze({ family: 'minimax', character: 'minimax', characterName: 'MiniMax 娘', voice: 'ex-roommate', voiceLabel: '隔壁的人', logo: 'minimax', needles: Object.freeze(['minimax']) }),
  Object.freeze({ family: 'mimo', character: 'mimo', characterName: 'MiMo 娘', voice: 'ex-daughter', voiceLabel: '偏幼少女音', logo: 'mimo', needles: Object.freeze(['mimo', 'mino']) }),
  Object.freeze({ family: 'qwen', character: 'qwen', characterName: 'Qwen 娘', voice: 'lib-lazy', voiceLabel: '慵懒慢拖', logo: 'qwen', needles: Object.freeze(['qwen', '千问', 'qwq']) }),
  Object.freeze({ family: 'zhipu', character: 'glm', characterName: 'GLM 娘', voice: 'lib-low', voiceLabel: '冷静低音', logo: 'zhipu', needles: Object.freeze(['zhipu', '智谱', 'glm']) }),
  Object.freeze({ family: 'kimi', character: 'kimi', characterName: 'Kimi 娘', voice: 'lib-neutral', voiceLabel: '中性偏哑', logo: 'kimi', needles: Object.freeze(['moonshot', 'kimi', '月之暗面']) }),
  Object.freeze({ family: 'doubao', character: 'doubao', characterName: '豆包娘', voice: 'lib-sweet', voiceLabel: '清甜少女', logo: 'doubao', needles: Object.freeze(['doubao', '豆包']) }),
  Object.freeze({ family: 'gemini', character: 'gemini', characterName: 'Gemini 娘', voice: 'ex-childhood', voiceLabel: '熟络清透', logo: 'generic', needles: Object.freeze(['gemini']) }),
  Object.freeze({ family: 'grok', character: 'grok', characterName: 'Grok 娘', voice: 'lib-rasp', voiceLabel: '元气带沙', logo: 'generic', needles: Object.freeze(['grok']) }),
  Object.freeze({ family: 'jev', character: 'jev', characterName: 'JEV 娘', voice: 'lib-cold', voiceLabel: '清冷执事', logo: 'generic', needles: Object.freeze(['jev']) }),
  Object.freeze({ family: 'llama', character: 'llama', characterName: 'Llama 娘', voice: 'lib-breathy', voiceLabel: '软糯气声', logo: 'generic', needles: Object.freeze(['llama']) }),
  Object.freeze({ family: 'mistral', character: 'mistral', characterName: 'Mistral 娘', voice: 'lib-mature', voiceLabel: '成熟微沙', logo: 'generic', needles: Object.freeze(['mistral']) }),
  Object.freeze({ family: 'perplexity', character: 'perplexity', characterName: 'Perplexity 娘', voice: 'lib-gentle', voiceLabel: '温柔稳', logo: 'generic', needles: Object.freeze(['perplexity', 'pplx']) }),
  Object.freeze({ family: 'seed', character: 'seed', characterName: 'Seed 娘', voice: 'lib-milk', voiceLabel: '奶音软甜', logo: 'generic', needles: Object.freeze(['seed']) }),
  Object.freeze({ family: 'wenxin', character: 'wenxin', characterName: '文心娘', voice: 'ex-attendant', voiceLabel: '近身侍从', logo: 'generic', needles: Object.freeze(['wenxin', '文心', 'ernie']) }),
])

/**
 * 未命中家族时的兜底轮转顺序（**角色 key**，不是家族 key）。
 * `portraitKey(player, seat)` 与 `assignPortraits` 都用它按座位/模型 id 取模。
 */
export const FALLBACK_FAMILIES = Object.freeze([
  'claude', 'deepseek', 'gpt', 'minimax', 'mimo', 'qwen', 'glm', 'kimi', 'doubao',
  'gemini', 'grok', 'jev', 'llama', 'mistral', 'perplexity', 'seed', 'wenxin', 'generic',
])

/** 家族匹配用的文本：模型 id、供应商与选手名都参与，与音色、形象的旧口径一致。 */
export function familyText(player) {
  /* `ollama` 含有 `llama`，直接参与匹配会让所有 Ollama 本地模型都被认成 Llama 家族。
     供应商名不提供模型身份信息；模型名（如 `local-llama`）仍然保留。 */
  const provider = String(player?.provider || '').toLowerCase() === 'ollama' ? '' : player?.provider
  const providerName = String(player?.providerName || '').toLowerCase() === 'ollama' ? '' : player?.providerName
  return [player?.model, provider, providerName, player?.name].filter(Boolean).join(' ').toLowerCase()
}

/** 玩家 → 家族键；未命中返回 null（不猜、也不退回 generic）。 */
export function matchFamily(player) {
  const text = familyText(player)
  if (!text) return null
  return MODEL_FAMILIES.find(family => family.needles.some(needle => text.includes(needle)))?.family || null
}

/** 家族键 → 表项。 */
export function familyOf(key) {
  return MODEL_FAMILIES.find(family => family.family === key) || null
}

/** 家族键 → 角色目录；未记录时退回家族键本身。 */
export function characterOf(key) {
  return familyOf(key)?.character || key
}

/** 玩家 → 圆形 logo 的素材键（历史家族键；未命中用 generic）。 */
export function logoKey(player) {
  return familyOf(matchFamily(player))?.logo || 'generic'
}

/** 音色键 → 家族键（配音与缓存键用的是音色键）。 */
export function familyByVoice(voiceKey) {
  return MODEL_FAMILIES.find(family => family.voice === voiceKey)?.family || null
}
