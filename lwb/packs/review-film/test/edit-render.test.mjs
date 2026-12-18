/**
 * Edit preview: number rendering, isolated render reuse, cancellation, paths
 * and old-deliverable retention.
 *
 * The real-render fixture is synthetic and built once: a two-chapter film with
 * a small colour clip and sine WAV voice. Its original chapter masters are
 * frame-accurate synthetic clips carrying the real chapter fingerprint, so
 * reuse is proved without rendering every original chapter; only the edited
 * chapter goes through the real HyperFrames compile and render. Cancellation
 * and path tests use a project-only fixture and never start a render. No real
 * TTS, model, upload or publish is involved.
 */

import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdtemp, mkdir, readFile, readdir, rm, stat, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test, { after } from 'node:test'
import { promisify } from 'node:util'
import { art, planChapter } from '../engine/scene-compiler.mjs'
import { archivePreviousDeliverables, fitMasterFrames, renderEpisode } from '../engine/render.mjs'
import { renderEditPreview, selectEditedVoice } from '../engine/edit-preview.mjs'
import { buildVoiceTimeline, chapterFrameBounds, encodeWav, parseWav } from '../engine/timeline.mjs'
import { computeFacts } from '../engine/facts.mjs'
import { parseScript } from '../engine/script.mjs'
import { validateStoryboard } from '../engine/storyboard.mjs'

const execFileAsync = promisify(execFile)
const ffmpeg = process.env.LWB_FFMPEG?.trim() || 'ffmpeg'
const ffprobe = process.env.LWB_FFPROBE?.trim() || 'ffprobe'
const RATE = 24_000

function tone(seconds, frequency = 330) {
  const frames = Math.round(seconds * RATE)
  const samples = new Int16Array(frames)
  for (let i = 0; i < frames; i += 1) {
    const edge = Math.min(1, i / 240, (frames - i) / 240)
    samples[i] = Math.round(Math.sin((2 * Math.PI * frequency * i) / RATE) * 7000 * Math.max(0, edge))
  }
  return encodeWav(samples, RATE)
}

function silence(seconds) {
  return encodeWav(new Int16Array(Math.max(1, Math.round(seconds * RATE))), RATE)
}

const sha = (buffer) => createHash('sha256').update(buffer).digest('hex')
const shaFile = (path) => readFile(path).then(sha)

async function run(command, args) {
  return execFileAsync(command, args, { maxBuffer: 32 * 1024 * 1024 })
}

async function makeClip(path, seconds, color = 'red', frames = null) {
  await run(ffmpeg, [
    '-y', '-v', 'error', '-f', 'lavfi', '-i', `color=c=${color}:s=320x180:r=30:d=${seconds}`,
    ...(frames ? ['-frames:v', String(frames)] : []),
    '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '22', '-pix_fmt', 'yuv420p', path,
  ])
}

async function probe(path) {
  const { stdout } = await run(ffprobe, [
    '-v', 'error',
    '-show_entries', 'stream=codec_type,codec_name,width,height,r_frame_rate,sample_rate,channels:format=duration',
    '-of', 'json', path,
  ])
  return JSON.parse(stdout)
}

async function frameCount(path) {
  const { stdout } = await run(ffprobe, [
    '-v', 'error', '-select_streams', 'v:0', '-count_frames',
    '-show_entries', 'stream=nb_read_frames', '-of', 'default=nokey=1:noprint_wrappers=1', path,
  ])
  return Number(String(stdout).trim())
}

async function maxVolume(path) {
  const { stderr } = await run(ffmpeg, ['-v', 'info', '-i', path, '-vn', '-af', 'volumedetect', '-f', 'null', '-'])
  const match = /max_volume:\s*(-?[\d.]+) dB/u.exec(stderr)
  return match ? Number(match[1]) : null
}

async function regionMaxVolume(path, start, duration) {
  const { stderr } = await run(ffmpeg, [
    '-v', 'info', '-ss', String(start), '-t', String(duration), '-i', path,
    '-vn', '-af', 'volumedetect', '-f', 'null', '-',
  ])
  const match = /max_volume:\s*(-?[\d.]+) dB/u.exec(stderr)
  return match ? Number(match[1]) : null
}

/* ------------------------------------------------------------------ units */

