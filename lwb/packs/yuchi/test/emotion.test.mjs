import assert from 'node:assert/strict'
import { test } from 'node:test'

import {
  CONTROL_TAGS, EMOTION_KEYS, PARALANGUAGE_TAGS, isWhitelisted, labelOf, parseTagged,
  speakFrom, spriteOf, voiceOf,
} from '../emotion.mjs'

test('白名单就是官方那 30 个', () => {
  assert.equal(CONTROL_TAGS.length, 23)
  assert.equal(PARALANGUAGE_TAGS.length, 7)
  assert.equal(new Set([...CONTROL_TAGS, ...PARALANGUAGE_TAGS]).size, 30)
})

test('十二个内部情绪，两头都能对上', () => {
  assert.equal(EMOTION_KEYS.length, 12)
  for (const key of EMOTION_KEYS) {
    assert.ok(labelOf(key))
    assert.equal(spriteOf(key), `emotion/${key}.webp`)
    assert.ok(isWhitelisted({ neutral: [] }[key] || []))
  }
})

test('读出一句话里的情绪', () => {
  const parsed = parseTagged('[sad]你三天没理我了。')
  assert.equal(parsed.key, 'sad')
  assert.equal(parsed.text, '[sad]你三天没理我了。')
  assert.deepEqual(parsed.dropped, [])
})

test('未知标签被剥掉，不能送去合成', () => {
  const parsed = parseTagged('[smug]哼。[zz]才没有。')
  assert.deepEqual(parsed.dropped.sort(), ['smug', 'zz'])
  assert.equal(parsed.text, '哼。才没有。')
  assert.equal(parsed.key, 'neutral')
})

test('副语言标签单独出现时不改情绪，但也不被丢', () => {
  const parsed = parseTagged('[sighing]算了。')
  assert.equal(parsed.tag, 'sighing')
  assert.equal(parsed.text, '[sighing]算了。')
})

test('句内转折取第一个控制类标签当情绪', () => {
  const parsed = parseTagged('哼，还行吧。[whispers]……挺好的')
  assert.equal(parsed.key, 'shy')
})

test('speakFrom 会先洗掉原文里的标签再挂自己的', () => {
  const spoken = speakFrom('sulky', '[angry]谁想你了')
  assert.equal(spoken.text, '[sarcastic][whispers]谁想你了')
  assert.deepEqual(spoken.tags, ['sarcastic', 'whispers'])
  assert.equal(spoken.key, 'sulky')
  assert.ok(spoken.rate > 1)
})

test('平常不发标签，只给指令', () => {
  const spoken = speakFrom('neutral', '我在呢。')
  assert.equal(spoken.text, '我在呢。')
  assert.deepEqual(spoken.tags, [])
  assert.ok(spoken.instruction)
})

test('未知情绪回落到平常而不是崩', () => {
  assert.equal(speakFrom('elated', '嗯').key, 'neutral')
  assert.equal(labelOf('elated'), '平常')
  assert.equal(spriteOf('elated'), 'emotion/neutral.webp')
  assert.deepEqual(voiceOf('elated'), voiceOf('neutral'))
})

test('全白名单校验', () => {
  assert.equal(isWhitelisted(['sad', 'sighing']), true)
  assert.equal(isWhitelisted(['sad', 'smooch']), false)
  assert.equal(isWhitelisted([]), true)
})

test('空输入不炸', () => {
  assert.equal(parseTagged('').text, '')
  assert.equal(parseTagged(undefined).key, 'neutral')
  assert.equal(speakFrom('sad', null).text, '[sad]')
})
