/**
 * 1.2.0 的社交层：多轮公开发言、选手可见的票型史、出局遗言，以及 3 狼局每只狼都行动。
 *
 * 旧规则（`create(seed)` 不传 rules）仍然按 1 轮讨论、无遗言解释，历史对局和
 * 1.1.0 的逐手回放不会被这次改动改写；新开的比赛由 host 显式传入 2 轮 + 遗言。
 */
import assert from 'node:assert/strict'
import test from 'node:test'
import { noteSpeech, werewolf } from '../werewolf.mjs'
import { werewolfTimeline } from '../werewolf-projection.mjs'
import { parseDecision } from '../host.mjs'

const SEED = 0x574f4c46
const RULES = Object.freeze({ discussionRounds: 2, lastWords: true })
const WOLF_RULES = Object.freeze({ ...RULES, wolfChatRounds: 1 })

function play(state, player, action, speech = '发言') {
  const next = werewolf.apply(state, action, player)
  noteSpeech(next, player, speech)
  return next
}

function night(state, { kill = 3, potion = 'pass', poisonTarget } = {}) {
  let next = state
  const wolves = next.players.filter(player => player.role === 'werewolf' && player.alive).map(player => player.seat)
  for (const seat of wolves) next = play(next, seat - 1, { type: 'kill', target: kill }, `${seat} 号刀 ${kill}`)
  const seer = next.players.find(player => player.role === 'seer' && player.alive)
  if (seer && next.phase === 'night-seer') next = play(next, seer.seat - 1, { type: 'check', target: next.players.find(player => player.alive && player.seat !== seer.seat).seat })
  const witch = next.players.find(player => player.role === 'witch' && player.alive)
  if (witch && next.phase === 'night-witch') next = play(next, witch.seat - 1, { type: 'potion', potion, ...(poisonTarget ? { target: poisonTarget } : {}) })
  return next
}

function speakRound(state, round, speech = '发言') {
  let next = state
  while (next.phase === 'day-speech' && (next.speechRound || 1) === round) {
    const seat = next.pending[0]
    next = play(next, seat - 1, { type: 'speak' }, speech === '发言' ? `${seat} 号第 ${round} 轮发言` : speech)
  }
  return next
}

function vote(state, ballots) {
  let next = state
  for (const [seat, target] of ballots) next = play(next, seat - 1, { type: 'vote', target }, `${seat} 号投 ${target}`)
  return next
}

test('2 轮讨论：第一轮结束后进入第二轮，票型史和遗言都能被选手读到', () => {
  let state = werewolf.create(SEED, 6, RULES)
  state = night(state, { kill: 3 })
  assert.equal(state.phase, 'last-words')
  assert.deepEqual(state.pending, [3], '夜间出局者在进入白天前先发表遗言')
  state = play(state, 2, { type: 'speak' }, '3 号遗言：我是村民，大家看好 2 号。')
  assert.equal(state.phase, 'day-speech')
  assert.equal(state.lastWords.length, 1)
  assert.match(state.lastWords[0].speech, /3 号遗言/u)

  state = speakRound(state, 1)
  assert.equal(state.phase, 'day-speech')
  assert.equal(state.speechRound, 2)
  assert.deepEqual(state.pending, [1], '第二轮从第一个存活座位重新开始')
  const firstRound = werewolf.observe(state, 0)
  assert.equal(firstRound.speechRound, 2)
  assert.equal(firstRound.speechRounds, 2)
  assert.equal(firstRound.speeches.length, 5)
  assert.ok(firstRound.speeches.every(item => item.round === 1))

  state = speakRound(state, 2)
  assert.equal(state.phase, 'day-vote')
  assert.equal(state.speeches.length, 10)
  assert.deepEqual(state.speeches.map(item => item.round).filter((round, index, all) => all.indexOf(round) === index), [1, 2])

  state = vote(state, [[1, 2], [2, 1], [4, 2], [5, 2], [6, 2]])
  assert.equal(state.phase, 'last-words', '被放逐的 2 号在进入下一夜前先留遗言')
  assert.deepEqual(state.pending, [2])
  assert.equal(state.voteHistory.length, 1)
  assert.equal(state.voteHistory[0].eliminated, 2)
  assert.deepEqual(state.voteHistory[0].votes, [
    { seat: 1, target: 2 }, { seat: 2, target: 1 }, { seat: 4, target: 2 }, { seat: 5, target: 2 }, { seat: 6, target: 2 },
  ])
  const view = werewolf.observe(state, 0)
  assert.equal(view.voteHistory.length, 1)
  assert.equal(view.voteHistory[0].eliminated, 2)
  assert.deepEqual(view.voteHistory[0].votes.map(item => `${item.seat}→${item.target}`), ['1→2', '2→1', '4→2', '5→2', '6→2'])

  state = play(state, 1, { type: 'speak' }, '2 号遗言：我确实是狼，但我不是最后一只。')
  assert.equal(state.phase, 'night-wolf')
  assert.equal(state.day, 2)
  assert.equal(state.lastWords.length, 2)
  assert.match(werewolf.observe(state, 0).lastWords.at(-1).speech, /2 号遗言/u)
  const archived = werewolf.observe(state, 0).speechHistory
  assert.ok(archived.length >= 10, '进入第二天后仍能读到第一天的公开发言')
  assert.ok(archived.every(item => item.day === 1))
})

