import assert from 'node:assert/strict'
import { test } from 'node:test'

import {
  FLUSH_RATIO, MEMORY_LIMITS, dateKey, flushDecision, flushPrompt, memoryUsage, normalizeDiaryLine,
  parseHeartbeat, sortDiaryDates,
} from '../memory.mjs'

test('没写东西时占用是 0', () => {
  const usage = memoryUsage('')
  assert.equal(usage.lines, 0)
  assert.equal(usage.over, false)
  assert.equal(usage.ratio, 0)
})

test('行数超限会说清是行数超了', () => {
  const text = Array.from({ length: MEMORY_LIMITS.lines + 5 }, (_, index) => `- 第 ${index} 条`).join('\n')
  const usage = memoryUsage(text)
  assert.equal(usage.over, true)
  assert.equal(usage.reason, 'lines')
  assert.equal(usage.ratio, 1)
})

test('空行不算行', () => {
  assert.equal(memoryUsage('- a\n\n\n- b\n').lines, 2)
})

test('日记条目统一成一行一条', () => {
  assert.equal(normalizeDiaryLine('- 他今天很晚才来'), '- 他今天很晚才来')
  assert.equal(normalizeDiaryLine('* 他今天很晚才来'), '- 他今天很晚才来')
  assert.equal(normalizeDiaryLine('多余的前言\n- 正文'), '- 多余的前言')
  assert.equal(normalizeDiaryLine('   '), null)
})

test('心跳输出被拆成 说话 / 日记 / 沉默', () => {
  const parsed = parseHeartbeat('今天他提了三次期末考。\n- 他最近压力很大\n- 他讨厌被问进度')
  assert.equal(parsed.quiet, false)
  assert.equal(parsed.spoken, '今天他提了三次期末考。')
  assert.deepEqual(parsed.diary, ['- 他最近压力很大', '- 他讨厌被问进度'])
})

test('HEARTBEAT_OK 就是沉默，不能当话说出去', () => {
  const parsed = parseHeartbeat('HEARTBEAT_OK')
  assert.equal(parsed.quiet, true)
  assert.equal(parsed.spoken, '')
  assert.deepEqual(parsed.diary, [])
})

test('只写日记不说话也算静默', () => {
  const parsed = parseHeartbeat('- 他换了个新项目')
  assert.equal(parsed.quiet, true)
  assert.equal(parsed.spoken, '')
  assert.deepEqual(parsed.diary, ['- 他换了个新项目'])
})

test('带反引号或空格的 HEARTBEAT_OK 也认', () => {
  assert.equal(parseHeartbeat('`HEARTBEAT_OK`').quiet, true)
  assert.equal(parseHeartbeat('Heartbeat_Ok').quiet, true)
})

test('空输出按沉默处理', () => {
  assert.equal(parseHeartbeat('').quiet, true)
  assert.equal(parseHeartbeat(null).quiet, true)
})

test('本地日历，不用 UTC 日期', () => {
  assert.equal(dateKey(new Date(2026, 9, 27, 23, 30)), '2026-10-27')
  assert.equal(dateKey(new Date(2026, 0, 5)), '2026-01-05')
})

test('日记文件按日期倒序，非日期文件被忽略', () => {
  assert.deepEqual(
    sortDiaryDates(['2026-10-20.md', 'notes.md', '2026-10-27.md', '2026-9-1.md']),
    ['2026-10-27', '2026-10-20'],
  )
})

test('上下文涨到窗口的 40% 时整理一次，压缩回落后才再整理', () => {
  const window = 1_000_000
  const at = (share) => Math.round(window * share)
  assert.deepEqual(flushDecision({ pressure: at(0.2), window }), { flush: false, armed: true })
  assert.deepEqual(flushDecision({ pressure: at(FLUSH_RATIO), window, previous: at(0.3) }), { flush: true, armed: false })
  assert.deepEqual(flushDecision({ pressure: at(0.5), window, previous: at(0.4), armed: false }), { flush: false, armed: false }, '同一轮涨满只整理一次')
  assert.deepEqual(flushDecision({ pressure: at(0.15), window, previous: at(0.5), armed: false }), { flush: false, armed: true }, '压缩后重新准备')
})

test('窗口小、还没到 40% 就被压缩了，回落时补一次整理', () => {
  assert.deepEqual(flushDecision({ pressure: 10_000, window: 128_000, previous: 30_000, armed: true }), { flush: true, armed: false })
})

test('读不到压力或窗口时什么都不做', () => {
  assert.deepEqual(flushDecision({ pressure: 0, window: 1000 }), { flush: false, armed: true })
  assert.deepEqual(flushDecision({ pressure: 900, window: 0, armed: false }), { flush: false, armed: false })
})

test('整理提示要求保留旧的、限制行数、只输出正文', () => {
  const prompt = flushPrompt({ memory: '- 旧的一条', conversation: '对方：我不吃香菜' })
  assert.ok(prompt.includes('已有的长期记忆不要丢'))
  assert.ok(prompt.includes(`不超过 ${MEMORY_LIMITS.lines} 行`))
  assert.ok(prompt.includes('我不吃香菜'))
  assert.ok(prompt.includes('只输出更新后的长期记忆正文'))
})