test('a decimal number keeps its fraction and honours delay and effect', () => {
  const boxes = [[0, 0, 1920, 1080]]
  const segments = [{ id: 's1' }]
  const roll = art({ number: '12.64', unit: '元', sources: ['A'] }, 0, 0, 3, boxes, segments, '#5B7CFA')
  assert.match(roll.tags.join('\n'), /<span class="odo"><\/span>\.64<small> 元<\/small>/u)
  assert.ok(roll.js.some((line) => line.includes('K.odo("#b0k0 .odo",12,0.18,')))
  assert.ok(roll.sounds.some(([time, sound]) => time === 0.18 && sound === 'roll'))

  const pop = art({
    number: '12.64', unit: '元', numberDelay: 0.5, numberEffect: 'pop', sources: ['A'],
  }, 0, 0, 3, boxes, segments, '#5B7CFA')
  assert.match(pop.tags.join('\n'), />12\.64 元<\/div>/u)
  assert.ok(!pop.js.some((line) => line.includes('K.odo')))
  assert.ok(pop.js.some((line) => line.includes('K.pop("#b0k0",0.5)')))
  assert.doesNotThrow(() => art({ number: '7', numberDelay: 2, sources: ['A'] }, 0, 0, 3, boxes, segments, '#5B7CFA'))
  assert.throws(
    () => art({ number: '7', numberDelay: 2.8, sources: ['A'] }, 0, 0, 3, boxes, segments, '#5B7CFA'),
    (error) => error.code === 'SCENE_NUMBER_LATE',
  )
  assert.throws(
    () => art({ number: '7', numberEffect: 'slide', sources: ['A'] }, 0, 0, 3, boxes, segments, '#5B7CFA'),
    (error) => error.code === 'SCENE_NUMBER_EFFECT',
  )
})

test('storyboard validation accepts unused number settings and bounds the real ones', () => {
  const rows = [{ stableId: 'a', chapterIndex: 0, chapter: '开场', start: 0 }]
  const assets = { A: {} }
  const codes = (shot) => validateStoryboard({
    shots: [{ line: 'a', sources: [{ id: 'A' }], ...shot }],
  }, { rows, assets }).diagnostics.map((item) => item.code)
  assert.deepEqual(codes({ number: '1', numberDelay: 0.5, numberEffect: 'pop' }), [])
  // The edit engine can store the setting before the shot has a number.
  assert.deepEqual(codes({ numberDelay: 0.5, numberEffect: 'roll' }), [])
  assert.ok(codes({ numberDelay: -1 }).includes('SHOT_NUMBER_DELAY'))
  assert.ok(codes({ numberDelay: 31 }).includes('SHOT_NUMBER_DELAY'))
  assert.ok(codes({ numberEffect: 'slide' }).includes('SHOT_NUMBER_EFFECT'))
  assert.ok(codes({ off: 61 }).includes('SHOT_OFFSET'))
})

test('a replaced or placeholder voice never inherits the old word table', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'rf-edit-voice-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  await mkdir(join(root, 'voice'), { recursive: true })
  await writeFile(join(root, 'voice', 'a.wav'), tone(1))
  await writeFile(join(root, 'voice', 'words.json'), JSON.stringify({ a: [{ w: '旧', t: 0 }, { w: '词', t: 0.5 }] }))
  const rows = [{ stableId: 'a', index: 1, chapterIndex: 0, chapter: '开场', sub: '新句子。', text: '新句子。', chars: 4 }]
  const overrideWav = silence(1)
  const timeline = await buildVoiceTimeline({
    episodeDir: root,
    rows,
    episode: {},
    buildDir: join(root, 'voice', 'build'),
    copyLines: true,
    writeFullTrack: false,
    voiceOverrides: { a: { buffer: overrideWav, ignoreWords: true } },
  })
  const line = timeline.lines[0]
  assert.equal(line.words[0].w, '新')
  assert.equal(line.words[0].t, line.start)
  assert.ok(line.words[1].t > line.words[0].t)
  assert.ok(!line.words.some((word) => word.w === '旧'))
  // The old take still exists under voice/a.wav. The per-line copy must be the
  // override that was timed, not a byte copy of the previous recording.
  assert.deepEqual(await readFile(join(root, 'voice', 'build', 'lines', 'a.wav')), overrideWav)
  assert.notDeepEqual(await readFile(join(root, 'voice', 'build', 'lines', 'a.wav')), await readFile(join(root, 'voice', 'a.wav')))

  const missing = selectEditedVoice({ textChanged: true, voiceData: null, originalDuration: 0.8 })
  assert.equal(missing.mode, 'silence')
  assert.equal(parseWav(missing.buffer).frames / RATE, 0.8)
  const original = selectEditedVoice({ textChanged: false, voiceData: null, originalDuration: 0.8 })
  assert.equal(original.mode, 'original')
  const replacement = selectEditedVoice({ textChanged: false, voiceData: tone(0.4).toString('base64'), originalDuration: 0.8 })
  assert.equal(replacement.mode, 'replacement')
  assert.equal(replacement.duration, 0.4)
})

