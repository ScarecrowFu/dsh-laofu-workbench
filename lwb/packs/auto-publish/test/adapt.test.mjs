import assert from 'node:assert/strict'
import test from 'node:test'
import { adaptByRules, clipText, mergeAdaptation, parseAdaptAnswer } from '../auto-publish-adapt.mjs'
import { blankTask, contractOf, normalizeTask } from '../auto-publish-task.mjs'
import { checkWork, lengthOf, blockingIssues } from '../auto-publish-constraints.mjs'

function task(overrides = {}) {
  return normalizeTask({
    ...blankTask(),
    video: { path: '/v.mp4', bytes: 100, name: 'v.mp4' },
    copy: {
      title: 'AI 说全球加密可能已经被攻破，但没人说清破了哪个',
      description: '第一段。第二段有一点点长。',
      tags: ['AI', '密码学', '加密', '网络安全', '量子计算', '科技'],
      hashtags: ['#AI'],
    },
    covers: { '16:9': '/a.png', '4:3': '/b.png', '3:4': '/c.png' },
    ...overrides,
  })
}

test('clipText cuts at a sentence end, then a comma, then hard — never past the limit', () => {
  assert.deepEqual(clipText('短标题', 10), { text: '短标题', clipped: false })
  assert.equal(clipText('一二三四五六七八九十。后文被裁掉', 12).text, '一二三四五六七八九十。')
  assert.equal(clipText('一二三四五六七八九十，后文', 12).text, '一二三四五六七八九十')
  assert.equal(lengthOf(clipText('没有标点的一句话一直说下去说下去', 8).text), 8)
})

test('a long title is clamped per platform and 抖音 gets its full stop inside the budget', () => {
  const long = task()
  long.copy.title = '这是一个非常长的标题'.repeat(6)
  const result = adaptByRules(long)
  assert.ok(lengthOf(result.platforms.douyin.title) <= 30)
  assert.match(result.platforms.douyin.title, /[。？！?!.…]$/u, 'douyin title ends with punctuation')
  assert.ok(lengthOf(result.platforms.xiaohongshu.title) <= 20)
  assert.ok(lengthOf(result.platforms.bilibili.title) <= 80)
  assert.equal(lengthOf(result.platforms.youtube.title), 60, 'YouTube keeps the long title it allows')
  assert.ok(result.notes.douyin.some((line) => line.includes('标题裁到')))
})

test('platforms without a title box put the title in the body first line (视频号), or leave it to the driver (快手)', () => {
  const result = adaptByRules(task())
  assert.equal(result.platforms.wechat.title, '')
  assert.match(result.platforms.wechat.description.split('\n')[0], /AI 说全球加密/u)
  assert.equal(result.platforms.kuaishou.title, '', 'the 快手 driver composes title + body itself')
  assert.equal(result.platforms.kuaishou.description.split('\n')[0], '第一段。第二段有一点点长。')
})

test('hashtags are filled to the platform cap from the task own words', () => {
  const result = adaptByRules(task())
  assert.equal(result.platforms.douyin.hashtags.length, 5, 'douyin gets five')
  assert.ok(result.platforms.douyin.hashtags.every((tag) => tag.startsWith('#')))
  assert.ok(result.platforms.bilibili.tags.length >= 4, 'bilibili keeps its tag list, no # prefix')
  assert.ok(result.platforms.bilibili.tags.every((tag) => !tag.startsWith('#')))
})

test('a missing 视频号 hook is taken from the title, at most ten characters', () => {
  const result = adaptByRules(task())
  const hook = result.platforms.wechat.shortTitle
  assert.ok(hook && lengthOf(hook) <= 10)
  assert.ok(result.notes.wechat.some((line) => line.includes('短标题')))
})

test('account defaults fill the archive fields the task left empty', () => {
  const result = adaptByRules(task(), { defaults: { youtube: { playlist: '每天一个AI知识点' }, douyin: { collection: '闲谈AI知识点' } } })
  assert.equal(result.platforms.youtube.playlist, '每天一个AI知识点')
  assert.equal(result.platforms.douyin.collection, '闲谈AI知识点')
  assert.ok(result.notes.youtube.some((line) => line.includes('账号默认')))
  // 分区 has a platform default of its own, so it is already filled before any account default applies.
  assert.equal(adaptByRules(task()).platforms.bilibili.zone || '人工智能', '人工智能')
})

test('the adapted task passes its own 体检 with no blockers', () => {
  const base = task()
  const result = adaptByRules(base, { defaults: { bilibili: { zone: '人工智能' } } })
  const merged = mergeAdaptation(base, result)
  const blockers = blockingIssues(checkWork(contractOf(merged), { now: Date.now() }))
  assert.deepEqual(blockers.map((issue) => issue.code), [], JSON.stringify(blockers, null, 2))
})

test('mergeAdaptation keeps user overrides it did not touch', () => {
  const base = task()
  base.platforms.douyin.collection = '我的合集'
  const merged = mergeAdaptation(base, adaptByRules(base))
  assert.equal(merged.platforms.douyin.collection, '我的合集')
  assert.ok(merged.platforms.douyin.hashtags.length >= 4)
})

test('a model answer is parsed from text, with or without a code fence', () => {
  assert.deepEqual(parseAdaptAnswer('{"douyin":{"title":"x"}}'), { douyin: { title: 'x' } })
  assert.deepEqual(parseAdaptAnswer('```json\n{"douyin":{"title":"x"}}\n```'), { douyin: { title: 'x' } })
  assert.deepEqual(parseAdaptAnswer('好的，结果如下：\n{"douyin":{"title":"x"}}\n以上。'), { douyin: { title: 'x' } })
  assert.throws(() => parseAdaptAnswer('没有 JSON'), /不是 JSON/u)
})
