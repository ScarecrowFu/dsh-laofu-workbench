/**
 * 比赛指标：把「像不像狼人杀」从一句主观判断变成可复盘的数。
 *
 * 全部函数只吃落盘的 match 记录，不重新调用模型、不读文件系统，所以观战页、战报、
 * 离线导出与测试可以共用同一份口径。缺失字段（1.0.0 的历史记录、棋类对局）一律按
 * 「没有这件事」处理，不抛错。
 */
import { movesOf } from './presentation.mjs'

const ratio = (part, total) => total > 0 ? Math.round((part / total) * 1000) / 10 : null
const pct = value => value === null || value === undefined ? '—' : `${value}%`
export const metricPct = pct

const roleSide = role => role === 'werewolf' ? 'wolf' : 'village'

function seatRoles(match) {
  return (match?.state?.players || []).map(player => player.role)
}

function claimStats(state, roles) {
  const claims = state.claims || []
  const roleAt = seat => roles[seat - 1] || null
  const bySeat = new Map()
  for (const claim of claims) {
    if (!bySeat.has(claim.seat)) bySeat.set(claim.seat, new Set())
    bySeat.get(claim.seat).add(claim.role)
  }
  const wolfSeats = roles.map((role, index) => role === 'werewolf' ? index + 1 : null).filter(Boolean)
  const wolfClaims = claims.filter(claim => wolfSeats.includes(claim.seat))
  const wolfFalseClaims = wolfClaims.filter(claim => claim.role !== 'werewolf')
  const seerClaims = claims.filter(claim => claim.role === 'seer')
  const seerSeats = new Set(seerClaims.map(claim => claim.seat))
  const realSeer = roles.indexOf('seer') + 1
  const trueClaims = claims.filter(claim => claim.role === roleAt(claim.seat)).length
  return {
    claims: claims.length,
    trueClaims,
    falseClaims: claims.length - trueClaims,
    claimAccuracy: ratio(trueClaims, claims.length),
    wolfClaims: wolfClaims.length,
    wolfFalseClaims: wolfFalseClaims.length,
    wolfClaimers: new Set(wolfFalseClaims.map(claim => claim.seat)).size,
    wolfFalseClaimRate: ratio(new Set(wolfFalseClaims.map(claim => claim.seat)).size, wolfSeats.length),
    seerClaims: seerClaims.length,
    seerClaimSeats: seerSeats.size,
    seerCounterClaim: seerSeats.size > 1,
    realSeerClaimed: realSeer > 0 && seerSeats.has(realSeer),
    inconsistentClaimers: [...bySeat.values()].filter(set => set.size > 1).length,
  }
}

function voteStats(state, roles) {
  const history = state.voteHistory || []
  const byDay = new Map()
  for (const record of history) {
    if (!byDay.has(record.day)) byDay.set(record.day, [])
    byDay.get(record.day).push(record)
  }
  let revoteDays = 0
  let revoteSwing = 0
  for (const rounds of byDay.values()) {
    const first = rounds.find(record => record.round === 1)
    const second = rounds.find(record => record.round === 2)
    if (!first || !second) continue
    revoteDays += 1
    const leaders = new Set(first.leaders || [])
    if (!second.eliminated || !leaders.has(second.eliminated)) revoteSwing += 1
  }
  const votes = history.reduce((sum, record) => sum + (record.votes?.length || 0), 0)
  const voteDeaths = (state.deaths || []).filter(death => death.cause === 'vote')
  const mislynches = voteDeaths.filter(death => roles[death.seat - 1] !== 'werewolf').length
  const wolfLynchings = voteDeaths.length - mislynches
  return {
    voteRounds: history.length,
    votes,
    revotes: history.filter(record => record.round > 1).length,
    ties: history.filter(record => record.tie).length,
    revoteDays,
    revoteSwing,
    revoteSwingRate: ratio(revoteSwing, revoteDays),
    voteDeaths: voteDeaths.length,
    mislynches,
    wolfLynchings,
    mislynchRate: ratio(mislynches, voteDeaths.length),
    wolfLynchRate: ratio(wolfLynchings, voteDeaths.length),
  }
}

/**
 * 单场指标。`sideWinner` 只对狼人杀有意义；棋类保留 `winner`（座位号）。
 * 所有比率都是 0—100 的百分数，分母为 0 时返回 null（展示成「—」），不伪造 0%。
 */
