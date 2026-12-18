// A sentence preview must stay bound to one video task's frozen subtitle
// snapshot. These are behaviour tests for the pure timeline helpers plus a
// source contract for the state boundaries the component must keep; no video
// or Remotion render is involved.
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import vm from 'node:vm'
import test from 'node:test'

const source = await readFile(new URL('../client.js', import.meta.url), 'utf8')

function previewHelpers() {
  const start = source.indexOf('const VIDEO_CLIP_CONTEXT_SECONDS =')
  const end = source.indexOf('function VideoTaskMediaPreview(', start)
  assert.ok(start >= 0 && end > start, 'video clip helpers must remain standalone')
  return vm.runInNewContext(`${source.slice(start, end)}; ({
    VIDEO_CLIP_CONTEXT_SECONDS, srtClockSeconds, subtitleCueWindows, videoSubtitleTimeline,
    videoTaskSubtitleTimeline, videoClipWindow, videoManualWindow, formatPreviewClock, videoFallbackCopy,
  })`)
}

const helpers = previewHelpers()
const SRT = `1
00:00:02,000 --> 00:00:04,000
第一句字幕。

2
00:00:05,000 --> 00:00:07,000
第二句字幕。

3
00:00:09,000 --> 00:00:11,000
第三句字幕。`

function near(actual, expected, message) {
  assert.ok(Math.abs(actual - expected) < 1e-9, `${message}: expected ${expected}, got ${actual}`)
}

test('subtitle clocks are read as exact SRT seconds', () => {
  assert.equal(helpers.srtClockSeconds('00:00:02,500'), 2.5)
  assert.equal(helpers.srtClockSeconds('01:02:03,004'), 3723.004)
  assert.equal(helpers.srtClockSeconds('00:00:02.500'), null)
  assert.equal(helpers.srtClockSeconds('not a clock'), null)
  assert.equal(helpers.formatPreviewClock(0.1), '0:00.1')
  assert.equal(helpers.formatPreviewClock(2), '0:02.0')
  assert.equal(helpers.formatPreviewClock(61.25), '1:01.3')
})

test('a frozen task snapshot yields ordered cue windows', () => {
  const timeline = helpers.videoSubtitleTimeline(SRT, 12)
  assert.equal(timeline.reliable, true)
  assert.equal(timeline.reason, null)
  assert.equal(timeline.cues.length, 3)
  assert.equal(timeline.cues[1].text, '第二句字幕。')
  near(timeline.cues[1].startSeconds, 5, 'second cue start')
  near(timeline.cues[1].endSeconds, 7, 'second cue end')
})

test('a cue clip keeps context without walking into the middle of its neighbours', () => {
  const timeline = helpers.videoSubtitleTimeline(SRT, 12)
  const first = helpers.videoClipWindow(timeline.cues, 0, 12)
  const second = helpers.videoClipWindow(timeline.cues, 1, 12)
  const last = helpers.videoClipWindow(timeline.cues, 2, 12)
  near(first.start, 1.2, 'first clip lead-in')
  near(first.end, 4.8, 'first clip lead-out')
  near(second.start, 4.2, 'second clip starts after the previous midpoint')
  near(second.end, 7.8, 'second clip ends before the next midpoint')
  near(last.start, 8.2, 'last clip lead-in')
  near(last.end, 11.8, 'last clip lead-out')
})

test('cue clips are clamped to the rendered film boundaries', () => {
  const edge = `1
00:00:00,200 --> 00:00:00,900
开头。

2
00:00:11,600 --> 00:00:11,900
结尾。`
  const timeline = helpers.videoSubtitleTimeline(edge, 12)
  assert.equal(timeline.reliable, true)
  near(helpers.videoClipWindow(timeline.cues, 0, 12).start, 0, 'first clip starts at zero')
  near(helpers.videoClipWindow(timeline.cues, 1, 12).end, 12, 'last clip ends at duration')
})