test('a fitted master is cached, exact and leaves the source untouched', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'rf-edit-fit-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const work = join(root, 'h1')
  await mkdir(work)
  const master = join(work, 'master.mp4')
  await makeClip(master, 0.333, 'red')
  const sourceFrames = await frameCount(master)
  const sourceSha = await shaFile(master)
  const longer = await fitMasterFrames({ master, work, sourceFrames, targetFrames: sourceFrames + 1, sourceSha })
  assert.equal(longer.fitted, true)
  assert.equal(await frameCount(longer.path), sourceFrames + 1)
  const cached = await fitMasterFrames({ master, work, sourceFrames, targetFrames: sourceFrames + 1, sourceSha })
  assert.equal(cached.fitted, true)
  assert.equal(cached.cached, true)
  // A truncated or swapped derivative must not pass the cache check just
  // because the metadata and the file still exist.
  await writeFile(longer.path, 'broken')
  const repaired = await fitMasterFrames({ master, work, sourceFrames, targetFrames: sourceFrames + 1, sourceSha })
  assert.equal(repaired.cached, false)
  assert.equal(await frameCount(repaired.path), sourceFrames + 1)
  const meta = JSON.parse(await readFile(repaired.path.replace(/\.mp4$/u, '.json'), 'utf8'))
  assert.equal(meta.sha256, await shaFile(repaired.path))
  const shorter = await fitMasterFrames({ master, work, sourceFrames, targetFrames: sourceFrames - 1, sourceSha })
  assert.equal(await frameCount(shorter.path), sourceFrames - 1)
  // Only a one-frame boundary rounding artefact may be fitted; a larger move
  // means the master no longer matches the scene.
  await assert.rejects(
    fitMasterFrames({ master, work, sourceFrames, targetFrames: sourceFrames + 2, sourceSha }),
    (error) => error?.code === 'FIT_RANGE',
  )
  assert.equal(await frameCount(master), sourceFrames)
  assert.equal(await shaFile(master), sourceSha)
})

test('archiving keeps the old film and acceptance report before a render', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'rf-edit-archive-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const out = join(root, 'out')
  await mkdir(out, { recursive: true })
  await writeFile(join(out, '成片.mp4'), 'old-cut')
  await writeFile(join(out, '验收.json'), '{"pass":true}')
  const now = new Date('2026-01-02T03:04:05.678Z')
  const archive = await archivePreviousDeliverables({ episodeDir: root, now })
  assert.ok(archive)
  assert.equal(await readFile(join(archive, '成片.mp4'), 'utf8'), 'old-cut')
  assert.equal(await readFile(join(archive, '验收.json'), 'utf8'), '{"pass":true}')
  assert.equal(await readFile(join(out, '成片.mp4'), 'utf8'), 'old-cut')
  const manifest = JSON.parse(await readFile(join(archive, 'manifest.json'), 'utf8'))
  assert.equal(manifest.files.length, 2)
  assert.equal(manifest.files.find((item) => item.name === '成片.mp4').sha256, sha(Buffer.from('old-cut')))
  assert.equal(manifest.files.find((item) => item.name === '验收.json').sha256, sha(Buffer.from('{"pass":true}')))

  // A failed render leaves `out` unchanged. Archiving the same intact version
  // again must reuse the existing history folder instead of copying it anew.
  const again = await archivePreviousDeliverables({ episodeDir: root, now })
  assert.equal(again, archive)
  assert.equal((await readdir(join(out, '历史'))).length, 1)

  // A genuinely new cut gets its own folder, and the older film must survive.
  await writeFile(join(out, '成片.mp4'), 'newer-cut')
  const second = await archivePreviousDeliverables({ episodeDir: root, now })
  assert.ok(second)
  assert.notEqual(second, archive)
  assert.equal(await readFile(join(archive, '成片.mp4'), 'utf8'), 'old-cut')
  assert.equal(await readFile(join(second, '成片.mp4'), 'utf8'), 'newer-cut')
  const secondManifest = JSON.parse(await readFile(join(second, 'manifest.json'), 'utf8'))
  assert.equal(secondManifest.files.find((item) => item.name === '成片.mp4').sha256, sha(Buffer.from('newer-cut')))
  assert.equal(await readFile(join(out, '成片.mp4'), 'utf8'), 'newer-cut')
})

