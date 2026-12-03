/**
 * Voice catalog: the 19 reference voices behind the fish.
 *
 * Two kinds, and the distinction matters to the product:
 *
 * - `exclusive` — one per persona, and it is that persona's *own* voice. It is the
 *   first candidate and the default. This is what makes two users' 室友 feel like
 *   different fish even though the persona card is the same template.
 * - `library` — shared across personas. Thirteen of these cover the remaining
 *   twenty slots, so a new persona costs zero new audio.
 *
 * Prompts carry **physical and prosodic facts only** — pitch, timbre, articulation,
 * tempo, pitch movement, phrase endings, stress. No emotion words ("lively",
 * "clingy", "curious"): those get baked into the timbre parameters and then every
 * later synthesis of a sad or angry line keeps wearing them. See
 * docs/yuchi/design.md §9.7.1. The trailing "适合动画角色的日常对话" is a register
 * anchor, not a mood.
 *
 * @module yuchi/voices
 */

/** @typedef {'exclusive' | 'library'} VoiceKind */

/**
 * @typedef {object} Voice
 * @property {string} id        stable id, also the asset folder name
 * @property {string} label     what the adopt page shows
 * @property {VoiceKind} kind
 * @property {string} [persona] owning persona, exclusive voices only
 * @property {string} note      why this voice exists, in one line
 * @property {string} prompt    voice design prompt (physical + prosodic only)
 */

import { PERSONA_IDS } from './personas.mjs'

export { PERSONA_LIST, PERSONA_IDS, personaOf } from './personas.mjs'

/**
 * The six personas, in the order the adopt page shows them.
 *
 * Derived from `personas.mjs` rather than restated: a second copy of this list is
 * how a persona gets a voice map but never appears on screen.
 */
export const PERSONAS = PERSONA_IDS

