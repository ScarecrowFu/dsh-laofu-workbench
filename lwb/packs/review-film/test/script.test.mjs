import assert from 'node:assert/strict'
import test from 'node:test'
import { ScriptError, derivedStableId, parseScript, validateCuts } from '../engine/script.mjs'

// Values produced by the Python engine for the same inputs. If this test fails,
// every existing storyboard/voice reference would break, so the hash shape is a
// contract, not an implementation detail.
const REFERENCE_IDS = [
  ['第一题', '起跑线上多了三只鹈鹕。', 'l3ee1bcb111'],
  ['用时', '新版只用了34分钟。', 'lc778224ade'],
  ['开场', '本期测了四个模型。', 'laef3d378af'],
]

test('stable ids match the Python engine byte for byte', () => {
  for (const [chapter, line, expected] of REFERENCE_IDS) {
    assert.equal(derivedStableId(chapter, line, 1), expected, `${chapter}/${line}`)
  }
})

test('chapters, rows and ids are parsed in order', () => {
  const result = parseScript('### 第一题\n[start] 起跑线上多了三只鹈鹕。\n还没开始就少了一只。\n\n### 用时\n[time] 新版只用了34分钟。\n')
  assert.deepEqual(result.chapters, ['第一题', '用时'])
  assert.deepEqual(result.rows.map((row) => row.stableId), ['start', result.rows[1].stableId, 'time'])
  assert.equal(result.rows[0].chapter, '第一题')
  assert.equal(result.rows[2].chapterIndex, 1)
})

test('occurrence suffixes keep duplicate sentences distinct', () => {
  const result = parseScript('### 开场\n同一句。\n同一句。\n')
  assert.equal(result.rows.length, 2)
  assert.notEqual(result.rows[0].stableId, result.rows[1].stableId)
  assert.match(result.rows[0].stableId, /^l[0-9a-f]{10}$/u)
})

test('a saved mapping wins over the derived id', () => {
  const first = parseScript('### 开场\n一句。\n')
  const key = Object.keys(first.nextIds)[0]
  const second = parseScript('### 开场\n一句。\n', { knownIds: { [key]: 'keep-me' } })
  assert.equal(second.rows[0].stableId, 'keep-me')
  assert.equal(second.nextIds[key], 'keep-me')
})

test('duplicate explicit ids are rejected', () => {
  assert.throws(
    () => parseScript('### 开场\n[a] 一句。\n[a] 另一句。\n'),
    (error) => error instanceof ScriptError && /口播编号重复 a/u.test(error.message),
  )
})

test('a chapter without sentences is rejected', () => {
  assert.throws(() => parseScript('### 开场\n一句。\n\n### 空章\n'), /口播稿不能为空章/u)
  assert.throws(() => parseScript('没有章节。\n'), /正文前需要 ### 章节名/u)
})

test('facts are substituted, pronounce affects speech, numbers are flagged', () => {
  const result = parseScript('### 用时\n新版只用了{{minutes}}分钟。\n', {
    facts: { minutes: 34 },
    pronounce: { 34: '三十四' },
  })
  assert.equal(result.rows[0].sub, '新版只用了34分钟。')
  assert.equal(result.rows[0].text, '新版只用了三十四分钟。')
  assert.equal(result.rows[0].hasNumber, true)
  assert.equal(result.numbers.length, 1)
})

test('cut points must preserve the original characters', () => {
  assert.doesNotThrow(() => validateCuts({ 没有标点的长句: '没有标点的|长句' }))
  assert.throws(() => validateCuts({ 原文: '不是|原文' }), /字幕断句需与原字一致/u)
  assert.throws(() => validateCuts({ 原文: '只有|一个' }), /字幕断句需与原字一致/u)
})