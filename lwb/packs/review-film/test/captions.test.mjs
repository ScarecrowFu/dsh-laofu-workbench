import assert from 'node:assert/strict'
import test from 'node:test'
import { buildCaptions, capWidth, captionChunks } from '../engine/captions.mjs'

test('caption width counts CJK as one and Latin as 0.55', () => {
  assert.equal(capWidth('中文'), 2)
  assert.ok(Math.abs(capWidth('abc') - 1.65) < 1e-9)
  assert.ok(Math.abs(capWidth('中文abc') - 3.65) < 1e-9)
})

test('a decimal point is never a caption break', () => {
  const chunks = captionChunks('DeepSeek 4.1 比 5.2 快。')
  assert.ok(chunks.some((chunk) => chunk.includes('4.1')), chunks.join('|'))
  assert.ok(chunks.some((chunk) => chunk.includes('5.2')), chunks.join('|'))
})

test('long sentences split near the middle without exceeding the width budget', () => {
  const chunks = captionChunks('这是一个没有标点而且非常非常长的句子用来测试字幕切分是否会超过上限')
  assert.ok(chunks.length > 1)
  for (const chunk of chunks) assert.ok(capWidth(chunk) <= 15.0001, `${chunk} -> ${capWidth(chunk)}`)
})

test('explicit cut points are honoured for an over-long chunk', () => {
  const original = '一二三四五六七八九十一二三四五六'
  const chunks = captionChunks(original, { [original]: '一二三四五六七八|九十一二三四五六' })
  assert.deepEqual(chunks, ['一二三四五六七八', '九十一二三四五六'])
})

test('captions follow the word table and never overlap', () => {
  const line = {
    stable_id: 'a',
    start: 10,
    dur: 3,
    sub: '第一句话，第二句话。',
    words: [
      { w: '第', t: 10 }, { w: '一', t: 10.2 }, { w: '句', t: 10.4 }, { w: '话', t: 10.6 },
      { w: '，', t: 10.8 }, { w: '第', t: 11 }, { w: '二', t: 11.2 }, { w: '句', t: 11.4 },
      { w: '话', t: 11.6 }, { w: '。', t: 11.8 },
    ],
  }
  const { captions, missed } = buildCaptions([line], {})
  assert.equal(missed.length, 0)
  assert.ok(captions.length >= 1)
  for (let index = 0; index < captions.length; index += 1) {
    const caption = captions[index]
    assert.ok(caption.end > caption.start)
    assert.ok(caption.start >= 9.9)
    if (index + 1 < captions.length) assert.ok(caption.end <= captions[index + 1].start)
  }
  assert.ok(captions.some((caption) => caption.text.includes('第二句')))
})