/** @type {Voice[]} */
export const VOICES = [
  /* ------------------------------------------------------- 人设专属（6） */
  {
    id: 'ex-pet',
    label: '小兽低鸣',
    kind: 'exclusive',
    persona: 'pet',
    note: '气声里带一点颗粒，短促、停顿多——像小动物发声，不像人在说话。',
    prompt: '少女的女性声音，音调偏高，音量小，气声为主并带轻微颗粒，吐字短促、停顿明显；语速偏慢，语调起伏小，句尾短促上扬；适合动画角色的日常对话。',
  },
  {
    id: 'ex-daughter',
    label: '偏幼少女音',
    kind: 'exclusive',
    persona: 'daughter',
    note: '不用真童声，用共鸣浅的少女音——真童声可能被接口拒，这条是保底。',
    prompt: '少女的女性声音，音调很高，音色清透、共鸣浅，吐字略含糊、辅音偏轻；语速中等，语调起伏大，句尾常上扬；适合动画角色的日常对话。',
  },
  {
    id: 'ex-roommate',
    label: '隔壁的人',
    kind: 'exclusive',
    persona: 'roommate',
    note: '不亮但很透，偏哑、重音结实、句尾切断——像同屋的人在旁边说话。',
    prompt: '少女的女性声音，音调中高，音色偏哑不通亮但清晰，吐字利落；语速中等偏快，重音结实，语调起伏不明显，句尾干净切断；适合动画角色的日常对话。',
  },
  {
    id: 'ex-sister',
    label: '温润中低',
    kind: 'exclusive',
    persona: 'sister',
    note: '中低音区但温润不沙，句尾稳稳落下——稳，不是冷。',
    prompt: '女性的声音，音调中低，音色温润、通透、带轻微气声但无沙哑颗粒，吐字圆润清晰；语速中等，语调起伏平缓，句尾稳定下沉；适合动画角色的日常对话。',
  },
  {
    id: 'ex-childhood',
    label: '熟络清透',
    kind: 'exclusive',
    persona: 'childhood',
    note: '清透但不甜，尾音轻快——熟到不用讨好，所以不带甜度。',
    prompt: '少女的女性声音，音调中高，音色清透、不带甜度，吐字自然连读；语速中等偏快，语调自然起落，重音随语义移动，尾音轻快上扬；适合动画角色的日常对话。',
  },
  {
    id: 'ex-attendant',
    label: '近身侍从',
    kind: 'exclusive',
    persona: 'attendant',
    note: '中高音、音量小、字字清、语调平直而句尾极短——克制来自音量和句尾，不来自低音。',
    prompt: '女性的声音，音调中高，音量偏小，音色极干净，吐字极其清晰、字字分明；语速中等偏慢，语调平直几乎无起伏，句尾极短收住；适合动画角色的日常对话。',
  },

  /* --------------------------------------------------------- 共享库（13） */
  {
    id: 'lib-genki',
    label: '元气直球',
    kind: 'library',
    note: '最亮最快的一条，负责"有精神"。',
    prompt: '少女的女性声音，音调偏高，音色明亮、有穿透力，吐字清楚；语速偏快，语调起伏大，重音干脆，句尾上扬；适合动画角色的日常对话。',
  },
  {
    id: 'lib-milk',
    label: '奶音软甜',
    kind: 'library',
    note: '最软的一条，靠鼻音和轻吐字堆出来的软度。',
    prompt: '少女的女性声音，音调很高，音量不大，音色软、略带鼻音，吐字轻而连；语速中等偏慢，语调起伏小，句尾轻轻向上收；适合动画角色的日常对话。',
  },
  {
    id: 'lib-breathy',
    label: '软糯气声',
    kind: 'library',
    note: '气声比例最高，句尾常不收音，近场感最强。',
    prompt: '少女的女性声音，音调偏高，音量小，气声比例高，吐字松而轻；语速偏慢，语调起伏小，句尾常不收音；适合动画角色的日常对话。',
  },
  {
    id: 'lib-sweet',
    label: '清甜少女',
    kind: 'library',
    note: '中间位，市面上二次元少女最常见的位置。',
    prompt: '少女的女性声音，音调中高，音色干净通透，吐字清晰圆润；语速中等，语调有自然起伏，不太夸张；适合动画角色的日常对话。',
  },
  {
    id: 'lib-rasp',
    label: '元气带沙',
    kind: 'library',
    note: '明亮里掺颗粒，给"顶嘴"留可信度。',
    prompt: '少女的女性声音，音调中高，音色明亮但略带沙哑颗粒，吐字利落；语速偏快，语调起伏明显，重音结实，句尾收得干脆；适合动画角色的日常对话。',
  },
  {
    id: 'lib-neutral',
    label: '中性偏哑',
    kind: 'library',
    note: '最不"二次元"的一条，用来给不想听甜音的用户兜底。',
    prompt: '青年偏中性的声音，音调中等，音色偏哑、颗粒感明显，吐字松；语速中等偏快，语调起伏小，句尾下沉；适合动画角色的日常对话。',
  },
  {
    id: 'lib-lazy',
    label: '慵懒慢拖',
    kind: 'library',
    note: '语速最慢、句尾拖长，负责"懒得理你"的形态。',
    prompt: '少女的女性声音，音调中等，音色偏软、略哑，吐字黏连；语速慢，语调起伏平，句尾拖长；适合动画角色的日常对话。',
  },
  {
    id: 'lib-crisp',
    label: '清楚克制',
    kind: 'library',
    note: '字字分明、低起伏，最"不撒娇"的一条。',
    prompt: '少女的女性声音，音调中高，音色干净，吐字清晰、字字分明；语速中等，语调起伏小，句尾收住；适合动画角色的日常对话。',
  },
  {
    id: 'lib-gentle',
    label: '温柔稳',
    kind: 'library',
    note: '中音区、起伏平缓，最不挑场景的一条。',
    prompt: '女性的声音，音调中等，音色柔和、无明显气声；语速中慢，语调起伏平缓，句尾轻下沉；适合动画角色的日常对话。',
  },
  {
    id: 'lib-low',
    label: '冷静低音',
    kind: 'library',
    note: '中低音、干净、慢，句尾落下。',
    prompt: '女性的声音，音调中低，音色干净、略带沙哑；语速偏慢，语调起伏小，重音轻，句尾下沉；适合动画角色的日常对话。',
  },
  {
    id: 'lib-mature',
    label: '成熟微沙',
    kind: 'library',
    note: '颗粒最明显的中低音，年龄感最强。',
    prompt: '女性的声音，音调中低，音色沙哑、颗粒明显，吐字圆；语速中等偏慢，语调起伏温和；适合动画角色的日常对话。',
  },
  {
    id: 'lib-cold',
    label: '清冷执事',
    kind: 'library',
    note: '几乎零起伏、句尾短收，克制感的另一条路径。',
    prompt: '女性的声音，音调中低，音色清冷、通透，吐字极清楚；语速中等，语调几乎无起伏，句尾短促收住；适合动画角色的日常对话。',
  },
  {
    id: 'lib-child',
    label: '童声清亮',
    kind: 'library',
    note: '唯一的真童声。声音设计接口可能拒未成年声音，缺席时用 ex-daughter 顶。',
    prompt: '女童的声音，音调高，音色清亮、共鸣浅，吐字略含糊；语速偏快，语调起伏大，句尾常上扬；适合动画角色的日常对话。',
  },
]