test('untrustworthy cue times fall back instead of pretending to be shots', () => {
  const beyondDuration = `1
00:00:08,000 --> 00:00:11,500
超出成片。`
  const mismatch = helpers.videoSubtitleTimeline(beyondDuration, 10)
  assert.equal(mismatch.reliable, false)
  assert.equal(mismatch.reason, 'mismatch')
  assert.match(helpers.videoFallbackCopy(mismatch.reason), /不一致/u)

  const noDuration = helpers.videoSubtitleTimeline(SRT, 0)
  assert.equal(noDuration.reliable, false)
  assert.equal(noDuration.reason, 'duration')

  const slightOverrun = `1
00:00:11,000 --> 00:00:12,300
略超出成片。`
  assert.equal(helpers.videoSubtitleTimeline(slightOverrun, 12).reliable, false)

  const malformed = helpers.videoSubtitleTimeline('1\nnot a time\n字幕', 12)
  assert.equal(malformed.reliable, false)
  assert.equal(malformed.reason, 'invalid')
  assert.equal(helpers.videoSubtitleTimeline('', 12).reason, 'missing')
})

test('every cue must be reachable inside the film', () => {
  const trailing = `1
00:00:00,000 --> 00:00:01,000
开头。

2
00:00:12,000 --> 00:00:12,100
晚于成片的最后一句。`
  const behind = helpers.videoSubtitleTimeline(trailing, 12)
  assert.equal(behind.reliable, false)
  assert.equal(behind.reason, 'mismatch')

  // The last cue ends early, but an earlier cue overruns the film: the old
  // check only looked at the last cue's end and would have called this safe.
  const overrun = `1
00:00:00,000 --> 00:00:13,000
过长的一句。

2
00:00:01,000 --> 00:00:02,000
后一句。`
  assert.equal(helpers.videoSubtitleTimeline(overrun, 12).reliable, false)
})

test('only the selected task snapshot can locate a sentence in its own cut', () => {
  const taskA = {
    id: 'task-a',
    input: { subtitleEnabled: true },
    source: { subtitles: { revision: 3, srt: SRT } },
    artifacts: { subtitles: { data: { srt: '1\n00:00:01,000 --> 00:00:01,500\n当前工程的新字幕。' } } },
  }
  const taskB = {
    id: 'task-b',
    input: { subtitleEnabled: true },
    source: { subtitles: { revision: 9, srt: '1\n00:00:00,500 --> 00:00:01,200\n另一个任务。' } },
  }
  const first = helpers.videoTaskSubtitleTimeline(taskA, 12)
  const second = helpers.videoTaskSubtitleTimeline(taskB, 12)
  assert.equal(first.reliable, true)
  assert.equal(first.cues.length, 3)
  assert.deepEqual(Array.from(first.cues, (cue) => cue.text), ['第一句字幕。', '第二句字幕。', '第三句字幕。'])
  assert.equal(second.cues.length, 1)
  assert.equal(second.cues[0].text, '另一个任务。')

  const disabled = helpers.videoTaskSubtitleTimeline({ input: { subtitleEnabled: false }, source: { subtitles: { srt: SRT } } }, 12)
  assert.equal(disabled.reliable, false)
  assert.equal(disabled.reason, 'disabled')
})

test('manual time ranges are clamped and reject empty spans', () => {
  const range = helpers.videoManualWindow(2, 5, 12)
  assert.equal(range.start, 2)
  assert.equal(range.end, 5)
  const clamped = helpers.videoManualWindow(-1, 20, 12)
  assert.equal(clamped.start, 0)
  assert.equal(clamped.end, 12)
  assert.equal(helpers.videoManualWindow(5, 5, 12), null)
  assert.equal(helpers.videoManualWindow(6, 5, 12), null)
  assert.equal(helpers.videoManualWindow(0, 5, 0), null)
})

test('the task preview keeps clip state, playback controls and task scope explicit', () => {
  const start = source.indexOf('function VideoTaskMediaPreview(')
  const end = source.indexOf('\n    function LegacyAudioCaptionsPageV2(', start)
  assert.ok(start >= 0 && end > start, 'VideoTaskMediaPreview must remain a standalone component')
  const component = source.slice(start, end)
  assert.match(component, /readVideoTaskMedia/u)
  assert.match(component, /videoTaskSubtitleTimeline\(task, duration\)/u)
  assert.match(component, /setClip\(null\);[\s\S]*?task\.id[\s\S]*?stage/u)
  assert.match(component, /onTimeUpdate/u)
  assert.match(component, /onPreviewKeyDown/u)
  assert.match(component, /event\.key !== 'Escape'/u)
  assert.match(component, /'aria-pressed': active/u)
  assert.match(component, /'回到全片'/u)
  assert.match(component, /clipEnded \? '重播片段' : '从头播放片段'/u)
  assert.match(component, /manualError/u)
  assert.match(source, /@media \(max-width:560px\) \{ \.sv-video-manual \{ grid-template-columns:1fr; \}/u)
})