test('re-rendering keeps the previous cut and fits a reused chapter by frames', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'rf-edit-rerender-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const build = join(root, 'build')
  const out = join(root, 'out')
  await mkdir(join(build, 'h1'), { recursive: true })
  await mkdir(join(build, 'h2'), { recursive: true })
  await mkdir(join(root, 'voice', 'build'), { recursive: true })
  await mkdir(join(out), { recursive: true })
  await makeClip(join(build, 'h1', 'master.mp4'), 10 / 30, 'red')
  await makeClip(join(build, 'h2', 'master.mp4'), 10 / 30, 'blue')
  for (const [name, id] of [['h1', 'id-one'], ['h2', 'id-two']]) {
    const path = join(build, name, 'master.mp4')
    await writeFile(join(build, name, 'master.json'), JSON.stringify({ id, sha256: await shaFile(path), frames: 10 }))
  }
  const scenes = [
    { name: 'h1', id: 'id-one', frames: 11, start: 0 },
    { name: 'h2', id: 'id-two', frames: 10, start: 11 },
  ]
  await writeFile(join(build, 'scenes.json'), JSON.stringify(scenes))
  await writeFile(join(build, 'sounds.json'), '[]')
  const timeline = { total: 0.7, lines: [] }
  await writeFile(join(root, 'voice', 'build', 'timeline.json'), JSON.stringify(timeline))
  await writeFile(join(root, 'voice', 'build', 'voice_full.wav'), tone(0.7))
  await writeFile(join(out, '成片.mp4'), 'old-cut')
  await writeFile(join(out, '验收.json'), '{"pass":true}')

  const progress = []
  const result = await renderEpisode({ episodeDir: root, onProgress: (update) => progress.push(update) })
  assert.equal(result.frames, 21)
  assert.ok(result.archivedTo)
  const archived = join(root, result.archivedTo)
  assert.equal(await readFile(join(archived, '成片.mp4'), 'utf8'), 'old-cut')
  assert.equal(await readFile(join(archived, '验收.json'), 'utf8'), '{"pass":true}')
  assert.notEqual(await readFile(join(out, '成片.mp4'), 'utf8'), 'old-cut')
  assert.equal(await frameCount(join(out, '成片.mp4')), 21)
  assert.ok(progress.some((update) => update.phase === 'fit' && update.chapter === 'h1'))
  assert.ok(progress.some((update) => update.phase === 'reuse' && update.chapter === 'h2'))
})

/* ------------------------------------------------------------ integration */

let ROOT = null
let PROJECT_ROOT = null
let FIXTURE_PROMISE = null
let PROJECT_FIXTURE = null
after(async () => {
  await Promise.all([
    ROOT ? rm(ROOT, { recursive: true, force: true }).catch(() => {}) : null,
    PROJECT_ROOT ? rm(PROJECT_ROOT, { recursive: true, force: true }).catch(() => {}) : null,
  ])
})

/** The real-render fixture is built once and is read-only for every test. */
function realFixture() {
  FIXTURE_PROMISE ??= makeFixture()
  return FIXTURE_PROMISE
}

/**
 * Project files only: no media, voice or masters. Path validation and an early
 * cancellation need the script/storyboard shape, not anything renderable.
 */
function projectFixture() {
  PROJECT_FIXTURE ??= makeProjectFixture()
  return PROJECT_FIXTURE
}