export function matchMetrics(match) {
  const state = match?.state || {}
  const roles = seatRoles(match)
  const claims = claimStats(state, roles)
  const votes = voteStats(state, roles)
  const deaths = state.deaths || []
  const spoken = state.speechHistory?.length ? state.speechHistory : (state.speeches || [])
  const speeches = [...spoken, ...(state.lastWords || [])]
    .map(item => String(item.speech || '').trim()).filter(Boolean)
  const checks = state.checks || []
  const winner = match?.result?.winner ?? state.winner ?? null
  const sideWinner = match?.game?.id === 'werewolf' && (winner === 'wolf' || winner === 'village') ? winner : null
  const wolves = roles.filter(role => role === 'werewolf').length
  const aliveWolves = (state.players || []).filter(player => player.role === 'werewolf' && player.alive !== false).length
  const wolfDeaths = deaths.filter(death => roles[death.seat - 1] === 'werewolf')
  return {
    gameId: match?.game?.id || '',
    winner,
    sideWinner,
    days: state.day || 1,
    moves: movesOf(match).length || (state.moves?.length || 0),
    speechCount: speeches.length,
    speechChars: speeches.reduce((sum, text) => sum + text.length, 0),
    avgSpeechChars: speeches.length ? Math.round(speeches.reduce((sum, text) => sum + text.length, 0) / speeches.length) : null,
    lastWords: (state.lastWords || []).length,
    wolfChatMessages: (state.wolfChat || []).length,
    ...votes,
    ...claims,
    wolfCount: wolves,
    aliveWolves,
    wolfDeaths: wolfDeaths.length,
    nightDeaths: deaths.filter(death => death.cause === 'wolf' || death.cause === 'poison').length,
    wolfKills: deaths.filter(death => death.cause === 'wolf').length,
    poisonKills: deaths.filter(death => death.cause === 'poison').length,
    hunterKills: deaths.filter(death => death.cause === 'hunter').length,
    seerChecks: checks.length,
    seerCheckWolves: checks.filter(check => check.result === 'werewolf').length,
    seerCheckWolfRate: ratio(checks.filter(check => check.result === 'werewolf').length, checks.length),
    wolfWin: sideWinner === 'wolf',
    villageWin: sideWinner === 'village',
    deceptionSuccess: sideWinner === 'wolf' && claims.wolfFalseClaims > 0,
  }
}

/**
 * 系列赛汇总：同一 seriesId 的多场对局按座位、模型与阵营聚合。
 * 只做计数与均值，不做显著性判断；样本少时看趋势即可。
 */
export function seriesMetrics(matches = []) {
  const list = (matches || []).filter(Boolean)
  const metrics = list.map(match => ({ match, metric: matchMetrics(match) }))
  const bySeat = new Map()
  const byModel = new Map()
  const roles = new Map()
  for (const { match, metric } of metrics) {
    (match.players || []).forEach((player, index) => {
      const role = match.state?.players?.[index]?.role || null
      const won = typeof match.result?.winner === 'number' ? match.result.winner === index
        : match.result?.winner === 'wolf' || match.result?.winner === 'village' ? roleSide(role) === match.result.winner
          : false
      const seat = bySeat.get(index) || { seat: index + 1, games: 0, wins: 0, roles: {} }
      seat.games += 1
      if (won) seat.wins += 1
      seat.roles[role || 'unknown'] = (seat.roles[role || 'unknown'] || 0) + 1
      bySeat.set(index, seat)
      const key = `${player.provider || ''}/${player.model || ''}`
      const model = byModel.get(key) || { provider: player.provider || '', model: player.model || '', name: player.name || '', games: 0, wins: 0, wolfWins: 0, villageWins: 0 }
      model.games += 1
      if (won) model.wins += 1
      if (role === 'werewolf' && won) model.wolfWins += 1
      if (role !== 'werewolf' && won) model.villageWins += 1
      byModel.set(key, model)
      if (role) roles.set(role, (roles.get(role) || 0) + 1)
    })
  }
  const total = metrics.length
  const sum = key => metrics.reduce((value, item) => value + (item.metric[key] || 0), 0)
  const avg = key => total ? Math.round((sum(key) / total) * 10) / 10 : null
  const werewolf = metrics.filter(item => item.match.game?.id === 'werewolf')
  const wolfAvg = key => werewolf.length
    ? Math.round((werewolf.reduce((value, item) => value + (item.metric[key] || 0), 0) / werewolf.length) * 10) / 10
    : null
  const wolfWins = metrics.filter(item => item.metric.sideWinner === 'wolf').length
  const villageWins = metrics.filter(item => item.metric.sideWinner === 'village').length
  return {
    seriesId: list[0]?.config?.seriesId || null,
    games: total,
    wolfWins,
    villageWins,
    wolfWinRate: ratio(wolfWins, wolfWins + villageWins),
    villageWinRate: ratio(villageWins, wolfWins + villageWins),
    avgDays: avg('days'),
    avgMoves: avg('moves'),
    avgSpeechChars: avg('avgSpeechChars'),
    avgMislynchRate: wolfAvg('mislynchRate'),
    avgClaimAccuracy: wolfAvg('claimAccuracy'),
    avgRevoteSwingRate: wolfAvg('revoteSwingRate'),
    seats: [...bySeat.values()].map(seat => ({ ...seat, winRate: ratio(seat.wins, seat.games) })),
    models: [...byModel.values()].map(model => ({ ...model, winRate: ratio(model.wins, model.games) })),
    roles: [...roles.entries()].map(([role, games]) => ({ role, games })),
    matches: metrics.map(({ match, metric }) => ({ id: match.id, title: match.title, status: match.status, result: match.result?.message || '', metric })),
  }
}
