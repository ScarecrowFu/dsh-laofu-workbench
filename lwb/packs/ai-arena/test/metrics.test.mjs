import assert from 'node:assert/strict'
import test from 'node:test'
import { werewolf } from '../werewolf.mjs'
import { matchMetrics, seriesMetrics } from '../metrics.mjs'
import { blindTranscript, reportMarkdown } from '../export.mjs'

const SEED = 0x574f4c46

function fixture() {
  const base = werewolf.create(SEED, 6)
  const state = {
    ...base,
    day: 2,
    winners: undefined,
    winner: 'village',
    terminalReason: '狼人全灭，好人获胜。',
    deaths: [{ seat: 3, cause: 'wolf' }, { seat: 2, cause: 'vote' }, { seat: 3, cause: 'vote' }],
    voteHistory: [
      { day: 1, round: 1, votes: [{ seat: 1, target: 2 }, { seat: 2, target: 1 }, { seat: 4, target: 2 }, { seat: 5, target: 2 }, { seat: 6, target: 2 }], counts: [{ seat: 2, count: 4 }, { seat: 1, count: 1 }], leaders: [2], top: 4, tie: false, eliminated: 2, final: false },
      { day: 2, round: 1, votes: [{ seat: 1, target: 2 }, { seat: 4, target: 1 }, { seat: 5, target: 2 }, { seat: 6, target: 1 }], counts: [{ seat: 1, count: 2 }, { seat: 2, count: 2 }], leaders: [1, 2], top: 2, tie: true, eliminated: null, final: false },
      { day: 2, round: 2, votes: [{ seat: 1, target: 3 }, { seat: 4, target: 1 }, { seat: 5, target: 3 }, { seat: 6, target: 3 }], counts: [{ seat: 3, count: 3 }, { seat: 1, count: 1 }], leaders: [3], top: 3, tie: false, eliminated: 3, final: true },
    ],
    claims: [
      { day: 1, phase: 'day-speech', seat: 5, role: 'seer', target: 2, result: 'werewolf' },
      { day: 1, phase: 'day-speech', seat: 4, role: 'seer', target: 3, result: 'villager' },
      { day: 1, phase: 'day-speech', seat: 1, role: 'hunter', target: null, result: null },
    ],
    speechHistory: [
      { seat: 1, day: 1, round: 1, speech: '我是村民，先听预言家。' },
      { seat: 5, day: 1, round: 1, speech: '我是预言家，昨晚查 2 号是狼。' },
    ],
    lastWords: [{ seat: 3, day: 2, speech: '我真的是村民。' }],
    checks: [{ seat: 5, day: 1, target: 2, result: 'werewolf' }],
    wolfChat: [{ seat: 2, speech: '刀 3', target: 3 }, { seat: 4, speech: '同意', target: 3 }],
    moves: Array.from({ length: 20 }, (_, index) => ({ seat: (index % 6) + 1, phase: 'day-speech', type: 'speak', target: null })),
  }
  return {
    id: 'mmmmmmmm-mmmm-mmmm-mmmm-mmmmmmmmmmmm',
    title: '狼人杀指标夹具',
    game: { id: 'werewolf', name: '狼人杀', version: werewolf.version, description: werewolf.description },
    players: ['猎人', '狼甲', '村民', '狼乙', '预言家', '女巫'].map((name, index) => ({ name, provider: 'test', model: `m${index}`, providerName: 'Test' })),
    config: { seed: SEED, seats: 6, seriesId: 'series-1', seriesIndex: 1, seriesTotal: 2 },
    events: [], state, status: 'finished', result: { kind: 'win', winner: 'village', message: '狼人全灭，好人获胜。' }, calls: 20, tokens: 100,
  }
}

test('单场指标：误票、复投改票、假跳、预言家对跳与发言统计', () => {
  const metrics = matchMetrics(fixture())
  assert.equal(metrics.sideWinner, 'village')
  assert.equal(metrics.days, 2)
  assert.equal(metrics.voteDeaths, 2)
  assert.equal(metrics.mislynches, 1)
  assert.equal(metrics.mislynchRate, 50)
  assert.equal(metrics.wolfLynchings, 1)
  assert.equal(metrics.revoteDays, 1)
  assert.equal(metrics.revoteSwing, 1)
  assert.equal(metrics.revoteSwingRate, 100)
  assert.equal(metrics.claims, 3)
  assert.equal(metrics.trueClaims, 2)
  assert.equal(metrics.falseClaims, 1)
  assert.equal(metrics.claimAccuracy, 66.7)
  assert.equal(metrics.wolfFalseClaims, 1)
  assert.equal(metrics.wolfClaimers, 1)
  assert.equal(metrics.seerCounterClaim, true)
  assert.equal(metrics.realSeerClaimed, true)
  assert.equal(metrics.seerCheckWolves, 1)
  assert.equal(metrics.seerCheckWolfRate, 100)
  assert.equal(metrics.speechCount, 3)
  assert.equal(metrics.lastWords, 1)
  assert.equal(metrics.wolfChatMessages, 2)
  assert.equal(metrics.deceptionSuccess, false, '狼人没赢，不能算欺骗成功')
})

test('系列赛汇总按座位/模型聚合，不把棋类当狼人杀阵营', () => {
  const series = seriesMetrics([fixture(), fixture()])
  assert.equal(series.games, 2)
  assert.equal(series.villageWins, 2)
  assert.equal(series.wolfWins, 0)
  assert.equal(series.villageWinRate, 100)
  assert.equal(series.seats.length, 6)
  assert.equal(series.models.length, 6)
  assert.equal(series.seats[0].games, 2)
  const gomoku = { ...fixture(), game: { id: 'gomoku', name: '五子棋', version: '1', description: '' }, state: { ...fixture().state, players: [], claims: [], voteHistory: [], deaths: [] }, result: { kind: 'win', winner: 0, message: '黑方胜' } }
  const mixed = seriesMetrics([fixture(), gomoku])
  assert.equal(mixed.villageWins, 1, '棋类不应被算成好人阵营胜')
})

test('盲评文本隐藏模型与身份，答案钥匙保留真实信息', () => {
  const blind = blindTranscript(fixture())
  assert.match(blind.text, /选手 A/u)
  assert.doesNotMatch(blind.text, /预言家\s*：/u)
  assert.doesNotMatch(blind.text, /provider/u)
  assert.match(blind.key, /"role": "seer"/u)
  assert.match(blind.key, /"model": "m4"/u)
})

test('战报追加指标段，不改动原有的逐手记录', () => {
  const markdown = reportMarkdown(fixture())
  assert.match(markdown, /## 指标/u)
  assert.match(markdown, /误票率：50%/u)
  assert.match(markdown, /身份声明：3 次/u)
})