async function makeProjectFixture() {
  PROJECT_ROOT = await mkdtemp(join(tmpdir(), 'rf-edit-project-'))
  const dir = join(PROJECT_ROOT, 'episode')
  await mkdir(dir, { recursive: true })
  const episode = {
    id: '33333333-3333-4333-8333-333333333333', version: 1, number: 'EP1', title: '轻量工程',
    subtitle: '', summary: '', accent: '#5B7CFA', coverAt: 1, tail: 0.2, voiceMode: 'local',
    pronounce: {}, cuts: {}, lineIds: {}, revision: 0,
  }
  const script = '### 开场\n[a1] 第一句测试内容，包含数字 12.64。\n'
  const facts = { values: {}, prices: [1, 1, 1], runs: {}, expect: {} }
  const assets = { A: { file: 'media/a.mp4', title: '演示', marks: {} } }
  const shots = [{ line: 'a1', sources: [{ id: 'A', in: 0 }], number: '12.64' }]
  await writeFile(join(dir, 'episode.json'), JSON.stringify(episode, null, 2))
  await writeFile(join(dir, 'script.md'), script)
  await writeFile(join(dir, 'facts.json'), JSON.stringify(facts))
  await writeFile(join(dir, 'assets.json'), JSON.stringify(assets))
  await writeFile(join(dir, 'storyboard.json'), JSON.stringify({ shots }, null, 2))
  const afterScript = script.replace('第一句测试内容', '改后的第一句测试内容，更长一些')
  const before = { dir, episode, script, facts, assets, storyboard: { shots } }
  const after = {
    dir,
    episode: { ...episode, lineIds: {} },
    script: afterScript,
    facts,
    assets,
    storyboard: { shots: [{ ...shots[0], numberEffect: 'pop' }] },
    lineIds: {},
  }
  return {
    root: PROJECT_ROOT,
    dir,
    before,
    after,
    candidate: {
      id: '44444444-4444-4444-8444-444444444444',
      baseRevision: 0,
      lineId: 'a1',
      chapterIndex: 0,
      lineIndex: 1,
      shotIndex: 1,
      before: { text: '第一句测试内容，包含数字 12.64。', off: null, numberDelay: 0.18, numberEffect: 'roll' },
      after: { text: '改后的第一句测试内容，更长一些。', off: null, numberDelay: 0.18, numberEffect: 'pop' },
      impact: { voice: 'missing', subtitle: true, shots: [1], reuseChapters: [], deltaSec: null, numberReview: true },
      preview: null,
    },
    voiceData: null,
  }
}

