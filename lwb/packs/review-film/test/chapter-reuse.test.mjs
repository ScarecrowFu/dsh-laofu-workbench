/**
 * Chapter reuse across a frame-boundary shift.
 *
 * A sentence whose new voice is not a whole number of frames moves the next
 * chapter's frame-aligned boundary by a few milliseconds. The chapter's rows
 * are absolute voice times minus that boundary, so an untouched chapter used to
 * get a new fingerprint and recompile. Production must reuse the old chapter
 * when its content is identical relative to its own first sentence, while every
 * real editorial change (subtitle, shots, assets, cuts) still misses the cache.
 *
 * These tests fabricate the chapter cache with `planChapter` (the same planner
 * `buildChapter` uses) and drive the real `buildEpisodeScenes`. The two real
 * changes exercise the actual compile path with a synthetic clip.
 */

import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { promisify } from 'node:util'
import { buildEpisodeScenes, planChapter, relativeRowsKey, reusableChapterTiming } from '../engine/scene-compiler.mjs'
import { ensureChapterMaster } from '../engine/edit-preview.mjs'
import { computeFacts, fill } from '../engine/facts.mjs'
import { parseScript } from '../engine/script.mjs'
import { validateStoryboard } from '../engine/storyboard.mjs'
import { buildVoiceTimeline, chapterFrameBounds, encodeWav } from '../engine/timeline.mjs'

const execFileAsync = promisify(execFile)
const ffmpeg = process.env.LWB_FFMPEG?.trim() || 'ffmpeg'
const RATE = 24_000
const FPS = 30

function tone(seconds, frequency = 330) {
  const frames = Math.round(seconds * RATE)
  const samples = new Int16Array(frames)
  for (let i = 0; i < frames; i += 1) {
    const edge = Math.min(1, i / 240, (frames - i) / 240)
    samples[i] = Math.round(Math.sin((2 * Math.PI * frequency * i) / RATE) * 7000 * Math.max(0, edge))
  }
  return encodeWav(samples, RATE)
}

const EPISODE = {
  id: '11111111-1111-4111-8111-111111111111',
  version: 1,
  number: 'EP1',
  title: '合成复用',
  subtitle: '',
  summary: '',
  accent: '#5B7CFA',
  coverAt: 0,
  tail: 0.2,
  voiceMode: 'local',
  pronounce: {},
  cuts: {},
  lineIds: {},
  revision: 0,
  createdAt: '2026-01-01T00:00:00.000Z',
  updatedAt: '2026-01-01T00:00:00.000Z',
}

const ORIGINAL_SCRIPT = [
  '### 第一章',
  '[s101] 先跑第一组合成对照。',
  '[s102] 第一组耗时 6 秒，记录在合成台账。',
  '### 第二章',
  '[s201] 第二组使用同一段暗底素材。',
  '[s202] 两组相差 1 秒。',
  '',
].join('\n')

const DURATIONS = { s101: 0.84, s102: 1.016, s201: 0.92, s202: 1.064 }
// 1.14s = 27360 samples shifts chapter two's start to 3.230s (frame 96.9), so
// its frame-aligned boundary rounds up: one frame shorter than the old master.
const LONGER_S102 = 1.14

const FACTS = { values: {}, prices: [1, 1, 1], runs: {}, expect: {} }

const STORYBOARD = {
  shots: [
    { line: 's101', sources: [{ id: 'A', in: 0 }] },
    { line: 's102', sources: [{ id: 'A', in: 0.2 }] },
    { line: 's201', sources: [{ id: 'A', in: 0.4 }] },
    { line: 's202', sources: [{ id: 'A', in: 0.6 }] },
  ],
}

const ASSETS = { A: { file: 'media/a.mp4', title: '演示', marks: {} } }

async function makeClip(path) {
  await execFileAsync(ffmpeg, [
    '-y', '-v', 'error', '-f', 'lavfi', '-i', 'color=c=0x101014:s=320x180:r=30:d=4',
    '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '22', '-pix_fmt', 'yuv420p', path,
  ])
}