test('夜间遗言与猎人开枪的优先级：猎人先开枪，不插遗言', () => {
  let state = werewolf.create(SEED, 6, RULES)
  state = night(state, { kill: 3 })
  assert.equal(state.phase, 'last-words')
  state = play(state, 2, { type: 'speak' }, '遗言')
  assert.equal(state.phase, 'day-speech')
  assert.equal(state.lastWords.length, 1)

  let hunter = werewolf.create(SEED, 6, RULES)
  hunter = night(hunter, { kill: 1 })
  assert.equal(hunter.phase, 'hunter', '猎人被刀时先处理枪口')
  assert.deepEqual(hunter.pending, [1])
  assert.equal(hunter.lastWords.length, 0)
})

test('9 人局 3 只狼都获得夜间行动；最后一只狼的刀口为最终刀口', () => {
  let state = werewolf.create(SEED, 9, RULES)
  const wolves = state.players.filter(player => player.role === 'werewolf').map(player => player.seat)
  assert.deepEqual(wolves, [4, 6, 7])
  state = play(state, wolves[0] - 1, { type: 'kill', target: 1 })
  assert.equal(state.phase, 'night-wolf')
  assert.deepEqual(state.pending, [6])
  state = play(state, wolves[1] - 1, { type: 'kill', target: 2 })
  assert.equal(state.phase, 'night-wolf')
  assert.deepEqual(state.pending, [7])
  state = play(state, wolves[2] - 1, { type: 'kill', target: 3 })
  assert.equal(state.phase, 'night-seer')
  assert.deepEqual(state.pending, [5])
  assert.equal(state.wolfChat.length, 3)
  assert.deepEqual(state.wolfChat.map(item => item.target), [1, 2, 3])
  assert.equal(state.night.wolfTarget, 3, '最后一只狼的目标覆盖前面的提议')
  const wolfView = werewolf.observe(state, 3)
  assert.equal(wolfView.wolfChat.length, 3)
  assert.deepEqual(wolfView.wolfChat.map(item => item.target), [1, 2, 3])
})

test('狼队夜间先商议一轮，再逐只狼选刀口', () => {
  let state = werewolf.create(SEED, 6, WOLF_RULES)
  assert.equal(state.phase, 'night-wolf-chat')
  assert.deepEqual(state.pending, [2, 4])
  state = play(state, 1, { type: 'speak' }, '我建议刀 3 号。')
  assert.equal(state.phase, 'night-wolf-chat')
  assert.deepEqual(state.pending, [4])
  state = play(state, 3, { type: 'speak' }, '我同意，先刀 3 号。')
  assert.equal(state.phase, 'night-wolf')
  assert.deepEqual(state.pending, [2], '商议结束后从第一只狼开始选刀口')
  assert.equal(state.wolfChat.length, 2)
  assert.deepEqual(state.wolfChat.map(item => item.target), [null, null])
  assert.deepEqual(state.wolfChat.map(item => item.round), [1, 1])
  const wolfView = werewolf.observe(state, 1)
  assert.equal(wolfView.wolfChatRound, 1)
  assert.equal(wolfView.wolfChatRounds, 1)
  assert.match(wolfView.wolfChat[0].speech, /刀 3 号/u)
  state = play(state, 1, { type: 'kill', target: 3 })
  assert.deepEqual(state.pending, [4], '选刀口阶段仍由所有存活狼人依次行动')
  state = play(state, 3, { type: 'kill', target: 3 })
  assert.equal(state.phase, 'night-seer')
})