async function makeFixture() {
  ROOT = await mkdtemp(join(tmpdir(), 'rf-edit-render-'))
  const dir = join(ROOT, 'episode')
  await mkdir(join(dir, 'media'), { recursive: true })
  await run(ffmpeg, [
    '-y', '-v', 'error', '-f', 'lavfi', '-i', 'smptebars=size=640x360:rate=30:duration=3',
    '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '22', '-pix_fmt', 'yuv420p', join(dir, 'media', 'a.mp4'),
  ])
  const episode = {
    id: '11111111-1111-4111-8111-111111111111', version: 1, number: 'EP1', title: '合成预览',
    subtitle: '', summary: '', accent: '#5B7CFA', coverAt: 3, tail: 0.2, voiceMode: 'local',
    pronounce: {}, cuts: {}, lineIds: {}, revision: 0,
    createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z',
  }
  const script = [
    '### 开场',
    '[a1] 第一句测试内容。',
    '[a2] 第二句测试内容，包含数字 12.64。',
    '### 第二段',
    '[b1] 第三句测试内容。',
    '[b2] 第四句测试内容。',
    '',
  ].join('\n')
  const facts = { values: {}, prices: [1, 1, 1], runs: {}, expect: {} }
  const assets = { A: { file: 'media/a.mp4', title: '演示', marks: {} } }
  const shots = [
    { line: 'a1', sources: [{ id: 'A', in: 0 }] },
    { line: 'a2', sources: [{ id: 'A', in: 1 }], number: '12.64', numberDelay: 0.18, numberEffect: 'roll' },
    { line: 'b1', sources: [{ id: 'A', in: 0 }] },
    { line: 'b2', sources: [{ id: 'A', in: 1 }] },
  ]
  await writeFile(join(dir, 'episode.json'), JSON.stringify(episode, null, 2))
  await writeFile(join(dir, 'script.md'), script)
  await writeFile(join(dir, 'facts.json'), JSON.stringify(facts))
  await writeFile(join(dir, 'assets.json'), JSON.stringify(assets))
  await writeFile(join(dir, 'storyboard.json'), JSON.stringify({ shots }, null, 2))
  const mediaPath = join(dir, 'media', 'a.mp4')
  const mediaStat = await stat(mediaPath)
  const mediaSha = await shaFile(mediaPath)
  const assetInfo = {
    A: {
      file: 'media/a.mp4', title: '演示', marks: {}, autoMarks: {}, sha256: mediaSha,
      kind: 'video', width: 640, height: 360, fps: 30, duration: 3,
      size: mediaStat.size, mtimeMs: mediaStat.mtimeMs,
    },
  }
  await mkdir(join(dir, 'build'), { recursive: true })
  await writeFile(join(dir, 'build', 'media.json'), JSON.stringify(assetInfo, null, 2))

  await mkdir(join(dir, 'voice'), { recursive: true })
  const durations = { a1: 0.45, a2: 0.2, b1: 0.6, b2: 0.6 }
  for (const [id, seconds] of Object.entries(durations)) {
    await writeFile(join(dir, 'voice', `${id}.wav`), tone(seconds, id.startsWith('a') ? 330 : 440))
  }
  const rows = [
    { index: 1, stableId: 'a1', chapterIndex: 0, chapter: '开场', sub: '第一句测试内容。', text: '第一句测试内容。', chars: 8, hasNumber: false },
    { index: 2, stableId: 'a2', chapterIndex: 0, chapter: '开场', sub: '第二句测试内容，包含数字 12.64。', text: '第二句测试内容，包含数字 12.64。', chars: 18, hasNumber: true },
    { index: 3, stableId: 'b1', chapterIndex: 1, chapter: '第二段', sub: '第三句测试内容。', text: '第三句测试内容。', chars: 8, hasNumber: false },
    { index: 4, stableId: 'b2', chapterIndex: 1, chapter: '第二段', sub: '第四句测试内容。', text: '第四句测试内容。', chars: 8, hasNumber: false },
  ]
  const timeline = await buildVoiceTimeline({ episodeDir: dir, rows, episode })
  // The original chapters are cheap synthetic masters with the real chapter
  // fingerprint. That is enough to exercise reuse; only the edited chapter is
  // rendered through HyperFrames in this test, which keeps the suite bounded.
  const bounds = chapterFrameBounds(timeline.lines, timeline.total)
  const scenes = []
  const cues = []
  const round3 = (value) => Math.round(value * 1000) / 1000
  for (const bound of bounds) {
    const chapterLines = timeline.lines.filter((line) => line.sec === bound.sec)
    const rowsForChapter = chapterLines.map((line) => ({
      ...line,
      start: round3(line.start - bound.start),
      words: (line.words ?? []).map((word) => ({ w: word.w, t: round3(word.t - bound.start) })),
    }))
    const ids = new Set(rowsForChapter.map((line) => line.stable_id))
    const chapterShots = shots.filter((shot) => ids.has(shot.line))
    const plan = await planChapter({
      episodeDir: dir,
      index: bound.sec,
      rows: rowsForChapter,
      frames: bound.frames,
      shots: chapterShots,
      accent: episode.accent,
      cuts: {},
      assetInfo,
    })
    const work = join(dir, 'build', bound.name)
    await mkdir(work, { recursive: true })
    await makeClip(join(work, 'master.mp4'), bound.frames / 30 + 0.1, bound.sec === 1 ? 'red' : 'blue', bound.frames)
    const master = join(work, 'master.mp4')
    assert.equal(await frameCount(master), bound.frames)
    // planChapter returns the chapter fingerprint as `version`; master.json and
    // scenes.json both need that non-empty id or reuse cannot be matched.
    assert.ok(plan.version, 'planChapter must return a non-empty version')
    await writeFile(join(work, 'master.json'), JSON.stringify({ id: plan.version, sha256: await shaFile(master), frames: bound.frames }, null, 2))
    for (const [time, sound] of plan.sounds) cues.push([round3(bound.start + time), sound])
    scenes.push({ name: bound.name, id: plan.version, frames: bound.frames, start: bound.startFrame })
  }
  await writeFile(join(dir, 'build', 'scenes.json'), JSON.stringify(scenes, null, 2))
  await writeFile(join(dir, 'build', 'sounds.json'), JSON.stringify(cues))
  await mkdir(join(dir, 'out'), { recursive: true })
  await writeFile(join(dir, 'out', '成片.mp4'), 'old-cut')
  await writeFile(join(dir, 'out', '验收.json'), '{"pass":true}')

  const afterScript = script.replace('第二句测试内容，包含数字 12.64。', '第二句改后内容更长，也包含数字 12.64。')
  const afterShots = shots.map((shot, index) => (index === 1 ? { ...shot, numberDelay: 0.5, numberEffect: 'pop' } : shot))
  const before = { dir, episode, script, facts, assets, storyboard: { shots } }
  const after = {
    dir,
    episode: { ...episode, lineIds: {} },
    script: afterScript,
    facts,
    assets,
    storyboard: { shots: afterShots },
    lineIds: {},
  }
  const newVoice = tone(0.217, 300)
  const afterParsed = parseScript(afterScript, { facts: computeFacts(facts), pronounce: {}, knownIds: {} })
  const afterTimeline = await buildVoiceTimeline({
    episodeDir: dir,
    rows: afterParsed.rows,
    episode,
    buildDir: join(ROOT, 'after-voice-calc'),
    voiceOverrides: { a2: { buffer: newVoice, ignoreWords: true } },
    copyLines: false,
    writeFullTrack: false,
  })
  const afterBounds = chapterFrameBounds(afterTimeline.lines, afterTimeline.total)
  const beforeBounds = chapterFrameBounds(timeline.lines, timeline.total)
  const beforeHashes = {
    h1: await shaFile(join(dir, 'build', 'h1', 'master.mp4')),
    h2: await shaFile(join(dir, 'build', 'h2', 'master.mp4')),
    scenes: await shaFile(join(dir, 'build', 'scenes.json')),
    out: await shaFile(join(dir, 'out', '成片.mp4')),
  }
  return {
    root: ROOT,
    dir,
    before,
    after,
    beforeBounds,
    afterBounds,
    candidate: {
      id: '22222222-2222-4222-8222-222222222222',
      baseRevision: 0,
      lineId: 'a2',
      chapterIndex: 0,
      lineIndex: 2,
      shotIndex: 2,
      before: { text: '第二句测试内容，包含数字 12.64。', off: null, numberDelay: 0.18, numberEffect: 'roll' },
      after: { text: '第二句改后内容更长，也包含数字 12.64。', off: null, numberDelay: 0.5, numberEffect: 'pop' },
      impact: { voice: 'replaced', subtitle: true, shots: [2], reuseChapters: ['第二段'], deltaSec: 0.017, numberReview: true },
      preview: null,
    },
    voiceData: newVoice.toString('base64'),
    beforeHashes,
  }
}