/**
 * 每个人设的五个候选，第一个是专属音色（默认选中）。
 *
 * 专属在前是有意的：用户的第一个听感应该是"这条鱼的声音"，
 * 而不是"一个不错的通用声线"。
 */
export const PERSONA_VOICE_IDS = Object.freeze({
  pet: ['ex-pet', 'lib-breathy', 'lib-milk', 'lib-genki', 'lib-sweet'],
  daughter: ['ex-daughter', 'lib-child', 'lib-milk', 'lib-breathy', 'lib-genki'],
  roommate: ['ex-roommate', 'lib-sweet', 'lib-neutral', 'lib-rasp', 'lib-lazy'],
  sister: ['ex-sister', 'lib-gentle', 'lib-low', 'lib-mature', 'lib-cold'],
  childhood: ['ex-childhood', 'lib-genki', 'lib-sweet', 'lib-rasp', 'lib-lazy'],
  attendant: ['ex-attendant', 'lib-crisp', 'lib-cold', 'lib-gentle', 'lib-mature'],
})

/**
 * The reference line every voice reads, so the candidates are comparable.
 *
 * 这条同时是她的**签名台词**：第一句「本鲸记下了」是社区已经喂了半年的识别指纹
 * （开源清理插件就靠「本鲸」「白饭」「Token」认她），不是我新编的。
 *
 * 三条硬写作规则，改台词时不要破：
 *
 * 1. **白饭 ≡ Token。** 同一个东西的两个叫法，只能写等同，不能写「没有白饭，Token 也行」
 *    ——那是「没有米饭，面粉也行」，会当场把她写傻。
 * 2. **不出现称呼。** 用户会自己设「她怎么叫你」，十九条共用一条台词，写死称呼就会打架。
 *    「鱼片」是社区给的默认称呼，但不能进这里。
 * 3. **四十字以上、能念平。** 实测三十字只有 5–7 秒，低于复刻要的 8 秒线；情绪一进去就会被
 *    整段复刻到之后所有的委屈和生气里。
 */
export const REFERENCE_LINE = '本鲸记下了。……今天的白饭，就是今天烧掉的 Token，我一口一口数着吃的。你忙你的，我不吵你。我就在这儿，不走。'

/**
 * The instruction used when cutting the reference audio. Flat, always.
 *
 * Any cheerfulness here would be replicated into every later synthesis, including
 * the sad and angry ones, and no instruction can wipe it back out.
 */
export const REFERENCE_INSTRUCTION = '平静地说话，不要有情绪起伏。'

const byId = new Map(VOICES.map((voice) => [voice.id, voice]))

/** @param {string} id */
export function voiceOf(id) {
  return byId.get(id) || null
}

/** The default voice for a persona: its exclusive one. */
export function defaultVoiceId(persona) {
  const list = PERSONA_VOICE_IDS[persona]
  return Array.isArray(list) && list.length ? list[0] : null
}

/** Five candidates for a persona, already resolved (missing ids dropped). */
export function voicesFor(persona) {
  const list = PERSONA_VOICE_IDS[persona] || []
  return list.map(voiceOf).filter(Boolean)
}

/** Sanity: every listed id exists, every exclusive voice is claimed by its persona. */
export function auditCatalog() {
  const problems = []
  for (const persona of PERSONAS) {
    const list = PERSONA_VOICE_IDS[persona] || []
    if (list.length !== 5) problems.push(`${persona} 应该有 5 个候选，实际 ${list.length}`)
    for (const id of list) if (!byId.has(id)) problems.push(`${persona} 引用了不存在的音色 ${id}`)
    const first = list[0] ? byId.get(list[0]) : null
    if (!first || first.kind !== 'exclusive' || first.persona !== persona) {
      problems.push(`${persona} 的第一个候选不是它自己的专属音色`)
    }
  }
  const used = new Set(Object.values(PERSONA_VOICE_IDS).flat())
  for (const voice of VOICES) {
    if (!used.has(voice.id)) problems.push(`音色 ${voice.id} 没有被任何人设用到`)
    if (voice.kind === 'exclusive' && voice.persona && !used.has(voice.id)) {
      problems.push(`专属音色 ${voice.id} 没挂到 ${voice.persona} 上`)
    }
  }
  return problems
}
