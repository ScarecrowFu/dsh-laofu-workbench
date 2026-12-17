import assert from 'node:assert/strict'
import test from 'node:test'
import { FactsError, computeFacts, fill, factWarnings } from '../engine/facts.mjs'

const rows = [
  [64652416, 137749, 445413],
  [87134080, 216625, 378131],
  [68864512, 125999, 373231],
  [95711616, 393123, 161789],
]

function base(overrides = {}) {
  return {
    prices: [0.02, 1, 4],
    runs: Object.fromEntries(rows.map((row, index) => [String(index), {
      source: '本期测试统计',
      scope: '制作首轮',
      read: row[0],
      input: row[1],
      output: row[2],
    }])),
    ...overrides,
  }
}

test('token totals and costs match the Python engine on the reference fixture', () => {
  const facts = computeFacts(base())
  assert.equal(facts['合计.tokens'], 318594684)
  assert.equal(facts['合计.cost'], '12.64')
  // Per-run rounding is allowed to differ from the group total; the group sums
  // the exact costs before rounding, exactly like the Python engine.
  assert.equal(facts['0.cost'], '3.21')
  assert.equal(facts['0.tokens'], 65235578)
})

test('a mismatched expectation stops the computation with the offending key', () => {
  assert.throws(
    () => computeFacts(base({ expect: { '合计.cost': 16.96 } })),
    (error) => error instanceof FactsError && /数字冲突 合计\.cost 预期 16\.96 计算 12\.64/u.test(error.message),
  )
})

test('a run without source or scope is rejected', () => {
  const missingSource = base()
  delete missingSource.runs['0'].source
  assert.throws(() => computeFacts(missingSource), /0 缺来源或轮次范围/u)
  const missingScope = base()
  delete missingScope.runs['0'].scope
  assert.throws(() => computeFacts(missingScope), /0 缺来源或轮次范围/u)
})

test('per-run totals must equal read + input + output', () => {
  const conflict = base()
  conflict.runs['0'].total = 1
  assert.throws(() => computeFacts(conflict), /0 Token 总数冲突/u)
})

test('costs round half up to the cent instead of using binary floats', () => {
  const facts = computeFacts({
    prices: [5, 0, 0],
    runs: { a: { source: 's', scope: 't', read: 1000, input: 0, output: 0 } },
  })
  assert.equal(facts['a.cost'], '0.01')
})

test('compare yields diff and percentage and skips a zero base', () => {
  const facts = computeFacts({
    prices: [0, 0, 0],
    runs: {
      old: { source: 's', scope: 't', read: 100, input: 0, output: 0 },
      next: { source: 's', scope: 't', read: 150, input: 0, output: 0 },
      zero: { source: 's', scope: 't', read: 0, input: 0, output: 0 },
    },
    compare: { 变化: ['old.tokens', 'next.tokens'] },
  })
  assert.equal(facts['变化.diff'], '50')
  assert.equal(facts['变化.pct'], '50.00')
  const zeroBase = computeFacts({
    prices: [0, 0, 0],
    runs: {
      zero: { source: 's', scope: 't', read: 0, input: 0, output: 0 },
      next: { source: 's', scope: 't', read: 10, input: 0, output: 0 },
    },
    compare: { 变化: ['zero.tokens', 'next.tokens'] },
  })
  assert.equal(zeroBase['变化.diff'], '10')
  assert.equal(zeroBase['变化.pct'], undefined)
  assert.throws(() => computeFacts({
    prices: [0, 0, 0],
    runs: { zero: { source: 's', scope: 't', read: 0, input: 0, output: 0 } },
    compare: { 变化: ['zero.tokens', 'missing.tokens'] },
  }), /事实未定义/u)
})

test('templates replace known facts and reject unknown names', () => {
  assert.equal(fill('用了 {{ minutes }} 分钟', { minutes: 34 }), '用了 34 分钟')
  assert.deepEqual(fill({ a: ['{{x}}'] }, { x: 'y' }), { a: ['y'] })
  assert.throws(() => fill('{{missing}}', {}), /事实未定义：missing/u)
})

test('zero prices with runs warn instead of silently reporting free', () => {
  const warnings = factWarnings({
    prices: [0, 0, 0],
    runs: { a: { source: 's', scope: 't', read: 1, input: 0, output: 0 } },
  })
  assert.equal(warnings.length, 1)
  assert.match(warnings[0], /单价都是 0/u)
})