test('the preview compiles only the edited chapter and keeps the rest of the project', { timeout: 600_000 }, async () => {
  const fixture = await realFixture()
  // The 0.017 s voice change is not a whole frame, yet it moves chapter two by
  // exactly one frame. Reuse must survive that boundary shift, not be skipped.
  assert.equal(fixture.afterBounds[1].startFrame - fixture.beforeBounds[1].startFrame, 1)
  assert.notEqual(fixture.beforeBounds[0].frames, fixture.afterBounds[0].frames)
  const out = join(fixture.root, 'preview')
  const progress = []
  const result = await renderEditPreview({
    before: fixture.before,
    after: fixture.after,
    candidate: fixture.candidate,
    outputDir: out,
    voiceData: fixture.voiceData,
    progress: (update) => progress.push(update),
  })
  assert.deepEqual(Object.keys(result).sort(), ['after', 'before'])
  for (const side of ['before', 'after']) {
    assert.ok(Number.isFinite(result[side].start) && result[side].start >= 0)
    assert.ok(Number.isFinite(result[side].duration) && result[side].duration > 2.5)
  }
  // Both clips must show the next chapter's opening, not stop at the join.
  assert.ok(result.before.start + result.before.duration >= fixture.beforeBounds[1].start + 0.9)
  assert.ok(result.after.start + result.after.duration >= fixture.afterBounds[1].start + 0.9)

  const actions = progress
    .filter((update) => update.phase === 'chapter')
    .map((update) => `${update.side}:${update.chapter}:${update.action}`)
  assert.ok(actions.includes('before:h1:reuse'))
  assert.ok(actions.includes('before:h2:reuse'))
  assert.ok(actions.includes('after:h1:compile'))
  assert.ok(actions.includes('after:h2:reuse'), `expected chapter two reuse, got ${actions.join(',')}`)

  const entries = (await readdir(out)).sort()
  assert.deepEqual(entries, ['after.mp4', 'before.mp4'])
  for (const side of ['before', 'after']) {
    const info = await probe(join(out, `${side}.mp4`))
    const video = info.streams.find((stream) => stream.codec_type === 'video')
    const audio = info.streams.find((stream) => stream.codec_type === 'audio')
    assert.equal(video.codec_name, 'h264')
    assert.equal(video.width, 1280)
    assert.equal(video.height, 720)
    assert.equal(video.r_frame_rate, '30/1')
    assert.equal(audio.codec_name, 'aac')
    assert.equal(audio.sample_rate, '48000')
    assert.equal(audio.channels, 2)
    assert.ok(Math.abs(Number(info.format.duration) - result[side].duration) < 0.06)
    const loudness = await maxVolume(join(out, `${side}.mp4`))
    assert.ok(loudness !== null && loudness > -45, `${side} should carry audible sound, got ${loudness}`)
  }

  assert.equal(await shaFile(join(fixture.dir, 'build', 'h1', 'master.mp4')), fixture.beforeHashes.h1)
  assert.equal(await shaFile(join(fixture.dir, 'build', 'h2', 'master.mp4')), fixture.beforeHashes.h2)
  assert.equal(await shaFile(join(fixture.dir, 'build', 'scenes.json')), fixture.beforeHashes.scenes)
  assert.equal(await shaFile(join(fixture.dir, 'out', '成片.mp4')), fixture.beforeHashes.out)
})