/** Write the project files; the caller owns the temporary root. */
async function writeProject(dir, { scriptText, durations, storyboard }) {
  await mkdir(join(dir, 'media'), { recursive: true })
  await mkdir(join(dir, 'voice'), { recursive: true })
  await writeFile(join(dir, 'episode.json'), JSON.stringify(EPISODE, null, 2))
  await writeFile(join(dir, 'script.md'), scriptText)
  await writeFile(join(dir, 'facts.json'), JSON.stringify(FACTS))
  await writeFile(join(dir, 'assets.json'), JSON.stringify(ASSETS))
  await writeFile(join(dir, 'storyboard.json'), JSON.stringify(storyboard, null, 2))
  const clip = join(dir, 'media', 'a.mp4')
  await makeClip(clip)
  for (const [id, seconds] of Object.entries(durations)) {
    await writeFile(join(dir, 'voice', `${id}.wav`), tone(seconds))
  }
  return clip
}

/**
 * Mirror `buildEpisodeScenes`'s placement for one script/voice state and return
 * the planner output each chapter build would have cached.
 */
async function compilePlans({ dir, scriptText, storyboard, assetInfo, buildDir }) {
  const facts = computeFacts(FACTS)
  const parsed = parseScript(scriptText, { facts, pronounce: EPISODE.pronounce, knownIds: EPISODE.lineIds })
  const filled = fill(storyboard, facts)
  const validation = validateStoryboard(filled, { rows: parsed.rows, assets: ASSETS })
  const errors = validation.diagnostics.filter((item) => item.level === 'error')
  assert.deepEqual(errors, [], 'fixture storyboard must be valid')

  const timeline = await buildVoiceTimeline({
    episodeDir: dir,
    rows: parsed.rows,
    episode: EPISODE,
    buildDir,
    copyLines: false,
    writeFullTrack: false,
  })
  const bounds = chapterFrameBounds(timeline.lines, timeline.total)
  const plans = []
  for (const bound of bounds) {
    const chapterStart = bound.startFrame / FPS
    const rows = timeline.lines.filter((line) => line.sec === bound.sec).map((line) => ({
      ...line,
      start: Math.round((line.start - chapterStart) * 1000) / 1000,
      words: line.words.map((word) => ({ w: word.w, t: Math.round((word.t - chapterStart) * 1000) / 1000 })),
    }))
    const ids = new Set(rows.map((row) => row.stable_id))
    const shots = validation.shots.filter((shot) => ids.has(shot.line))
    const plan = await planChapter({
      episodeDir: dir,
      index: bound.sec,
      rows,
      frames: bound.frames,
      shots,
      accent: EPISODE.accent,
      cuts: EPISODE.cuts,
      assetInfo,
    })
    plans.push({ sec: bound.sec, rows, frames: bound.frames, startFrame: bound.startFrame, shots, plan })
  }
  return { timeline, bounds, plans }
}

/** Fabricate the on-disk result of one finished `buildChapter` for this plan. */
async function seedChapter(dir, { sec, plan }) {
  const work = join(dir, 'build', `h${sec}`)
  await mkdir(join(work, 'film', 'assets', 'rec'), { recursive: true })
  await mkdir(join(work, 'voice', 'build'), { recursive: true })
  await writeFile(join(work, 'cache.json'), JSON.stringify({ id: plan.version, cuts: {} }))
  await writeFile(join(work, 'film', 'index.html'), '<!doctype html><html></html>')
  for (const segment of plan.segments) {
    await writeFile(join(work, 'film', 'assets', 'rec', `${segment.id}.mp4`), '')
  }
  await writeFile(join(work, 'voice', 'build', 'timeline.json'), JSON.stringify(plan.timeline, null, 1))
}

async function assetInfoFor(clip) {
  return {
    A: {
      file: 'media/a.mp4',
      title: '演示',
      marks: {},
      autoMarks: {},
      sha256: 'a'.repeat(64),
      kind: 'video',
      width: 320,
      height: 180,
      fps: 30,
      duration: 4,
      size: (await readFile(clip)).length,
      mtimeMs: 0,
    },
  }
}