test('旧规则默认仍是 1 轮讨论、无遗言：历史局面不受新规则影响', () => {
  let state = werewolf.create(SEED)
  assert.deepEqual(state.rules, { discussionRounds: 1, lastWords: false, wolfChatRounds: 0 })
  state = night(state, { kill: 3 })
  assert.equal(state.phase, 'day-speech', '旧规则不插入遗言阶段')
  state = speakRound(state, 1)
  assert.equal(state.phase, 'day-vote', '旧规则每人只发言一次')
  assert.equal(state.speeches.length, 5)
  assert.equal(state.speechRounds, 1)
})

test('狼人杀的发言上限到 300 字，棋类仍是 80 字', () => {
  const long = '字'.repeat(300)
  assert.equal(parseDecision(JSON.stringify({ action: { type: 'speak' }, speech: long }), 'werewolf').speech.length, 300)
  assert.throws(() => parseDecision(JSON.stringify({ action: { type: 'speak' }, speech: `${long}字` }), 'werewolf'), /1—300 字/u)
  assert.throws(() => parseDecision(JSON.stringify({ action: { row: 1, col: 1 }, speech: `${long}字` }), 'gomoku'), /1—80 字/u)
})

test('结构化身份声明：可选 claim 进入公共局面，形状与目标受校验', () => {
  let state = werewolf.create(SEED, 6, RULES)
  state = night(state, { kill: 3 })
  state = play(state, 2, { type: 'speak' }, '3 号遗言')
  const speaker = state.pending[0] - 1
  state = werewolf.apply(state, { type: 'speak' }, speaker, { claim: { role: 'seer', target: 2, result: 'werewolf' } })
  noteSpeech(state, speaker, '我是预言家，昨晚查 2 号是狼。')
  assert.deepEqual(state.claims, [{ day: 1, phase: 'day-speech', seat: speaker + 1, role: 'seer', target: 2, result: 'werewolf' }])
  assert.equal(werewolf.observe(state, 0).claims[0].role, 'seer')
  assert.deepEqual(parseDecision(JSON.stringify({ action: { type: 'speak' }, speech: '我是预言家。', claim: { role: 'seer', target: 2, result: 'werewolf' } }), 'werewolf').claim,
    { role: 'seer', target: 2, result: 'werewolf' })
  /* 声明查验结果但没给目标：apply 层直接拒绝，不会把半截 claim 落盘。 */
  const nextSpeaker = state.pending[0] - 1
  assert.throws(() => werewolf.apply(state, { type: 'speak' }, nextSpeaker, { claim: { role: 'seer', result: 'werewolf' } }), /必须给出目标座位/u)
  /* 不声明 claim 的旧格式仍然合法。 */
  assert.equal(parseDecision(JSON.stringify({ action: { type: 'speak' }, speech: '我只说结论。' }), 'werewolf').claim, undefined)
})

test('逐手投影认识讨论轮次与遗言：回放能重建新规则对局', () => {
  let state = werewolf.create(SEED, 6, RULES)
  const events = []
  const move = (player, action, speech, claim) => {
    state = werewolf.apply(state, action, player, claim ? { claim } : {})
    noteSpeech(state, player, speech)
    events.push({ type: 'move', moveNumber: events.length + 1, player, action, speech, ...(claim ? { claim } : {}), elapsedMs: 1 })
  }
  move(1, { type: 'kill', target: 3 }, '刀 3')
  move(3, { type: 'kill', target: 3 }, '跟刀')
  move(4, { type: 'check', target: 2 }, '查 2')
  move(5, { type: 'potion', potion: 'pass' }, '空过')
  move(2, { type: 'speak' }, '3 号遗言')
  let claimed = false
  while (state.phase === 'day-speech' && state.speechRound === 1) {
    const seat = state.pending[0]
    move(seat - 1, { type: 'speak' }, `${seat} 号一轮`, claimed ? undefined : (claimed = true, { role: 'seer', target: 3, result: 'villager' }))
  }
  move(state.pending[0] - 1, { type: 'speak' }, '二轮第一位')

  const match = {
    game: { id: 'werewolf', name: '狼人杀', version: werewolf.version },
    players: Array.from({ length: 6 }, (_, index) => ({ name: `P${index + 1}`, provider: 'test', model: `m${index + 1}` })),
    config: { seed: SEED, seats: 6, ...RULES },
    state,
    events,
  }
  const timeline = werewolfTimeline(match)
  assert.equal(timeline.replayable, true)
  assert.equal(timeline.steps.length, events.length)
  const lastWords = timeline.steps.find(step => step.phase === 'last-words')
  assert.equal(lastWords.label, '遗言')
  assert.equal(lastWords.scene, 'night')
  const secondRound = timeline.steps.find(step => step.phase === 'day-speech' && step.snapshot.speechRound === 2)
  assert.match(secondRound.label, /第 2\/2 轮/u)
})
