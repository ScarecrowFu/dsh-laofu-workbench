import { FALLBACK_FAMILIES, familyOf, matchFamily } from './models.mjs'

export const escapeHtml = value => String(value ?? '').replace(/[&<>"']/gu, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char])
export const movesOf = match => (match.events || []).filter(event => event.type === 'move')
export const gameName = game => game?.name || (game?.id === 'xiangqi' ? '中国象棋' : game?.id === 'werewolf' ? '狼人杀' : '五子棋')
export const playerSide = (game, player) => game?.id === 'werewolf' ? `${player + 1} 号` : game?.id === 'xiangqi' ? (player ? '黑方' : '红方') : (player ? '白方' : '黑方')
/* 标题口径：游戏名是记录的固定属性，但 1.0.0 的棋类标题只有「A vs B」，
   而狼人杀标题自带「狼人杀」。这里按 game.id 现推前缀，既不回填历史 match.json，
   也让列表、面包屑、战报、离线回放与视频用同一份标题。
   没有 game.id 的旧数据不推断——否则未知游戏会被冒名成五子棋。 */
export function matchTitle(match) {
  const title = String(match?.title ?? '').trim()
  const name = match?.game?.id ? gameName(match.game) : ''
  if (!title) return name
  return !name || title.startsWith(name) ? title : `${name} · ${title}`
}
/* 获胜方口径：棋类 result.winner 是座位号，隐藏身份游戏是阵营。
   取消与未结束不产出文案，已结束却没有 result 的历史记录也不猜，交给调用方显示占位。 */
export function matchOutcome(match) {
  const result = match?.result
  if (!result || result.kind === 'cancelled') return null
  const winner = result.winner, detail = result.message || ''
  if (typeof winner === 'number') {
    const name = match.players?.[winner]?.name || playerSide(match.game, winner)
    return { label: `${name} 胜`, tone: 'win', detail }
  }
  if (winner === 'village' || winner === 'wolf') return { label: winner === 'wolf' ? '狼人阵营胜' : '好人阵营胜', tone: 'win', detail }
  if (result.kind === 'draw') return { label: '和棋', tone: 'draw', detail }
  return null
}
export const ROLE_MARK = Object.freeze({ werewolf: '狼', seer: '预', witch: '巫', hunter: '猎', villager: '民' })
export const ROLE_NAME = Object.freeze({ werewolf: '狼人', seer: '预言家', witch: '女巫', hunter: '猎人', villager: '村民' })
/** 结构化声明的展示口径：观众/复盘一眼看到「谁自称什么、报了谁的结果」。 */
export function claimLabel(claim) {
  if (!claim) return ''
  const role = ROLE_NAME[claim.role] || claim.role
  const target = Number.isInteger(claim.target) ? `${claim.target} 号` : ''
  if (claim.role === 'seer' && target) {
    const result = claim.result === 'werewolf' ? '查杀' : claim.result === 'villager' ? '金水' : '查验'
    return `自称预言家 · ${result} ${target}`
  }
  return `自称${role}`
}
/** 狼人杀每个阶段的中文名与所属场景。猎人开枪要按死因判断白天还是夜里。 */
export const WEREWOLF_PHASE = Object.freeze({
  'night-wolf': { label: '狼人行动', scene: 'night', slot: '夜间' },
  'night-wolf-chat': { label: '狼人商议', scene: 'night', slot: '夜间' },
  'night-seer': { label: '预言家查验', scene: 'night', slot: '夜间' },
  'night-witch': { label: '女巫用药', scene: 'night', slot: '夜间' },
  dawn: { label: '天亮了', scene: 'night', slot: '黎明' },
  'day-speech': { label: '白天发言', scene: 'day', slot: '白天' },
  'day-vote': { label: '投票放逐', scene: 'day', slot: '白天' },
  'last-words': { label: '遗言', scene: 'day', slot: '遗言' },
  hunter: { label: '猎人开枪', scene: 'night', slot: '结算' },
  resolve: { label: '结算', scene: 'night', slot: '结算' },
  finished: { label: '终局', scene: 'day', slot: '终局' },
})
export const werewolfPhase = phase => WEREWOLF_PHASE[phase] || WEREWOLF_PHASE['night-wolf']
export const werewolfScene = (phase, hunterCause, lastWordCause) => phase === 'last-words'
  ? (lastWordCause === 'vote' ? 'day' : 'night')
  : phase === 'hunter' ? (hunterCause === 'vote' ? 'day' : 'night') : werewolfPhase(phase).scene
export const werewolfPhaseLabel = (phase, hunterCause, { round = 1, rounds = 1, wolfRound = 1, wolfRounds = 1 } = {}) => {
  if (phase === 'hunter') return '猎人开枪'
  if (phase === 'last-words') return '遗言'
  const label = werewolfPhase(phase).label
  if (phase === 'night-wolf-chat' && wolfRounds > 1) return `${label} · 第 ${wolfRound}/${wolfRounds} 轮`
  return phase === 'day-speech' && rounds > 1 ? `${label} · 第 ${round}/${rounds} 轮` : label
}
const WEREWOLF_SIDE = Object.freeze({ village: '好人阵营', wolf: '狼人阵营' })
export const werewolfSideName = side => WEREWOLF_SIDE[side] || ''
/** 身份 → 阵营。终局给胜方席位打金框、给席卡算「胜 / 负」都用这一处口径。 */
export const werewolfSide = role => role === 'werewolf' ? 'wolf' : 'village'
/**
 * 出局标记：把**死因**写在那张席卡上，而不是只写一个「出局」。
 *
 * 死因来自规则层的 `deaths[].cause`（wolf 狼刀 / poison 毒杀 / vote 票出 / hunter 猎人带走）。
 * 此前席位灰化 + 一个「出局」标签是三种死法共用的，观众只能靠白天还是夜景去猜 ——
 * 而「为什么出局」正是这次要回答的问题。标签留在红底胶囊里，所以不再重复「出局」二字。
 */
export const DEATH_MARK = Object.freeze({ wolf: '夜刀', poison: '毒杀', vote: '票出', hunter: '带走' })
export const werewolfDeathMark = cause => DEATH_MARK[cause] || '出局'

/**
 * 观众侧的票型板：一步画面上「这一轮谁投了谁、谁几票、为什么出局」。
 *
 * 票是公共信息（明票），`observe` 里本来就没有 `votes`，所以这块只服务观战 / 离线回放 / 视频，
 * 不改变任何一处的选手提示词。
 *
 * 两个来源合成同一个形状，**`lastVote` 优先**：
 * - 进行中的一轮读 `votes` + `voteTally`（规则层逐票维护，双方必然一致）；
 * - 已结算的一轮读规则层留下的 `lastVote`。它必须优先：平票复投的第一帧 `votes` 已经归零，
 *   只看 `phase` 会把刚宣布的平票画成「0 票」；而那一帧恰恰是唯一能说明「为什么进入复投」的画面。
 *
 * 返回 null 表示这一步与投票无关，调用方据此完全不渲染（不占版面、不写空元素）。
 * `state.winner` 有值时同样返回 null：终局那一格整块让给胜负卡，两位作者的口径一致。
 */
export function werewolfVoteBoard(state = {}) {
  if (state.winner) return null
  const closed = state.lastVote
  if (closed) return { ...closed, open: false, voters: null, awaiting: 0 }
  if (state.phase !== 'day-vote') return null
  const votes = state.votes || []
  /* 1.0.0 的历史局面没有 voteTally（那一版只落 votes）：就地补一份，别让票型条把「有人投了」
     画成「0 票」。当前规则引擎写的局面一律走上面那条，不进这个分支。 */
  const tally = state.voteTally || legacyTally(votes)
  const alive = (state.players || []).filter(player => player.alive !== false).map(player => player.seat)
  const voted = new Set(votes.map(vote => vote.seat))
  return {
    day: state.day || 1,
    round: state.voteRound || 1,
    votes: votes.map(vote => ({ seat: vote.seat, target: vote.target })),
    counts: tally.counts || [],
    leaders: tally.leaders || [],
    top: tally.top || 0,
    tie: (tally.leaders || []).length > 1,
    eliminated: null,
    final: false,
    open: true,
    voters: alive.length,
    awaiting: alive.filter(seat => !voted.has(seat)).length,
  }
}

/** 只服务 1.0.0 历史局面的兜底计票（口径与规则层 tally 一致：票数降序、同票按座位升序）。 */
function legacyTally(votes) {
  const counts = new Map()
  for (const vote of votes) counts.set(vote.target, (counts.get(vote.target) || 0) + 1)
  let top = 0
  for (const count of counts.values()) top = Math.max(top, count)
  return {
    counts: [...counts.entries()].map(([seat, count]) => ({ seat, count })).sort((left, right) => right.count - left.count || left.seat - right.seat),
    leaders: [...counts.entries()].filter(([, count]) => count === top).map(([seat]) => seat).sort((left, right) => left - right),
    top,
  }
}

/**
 * 票型条的一句话：观战页、离线回放与视频读同一条措辞，三处不会各说各话。
 *
 * 条形只报「谁几票、结果是什么」，不逐个列投票人 —— 那件事由席卡上的 `→N` 回答，
 * 9 人局把 9 个投票人写进一行会溢出画幅。
 *
 * 句首一律带「第几天 + 投票 / 复投」：结算板在当夜一直留着（观众需要在一帧里读完），
 * 没有日期就会被读成「此刻正在发生的事」，而它其实是刚刚过去的那一轮。
 */
export function werewolfVoteLine(board) {
  if (!board) return ''
  const names = seats => seats.map(seat => `${seat} 号`).join('、')
  const round = board.round > 1 ? '复投' : '投票'
  if (board.open) {
    const progress = `第 ${board.day} 天 · ${round} ${board.voters - board.awaiting}/${board.voters}`
    if (!board.top) return progress
    return `${progress} · ${board.tie ? '并列' : '暂列'} ${names(board.leaders)} ${board.top} 票`
  }
  if (board.eliminated) return `第 ${board.day} 天 · ${round}结果：${board.eliminated} 号 ${board.top} 票，被放逐`
  if (board.final) return `第 ${board.day} 天 · 复投仍平票：${names(board.leaders)} 各 ${board.top} 票，本日无人出局`
  return `第 ${board.day} 天 · 平票：${names(board.leaders)} 各 ${board.top} 票，进入复投`
}
/** 票型条的配色档：投票中取中性、平票取琥珀、出结果取红（与席卡红叉同一语义）。 */
export const werewolfVoteTone = board => !board ? '' : board.open ? 'open' : board.eliminated ? 'result' : 'tie'
/**
 * 观众侧的席位身份：座位下标 → `{ seat, role, mark, roleName }`，没有身份时返回 null。
 *
 * 观战页的发言署名与回合记录要回答「这个模型是什么身份」——只给模型名时，观众得自己把
 * 名字映射到舞台席卡上，而同供应商的不同模型经常同名（9 人局里出现过两席都叫
 * `deepseek-v4.1-flash`），连名字都不足以定位。身份一律取落盘那一份牌（`state.players`），
 * 与舞台席卡、离线回放的 `werewolf.seats` 同源；棋类没有身份，返回 null，
 * 调用处据此完全不渲染，棋盘画面与署名一字不变。
 */
export function seatIdentity(match, index) {
  if (match?.game?.id !== 'werewolf' || !Number.isInteger(index) || index < 0) return null
  const role = match.state?.players?.[index]?.role
  if (!role) return null
  return { seat: index + 1, role, mark: ROLE_MARK[role] || '', roleName: ROLE_NAME[role] || '' }
}
/* 棋类徽记上的一个字与配色档：徽记做成棋子（圆），配色与记分条的 .black / .white /
   .xq-red / .xq-black 同一套，所以「这个模型是黑方」和盘上的颜色对得上。
   只有两个字的位置，因此直接按座位下标取——棋类固定 2 席。 */
const SIDE_MARK = Object.freeze({ gomoku: Object.freeze(['黑', '白']), xiangqi: Object.freeze(['红', '黑']) })
const SIDE_TONE = Object.freeze({ gomoku: Object.freeze(['black', 'white']), xiangqi: Object.freeze(['red', 'black']) })
/**
 * 棋类的观众侧归属：**哪一方**。与狼人杀的席位身份（`seatIdentity`）并列，各答一问：
 * 狼人杀答「几号、什么身份」，棋类答「盘上的哪一方」。
 *
 * 方名仍由 `playerSide` 一处出（`黑方 / 白方 / 红方 / 黑方`），这里只补徽记与配色档，
 * 避免「红/黑/白」在画面层再写第二套映射。刻意**不产出** `ROLE_MARK` / `ROLE_NAME`：
 * 那是狼人杀专属词汇，棋类借用会被读成「棋类也有阵营」（`test/replay.test.mjs` 守住）。
 * 棋类之外一律返回 null，调用处据此完全不渲染。
 */
export function sideIdentity(game, index) {
  const marks = SIDE_MARK[game?.id]
  if (!marks || !Number.isInteger(index) || index < 0 || index >= marks.length) return null
  return { side: playerSide(game, index), mark: marks[index], tone: SIDE_TONE[game.id][index] }
}
/**
 * 席位舞台的几何契约：人数 → `{ seats, columns, rows }`。
 *
 * 三个画面（观战页、离线回放、视频）共用这一处，避免「列数一套、行数另一套」。
 * 行数是两侧共同的约束：8 / 9 人必须折成两行。观战页据此把席位条带高度放在
 * `--ar-cast-band`（见 styles.mjs 的 `data-rows` 规则），离线回放/视频据此压席卡高度
 * （见 replay/scene.css 的 `data-seats` 规则）。只给列数、不给行数，正是 8 / 9 人局
 * 在观战页把画面撑破的那次回归：列数从 6 变成 4 / 5，行数从 1 变成 2，没人算这笔账。
 */
export function werewolfCastLayout(count = 6, layout = 'landscape') {
  const seats = Number.isFinite(count) ? Math.max(1, Math.floor(count)) : 6
  const columns = layout === 'portrait' ? (seats <= 6 ? 3 : seats <= 8 ? 4 : 3) : (seats <= 6 ? seats : seats <= 8 ? 4 : 5)
  return { seats, columns, rows: Math.ceil(seats / columns) }
}
/* 席卡栅格列数：横屏 6 人一列排开，8 / 9 人折行；竖屏 3 列起。
   列数口径不变，需要行数的调用处读 werewolfCastLayout。 */
export function werewolfCastColumns(count = 6, layout = 'landscape') {
  return werewolfCastLayout(count, layout).columns
}
/* 主持人播报：确定性推导，只吃规则的观众侧播报与终局信息，不读任何私有局面。
   台词由规则层写进 state.narration；离线回放/视频按规则重放，因此与直播逐字一致。 */
export function werewolfHostLine({ narration = [], publicLog = [], winnerSide = null, terminalReason = '', finale = false } = {}) {
  if (finale) {
    if (!winnerSide) return ''
    const message = terminalReason || (winnerSide === 'wolf' ? '狼人阵营获胜。' : '好人阵营获胜。')
    /* 终局那一帧把最后一条结算播报一并说完（谁被放逐 / 猎人带走了谁）：整局里只有它没有
       「下一手」可挂，观战、离线回放与视频的终局卡因此都读同一条口径。 */
    const closing = [...narration].map(item => (typeof item === 'string' ? item : item?.text) || '').filter(Boolean).at(-1) || ''
    return closing ? `${closing}${message}` : message
  }
  const lastNarration = [...narration].at(-1)
  if (lastNarration?.text) return lastNarration.text
  /* 1.0.0 的历史局面没有 narration：退回公开记录的最后一条。
     读起来是第三人称，但只复述公众已知的事，不编造。 */
  const lastEvent = [...publicLog].at(-1)
  return (typeof lastEvent === 'string' ? lastEvent : lastEvent?.text) || ''
}
/* 模型形象（立绘）：家族匹配只有 `models.mjs` 一处，音色、logo 与形象因此必然同家族。
   槽位 0 是 `<家族>`，其后是 `<家族>-2` … `<家族>-N`；兜底轮转顺序见 FALLBACK_FAMILIES。 */
const PORTRAIT_FILES = FALLBACK_FAMILIES
/* 每个家族随包分发几套形象：这是「随包素材的事实值」，不是「保证不重复」的目标值。
   同一供应商下的不同模型（例如 qwen3.8-max 与 qwen-3.8-flash）会命中同一个家族，
   逐席独立取图就会撞成两张一样的形象，所以按家族成池分配。
   保证任意局面零重复需要「变体数 >= 最大席位数」（现为 9），当前铺 3 套，
   超出部分按确定性回绕复用；补素材即可收紧，不需要改这里的逻辑。 */
export const MODEL_PORTRAIT_VARIANTS = 3
/**
 * 竖屏执行者卡走「紧凑档」的游戏：侧栏叙事区装不下标准档的那些。
 *
 * 实测（画布 720×1280）：五子棋侧栏 560px、狼人杀 650px，长高到 112px 后字幕仍完整；
 * 象棋棋盘在竖屏是 **720×796**（`.board{aspect-ratio:508/562}`），侧栏只剩 484px、
 * 叙事区 95px，长高 30px 会把 2 行字幕裁掉一行。所以象棋竖屏保持卡片 84px、
 * 形象缩到 46×58 放卡片右侧。
 *
 * 档位由「游戏 × 画幅」一次性定下，**不按每手字幕长短动态判断**——否则卡片高度会跟着
 * 发言长短跳，和「本手无发言时保留同高占位」的初衷冲突。
 * `test/replay-sidebar.test.mjs` 逐档断言叙事区预算，新增游戏会被迫先做这个决定。
 */
export const COMPACT_TURN_GAMES = Object.freeze(['xiangqi'])
export const isCompactTurn = (gameId, layout) => layout === 'portrait' && COMPACT_TURN_GAMES.includes(gameId)
/** 单席形象：按模型名匹配家族；没命中时按座位错开，避免六席都拿到同一张通用图。
    整局分配请用 `assignPortraits`，它在此基础上保证同家族多席不重复。 */
export function portraitKey(player, seat = 0) {
  const matched = matchFamily(player)
  const character = player?.character || (matched ? familyOf(matched)?.character : null)
  if (character) return character
  const slot = Number.isInteger(player?.id) ? player.id : seat
  return PORTRAIT_FILES[slot % PORTRAIT_FILES.length]
}
/** 模型身份的稳定排序键（FNV-1a）：只吃 provider/model，不吃座位，所以同一组模型跨局排序一致。 */
function portraitRank(player) {
  const text = [player?.provider, player?.model].filter(Boolean).join('/').toLowerCase()
  let hash = 2166136261
  for (let index = 0; index < text.length; index += 1) {
    hash ^= text.charCodeAt(index)
    hash = Math.imul(hash, 16777619)
  }
  return hash >>> 0
}
/** 槽位 0 直接用家族名，与历史素材和游戏库封面的轮转保持同一套命名。 */
const portraitVariant = (family, slot) => slot === 0 ? family : `${family}-${slot + 1}`
/**
 * 整局席位立绘：同家族内按模型身份稳定排序后顺序发槽位，使「同族席位数 <= 变体数」时画面零重复。
 * 顺序发槽位而不是直接哈希取模，换来两个性质：只出现一次的家族必然拿到主图（槽位 0），
 * 同一组模型反复对战时每人固定穿同一套。是 players 顺序与模型身份的纯函数，
 * 所以观战、离线回放、视频三处必然同图。
 * 未命中家族的选手仍走按座位错开的品牌轮转（10 席以内互不相同），但要绕开已被占用的家族，
 * 否则会和命中家族发出去的立绘撞车；游戏库封面直接调 `portraitKey`，不受这里影响。
 */
export function assignPortraits(players = []) {
  const ranked = new Map()
  players.forEach((player, seat) => {
    const matched = matchFamily(player)
    const character = player?.character || (matched ? familyOf(matched)?.character : null)
    if (!character) return
    ranked.set(character, [...(ranked.get(character) || []), { seat, rank: portraitRank(player) }])
  })
  const slots = new Map()
  for (const list of ranked.values()) {
    list.sort((left, right) => left.rank - right.rank || left.seat - right.seat)
    list.forEach((entry, index) => slots.set(entry.seat, index % MODEL_PORTRAIT_VARIANTS))
  }
  const claimed = new Set(ranked.keys())
  return players.map((player, seat) => {
    const matched = matchFamily(player)
    const character = player?.character || (matched ? familyOf(matched)?.character : null)
    if (character) return portraitVariant(character, slots.get(seat))
    let index = (Number.isInteger(player?.id) ? player.id : seat) % PORTRAIT_FILES.length
    for (let step = 0; step < PORTRAIT_FILES.length && claimed.has(PORTRAIT_FILES[index]); step += 1) {
      index = (index + 1) % PORTRAIT_FILES.length
    }
    claimed.add(PORTRAIT_FILES[index])
    return PORTRAIT_FILES[index]
  })
}
/** 观战与回放共用的席位投影：座位、身份、存活、当前行动者，以及主持人这一手的播报。 */
export function werewolfStage({ players = [], state = {}, active = null, speech = '' } = {}) {
  const phase = state.phase || 'night-wolf'
  const hunterCause = state.hunterCause || null
  const lastWordCause = state.lastWordCause || null
  const speechRound = state.speechRound || 1
  const speechRounds = state.speechRounds || state.rules?.discussionRounds || 1
  const wolfChatRound = state.wolfChatRound || 0
  const wolfChatRounds = state.wolfChatRounds || state.rules?.wolfChatRounds || 0
  const scene = werewolfScene(phase, hunterCause, lastWordCause)
  const winnerSide = typeof state.winner === 'string' ? state.winner : null
  /* 一次整局分配，各席按同一份 players 顺序取图——逐席独立取图会让同家族多模型撞成同一张。 */
  const portraits = assignPortraits(players)
  /* 列数与行数一起给：观战页的席位条带高度按行数取，缺了行数就会把 8 / 9 人撑出画幅。 */
  const layout = werewolfCastLayout((state.players || []).length)
  /* 票型与死因都取自这一步的公开局面：观战页往回拖画的是逐手快照，快照带什么就画什么。 */
  const voteBoard = werewolfVoteBoard(state)
  const causes = werewolfDeathCauses(state)
  /* 遗言帧要强调「刚出局」：夜间死者已在 lastNightDeaths 里，白天被放逐者只在 lastVote
     里；补进来后舞台的出局动效与逐手投影的 deaths 增量落在同一帧。 */
  const deaths = [...(state.lastNightDeaths || [])]
  if (phase === 'last-words' && state.lastWordCause === 'vote' && state.lastVote?.eliminated && !deaths.includes(state.lastVote.eliminated)) deaths.push(state.lastVote.eliminated)
  const seats = (state.players || []).map((seat, index) => {
    const alive = seat.alive !== false
    const winning = Boolean(winnerSide) && Boolean(seat.role) && werewolfSide(seat.role) === winnerSide
    const voted = voteBoard ? (voteBoard.votes || []).find(vote => vote.seat === seat.seat) : null
    const count = voteBoard ? ((voteBoard.counts || []).find(item => item.seat === seat.seat)?.count || 0) : 0
    return {
      seat: seat.seat,
      name: players[index]?.name || `${seat.seat} 号`,
      portrait: portraits[index] ?? portraitKey(players[index], index),
      alive,
      role: seat.role,
      roleName: ROLE_NAME[seat.role] || '',
      mark: ROLE_MARK[seat.role] || '',
      active: active === index,
      /* 本轮票型：这一席投给了谁（→N），以及这一席拿了几票（N 票）。
         最高票要着色 —— 平票与单一领先是两种不同的裁决，颜色必须分开。 */
      voteOn: voted ? voted.target : null,
      voteCount: count,
      voteLead: count > 0 && count === voteBoard?.top ? (voteBoard.tie ? 'tie' : 'one') : '',
      /* 出局那一席写死因（夜刀 / 毒杀 / 票出 / 带走），不再是三种死法共用一句「出局」。 */
      deathMark: alive ? '' : werewolfDeathMark(causes[seat.seat]),
      /* 终局席位标记：胜方阵营金框 + 每席「胜 / 负」徽标；没结束一律留空，不提前泄露胜负。 */
      winning,
      badge: winnerSide ? (winning ? '胜' : '负') : '',
    }
  })
  return {
    scene, phase, day: state.day || 1,
    phaseLabel: werewolfPhaseLabel(phase, hunterCause, { round: speechRound, rounds: speechRounds, wolfRound: wolfChatRound, wolfRounds: wolfChatRounds }),
    slot: werewolfPhase(phase).slot,
    seats, seatCount: seats.length, columns: layout.columns, rows: layout.rows,
    speechRound, speechRounds, wolfChatRound, wolfChatRounds,
    speech, deaths,
    winnerSide,
    result: state.winner ? state.terminalReason : '',
    voteBoard,
    voteLine: werewolfVoteLine(voteBoard),
    voteTone: werewolfVoteTone(voteBoard),
    /* 主持人台词：终局用裁决文案，其余用规则层这一手的播报。 */
    host: werewolfHostLine({ narration: state.narration, publicLog: state.publicLog, winnerSide, terminalReason: state.terminalReason, finale: Boolean(winnerSide) }),
  }
}

/**
 * 座位 → 死因。两种局面形状都要认：观战跟随最新回合时喂进来的是规则层的真局面
 * （`deaths` 是一串 `{ seat, cause }`），往回拖与离线回放喂的是逐手快照（`deathCauses` 是
 * 一张 `{ 座位: 死因 }` 表）。死因一旦写下就不再变，所以两者取到的是同一份事实。
 */
export function werewolfDeathCauses(state = {}) {
  if (state.deathCauses && typeof state.deathCauses === 'object') return state.deathCauses
  const map = {}
  for (const death of Array.isArray(state.deaths) ? state.deaths : []) map[death.seat] = death.cause
  return map
}
export const actionLabel = (action, game) => game?.id === 'werewolf'
  ? (() => {
      const target = Number.isInteger(action?.target) ? `${action.target} 号` : ''
      return ({
        kill: `夜刀 ${target}`, check: `查验 ${target}`, shoot: `开枪带走 ${target}`,
        vote: `投票 ${target}`, speak: '发言',
        potion: action?.potion === 'save' ? '解药救人' : action?.potion === 'poison' ? `毒药 ${target}` : '空过',
      })[action?.type] || '行动'
    })()
  : game?.id === 'xiangqi' || (action?.from && action?.to)
  ? Number.isInteger(action?.from?.row) && Number.isInteger(action?.from?.col) && Number.isInteger(action?.to?.row) && Number.isInteger(action?.to?.col) ? `${action.from.row}行${action.from.col}列 → ${action.to.row}行${action.to.col}列` : '等待走子'
  : Number.isInteger(action?.row) && Number.isInteger(action?.col) ? `${action.row} 行 ${action.col} 列` : '等待落子'
export function frameAt(match, step) {
  const events = movesOf(match).slice(0, step)
  return { moves: events.map(event => ({ ...event.action, player: event.player })), current: events.at(-1) || null, speech: events.slice(-6).reverse(), result: step >= movesOf(match).length ? match.result : null }
}

/* ---------------------------------------------------------------- 判罚口径
   判负裁决的是协议遵守度，不是棋力：只在侧栏写一句「连续违规，判负」时，观众只能把它
   读成系统故障或棋力失败。这里把「第几手、连续几次、每次为什么、哪一手之后停盘」全部
   从 events.invalid 派生出来，不动 match.json 也不动 RPC，历史对局因此自动生效。 */
/** 违规回复记进 invalid 事件，但它自己不带手数：用同一回合的 request 事件补上。 */
function invalidEntries(match) {
  const events = match?.events || []
  const requests = new Map(events.filter(event => event.type === 'request').map(event => [event.turnId, event]))
  return events.flatMap((event, index) => {
    if (event.type !== 'invalid') return []
    const request = requests.get(event.turnId)
    const moveNumber = Number.isInteger(event.moveNumber) ? event.moveNumber
      : Number.isInteger(request?.moveNumber) ? request.moveNumber : null
    /* 落点从原文里尽力解析：格式违规常常根本没有能解析的 action，那就只解释原因。 */
    const action = parsedAction(event.raw)
    return [{
      index, player: event.player, attempt: Number.isInteger(event.attempt) ? event.attempt : null,
      error: event.error || '回复无效。', raw: event.raw || '', moveNumber,
      point: action ? actionLabel(action, match.game) : '',
    }]
  })
}
function parsedAction(raw) {
  try {
    const action = JSON.parse(String(raw ?? '').trim())?.action
    if (!action || typeof action !== 'object') return null
    if (Number.isInteger(action.row) && Number.isInteger(action.col)) return { row: action.row, col: action.col }
    if (Number.isInteger(action.from?.row) && Number.isInteger(action.from?.col) && Number.isInteger(action.to?.row) && Number.isInteger(action.to?.col)) return { from: action.from, to: action.to }
  } catch {}
  return null
}
/**
 * 判负明细：只取触发判负的那一串连续违规——同一选手、同一手、连着失败。
 * 每次重试都会换一个新的 turnId，所以不能按 turnId 分组，只能按「选手 + 手数」倒着收。
 * 收完之后若还有落子，说明这串违规并非终局原因，宁可不解释也不误导，返回 null。
 */
export function forfeitDetail(match) {
  if (match?.result?.kind !== 'forfeit') return null
  const entries = invalidEntries(match)
  if (!entries.length) return null
  const last = entries.at(-1)
  if ((match.events || []).slice(last.index + 1).some(event => event.type === 'move')) return null
  const attempts = []
  for (const entry of [...entries].reverse()) {
    if (entry.player !== last.player || entry.moveNumber !== last.moveNumber) break
    attempts.unshift(entry)
  }
  const seat = Number.isInteger(last.player) ? last.player : null
  return {
    seat, attempts, moveNumber: last.moveNumber, boardMoves: movesOf(match).length,
    name: (seat === null ? null : match.players?.[seat]?.name) || (seat === null ? '' : playerSide(match.game, seat)),
    reasons: [...new Set(attempts.map(attempt => attempt.error))],
  }
}
/* ---------------------------------------------------------------- 终局口径
   观战与离线回放/视频共用同一份胜负投影：哪几颗连子、终局胶囊说什么、徽标给谁、
   用哪种配色。三处各写一套时，「和棋」与「判负 / 取消」会各自漂移。
   连子只在五子棋成立（象棋动作是 from/to，天然取不到 row/col，因此返回 null）；
   象棋自己的胜因图层见下面的 `xiangqiFinaleMark` —— 它答的是另一个问题。 */
/** 五子棋连子：从最后一手向四个方向数，取长度 >= 5 的那一串。 */
export function winningRun(match) {
  const moves = movesOf(match)
  const winner = match?.result?.winner
  if (!Number.isInteger(winner)) return null
  const last = moves.at(-1), origin = last?.action
  if (!last || last.player !== winner || !Number.isInteger(origin?.row) || !Number.isInteger(origin?.col)) return null
  const at = (row, col) => moves.find(move => move.action?.row === row && move.action?.col === col && move.player === winner)
  for (const [dr, dc] of [[0, 1], [1, 0], [1, 1], [1, -1]]) {
    const line = [last]
    for (const sign of [1, -1]) for (let step = 1; step < 15; step++) {
      const found = at(origin.row + dr * step * sign, origin.col + dc * step * sign)
      if (!found) break
      if (sign === 1) line.push(found)
      else line.unshift(found)
    }
    if (line.length >= 5) return line.map(move => ({ row: move.action.row, col: move.action.col }))
  }
  return null
}
/**
 * 终局胶囊与配色：`seat` 是棋类的获胜座位，`side` 是隐藏身份游戏的获胜阵营。
 * `win` 表示「有一方赢了」（含判负），用于决定徽标归属；配色按 kind 分开，
 * 和棋走中性、判负走警告、取消走普通——都不能借用胜利色。
 * `loser` 只在判负时给出被裁负的座位：判负的赢家是对手，负方席位不能凭空猜。
 */
export function finaleInfo(match) {
  const result = match?.result
  if (!result) return null
  const kind = result.kind || ''
  const seat = Number.isInteger(result.winner) ? result.winner : null
  const side = typeof result.winner === 'string' ? result.winner : null
  const draw = kind === 'draw'
  const win = !draw && (seat !== null || side !== null)
  const sideWin = side === 'wolf' ? '狼人获胜' : side === 'village' ? '好人获胜' : '比赛结束'
  const label = win
    ? (match?.game?.id === 'werewolf' ? sideWin : kind === 'forfeit' ? '判负' : '胜局')
    : draw ? '和棋' : kind === 'cancelled' ? '已取消' : ''
  const loser = kind === 'forfeit' ? forfeitDetail(match)?.seat ?? null : null
  return { kind, seat, side, win, draw, label, tone: win && kind !== 'forfeit' ? 'win' : kind === 'forfeit' ? 'warn' : draw ? 'draw' : 'plain', loser }
}
/** 棋类记分板徽标：获胜座位挂「胜」，判负的座位挂「负」，和棋两边挂「和」，其余留空。 */
export const seatBadge = (finale, index) => !finale ? '' : finale.draw ? '和' : finale.win && finale.seat === index ? '胜' : finale.loser === index ? '负' : ''
const XIANGQI_PIECES = Object.freeze({
  r: ['车', 'red'], n: ['马', 'red'], b: ['相', 'red'], a: ['仕', 'red'], k: ['帅', 'red'], c: ['炮', 'red'], p: ['兵', 'red'],
  R: ['車', 'black'], N: ['馬', 'black'], B: ['象', 'black'], A: ['士', 'black'], K: ['将', 'black'], C: ['砲', 'black'], P: ['卒', 'black'],
})
const XIANGQI_INITIAL = [
  ['R', 'N', 'B', 'A', 'K', 'A', 'B', 'N', 'R'],
  [null, null, null, null, null, null, null, null, null],
  [null, 'C', null, null, null, null, null, 'C', null],
  ['P', null, 'P', null, 'P', null, 'P', null, 'P'],
  [null, null, null, null, null, null, null, null, null],
  [null, null, null, null, null, null, null, null, null],
  ['p', null, 'p', null, 'p', null, 'p', null, 'p'],
  [null, 'c', null, null, null, null, null, 'c', null],
  [null, null, null, null, null, null, null, null, null],
  ['r', 'n', 'b', 'a', 'k', 'a', 'b', 'n', 'r'],
]
const isXiangqiMove = move => !!move && move.from && move.to
const coordinate = value => {
  if (!value || !Number.isInteger(value.row) || !Number.isInteger(value.col) || value.row < 1 || value.row > 10 || value.col < 1 || value.col > 9) return null
  return { row: value.row - 1, col: value.col - 1 }
}
export function xiangqiPosition(moves = []) {
  const board = XIANGQI_INITIAL.map(row => [...row])
  for (const move of moves) {
    const from = coordinate(move.from), to = coordinate(move.to)
    if (!from || !to) continue
    const code = board[from.row][from.col]
    if (!code) continue
    board[from.row][from.col] = null
    board[to.row][to.col] = code
  }
  return board
}
/* ---------------------------------------------------------------- 象棋终局图层
   象棋的胜因不是「连成一串」，而是「哪一手定了胜负、哪一方的将帅再也不能动」。
   棋盘上因此只画两件事：制胜一手的起点与落点，以及败方那个将帅。

   口径直接取规则层自己的裁决（`state.result` 的 key + 胜方座位），不在这里重推规则：
   胜负与胜法只有一处计算，展示层不跟着规则版本漂移（1.0.0 与 1.1.0 都写这两个字段）。
   只有吃将 / 将死 / 困毙三种胜法画图层，和棋与判负不画 —— 和棋没有胜因，判负裁决的是
   协议遵守度而非棋力，借用胜局图层会把它读成棋力失败（与 `finaleInfo` 的配色档同规矩）。

   败方将帅的位置从落子序列现推。吃将之后它已经不在盘上，所以那一档只有制胜手 ——
   这与画面上「被吃的子确实消失了」一致，不再凭空造一个位置出来。

   观战页、离线回放与视频共用这一份；五子棋那一套（`winningRun`）仍各归各的。 */
const XIANGQI_WIN_KINDS = Object.freeze({ 'capture-general': '吃将', checkmate: '将死', stalemate: '困毙' })
/**
 * @param {{ reason?: string|null, moves?: object[], winner?: number|null }} input
 *   `reason` 是规则层 `state.result`（`capture-general` / `checkmate` / `stalemate`），
 *   `winner` 是胜方座位（0 红方 / 1 黑方），`moves` 是落子序列（每项至少带 `from` / `to`）。
 * @returns {{ kind: string, label: string, from: object, to: object, straight: boolean,
 *   loserGeneral: object|null }|null} 坐标是规则层口径（行 1—10、列 1—9）。
 */
export function xiangqiFinaleMark({ reason = null, moves = [], winner = null } = {}) {
  if (!XIANGQI_WIN_KINDS[reason] || (winner !== 0 && winner !== 1)) return null
  const last = Array.isArray(moves) ? moves.at(-1) : null
  const from = coordinate(last?.from), to = coordinate(last?.to)
  if (!from || !to) return null
  /* 败方的将帅：红方是 `k`、黑方是 `K`（`XIANGQI_PIECES` 的键）。 */
  const board = xiangqiPosition(moves), glyph = winner === 0 ? 'K' : 'k'
  let loserGeneral = null
  board.forEach((line, row) => line.forEach((code, col) => { if (code === glyph) loserGeneral = { row: row + 1, col: col + 1 } }))
  return {
    kind: reason,
    label: XIANGQI_WIN_KINDS[reason],
    from: { row: from.row + 1, col: from.col + 1 },
    to: { row: to.row + 1, col: to.col + 1 },
    /* 只有同行或同列才连线：马走日、相走田、仕走斜格，直线连过去会骗人。 */
    straight: from.row === to.row || from.col === to.col,
    loserGeneral,
  }
}
/* ---------------------------------------------------------------- 象棋无进展
   观战、离线回放、MP4 与战报共用这一份推导：从落子序列还原「连续多少半回合既没有吃子、
   也没有兵卒向前推进」，以及距离判和的剩余手数 —— 这正是选手每手拿到的 noProgressPlies，
   所以观众看到的进度与选手据以决策的量同源。

   只在 1.1.0 展示。1.0.0 还有「三次重复判和」，那条规则可能更早结束比赛，列出
   「距判和还有 N 手」会被读成「只会这样结束」；计数器口径本身也可能随规则改版而变，
   所以这里按**精确版本**放开，`test/presentation.test.mjs` 守住它跟着规则版本一起走。 */
export const XIANGQI_NO_PROGRESS_RULE_VERSION = '1.1.0'
/** 无进展上限（半回合）。与 xiangqi.mjs 的 NO_PROGRESS_LIMIT 同值，由测试守住。 */
export const XIANGQI_NO_PROGRESS_LIMIT = 120
/** 走到一半仍无进展：画面不再把它称作「正常进行」。 */
export const XIANGQI_NO_PROGRESS_STALL = XIANGQI_NO_PROGRESS_LIMIT / 2
/** 这场比赛是否由「无进展」单独收口停滞（1.1.0 起重复不再判和）。 */
export const hasNoProgressRule = game => game?.id === 'xiangqi' && game.version === XIANGQI_NO_PROGRESS_RULE_VERSION
/**
 * 逐手无进展计数：吃子或兵卒向前推进归零，其余 +1（过河兵横走可逆，故意不归零）。
 * @returns {{ plies: number, limit: number, noProgressPlies: number, remaining: number,
 *   stalled: boolean, clocks: number[] }} `clocks[step]` 是第 step 手之后的计数（`clocks[0] = 0`），
 *   观战往回拖进度条、离线回放与视频逐帧查的都是这一格。数组而非 Map：它要原样进回放产物。
 */
export function xiangqiNoProgress(moves = []) {
  const board = XIANGQI_INITIAL.map(row => [...row])
  const clocks = [0]
  let clock = 0
  for (const move of moves) {
    const from = coordinate(move?.from), to = coordinate(move?.to)
    const code = from ? board[from.row][from.col] : null
    /* 落子解释不了时保留原计数，不假装有进展，也不把计数清零。 */
    if (!from || !to || !code) { clocks.push(clock); continue }
    const captured = board[to.row][to.col]
    board[from.row][from.col] = null
    board[to.row][to.col] = code
    const advanced = (code === 'p' || code === 'P') && from.row !== to.row
    clock = captured || advanced ? 0 : clock + 1
    clocks.push(clock)
  }
  return {
    plies: moves.length, limit: XIANGQI_NO_PROGRESS_LIMIT, noProgressPlies: clock,
    remaining: Math.max(0, XIANGQI_NO_PROGRESS_LIMIT - clock),
    stalled: clock >= XIANGQI_NO_PROGRESS_STALL, clocks,
  }
}
/** 第 step 手（0 = 开局）之后的计数；越过最后一手（终局那一帧）取最后一手的值。 */
export const noProgressAt = (progress, step) => {
  const clocks = progress?.clocks
  if (!Array.isArray(clocks) || !clocks.length || !(step > 0)) return 0
  return clocks[Math.min(step, clocks.length - 1)] ?? 0
}
/**
 * 计数器 → 画面文案。`text` 是倒计时，`detail` 是「无进展 x/上限」。
 * 不适用的比赛返回 null —— 观战、离线回放/视频、战报读同一条，措辞不会各自漂移。
 * 名单页只有计数器（没有落子序列），所以这一层单独开放，不逼调用方造一份 moves。
 */
export function noProgressClock(game, clock = 0) {
  if (!hasNoProgressRule(game)) return null
  const value = Number.isInteger(clock) && clock > 0 ? clock : 0
  const remaining = Math.max(0, XIANGQI_NO_PROGRESS_LIMIT - value)
  const stalled = value >= XIANGQI_NO_PROGRESS_STALL
  return {
    limit: XIANGQI_NO_PROGRESS_LIMIT, noProgressPlies: value, remaining, stalled,
    text: stalled ? `停滞待判和 · 还有 ${remaining} 手` : `距判和还有 ${remaining} 手`,
    detail: `无进展 ${value}/${XIANGQI_NO_PROGRESS_LIMIT} 半回合`,
  }
}
/** 落子序列 → 逐手计数 + 文案。`clocks` 供观战往回拖、回放与视频逐帧使用。 */
export function noProgressSummary(game, moves = []) {
  if (!hasNoProgressRule(game)) return null
  const progress = xiangqiNoProgress(moves)
  return { ...noProgressClock(game, progress.noProgressPlies), clocks: progress.clocks, plies: progress.plies }
}
export function xiangqiBoardSvg(moves = [], { opacity = 1, finaleMark = null } = {}) {
  const margin = 38, gap = 54, width = margin * 2 + gap * 8, height = margin * 2 + gap * 9
  const board = xiangqiPosition(moves)
  /* 只认三种胜法：即便调用方递进来一个和棋 / 判负形状的对象，棋盘也不加图层 ——
     和棋没有胜因，借用胜局图层会把它读成棋力胜负（与 finaleInfo 的配色档同规矩）。 */
  const mark = XIANGQI_WIN_KINDS[finaleMark?.kind] ? finaleMark : null
  const cell = point => ({ x: margin + (point.col - 1) * gap, y: margin + (point.row - 1) * gap })
  const parts = [`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${width} ${height}" role="img" aria-label="中国象棋棋盘，${moves.length} 手"><defs><linearGradient id="ar-xq-wood" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#e0b16b"/><stop offset=".5" stop-color="#c99251"/><stop offset="1" stop-color="#b9793f"/></linearGradient><filter id="ar-xq-shadow"><feDropShadow dx="1.5" dy="2" stdDeviation="1.5" flood-color="#4b2d15" flood-opacity=".35"/></filter></defs><rect width="${width}" height="${height}" rx="6" fill="url(#ar-xq-wood)"/><rect x="10" y="10" width="${width - 20}" height="${height - 20}" rx="4" fill="none" stroke="#754a26" stroke-opacity=".55" stroke-width="1.5"/>`]
  const x = col => margin + col * gap, y = row => margin + row * gap
  for (let row = 0; row < 10; row++) parts.push(`<path d="M ${x(0)} ${y(row)} H ${x(8)}" stroke="#674622" stroke-opacity=".9" stroke-width="1.25"/><text x="18" y="${y(row) + 3}" text-anchor="middle" fill="#5e3e1e" font-size="10" font-family="sans-serif" font-weight="600">${row + 1}</text>`)
  for (let col = 0; col < 9; col++) {
    const path = col === 0 || col === 8 ? `M ${x(col)} ${y(0)} V ${y(9)}` : `M ${x(col)} ${y(0)} V ${y(4)} M ${x(col)} ${y(5)} V ${y(9)}`
    parts.push(`<path d="${path}" stroke="#674622" stroke-opacity=".9" stroke-width="1.25"/>`)
    parts.push(`<text x="${x(col)}" y="${height - 10}" text-anchor="middle" fill="#5e3e1e" font-size="10" font-family="sans-serif" font-weight="600">${col + 1}</text>`)
  }
  parts.push(`<rect x="${x(0)}" y="${y(4)}" width="${gap * 8}" height="${gap}" fill="#edd095" fill-opacity=".36"/><text x="${width / 2 - 80}" y="${y(4) + 34}" text-anchor="middle" fill="#784c28" font-family="serif" font-size="19" font-weight="700" letter-spacing="6">楚河</text><text x="${width / 2 + 80}" y="${y(4) + 34}" text-anchor="middle" fill="#784c28" font-family="serif" font-size="19" font-weight="700" letter-spacing="6">汉界</text>`)
  for (const [fromCol, fromRow, toCol, toRow] of [[3, 0, 5, 2], [5, 0, 3, 2], [3, 7, 5, 9], [5, 7, 3, 9]]) parts.push(`<path d="M ${x(fromCol)} ${y(fromRow)} L ${x(toCol)} ${y(toRow)}" stroke="#674622" stroke-width="1.1"/>`)
  for (const [row, col] of [[2, 1], [2, 7], [7, 1], [7, 7], [3, 0], [3, 2], [3, 4], [3, 6], [3, 8], [6, 0], [6, 2], [6, 4], [6, 6], [6, 8]]) parts.push(`<path d="M ${x(col) - 5} ${y(row) - 5} h 4 v -4 M ${x(col) + 5} ${y(row) - 5} h -4 v -4 M ${x(col) - 5} ${y(row) + 5} h 4 v 4 M ${x(col) + 5} ${y(row) + 5} h -4 v 4" fill="none" stroke="#674622" stroke-width="1"/>`)
  /* 制胜一手的连线铺在棋子底下（与五子棋的金带同层）：棋子把它切成几段，
     露出来的正是「这一子是从哪走过来的」。只有同行 / 同列才画，见 xiangqiFinaleMark。 */
  if (mark?.straight) {
    const head = cell(mark.from), tail = cell(mark.to)
    parts.push(`<line x1="${head.x}" y1="${head.y}" x2="${tail.x}" y2="${tail.y}" stroke="#F0B429" stroke-width="14" stroke-linecap="round" class="winband" opacity=".55"/>`)
  }
  board.forEach((line, row) => line.forEach((code, col) => {
    if (!code || !XIANGQI_PIECES[code]) return
    const [label, side] = XIANGQI_PIECES[code], fill = side === 'red' ? '#b83c2e' : '#202723', stroke = side === 'red' ? '#79231c' : '#101512'
    parts.push(`<g opacity="${opacity}" filter="url(#ar-xq-shadow)"><circle cx="${x(col)}" cy="${y(row)}" r="20" fill="#f4e4bd" stroke="${stroke}" stroke-width="1.5"/><circle cx="${x(col)}" cy="${y(row)}" r="16.5" fill="none" stroke="${fill}" stroke-opacity=".55" stroke-width="1"/><text x="${x(col)}" y="${y(row) + 7}" text-anchor="middle" fill="${fill}" font-family="serif" font-size="22" font-weight="700">${label}</text></g>`)
  }))
  const last = moves.at(-1), lastTo = coordinate(last?.to)
  if (lastTo) parts.push(`<circle cx="${x(lastTo.col)}" cy="${y(lastTo.row)}" r="24" fill="none" stroke="#e45d3c" stroke-width="2.4"/>`)
  /* 终局图层盖在棋子上：制胜一手的起点与落点各一环（金），败方的将帅另挂一环（红，
     与「将军」那条红环脉冲同色）。环比最后一手圈大一号，两者相邻时不会糊成一团。 */
  if (mark) {
    const rings = [
      { point: mark.from, stroke: '#F0B429' },
      { point: mark.to, stroke: '#F0B429' },
      ...(mark.loserGeneral ? [{ point: mark.loserGeneral, stroke: '#E24B4A' }] : []),
    ]
    for (const ring of rings) {
      const at = cell(ring.point)
      parts.push(`<circle cx="${at.x}" cy="${at.y}" r="27" fill="none" stroke="${ring.stroke}" stroke-width="2.4" class="winring"/>`)
    }
  }
  return `${parts.join('')}</svg>`
}
export function boardSvg(moves, { size = 15, opacity = 1, gameId = '', winRun = null, finaleMark = null } = {}) {
  if (gameId === 'werewolf') return ''
  if (gameId === 'xiangqi' || moves?.some(isXiangqiMove)) return xiangqiBoardSvg(moves, { opacity, finaleMark })
  const margin = 34, gap = 32, end = margin + gap * (size - 1), extent = end + margin
  const parts = [`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${extent} ${extent}" role="img" aria-label="五子棋棋盘，${moves.length} 手"><defs><linearGradient id="ar-board-wood" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#d7a866"/><stop offset=".5" stop-color="#c6904e"/><stop offset="1" stop-color="#b9793f"/></linearGradient><radialGradient id="ar-stone-black" cx="30%" cy="25%"><stop offset="0" stop-color="#4a514c"/><stop offset=".55" stop-color="#1c2521"/><stop offset="1" stop-color="#0d1310"/></radialGradient><radialGradient id="ar-stone-white" cx="30%" cy="25%"><stop offset="0" stop-color="#fffdf7"/><stop offset=".65" stop-color="#e8e5dc"/><stop offset="1" stop-color="#bdb8ad"/></radialGradient></defs><rect width="${extent}" height="${extent}" rx="6" fill="url(#ar-board-wood)"/><path d="M 0 48 H ${extent} M 0 128 H ${extent} M 0 214 H ${extent} M 0 302 H ${extent} M 0 384 H ${extent}" stroke="#fff1c4" stroke-opacity=".12" stroke-width="2"/>`]
  for (let i = 0; i < size; i++) {
    const p = margin + i * gap
    parts.push(`<path d="M ${margin} ${p} H ${end} M ${p} ${margin} V ${end}" stroke="#674622" stroke-opacity=".84" stroke-width="1.15"/><text x="${p}" y="18" text-anchor="middle" fill="#5e3e1e" font-size="10" font-family="sans-serif" font-weight="600">${i + 1}</text><text x="15" y="${p + 3}" text-anchor="middle" fill="#5e3e1e" font-size="10" font-family="sans-serif" font-weight="600">${i + 1}</text>`)
  }
  for (const row of [4, 8, 12]) for (const col of [4, 8, 12]) parts.push(`<circle cx="${margin + (col - 1) * gap}" cy="${margin + (row - 1) * gap}" r="2.8" fill="#5a3a1b"/>`)
  /* 胜局图层：金带铺在棋子底下、点亮环盖在棋子上，与离线回放的金带 + 五环同构。
     观战侧要的就是这套静态呈现；逐帧动画仍由 replay/markup.mjs 与 replay/app.js 各自叠加，
     它们不传 winRun，所以不会重画第二遍。 */
  const run = Array.isArray(winRun) && winRun.length >= 5 ? winRun : null
  const cell = point => ({ x: margin + (point.col - 1) * gap, y: margin + (point.row - 1) * gap })
  if (run) {
    const head = cell(run[0]), tail = cell(run[run.length - 1])
    parts.push(`<line x1="${head.x}" y1="${head.y}" x2="${tail.x}" y2="${tail.y}" stroke="#F0B429" stroke-width="44" stroke-linecap="round" class="winband" opacity=".55"/>`)
  }
  moves.forEach((move, index) => {
    const x = margin + (move.col - 1) * gap, y = margin + (move.row - 1) * gap, last = index === moves.length - 1
    const fill = move.player === 0 ? 'url(#ar-stone-black)' : 'url(#ar-stone-white)', stroke = move.player === 0 ? '#0b100d' : '#a59e91', text = move.player === 0 ? '#fff8df' : '#3b2b1a'
    parts.push(`<g opacity="${last ? opacity : 1}"><circle cx="${x + 2}" cy="${y + 3}" r="13.5" fill="#4b2d15" opacity=".32"/><circle cx="${x}" cy="${y}" r="12.5" fill="${fill}" stroke="${stroke}" stroke-width="1.1"/><circle cx="${x - 4}" cy="${y - 4}" r="3.2" fill="#fff" opacity="${move.player === 0 ? '.16' : '.42'}"/><text x="${x}" y="${y + 3.5}" text-anchor="middle" font-family="sans-serif" font-size="10" font-weight="700" fill="${text}">${index + 1}</text>${last ? `<circle cx="${x}" cy="${y}" r="15.5" fill="none" stroke="#e45d3c" stroke-width="2.2"/>` : ''}</g>`)
  })
  if (run) for (const point of run) {
    const { x, y } = cell(point)
    parts.push(`<circle cx="${x}" cy="${y}" r="16" fill="none" stroke="#F0B429" stroke-width="2.4" class="winring"/>`)
  }
  return `${parts.join('')}</svg>`
}

/* ---------------------------------------------------------------- 游戏库卡片
   卡片口径（摘要、事实、封面种类）与赛制实现解耦：新增游戏在这里补一条即可；
   没有条目的游戏退化成"首字海报"，所以封面永远不会是空白方块。 */
export const GAME_CARDS = Object.freeze({
  gomoku: Object.freeze({
    cover: 'board', badge: '棋', note: '连五获胜',
    tagline: '15×15 自由五子棋，黑方先手，无禁手；连续五颗及以上获胜。',
    facts: Object.freeze(['15 × 15', '2 位选手', '黑方先手']),
    /* 封面示例手顺：黑 4 连 + 白 3 子封头 + 最后一手高亮，一眼看出"再一子即胜"。 */
    moves: Object.freeze([
      { row: 8, col: 8, player: 0 }, { row: 7, col: 8, player: 1 },
      { row: 8, col: 9, player: 0 }, { row: 7, col: 9, player: 1 },
      { row: 8, col: 10, player: 0 }, { row: 7, col: 10, player: 1 },
      { row: 8, col: 11, player: 0 },
    ]),
  }),
  xiangqi: Object.freeze({
    cover: 'board', badge: '棋', note: '将死获胜',
    tagline: '10×9 中国象棋，红方先手；将死或困毙获胜，无进展判和。',
    facts: Object.freeze(['9 × 10', '2 位选手', '红方先手']),
    moves: Object.freeze([]),
  }),
  werewolf: Object.freeze({
    cover: 'werewolf', badge: '牌', note: '阵营获胜',
    tagline: '标准局：2 狼、预言家、女巫、猎人、村民（8 人补 2 民，9 人补 1 狼 2 民）；两轮公开发言、票型史与遗言，主持人按规则播报。',
    facts: Object.freeze(['隐藏身份', '2 轮讨论', '遗言', '票型史']),
  }),
})
/** 卡片口径：已知游戏读登记表，未知游戏用"人数 + 规则版本 + 首字海报"兜底。
    多档位游戏的人数标签由 seatOptions 现算，登记表里不再写死人数。 */
export function gameCard(game = {}) {
  const known = GAME_CARDS[game.id]
  const seatFact = game.seatOptions?.length > 1 ? `${game.seatOptions.join(' / ')} 人` : null
  return {
    cover: known?.cover || 'poster',
    badge: known?.badge || '',
    note: known?.note || '',
    tagline: known?.tagline || game.description || '',
    facts: known?.facts
      ? [...(seatFact ? [seatFact] : []), ...known.facts]
      : [seatFact || (game.players ? `${game.players} 位选手` : ''), game.version ? `规则 ${game.version}` : ''].filter(Boolean),
    poster: String(game.name || '').trim().slice(0, 1),
  }
}
/** 封面里的棋盘：棋盘类游戏返回可内联的 SVG，狼人杀与未知游戏返回空串（交给舞台或海报）。 */
export function gameCoverSvg(game = {}) {
  const card = gameCard(game)
  return card.cover === 'board' ? boardSvg(GAME_CARDS[game.id].moves, { gameId: game.id }) : ''
}
/* 封面用的六席演示阵容：发牌固定，只承担"这是隐藏身份游戏"的表达。 */
export const WEREWOLF_COVER_ROLES = Object.freeze(['werewolf', 'werewolf', 'seer', 'witch', 'hunter', 'villager'])
export function werewolfCoverSeats() {
  return WEREWOLF_COVER_ROLES.map((role, index) => ({
    seat: index + 1, role, active: index === 0,
    portrait: portraitKey(null, index), mark: ROLE_MARK[role], roleName: ROLE_NAME[role],
  }))
}
