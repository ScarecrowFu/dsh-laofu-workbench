/**
 * Repeat-preview cache: one verified pre-edit clip per episode.
 *
 * These tests use synthetic files only and never render or call the project
 * engine. `withBeforeClip` hashes the real fixture bytes, so a same-size,
 * same-mtime rewrite is the important "media.json would have said unchanged"
 * case.
 */

import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { cp, mkdir, mkdtemp, readFile, readdir, rm, stat, symlink, utimes, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { withBeforeClip } from '../engine/preview-cache.mjs'

async function setup(t) {
  const root = await mkdtemp(join(tmpdir(), 'rf-preview-cache-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const projectDir = join(root, 'episode')
  await mkdir(join(projectDir, 'voice'), { recursive: true, mode: 0o700 })
  await mkdir(join(projectDir, 'media'), { recursive: true, mode: 0o700 })
  await mkdir(join(projectDir, 'custom'), { recursive: true, mode: 0o700 })
  await writeFile(join(projectDir, 'voice', 'a.wav'), Buffer.from('voice-original'))
  await writeFile(join(projectDir, 'media', 'a.mp4'), Buffer.from('asset-original'))
  await writeFile(join(projectDir, 'custom', 'h1.html'), '<html>original</html>')
  return {
    root,
    projectDir,
    project: {
      dir: projectDir,
      episode: { id: 'episode-1', revision: 3, accent: '#5B7CFA', tail: 1, cuts: {}, pronounce: {} },
      script: '### 第一章\n[a] 原句\n',
      facts: { values: {} },
      assets: { A: { file: 'media/a.mp4', title: 'A', marks: {} } },
      storyboard: { shots: [] },
      lineIds: { a: 'a' },
    },
    timeline: {
      total: 2,
      lines: [{
        stable_id: 'a', start: 0.15, dur: 1.2, sub: '原句', words: [{ t: 0.15, w: '原' }],
        cues: [], sec: 1, name: '第一章', file: 'a.wav',
      }],
    },
    bounds: [{ sec: 1, name: 'h1', startFrame: 0, endFrame: 60, frames: 60, start: 0, end: 2, first: 'a', last: 'a' }],
    window: { startFrame: 0, endFrame: 60, start: 0, duration: 2 },
    storyboardShots: [{ line: 'a', layout: '全屏', sources: ['A'] }],
    // Deliberately not the real digest: the cache must read the file itself.
    assetInfo: { A: { file: 'media/a.mp4', sha256: 'stale-media-json-digest', marks: {} } },
    cacheDir: join(root, 'cache'),
    sequence: 0,
  }
}

async function preview(fixture, overrides = {}) {
  const window = overrides.window ?? fixture.window
  const dir = join(fixture.root, `out-${fixture.sequence++}`)
  await mkdir(dir, { recursive: true, mode: 0o700 })
  const events = []
  let rendered = 0
  const render = overrides.render ?? (async () => {
    rendered += 1
    await writeFile(join(dir, 'before.mp4'), Buffer.from(`rendered-clip-${rendered}`))
    return { start: window.start, duration: window.duration, marker: 'rendered' }
  })
  const { render: _render, ...rest } = overrides
  const result = await withBeforeClip({
    cacheDir: fixture.cacheDir,
    project: fixture.project,
    timeline: fixture.timeline,
    bounds: fixture.bounds,
    window,
    storyboardShots: fixture.storyboardShots,
    assetInfo: fixture.assetInfo,
    outputDir: dir,
    progress: (event) => events.push(event),
    render,
    ...rest,
  })
  return { dir, result, events, rendered: () => rendered }
}

/** Two chapters: the default window only renders chapter 1 and voices `a`. */
async function twoChapterFixture(t) {
  const fixture = await setup(t)
  await writeFile(join(fixture.projectDir, 'voice', 'b.wav'), Buffer.from('voice-b-original'))
  await writeFile(join(fixture.projectDir, 'media', 'b.mp4'), Buffer.from('asset-b-original'))
  await writeFile(join(fixture.projectDir, 'custom', 'h2.html'), '<html>b-original</html>')
  fixture.project.assets.B = { file: 'media/b.mp4', title: 'B', marks: {} }
  fixture.timeline.lines.push({
    stable_id: 'b', start: 2.15, dur: 1.2, sub: '次句', words: [], cues: [], sec: 2, name: '第二章', file: 'b.wav',
  })
  fixture.timeline.total = 4
  fixture.bounds.push({
    sec: 2, name: 'h2', startFrame: 60, endFrame: 120, frames: 60, start: 2, end: 4, first: 'b', last: 'b',
  })
  fixture.storyboardShots.push({ line: 'b', layout: '全屏', sources: ['B'] })
  return fixture
}

const FIRST_CHAPTER_SCOPE = {
  chapters: new Set([0]),
  aliases: new Set(['A']),
  voices: new Set(['a']),
}

test('without cacheDir the closure runs directly and no cache is written', async (t) => {
  const fixture = await setup(t)
  const run = await preview(fixture, { cacheDir: undefined })
  assert.equal(run.rendered(), 1)
  assert.deepEqual(run.events, [])
  assert.equal(run.result.marker, 'rendered')
  await assert.rejects(stat(fixture.cacheDir), { code: 'ENOENT' })
})

test('a miss renders and stores one entry; the repeat preview reuses it', async (t) => {
  const fixture = await setup(t)
  const first = await preview(fixture)
  assert.equal(first.rendered(), 1)
  assert.deepEqual(first.events, [{ phase: 'before-cache', hit: false }])
  const firstBytes = await readFile(join(first.dir, 'before.mp4'))
  assert.deepEqual([...await readdir(fixture.cacheDir)].sort(), ['before.json', 'before.mp4'])

  const second = await preview(fixture)
  assert.equal(second.rendered(), 0)
  assert.deepEqual(second.events, [{ phase: 'before-cache', hit: true }])
  assert.deepEqual(second.result, { start: 0, duration: 2 })
  assert.deepEqual(await readFile(join(second.dir, 'before.mp4')), firstBytes)
})

test('a cache hit reports the voice digests its key was built from', async (t) => {
  const fixture = await setup(t)
  await preview(fixture)
  const evidence = new Map()
  const second = await preview(fixture, { voiceEvidence: evidence })
  assert.equal(second.rendered(), 0)
  const expected = createHash('sha256')
    .update(await readFile(join(fixture.projectDir, 'voice', 'a.wav')))
    .digest('hex')
  assert.deepEqual([...evidence], [['a', expected]])
})

test('a cache miss leaves voice evidence to the renderer that read the buffers', async (t) => {
  const fixture = await setup(t)
  const evidence = new Map()
  const run = await preview(fixture, { voiceEvidence: evidence })
  assert.equal(run.rendered(), 1)
  assert.equal(evidence.size, 0)
})

test('a cache clip swapped after its metadata no longer reaches the output', async (t) => {
  const fixture = await setup(t)
  await preview(fixture)
  const clipPath = join(fixture.cacheDir, 'before.mp4')
  const cached = await readFile(clipPath)
  const forged = Buffer.from(cached)
  forged[forged.length - 1] ^= 0xff
  assert.equal(forged.length, cached.length)
  await writeFile(clipPath, forged)
  const evidence = new Map()
  const second = await preview(fixture, { voiceEvidence: evidence })
  assert.equal(second.rendered(), 1, 'the copy that is checked must be the one renamed')
  assert.deepEqual(await readFile(join(second.dir, 'before.mp4')), Buffer.from('rendered-clip-1'))
  assert.equal(evidence.size, 0)
})

test('an asset rewritten with the same size and mtime still misses', async (t) => {
  // The real bytes decide with or without an explicit scope; the scoped path
  // must not trade that check for the lazy `assetInfo` digest.
  for (const scope of [undefined, FIRST_CHAPTER_SCOPE]) {
    const fixture = await setup(t)
    const overrides = scope ? { scope } : {}
    await preview(fixture, overrides)
    const file = join(fixture.projectDir, 'media', 'a.mp4')
    const info = await stat(file)
    assert.equal(Buffer.byteLength('asset-changed!'), info.size)
    await writeFile(file, Buffer.from('asset-changed!'))
    await utimes(file, info.atime, info.mtime)
    const second = await preview(fixture, overrides)
    assert.equal(second.rendered(), 1, scope ? 'scoped' : 'unscoped')
    assert.deepEqual(second.events, [{ phase: 'before-cache', hit: false }])
  }
})

test('a changed voice, storyboard, custom chapter or window misses', async (t) => {
  for (const change of ['voice', 'storyboard', 'custom', 'window']) {
    const fixture = await setup(t)
    await preview(fixture)
    let overrides = {}
    if (change === 'voice') {
      await writeFile(join(fixture.projectDir, 'voice', 'a.wav'), Buffer.from('voice-changed!'))
    } else if (change === 'storyboard') {
      overrides = { storyboardShots: [{ line: 'a', layout: '全屏', sources: ['A'], off: 0.4 }] }
    } else if (change === 'custom') {
      await writeFile(join(fixture.projectDir, 'custom', 'h1.html'), '<html>changed</html>')
    } else {
      overrides = { window: { startFrame: 0, endFrame: 30, start: 0, duration: 1 } }
    }
    const second = await preview(fixture, overrides)
    assert.equal(second.rendered(), 1, `${change} should miss`)
  }
})

test('a scoped clip ignores media outside its window but still catches in-window changes', async (t) => {
  const fixture = await twoChapterFixture(t)
  const first = await preview(fixture, { scope: FIRST_CHAPTER_SCOPE })
  assert.equal(first.rendered(), 1)

  // Chapter 2's asset, voice and custom template never reach this window.
  await writeFile(join(fixture.projectDir, 'media', 'b.mp4'), Buffer.from('asset-b-changed'))
  await writeFile(join(fixture.projectDir, 'voice', 'b.wav'), Buffer.from('voice-b-changed'))
  await writeFile(join(fixture.projectDir, 'custom', 'h2.html'), '<html>changed</html>')
  const second = await preview(fixture, { scope: FIRST_CHAPTER_SCOPE })
  assert.equal(second.rendered(), 0, 'out-of-window inputs must not invalidate the clip')
  assert.deepEqual(second.events, [{ phase: 'before-cache', hit: true }])

  for (const change of ['asset', 'voice', 'custom']) {
    const fresh = await twoChapterFixture(t)
    await preview(fresh, { scope: FIRST_CHAPTER_SCOPE })
    if (change === 'asset') {
      await writeFile(join(fresh.projectDir, 'media', 'a.mp4'), Buffer.from('asset-a-changed'))
    } else if (change === 'voice') {
      await writeFile(join(fresh.projectDir, 'voice', 'a.wav'), Buffer.from('voice-a-changed'))
    } else {
      await writeFile(join(fresh.projectDir, 'custom', 'h1.html'), '<html>changed</html>')
    }
    const next = await preview(fresh, { scope: FIRST_CHAPTER_SCOPE })
    assert.equal(next.rendered(), 1, `${change} inside the window must miss`)
  }
})

test('without a scope the whole episode still decides the key', async (t) => {
  const fixture = await twoChapterFixture(t)
  await preview(fixture)
  await writeFile(join(fixture.projectDir, 'voice', 'b.wav'), Buffer.from('voice-b-changed'))
  const second = await preview(fixture)
  assert.equal(second.rendered(), 1, 'an unscoped key must hash every voice')
})

test('a partial scope hashes the input classes it does not name', async (t) => {
  const fixture = await twoChapterFixture(t)
  const partial = { chapters: new Set([0]), aliases: new Set(['A']) }
  await preview(fixture, { scope: partial })
  await writeFile(join(fixture.projectDir, 'voice', 'b.wav'), Buffer.from('voice-b-changed'))
  const second = await preview(fixture, { scope: partial })
  assert.equal(second.rendered(), 1, 'omitted voices must be hashed conservatively')
})

test('a scoped key still covers the whole timeline and storyboard', async (t) => {
  const fixture = await twoChapterFixture(t)
  await preview(fixture, { scope: FIRST_CHAPTER_SCOPE })
  const movedTimeline = {
    ...fixture.timeline,
    lines: fixture.timeline.lines.map((line) => (
      line.stable_id === 'b' ? { ...line, start: line.start + 0.1 } : line
    )),
  }
  const moved = await preview(fixture, { scope: FIRST_CHAPTER_SCOPE, timeline: movedTimeline })
  assert.equal(moved.rendered(), 1, 'an out-of-window line timing change must miss')

  const another = await twoChapterFixture(t)
  await preview(another, { scope: FIRST_CHAPTER_SCOPE })
  const changedShots = another.storyboardShots.map((shot) => (
    shot.line === 'b' ? { ...shot, off: 0.2 } : shot
  ))
  const reshaped = await preview(another, { scope: FIRST_CHAPTER_SCOPE, storyboardShots: changedShots })
  assert.equal(reshaped.rendered(), 1, 'an out-of-window shot change must miss')
})

test('a corrupted clip or metadata file is a miss, not a failure', async (t) => {
  for (const change of ['clip', 'metadata']) {
    const fixture = await setup(t)
    const first = await preview(fixture)
    if (change === 'clip') {
      const cached = await readFile(join(fixture.cacheDir, 'before.mp4'))
      cached[0] ^= 0xff
      await writeFile(join(fixture.cacheDir, 'before.mp4'), cached)
    } else {
      await writeFile(join(fixture.cacheDir, 'before.json'), '{not json')
    }
    assert.ok(first.rendered())
    const second = await preview(fixture)
    assert.equal(second.rendered(), 1, `${change} corruption should miss`)
    assert.deepEqual(second.events, [{ phase: 'before-cache', hit: false }])
  }
})

test('symlinked cache files and cache directories are never reused', async (t) => {
  const linkedClip = await setup(t)
  const first = await preview(linkedClip)
  const poison = join(linkedClip.root, 'poison.mp4')
  await writeFile(poison, await readFile(join(linkedClip.cacheDir, 'before.mp4')))
  await rm(join(linkedClip.cacheDir, 'before.mp4'))
  await symlink(poison, join(linkedClip.cacheDir, 'before.mp4'))
  assert.ok(first.rendered())
  const second = await preview(linkedClip)
  assert.equal(second.rendered(), 1)

  const linkedDir = await setup(t)
  const target = join(linkedDir.root, 'cache-target')
  await mkdir(target)
  await symlink(target, linkedDir.cacheDir)
  const third = await preview(linkedDir)
  assert.equal(third.rendered(), 1)
  assert.deepEqual(await readdir(target), [])
})

test('an unusable cacheDir degrades to rendering and keeps the result', async (t) => {
  const fixture = await setup(t)
  await writeFile(fixture.cacheDir, 'not a directory')
  const run = await preview(fixture)
  assert.equal(run.rendered(), 1)
  assert.equal(run.result.marker, 'rendered')
  assert.deepEqual(run.events, [{ phase: 'before-cache', hit: false }])
})

test('a root or home cacheDir is never written', async (t) => {
  const fixture = await setup(t)
  for (const cacheDir of ['/', process.env.HOME]) {
    if (!cacheDir) continue
    const run = await preview(fixture, { cacheDir })
    assert.equal(run.rendered(), 1)
    assert.deepEqual(run.events, [])
  }
})

test('another project never reuses this cache even with identical bytes', async (t) => {
  const fixture = await setup(t)
  await preview(fixture)
  const twinDir = join(fixture.root, 'episode-2')
  await cp(fixture.projectDir, twinDir, { recursive: true })
  const twin = {
    ...fixture.project,
    dir: twinDir,
    episode: { ...fixture.project.episode, id: 'episode-2' },
  }
  const second = await preview(fixture, { project: twin })
  assert.equal(second.rendered(), 1)
})

test('an aborted signal cancels before rendering and never writes a cache', async (t) => {
  const fixture = await setup(t)
  const controller = new AbortController()
  controller.abort()
  let rendered = 0
  await assert.rejects(withBeforeClip({
    ...fixture,
    outputDir: join(fixture.root, 'aborted'),
    signal: controller.signal,
    render: async () => { rendered += 1 },
  }), (error) => error?.name === 'AbortError' || error?.code === 'ABORT_ERR')
  assert.equal(rendered, 0)
  await assert.rejects(stat(fixture.cacheDir), { code: 'ENOENT' })
})