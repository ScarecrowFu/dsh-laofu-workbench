import assert from 'node:assert/strict'
import test from 'node:test'
import { validateStoryboard } from '../engine/storyboard.mjs'

const rows = [
  { stableId: 'a', chapterIndex: 0, chapter: '开场', start: 0 },
  { stableId: 'b', chapterIndex: 0, chapter: '开场', start: 3 },
  { stableId: 'c', chapterIndex: 1, chapter: '第一题', start: 6 },
]
const assets = { 新: {}, 旧: {} }
const codes = (result) => result.diagnostics.map((item) => item.code)

test('a legal storyboard passes and keeps shot order', () => {
  const result = validateStoryboard({
    shots: [
      { line: 'a', sources: [{ id: '新' }] },
      { line: 'b', layout: '左右', sources: [{ id: '新' }, { id: '旧' }] },
      { line: 'c', sources: [{ id: '新' }], bars: { 老版: 52, 新版: 34 }, unit: '分钟' },
    ],
  }, { rows, assets })
  assert.deepEqual(result.diagnostics.filter((item) => item.level === 'error'), [])
  assert.equal(result.shots.length, 3)
})

test('unknown lines and unknown sources are errors, never silently dropped', () => {
  const unknownLine = validateStoryboard({ shots: [{ line: 'zz', sources: [{ id: '新' }] }] }, { rows, assets })
  assert.ok(codes(unknownLine).includes('SHOT_LINE_MISSING'))
  const unknownSource = validateStoryboard({ shots: [{ line: 'a', sources: [{ id: '不存在' }] }] }, { rows, assets })
  assert.ok(codes(unknownSource).includes('SHOT_SOURCE_UNKNOWN'))
})

test('layout arity and order are enforced', () => {
  const arity = validateStoryboard({
    shots: [{ line: 'a', layout: '左右', sources: [{ id: '新' }] }],
  }, { rows, assets })
  assert.ok(codes(arity).includes('SHOT_SOURCE_COUNT'))
  const order = validateStoryboard({
    shots: [
      { line: 'b', sources: [{ id: '新' }] },
      { line: 'a', sources: [{ id: '新' }] },
      { line: 'c', sources: [{ id: '新' }] },
    ],
  }, { rows, assets })
  assert.ok(codes(order).includes('SHOT_ORDER'))
})

test('each chapter starts on its first sentence and cannot be skipped', () => {
  const four = [
    { stableId: 'a', chapterIndex: 0, chapter: '开场', start: 0 },
    { stableId: 'b', chapterIndex: 0, chapter: '开场', start: 3 },
    { stableId: 'c', chapterIndex: 1, chapter: '第一题', start: 6 },
    { stableId: 'd', chapterIndex: 1, chapter: '第一题', start: 9 },
  ]
  const wrongStart = validateStoryboard({
    shots: [
      { line: 'a', sources: [{ id: '新' }] },
      { line: 'b', sources: [{ id: '新' }] },
      { line: 'd', sources: [{ id: '新' }] },
      { line: 'c', sources: [{ id: '新' }] },
    ],
  }, { rows: four, assets })
  assert.ok(codes(wrongStart).includes('SHOT_CHAPTER_START'))
  const missingChapter = validateStoryboard({
    shots: [
      { line: 'a', sources: [{ id: '新' }] },
      { line: 'b', sources: [{ id: '新' }] },
    ],
  }, { rows: four, assets })
  assert.ok(codes(missingChapter).includes('CHAPTER_WITHOUT_SHOT'))
})

test('bars, numbers and stamps are bounded', () => {
  const result = validateStoryboard({
    shots: [
      { line: 'a', sources: [{ id: '新' }], bars: {} },
      { line: 'b', sources: [{ id: '新' }], number: '-1' },
      { line: 'c', sources: [{ id: '新' }], stamp: '一二三四五六七八九十' },
    ],
  }, { rows, assets })
  assert.equal(result.diagnostics.filter((item) => item.code === 'SHOT_BARS').length, 1)
  assert.ok(codes(result).includes('SHOT_NUMBER'))
  assert.ok(codes(result).includes('SHOT_STAMP'))
})

test('an empty storyboard is not an error; a template is not silently supported', () => {
  assert.deepEqual(validateStoryboard({ shots: [] }, { rows, assets }).diagnostics, [])
  const template = validateStoryboard({ template: '鹈鹕竞速', parts: [] }, { rows, assets })
  assert.ok(codes(template).includes('STORYBOARD_TEMPLATE'))
})
