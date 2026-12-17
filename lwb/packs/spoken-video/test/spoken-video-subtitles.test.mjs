import assert from 'node:assert/strict'
import test from 'node:test'
import { mkdtemp, mkdir, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { proofreadCues, proofreadSrt, SUBTITLE_STYLE, parseSrt, segmentCues, subtitleMetrics, subtitleScriptMismatches, subtitleStyleIssues, validateSrt } from '../spoken-video-subtitles.mjs'
import { SpokenVideoProjectStore, SpokenVideoStoreError } from '../spoken-video-store.mjs'

async function workspace(t) {
  const root = await mkdtemp(join(tmpdir(), 'lwb-spoken-video-srt-test-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const dir = join(root, 'workspace')
  await mkdir(dir)
  return dir
}

function agent(cwd) { return { session: { header: { cwd } } } }

test('parses a well-formed SRT into cues', () => {
  const { cues, errors } = parseSrt('1\n00:00:00,000 --> 00:00:02,000\n先说结论。\n\n2\n00:00:02,000 --> 00:00:04,000\n不要黑盒。')
  assert.equal(errors.length, 0)
  assert.equal(cues.length, 2)
  assert.equal(cues[0].durationMs, 2000)
  assert.equal(cues[1].text, '不要黑盒。')
})

test('rejects invalid timecodes and inverted ranges', () => {
  assert.equal(parseSrt('1\n00:00:05,000 --> 00:00:02,000\n倒序。').errors.length > 0, true)
  assert.equal(parseSrt('1\nbad --> bad\n坏时间码。').errors.length > 0, true)
  assert.equal(parseSrt('not-an-srt').errors.length > 0, true)
})

test('accepts subtitle text and timing of any length when the SRT structure is valid', () => {
  const longText = '这是一条明显超过二十二字限制的超长字幕文本示例'
  const checked = validateSrt(`1\n00:00:00,000 --> 00:00:06,000\n${longText}`)
  assert.equal(checked.errors.length, 0)
  assert.equal(Object.hasOwn(checked, 'warnings'), false)
})

test('subtitle commit stores cue metadata and blocks malformed SRT', async (t) => {
  const cwd = await workspace(t)
  const store = new SpokenVideoProjectStore()
  const currentAgent = agent(cwd)
  let project = await store.create(currentAgent, { title: '字幕校验' })
  for (const [stage, payload] of [
    ['topic', { title: '字幕校验' }],
    ['script', { body: '正文。' }],
    ['voiceover', { notes: '配音。' }],
  ]) {
    project = (await store.commit(currentAgent, { projectId: project.id, expectedRevision: project.revision, stage, payload, idempotencyKey: `srt-${stage}-0001` })).project
    if (stage === 'script') project = await store.approveScript(currentAgent, { projectId: project.id })
  }
  await assert.rejects(
    store.commit(currentAgent, { projectId: project.id, expectedRevision: project.revision, stage: 'subtitles', payload: { srt: '这不是字幕' }, idempotencyKey: 'srt-bad-0001' }),
    (error) => error instanceof SpokenVideoStoreError && error.code === 'SPOKEN_VIDEO_SUBTITLES_INVALID',
  )
  const longText = '这是一条明显超过二十二字限制的超长字幕文本示例'
  project = (await store.commit(currentAgent, { projectId: project.id, expectedRevision: project.revision, stage: 'subtitles', payload: { srt: `1\n00:00:00,000 --> 00:00:02,000\n${longText}` }, idempotencyKey: 'srt-ok-0001' })).project
  const detail = await store.get(currentAgent, { projectId: project.id })
  assert.equal(detail.artifacts.subtitles.data.cueCount, 1)
  assert.equal(Object.hasOwn(detail.artifacts.subtitles.data, 'warnings'), false)
})

test('cuts a sentence into subtitle-sized cues without crossing sentence boundaries', () => {
  const sentence = '你让 agent 跑一遍全量测试，verbos 模式吐出来一万多行，它把这一万多行整个吞进了上下文，下一轮你问它哪个用例挂了，它开始东拉西扯。'
  const cues = segmentCues([{ startMs: 0, endMs: 12_000, text: sentence }])
  assert.ok(cues.length >= 3, `expected several cues, got ${cues.length}`)
  for (const cue of cues) {
    assert.ok(cue.endMs <= 12_000 && cue.startMs >= 0)
    assert.ok(Array.from(cue.text).length <= SUBTITLE_STYLE.maxCharsPerCue, cue.text)
    assert.ok(cue.lines.length <= 2)
    for (const line of cue.lines) assert.ok(Array.from(line).length <= SUBTITLE_STYLE.maxCharsPerLine, line)
    assert.doesNotMatch(cue.text, /[，。！？；、：]$/u)
  }
  assert.equal(cues.map((cue) => cue.text).join('').includes('一万多行'), true)
})

test('keeps two short independent cues separate and balances their lines', () => {
  const cues = segmentCues([
    { startMs: 0, endMs: 700, text: '第一句字幕。' },
    { startMs: 1_300, endMs: 2_300, text: '第二句字幕。' },
  ])
  assert.deepEqual(cues.map((cue) => cue.text), ['第一句字幕', '第二句字幕'])
  const long = segmentCues([{ startMs: 0, endMs: 3_000, text: '这是一个二十四字左右需要拆成两行显示的中文字幕样例' }])
  assert.equal(long.length, 1)
  assert.equal(long[0].lines.length, 2)
})

test('reports subtitle style problems and script mismatches', () => {
  const cues = [
    { startMs: 0, endMs: 5_000, text: '这是一条明显太长而且停留太久的字幕文本示例需要被明确判定为不合格因为已经超过了三十四个字', lines: ['这是一条明显太长而且停留太久的字幕文本示例需要被明确判定为不合格因为已经超过了三十四个字'] },
    { startMs: 5_000, endMs: 5_600, text: '绘画拖得越长钱越多。', lines: ['绘画拖得越长钱越多。'] },
  ]
  const issues = subtitleStyleIssues(subtitleMetrics(cues))
  assert.ok(issues.some((issue) => /超过 34 字/.test(issue)), issues.join(' '))
  assert.ok(issues.some((issue) => /停留/.test(issue)), issues.join(' '))
  assert.ok(issues.some((issue) => /末尾带标点/.test(issue)), issues.join(' '))
  const mismatch = subtitleScriptMismatches(cues, '会话拖得越长，你为那几段日志付的钱越多。')
  assert.equal(mismatch.mismatched > 0, true)
})

test('proofreads ASR homophones from the script and keeps the timing', () => {
  const script = '你看完两篇解读，想说的第一句话是：别急着按更新。你手上的专业工具一个都别撤。'
  const srt = [
    '1', '00:00:00,000 --> 00:00:04,000', '你看完两篇解读，想说的第一句话是：别急着按更新',
    '', '2', '00:00:04,000 --> 00:00:08,000', '你手上的专业工具一个都别扯',
  ].join('\n')
  const result = proofreadSrt(srt, script)
  assert.equal(result.corrected, 1)
  assert.equal(result.after.mismatched, 0)
  assert.match(result.srt, /一个都别撤/u)
  assert.doesNotMatch(result.srt, /别扯/u)
  const cues = parseSrt(result.srt).cues
  assert.equal(cues[0].startMs, 0)
  assert.equal(cues.at(-1).endMs, 8_000)
})

test('proofreads number spellings and pronouns that the ASR guessed differently', () => {
  const script = '每处都停在八十分。你一旦要求九十五分，它立刻露馅。这种活它接得住。'
  const cues = [
    { startMs: 0, endMs: 2_000, text: '每处都停在80分' },
    { startMs: 2_000, endMs: 5_000, text: '你一旦要求95分，他立刻露馅' },
    { startMs: 5_000, endMs: 7_000, text: '这种活他接得住' },
  ]
  const result = proofreadCues(cues, script)
  assert.equal(result.after.mismatched, 0)
  assert.deepEqual(result.cues.map((cue) => cue.text), ['每处都停在八十分', '你一旦要求九十五分，它立刻露馅', '这种活它接得住'])
  assert.deepEqual(result.cues.map((cue) => [cue.startMs, cue.endMs]), [[0, 2_000], [2_000, 5_000], [5_000, 7_000]])
})

test('leaves an ad-lib visibly unresolved instead of inventing script text', () => {
  const script = '脚本里只有这一句。'
  const cues = [{ startMs: 0, endMs: 2_000, text: '这是一段完全不同的即兴发言' }]
  const result = proofreadCues(cues, script)
  assert.equal(result.cues[0].text, '这是一段完全不同的即兴发言')
  assert.deepEqual(result.unresolved, ['这是一段完全不同的即兴发言'])
  assert.equal(result.corrected, 0)
})

test('keeps proofread cues readable after re-segmentation', () => {
  const script = '你让 agent 跑一遍全量测试，verbose 模式吐出来一万多行，它把这一万多行整个吞进了上下文，下一轮你问它哪个用例挂了，它开始东拉西扯。'
  const result = proofreadSrt('1\n00:00:00,000 --> 00:00:12,000\n你让 agent 跑一遍全量测试，verbos 模式吐出来一万多行，它把这一万多行整个吞进了上下文，下一轮你问它哪个用例挂了，它开始东拉西扯。', script)
  assert.equal(result.after.mismatched, 0)
  assert.ok(result.cues.length >= 3)
  assert.ok(result.metrics.maxChars <= SUBTITLE_STYLE.maxCharsPerCue, result.metrics.maxChars)
  assert.ok(result.metrics.maxLineChars <= SUBTITLE_STYLE.maxCharsPerLine, result.metrics.maxLineChars)
})
