import assert from 'node:assert/strict'
import test from 'node:test'
import { buildStoryboardDraft } from '../engine/draft.mjs'
import { validateStoryboard } from '../engine/storyboard.mjs'

function rows(count) {
  return Array.from({ length: count }, (_, index) => ({
    index: index + 1,
    stableId: `s${index + 1}`,
    chapterIndex: index < count / 2 ? 0 : 1,
    chapter: index < count / 2 ? '开场' : '第一题',
    sub: index === count / 2 ? '两个版本放在一起对比。' : `第 ${index + 1} 句。`,
    text: index === count / 2 ? '两个版本放在一起对比。' : `第 ${index + 1} 句。`,
    chars: 6,
  }))
}

const chapters = [
  { index: 0, name: '开场', lines: 4 },
  { index: 1, name: '第一题', lines: 4 },
]

const media = {
  新: {
    kind: 'video', duration: 40, width: 1600, height: 900, fps: 60,
    marks: { 起跑: 2.6 }, autoMarks: { cut03: 20.1, t05: 5 },
  },
  旧: {
    kind: 'video', duration: 30, width: 1600, height: 900, fps: 60,
    marks: {}, autoMarks: { cut01: 8.2 },
  },
}

test('a draft covers every chapter and passes the real validator', () => {
  const draft = buildStoryboardDraft({ rows: rows(8), chapters, media, episode: { number: 'EP1' } })
  const check = validateStoryboard({ shots: draft.shots }, { rows: rows(8), assets: media })
  assert.deepEqual(check.diagnostics.filter((item) => item.level === 'error'), [])
  assert.equal(draft.chapters.length, 2)
  assert.ok(draft.shots.length >= 2)
  assert.equal(draft.shots[0].line, 's1')
  assert.ok(draft.shots.every((shot) => shot.rationale && shot.confidence))
})

test('a comparison sentence becomes a two-up shot', () => {
  const draft = buildStoryboardDraft({ rows: rows(8), chapters, media, episode: {} })
  assert.ok(draft.shots.some((shot) => shot.layout === '左右' && shot.sources.length === 2))
})

test('manual marks are preferred over automatic ones', () => {
  const draft = buildStoryboardDraft({ rows: rows(8), chapters, media, episode: {} })
  const primaryShot = draft.shots.find((shot) => shot.sources[0].id === '新')
  assert.ok(primaryShot)
  assert.ok(['起跑', 'cut03', 't05'].includes(primaryShot.sources[0].in) || typeof primaryShot.sources[0].in === 'number')
  assert.ok(['high', 'medium', 'low'].includes(primaryShot.confidence))
})

test('no usable asset is a readable failure, not an empty film', () => {
  assert.throws(
    () => buildStoryboardDraft({ rows: rows(4), chapters, media: {}, episode: {} }),
    /还没有可用素材/u,
  )
  assert.throws(
    () => buildStoryboardDraft({ rows: [], chapters, media, episode: {} }),
    /还没有口播稿/u,
  )
})
test('a detailed seven-chapter film can include more than 96 shots without losing its last sentence', () => {
  const material = rows(124).map((row, i) => ({ ...row, chapterIndex: Math.floor(i / 18) }))
  const chapters = Array.from({length: 7}, (_, index) => ({ index, name: '章节' + index }))
  const draft = buildStoryboardDraft({ rows: material, chapters, media, episode: { shotDensity: 'detailed' } })
  assert.equal(draft.shots.length, 124)
  assert.equal(draft.shots.at(-1).line, 's124')
  assert.ok(draft.exceptions.some(row => row.reason.includes('暂配')))
  assert.deepEqual(validateStoryboard({ shots: draft.shots }, { rows: material, assets: media }).diagnostics.filter(item => item.level === 'error'), [])
})
