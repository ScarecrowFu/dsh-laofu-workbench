import assert from 'node:assert/strict'
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { buildVoiceTimeline, encodeWav, parseWav } from '../engine/timeline.mjs'

function tone(seconds, frequency = 440) {
  const rate = 24_000
  const samples = new Int16Array(Math.round(seconds * rate))
  for (let i = 0; i < samples.length; i += 1) {
    samples[i] = Math.round(Math.sin((2 * Math.PI * frequency * i) / rate) * 6000)
  }
  return encodeWav(samples, rate)
}

test('WAV parsing reports rate, channels and duration', () => {
  const wav = parseWav(tone(0.5))
  assert.equal(wav.rate, 24_000)
  assert.equal(wav.channels, 1)
  assert.equal(wav.bits, 16)
  assert.equal(wav.frames, 12_000)
})

test('the timeline honours lead, chapter gap, tail and estimated words', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'rf-timeline-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  await mkdir(join(root, 'voice'), { recursive: true })
  await writeFile(join(root, 'voice', 'a.wav'), tone(0.5))
  await writeFile(join(root, 'voice', 'b.wav'), tone(0.5))
  const rows = [
    { stableId: 'a', index: 1, chapterIndex: 0, chapter: '开场', sub: '第一句。', text: '第一句。', chars: 4 },
    { stableId: 'b', index: 2, chapterIndex: 1, chapter: '第一题', sub: '第二句。', text: '第二句。', chars: 4 },
  ]
  const timeline = await buildVoiceTimeline({ episodeDir: root, rows, episode: { tail: 1 } })
  assert.equal(timeline.lines[0].start, 0.15)
  assert.equal(timeline.lines[1].start, 1.55)
  assert.equal(timeline.total, 3.05)
  assert.equal(timeline.lines[0].words.length, 4)
  assert.ok(timeline.lines[0].words[0].t >= 0.15)
})

test('a missing or malformed voice line names the sentence', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'rf-timeline-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  await mkdir(join(root, 'voice'), { recursive: true })
  await writeFile(join(root, 'voice', 'a.wav'), 'not a wav')
  await assert.rejects(
    () => buildVoiceTimeline({ episodeDir: root, rows: [{ stableId: 'a', index: 1, chapterIndex: 0, chapter: '开场', sub: 'x', text: 'x', chars: 1 }], episode: {} }),
    /不是有效的 WAV/u,
  )
  await assert.rejects(
    () => buildVoiceTimeline({ episodeDir: root, rows: [{ stableId: 'zz', index: 1, chapterIndex: 0, chapter: '开场', sub: 'x', text: 'x', chars: 1 }], episode: {} }),
    /缺少第 1 句的配音/u,
  )
})