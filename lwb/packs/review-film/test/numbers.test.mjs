import assert from 'node:assert/strict'
import test from 'node:test'
import { assertNumbersSourced, classifyNumberText, numberChecks, numberSummary } from '../engine/numbers.mjs'

const rows = [
  { index: 1, stableId: 'a', chapter: '开场', chapterIndex: 0, sub: '三只鹈鹕。', hasNumber: true },
  { index: 2, stableId: 'b', chapter: '用时', chapterIndex: 1, sub: '新版只用了34分钟。', hasNumber: true },
  { index: 3, stableId: 'c', chapter: '对比', chapterIndex: 1, sub: '两个版本差 12%。', hasNumber: true },
]

test('statistics and prose counts are classified differently', () => {
  assert.equal(classifyNumberText('新版只用了34分钟。'), 'stat')
  assert.equal(classifyNumberText('两个版本差 12%。'), 'stat')
  assert.equal(classifyNumberText('三只鹈鹕。'), 'descriptive')
  assert.equal(classifyNumberText('四题都跑完了。'), 'descriptive')
})

test('a source resolves a statistic; descriptive numbers need none', () => {
  const checks = numberChecks(rows, {})
  assert.equal(checks.length, 3)
  assert.equal(checks.find((check) => check.stableId === 'a').resolved, true)
  assert.equal(checks.find((check) => check.stableId === 'b').resolved, false)
  const resolved = numberChecks(rows, { b: { source: '本期测试记录' }, c: { kind: 'descriptive' } })
  assert.equal(resolved.find((check) => check.stableId === 'b').source, '本期测试记录')
  assert.equal(numberSummary(resolved).unresolved, 0)
})

test('the production gate names the first unsourced sentences', () => {
  assert.throws(
    () => assertNumbersSourced({ numberChecks: numberChecks(rows, {}) }),
    /还有 2 个统计数字没有来源/u,
  )
  assert.doesNotThrow(() => assertNumbersSourced({ numberChecks: numberChecks(rows, {
    b: { source: '本期测试记录' }, c: { source: '对比表' },
  }) }))
})
