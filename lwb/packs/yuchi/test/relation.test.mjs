import assert from 'node:assert/strict'
import { test } from 'node:test'

import {
  applyFeed, applyTurn, GATES, mergeRelation, progress, promote, signalLabel, STAGES, stageIndex,
} from '../relation.mjs'

const at = (stage, { fed = 0, days = 0, turns = 0, milestone = 0 } = {}) => ({
  stage, milestone, fed, activeDays: days, turns,
})

test('出生之后就等第一道门', () => {
  const p = progress(at('born'))
  assert.equal(p.next, 'familiar')
  assert.deepEqual(p.ratios, { days: 0, turns: 0 })
  assert.equal(p.stageProgress, 0)
  assert.equal(p.canPromote, false)
})

test('相处和对话同时达线才升级', () => {
  const gate = GATES[0]
  const oneOfTwo = progress(at('born', { days: gate.days, turns: gate.turns - 1 }))
  assert.equal(oneOfTwo.canPromote, false)
  assert.equal(oneOfTwo.weakest, 'turns')
  const both = progress(at('born', { days: gate.days, turns: gate.turns }))
  assert.equal(both.canPromote, true)
})

test('喂饭不是成长门槛：喂多少都不升级，一口没喂也能升级', () => {
  assert.ok(GATES.every((gate) => !('fed' in gate)), '门上不再有喂饭这一项')
  const stuffed = progress(at('born', { fed: 10_000_000, days: 1, turns: 1 }))
  assert.equal(stuffed.canPromote, false)
  assert.equal('fed' in stuffed.ratios, false)
  const hungry = progress(at('born', { fed: 0, days: GATES[0].days, turns: GATES[0].turns }))
  assert.equal(hungry.canPromote, true)
})

test('只说话不相处，卡在天数上', () => {
  const p = progress(at('born', { days: 1, turns: 500 }))
  assert.equal(p.weakest, 'days')
  assert.equal(p.canPromote, false)
  assert.ok(p.stageProgress <= 1 / 3 + 0.001)
  assert.equal(p.weakestLabel, '相处')
})

test('阶段内进度取两条最小值（木桶）', () => {
  const gate = GATES[1]
  const p = progress(at('familiar', { days: gate.days / 2, turns: gate.turns }))
  assert.equal(p.weakest, 'days')
  assert.equal(p.stageProgress, 0.5)
  assert.deepEqual(p.gate, { days: gate.days, turns: gate.turns })
})

test('平手时最短板按固定顺序取，界面不抖', () => {
  const p = progress(at('born', { days: 0, turns: 0 }))
  assert.equal(p.weakest, 'days')
})

test('升级最多一级，一次爆发不会连跳', () => {
  const state = at('born', { days: 60, turns: 900 })
  const result = promote(state)
  assert.equal(result.stage, 'familiar')
  assert.equal(result.promoted, true)
  assert.equal(result.milestone, 1)
})

test('升级保留超额进度，计数器不清零', () => {
  const state = at('born', { days: 10, turns: 40 })
  const { stage } = promote(state)
  const after = progress({ ...state, stage })
  assert.equal(after.stage, 'familiar')
  // 超额的天数立刻体现在下一阶段进度里，而不是从头再来
  assert.ok(after.ratios.days > 0)
})

test('门没清就不升级，里程碑不动', () => {
  const result = promote(at('born', { fed: 1, days: 1, turns: 1 }))
  assert.deepEqual(result, { stage: 'born', milestone: 0, promoted: false })
})

test('最高阶段没有下一道门', () => {
  const p = progress(at('bonded', { fed: 1, days: 1, turns: 1 }))
  assert.equal(p.next, null)
  assert.equal(p.canPromote, false)
  assert.equal(p.stageProgress, 1)
  assert.equal(promote(at('bonded')).promoted, false)
})

test('未知阶段回落到 born 而不是崩', () => {
  assert.equal(progress({ stage: 'divorced' }).stage, 'born')
  assert.equal(progress(undefined).stage, 'born')
  assert.equal(progress({}).next, 'familiar')
})

test('喂饭只增不减，异常输入直接忽略', () => {
  const base = at('born', { fed: 100 })
  assert.equal(applyFeed(base, 50).fed, 150)
  assert.equal(applyFeed(base, -50).fed, 100)
  assert.equal(applyFeed(base, Number.NaN).fed, 100)
  assert.equal(applyFeed(base, 0).fed, 100)
  assert.equal(applyFeed(base, 12.7).fed, 113)
})

test('同一天说多轮只记一天', () => {
  let rel = { stage: 'born', fed: 0, activeDays: 0, turns: 0, lastActiveDate: '' }
  rel = { ...rel, ...applyTurn(rel, { date: '2026-10-27', at: '2026-10-27T10:00:00Z' }) }
  rel = { ...rel, ...applyTurn(rel, { date: '2026-10-27', at: '2026-10-27T11:00:00Z' }) }
  assert.equal(rel.turns, 2)
  assert.equal(rel.activeDays, 1)
  assert.equal(rel.lastTurnAt, '2026-10-27T11:00:00Z')
})

test('隔天再说话记第二天', () => {
  let rel = { stage: 'born', fed: 0, activeDays: 1, turns: 3, lastActiveDate: '2026-10-26' }
  rel = { ...rel, ...applyTurn(rel, { date: '2026-10-27' }) }
  assert.equal(rel.activeDays, 2)
  assert.equal(rel.turns, 4)
})

test('时钟回拨不会把天数算多', () => {
  let rel = { stage: 'born', fed: 0, activeDays: 2, turns: 5, lastActiveDate: '2026-10-27' }
  rel = { ...rel, ...applyTurn(rel, { date: '2026-10-20' }) }
  assert.equal(rel.activeDays, 2)
  assert.equal(rel.lastActiveDate, '2026-10-27')
  assert.equal(rel.turns, 6)
})

test('mergeRelation 归一化脏数据', () => {
  const merged = mergeRelation(
    { stage: 'nope', milestone: -3, fed: '12', activeDays: undefined, turns: null, extra: 'keep' },
    { fed: 20 },
  )
  assert.equal(merged.stage, 'born')
  assert.equal(merged.milestone, 0)
  assert.equal(merged.fed, 20)
  assert.equal(merged.activeDays, 0)
  assert.equal(merged.turns, 0)
  assert.equal(merged.extra, 'keep')
})

test('阶段与门的描述自洽', () => {
  assert.deepEqual([...STAGES], ['born', 'familiar', 'close', 'bonded'])
  assert.equal(GATES.length, STAGES.length - 1)
  assert.equal(stageIndex('close'), 2)
  assert.equal(stageIndex('nope'), -1)
  assert.equal(signalLabel('turns'), '对话')
})