async function build({ dir, scriptText, storyboard, assetInfo, progress }) {
  return buildEpisodeScenes({
    episodeDir: dir,
    episode: EPISODE,
    scriptText,
    factsSource: FACTS,
    assets: ASSETS,
    storyboard,
    assetInfo,
    onProgress: (update) => progress.push(update),
  })
}

async function setup(t, { scriptText = ORIGINAL_SCRIPT, storyboard = STORYBOARD, durations = DURATIONS } = {}) {
  const dir = await mkdtemp(join(tmpdir(), 'lwb-chapter-reuse-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const clip = await writeProject(dir, { scriptText, durations, storyboard })
  const assetInfo = await assetInfoFor(clip)
  const old = await compilePlans({
    dir, scriptText, storyboard, assetInfo, buildDir: join(dir, '.plan-old'),
  })
  for (const item of old.plans) await seedChapter(dir, item)
  return { dir, assetInfo, old }
}

/** Rewrite chapter one's second take and pre-mark chapter one as already built. */
async function applyBoundaryShift({ dir, assetInfo, storyboard, scriptText }) {
  await writeFile(join(dir, 'voice', 's102.wav'), tone(LONGER_S102))
  const fresh = await compilePlans({
    dir, scriptText, storyboard, assetInfo, buildDir: join(dir, '.plan-new'),
  })
  // Chapter one's own voice changed, so in production it compiles. Seed its new
  // fingerprint to keep this test focused on chapter two's reuse decision.
  await seedChapter(dir, fresh.plans[0])
  return fresh
}

test('an untouched chapter reuses its old relative plan when the boundary shifts', async (t) => {
  const { dir, assetInfo, old } = await setup(t)
  const fresh = await applyBoundaryShift({ dir, assetInfo, storyboard: STORYBOARD, scriptText: ORIGINAL_SCRIPT })

  assert.equal(old.plans[0].frames, 87)
  assert.equal(old.plans[1].frames, 66)
  assert.equal(fresh.bounds[1].frames, 65, 'fixture must shorten the chapter by exactly one frame')

  const progress = []
  const compiled = await build({ dir, scriptText: ORIGINAL_SCRIPT, storyboard: STORYBOARD, assetInfo, progress })

  assert.equal(compiled.scenes[1].frames, fresh.bounds[1].frames)
  assert.equal(compiled.scenes[1].start, fresh.bounds[1].startFrame)
  assert.equal(compiled.scenes[1].id, old.plans[1].plan.version, 'old chapter fingerprint is reused')
  assert.equal(progress.find((item) => item.chapter === 'h2')?.reused, true)

  const saved = JSON.parse(await readFile(join(dir, 'build', 'h2', 'voice', 'build', 'timeline.json'), 'utf8'))
  assert.deepEqual(saved.lines, old.plans[1].rows, 'cached chapter-relative timing is untouched')
  assert.equal(Math.round(saved.total * FPS), old.plans[1].frames, 'master still has the old frame count')
  const cache = JSON.parse(await readFile(join(dir, 'build', 'h2', 'cache.json'), 'utf8'))
  assert.equal(cache.id, old.plans[1].plan.version)
})

test('a changed shot still recompiles even when the chapter timing is reusable', async (t) => {
  const { dir, assetInfo, old } = await setup(t)
  const changedStoryboard = {
    shots: STORYBOARD.shots.map((shot) => (
      shot.line === 's201' ? { ...shot, dim: 0.2 } : shot
    )),
  }
  const fresh = await applyBoundaryShift({ dir, assetInfo, storyboard: changedStoryboard, scriptText: ORIGINAL_SCRIPT })

  const progress = []
  const compiled = await build({ dir, scriptText: ORIGINAL_SCRIPT, storyboard: changedStoryboard, assetInfo, progress })

  assert.equal(compiled.scenes[1].frames, fresh.bounds[1].frames)
  assert.equal(progress.find((item) => item.chapter === 'h2')?.reused, false)

  // The old relative rows and old frame count are still what buildChapter got;
  // the changed shot is what breaks the full fingerprint.
  const expected = await planChapter({
    episodeDir: dir,
    index: 2,
    rows: old.plans[1].rows,
    frames: old.plans[1].frames,
    shots: fresh.plans[1].shots,
    accent: EPISODE.accent,
    cuts: EPISODE.cuts,
    assetInfo,
  })
  assert.equal(expected.version === old.plans[1].plan.version, false)
  assert.equal(compiled.scenes[1].id, expected.version)
  const cache = JSON.parse(await readFile(join(dir, 'build', 'h2', 'cache.json'), 'utf8'))
  assert.equal(cache.id, expected.version)
})

test('a changed subtitle is not masked by reused timing', async (t) => {
  const { dir, assetInfo, old } = await setup(t)
  const changedScript = ORIGINAL_SCRIPT.replace('[s202] 两组相差 1 秒。', '[s202] 两组相差 1 秒，已复核。')
  const fresh = await applyBoundaryShift({ dir, assetInfo, storyboard: STORYBOARD, scriptText: changedScript })

  const progress = []
  const compiled = await build({ dir, scriptText: changedScript, storyboard: STORYBOARD, assetInfo, progress })

  assert.equal(progress.find((item) => item.chapter === 'h2')?.reused, false)
  assert.notEqual(compiled.scenes[1].id, old.plans[1].plan.version)

  // The changed subtitle means current rows are submitted, not the cached ones.
  const expected = await planChapter({
    episodeDir: dir,
    index: 2,
    rows: fresh.plans[1].rows,
    frames: fresh.plans[1].frames,
    shots: fresh.plans[1].shots,
    accent: EPISODE.accent,
    cuts: EPISODE.cuts,
    assetInfo,
  })
  assert.equal(compiled.scenes[1].id, expected.version)
})

/**
 * Rows on the chapter-relative grid, with knobs for each kind of real change.
 * The preview and production share this decision, so its boundary cases are
 * tested here without rendering a chapter.
 */
function timingRows({ start = 0, wordShift = 0, sub = '两组相差 1 秒。', dur = 1.064 } = {}) {
  return [
    {
      stable_id: 's201',
      sec: 2,
      name: '第二章',
      sub: '第二组使用同一段暗底素材。',
      dur: 0.92,
      file: 'voice/s201.wav',
      cues: [],
      start,
      words: [{ w: '第二组', t: start + 0.1 }, { w: '使用', t: start + 0.4 }],
    },
    {
      stable_id: 's202',
      sec: 2,
      name: '两组之间',
      sub,
      dur,
      file: 'voice/s202.wav',
      cues: [],
      start: start + 0.92,
      words: [{ w: '两组', t: start + 1.0 }, { w: '相差', t: start + 1.2 + wordShift }],
    },
  ]
}

test('shared timing check reuses a one-frame boundary shift', () => {
  // The new boundary lands 4 ms later and the chapter needs one frame less.
  const saved = { rows: timingRows(), frames: 66 }
  const standIn = reusableChapterTiming({
    current: { rows: timingRows({ start: 0.004 }), frames: 65 },
    saved,
  })
  assert.ok(standIn)
  assert.equal(standIn.rows, saved.rows, 'saved relative timing is handed to the fingerprint check')
  assert.equal(standIn.frames, 66, 'saved frame count is used for the fingerprint')
  assert.equal(relativeRowsKey(standIn.rows), relativeRowsKey(timingRows({ start: 0.004 })))
})

test('a later word timing adjustment is not reused', () => {
  const standIn = reusableChapterTiming({
    current: { rows: timingRows({ start: 0.004, wordShift: 0.1 }), frames: 65 },
    saved: { rows: timingRows(), frames: 66 },
  })
  assert.equal(standIn, null)
})

test('a real content change is not reused', () => {
  const standIn = reusableChapterTiming({
    current: { rows: timingRows({ start: 0.004, sub: '两组相差 1 秒，已复核。', dur: 1.2 }), frames: 65 },
    saved: { rows: timingRows(), frames: 66 },
  })
  assert.equal(standIn, null)
})

test('a first-sentence drift beyond one frame is not reused', () => {
  const standIn = reusableChapterTiming({
    current: { rows: timingRows({ start: 0.05 }), frames: 66 },
    saved: { rows: timingRows(), frames: 66 },
  })
  assert.equal(standIn, null)
})

test('a frame-count difference of more than one frame is not reused', () => {
  const standIn = reusableChapterTiming({
    current: { rows: timingRows({ start: 0.004 }), frames: 63 },
    saved: { rows: timingRows(), frames: 66 },
  })
  assert.equal(standIn, null)
})

/**
 * The preview must ask the master's own saved timeline, not rows recomputed
 * from the new chapter boundary. A 4 ms boundary shift is 0.12 frame, so both
 * mappings describe the same content, but only the stored 0.006 s rows hash to
 * the picture already on disk; the recomputed 0.010 s rows do not.
 */
test('the preview reuses a master by its stored 0.006 s rows, not the recomputed 0.010 s rows', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'lwb-preview-reuse-'))
  t.after(() => rm(dir, { recursive: true, force: true }))

  const frames = 66
  const storedRows = timingRows({ start: 0.006 })
  const currentRows = timingRows({ start: 0.01 })
  const shots = [
    { line: 's201', sources: [{ id: 'A' }] },
    { line: 's202', sources: [{ id: 'A' }] },
  ]
  const assetInfo = {
    A: {
      file: 'media/a.mp4',
      title: '演示',
      marks: {},
      autoMarks: {},
      sha256: 'a'.repeat(64),
      kind: 'video',
      width: 320,
      height: 180,
      fps: 30,
      duration: 4,
      size: 1,
      mtimeMs: 0,
    },
  }
  const plan = (rows) => planChapter({
    episodeDir: dir,
    index: 2,
    rows,
    frames,
    shots,
    accent: EPISODE.accent,
    cuts: EPISODE.cuts,
    assetInfo,
  })
  const storedPlan = await plan(storedRows)
  const recomputedPlan = await plan(currentRows)
  assert.notEqual(
    recomputedPlan.version,
    storedPlan.version,
    'the recomputed 0.010 s mapping must not hash to the stored 0.006 s master',
  )

  const work = join(dir, 'build', 'h2')
  await mkdir(join(work, 'voice', 'build'), { recursive: true })
  const picture = Buffer.from('synthetic chapter master')
  await writeFile(join(work, 'master.mp4'), picture)
  await writeFile(join(work, 'master.json'), JSON.stringify({
    id: storedPlan.version,
    sha256: createHash('sha256').update(picture).digest('hex'),
    frames,
  }))
  await writeFile(join(work, 'cache.json'), JSON.stringify({ id: storedPlan.version, cuts: {} }))
  await writeFile(join(work, 'voice', 'build', 'timeline.json'), JSON.stringify({
    total: frames / FPS,
    lines: storedRows,
  }))

  const offset = 3.23
  const absolute = currentRows.map((row) => ({
    ...row,
    start: Math.round((row.start + offset) * 1000) / 1000,
    words: row.words.map((word) => ({ ...word, t: Math.round((word.t + offset) * 1000) / 1000 })),
  }))
  const progress = []
  const reused = await ensureChapterMaster({
    side: 'after',
    chapterIndex: 1,
    project: { dir, episode: EPISODE },
    timeline: { lines: absolute, total: offset + frames / FPS },
    bounds: [{ sec: 2, name: 'h2', start: offset, frames }],
    storyboardShots: shots,
    assetInfo,
    affected: false,
    // The old path recomputed the mapping from the current boundary. It still
    // passes the relative-timing check, but its fingerprint misses the master.
    reuseSource: () => ({ rows: currentRows, frames }),
    freshMasters: undefined,
    workRoot: join(dir, '.preview'),
    progress: (update) => progress.push(update),
  })

  assert.equal(reused.reused, true, 'the stored master must be reused')
  assert.equal(reused.id, storedPlan.version)
  assert.equal(reused.frames, frames)
  assert.equal(reused.master, join(work, 'master.mp4'))
  assert.deepEqual(reused.sounds, storedPlan.sounds, 'reuse returns the probe cues that match the picture')
  assert.deepEqual(progress.map((item) => item.action), ['reuse'])
})