test('a text edit without a new WAV uses an equal-length silence placeholder', { timeout: 600_000 }, async () => {
  const fixture = await realFixture()
  const out = join(fixture.root, 'preview-silence')
  const progress = []
  const result = await renderEditPreview({
    before: fixture.before,
    after: fixture.after,
    candidate: {
      ...fixture.candidate,
      impact: { ...fixture.candidate.impact, voice: 'missing', deltaSec: null },
    },
    outputDir: out,
    voiceData: null,
    progress: (update) => progress.push(update),
  })
  // The placeholder must occupy the old sentence's length, so the chapter
  // boundary and the preview window do not move.
  assert.equal(result.before.start, result.after.start)
  assert.ok(Math.abs(result.before.duration - result.after.duration) <= 1 / 30 + 0.001)
  const actions = progress
    .filter((update) => update.phase === 'chapter')
    .map((update) => `${update.side}:${update.chapter}:${update.action}`)
  assert.ok(actions.includes('after:h1:compile'))
  assert.ok(actions.includes('after:h2:reuse'), `expected chapter two reuse, got ${actions.join(',')}`)
  // The edited sentence is silent after the change, while the same slice of
  // the before clip still carries its voice.
  const beforeMax = await regionMaxVolume(join(out, 'before.mp4'), 0.62, 0.16)
  const afterMax = await regionMaxVolume(join(out, 'after.mp4'), 0.62, 0.16)
  assert.ok(beforeMax !== null && afterMax !== null)
  assert.ok(afterMax < beforeMax - 6, `expected a silent placeholder, before=${beforeMax} dB after=${afterMax} dB`)
})

test('cancelling a preview leaves no clips and removes temporary work', { timeout: 60_000 }, async () => {
  const fixture = await projectFixture()
  const beforeEntries = (await readdir(fixture.dir)).sort()
  const out = join(fixture.root, 'preview-cancelled')
  const controller = new AbortController()
  await assert.rejects(
    renderEditPreview({
      before: fixture.before,
      after: fixture.after,
      candidate: fixture.candidate,
      outputDir: out,
      voiceData: fixture.voiceData,
      signal: controller.signal,
      progress: (update) => {
        // Abort once the temporary work root exists but before any chapter is
        // compiled, so the test needs neither HyperFrames nor real masters.
        if (update.phase === 'plan') controller.abort()
      },
    }),
    (error) => error?.name === 'AbortError' || /abort|取消/iu.test(String(error?.message ?? '')),
  )
  const entries = await readdir(out).catch(() => [])
  assert.deepEqual(entries, [])
  assert.ok(!entries.some((name) => name.startsWith('.work-')))
  // The project directory is read-only for a preview and must stay untouched.
  assert.deepEqual((await readdir(fixture.dir)).sort(), beforeEntries)
})

test('the preview refuses unsafe or non-empty output directories', { timeout: 60_000 }, async () => {
  const fixture = await projectFixture()
  const request = {
    before: fixture.before,
    after: fixture.after,
    candidate: fixture.candidate,
    voiceData: fixture.voiceData,
  }
  await assert.rejects(
    renderEditPreview({ ...request, outputDir: join(fixture.dir, 'preview-inside') }),
    /工程目录内/u,
  )
  const nonEmpty = join(fixture.root, 'preview-non-empty')
  await mkdir(nonEmpty, { recursive: true })
  await writeFile(join(nonEmpty, 'keep.txt'), 'keep')
  await assert.rejects(renderEditPreview({ ...request, outputDir: nonEmpty }), /新目录或空目录/u)
  assert.equal(await readFile(join(nonEmpty, 'keep.txt'), 'utf8'), 'keep')
  const link = join(fixture.root, 'preview-link')
  await symlink(join(fixture.root, 'preview-target'), link)
  await assert.rejects(renderEditPreview({ ...request, outputDir: link }), /符号链接/u)
})