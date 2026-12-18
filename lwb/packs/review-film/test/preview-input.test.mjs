/**
 * Preview input scope: which chapters and assets a short edit preview touches.
 *
 * A preview only renders the two windows around the edited sentence, so it
 * must not probe or hash the whole episode. The assets it does touch decide
 * whether an old chapter master may be reused, so their digests are verified
 * against the real bytes instead of trusting `build/media.json`'s mtime cache.
 *
 * These tests use synthetic files and pure helpers only. They never render.
 */

import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdir, mkdtemp, rm, stat, utimes, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import {
  loadAssetInfo,
  previewAssetScope,
  previewChapterIndexes,
  previewClipScope,
} from '../engine/edit-preview.mjs'

const sha256 = (buffer) => createHash('sha256').update(buffer).digest('hex')

const ROWS = [
  { stableId: 'a1', chapterIndex: 0 },
  { stableId: 'a2', chapterIndex: 0 },
  { stableId: 'b1', chapterIndex: 1 },
  { stableId: 'c1', chapterIndex: 2 },
]

const BOUNDS = [
  { sec: 1, name: 'h1', startFrame: 0, endFrame: 300 },
  { sec: 2, name: 'h2', startFrame: 300, endFrame: 600 },
  { sec: 3, name: 'h3', startFrame: 600, endFrame: 900 },
]

const MIDDLE_WINDOW = { startFrame: 310, endFrame: 410, start: 10.333, duration: 3.333 }

test('a window selects only the chapters it intersects, half-open', () => {
  assert.deepEqual([...previewChapterIndexes(BOUNDS, MIDDLE_WINDOW)], [1])
  // Exactly on a boundary belongs to the next chapter, never to both.
  assert.deepEqual([...previewChapterIndexes(BOUNDS, { startFrame: 300, endFrame: 300 })], [])
  assert.deepEqual([...previewChapterIndexes(BOUNDS, { startFrame: 300, endFrame: 301 })], [1])
  assert.deepEqual([...previewChapterIndexes(BOUNDS, { startFrame: 0, endFrame: 900 })], [0, 1, 2])
})

test('affected chapters join the scope even when both windows sit elsewhere', () => {
  const indexes = previewChapterIndexes(BOUNDS, MIDDLE_WINDOW, new Set([2]))
  assert.deepEqual([...indexes], [2, 1])
})

test('only assets from the affected and window chapters are named', () => {
  const scope = previewAssetScope({
    beforeShots: [
      { line: 'a1', sources: ['AFF'] },
      { line: 'a2', sources: [{ id: 'AFF-OBJECT' }] },
      { line: 'b1', sources: ['BEFORE-WINDOW'] },
      { line: 'c1', sources: ['OUTSIDE'] },
    ],
    afterShots: [
      { line: 'b1', sources: ['AFTER-WINDOW'] },
      { line: 'c1', sources: ['OUTSIDE'] },
    ],
    beforeRows: ROWS,
    afterRows: ROWS,
    beforeBounds: BOUNDS,
    beforeWindow: MIDDLE_WINDOW,
    afterBounds: BOUNDS,
    afterWindow: MIDDLE_WINDOW,
    affected: new Set([0]),
  })
  assert.deepEqual([...scope.chapters].sort(), [0, 1])
  assert.deepEqual(
    [...scope.aliases].sort(),
    ['AFF', 'AFF-OBJECT', 'AFTER-WINDOW', 'BEFORE-WINDOW'],
  )
  assert.ok(!scope.aliases.has('OUTSIDE'))
})

test('differing before and after windows union their assets', () => {
  const scope = previewAssetScope({
    beforeShots: [
      { line: 'b1', sources: ['BEFORE-WINDOW'] },
      { line: 'c1', sources: ['TAIL-WINDOW'] },
    ],
    afterShots: [{ line: 'c1', sources: ['TAIL-AFTER'] }],
    beforeRows: ROWS,
    afterRows: ROWS,
    beforeBounds: BOUNDS,
    beforeWindow: MIDDLE_WINDOW,
    afterBounds: BOUNDS,
    afterWindow: { startFrame: 610, endFrame: 660, start: 20.333, duration: 1.667 },
    affected: new Set(),
  })
  assert.deepEqual([...scope.chapters].sort(), [1, 2])
  assert.deepEqual([...scope.aliases].sort(), ['BEFORE-WINDOW', 'TAIL-AFTER', 'TAIL-WINDOW'])
})

const LINES = [
  { stable_id: 'a1', start: 0.15, dur: 1.2, sec: 1 },
  { stable_id: 'a2', start: 8.8, dur: 1.2, sec: 1 },
  { stable_id: 'b1', start: 10.5, dur: 1.2, sec: 2 },
  { stable_id: 'c1', start: 20.5, dur: 1.2, sec: 3 },
]

test('the before-clip scope names only the window chapters, shots and audible voices', () => {
  const scope = previewClipScope({
    shots: [
      { line: 'a1', sources: ['AFF'] },
      { line: 'a2', sources: ['A2'] },
      { line: 'b1', sources: [{ id: 'B-WINDOW' }] },
      { line: 'c1', sources: ['OUTSIDE'] },
    ],
    rows: ROWS,
    lines: LINES,
    bounds: BOUNDS,
    window: MIDDLE_WINDOW,
  })
  assert.deepEqual([...scope.chapters], [1])
  assert.deepEqual([...scope.aliases], ['B-WINDOW'])
  // b1 is the only sentence sounding between frames 310 and 410.
  assert.deepEqual([...scope.voices], ['b1'])
})

test('a window on a chapter boundary keeps both chapters and their cross-boundary voice', () => {
  const scope = previewClipScope({
    shots: [
      { line: 'a1', sources: ['A1'] },
      // A shot on the last line of chapter 1 still belongs to that chapter.
      { line: 'a2', sources: ['A2-CROSS-SENTENCE'] },
      { line: 'b1', sources: ['B1'] },
      { line: 'c1', sources: ['OUTSIDE'] },
    ],
    rows: ROWS,
    lines: LINES,
    bounds: BOUNDS,
    window: { startFrame: 290, endFrame: 310, start: 9.667, duration: 0.667 },
  })
  assert.deepEqual([...scope.chapters], [0, 1])
  assert.deepEqual([...scope.aliases].sort(), ['A1', 'A2-CROSS-SENTENCE', 'B1'])
  // a1 ended long ago; a2 is the sentence that is actually audible here.
  assert.deepEqual([...scope.voices], ['a2'])
})

async function mediaFixture(t) {
  const root = await mkdtemp(join(tmpdir(), 'rf-preview-input-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  await mkdir(join(root, 'media'), { recursive: true, mode: 0o700 })
  await mkdir(join(root, 'build'), { recursive: true, mode: 0o700 })
  const file = join(root, 'media', 'a.mp4')
  const original = Buffer.from('asset-original')
  await writeFile(file, original)
  // A whole-millisecond timestamp can be restored exactly, so the mtime cache
  // in media.json really does look current after a same-size rewrite.
  const stamp = new Date('2024-01-01T00:00:00.000Z')
  await utimes(file, stamp, stamp)
  const info = await stat(file)
  const record = {
    file: 'media/a.mp4',
    sha256: sha256(original),
    size: info.size,
    mtimeMs: info.mtimeMs,
  }
  await writeFile(join(root, 'build', 'media.json'), JSON.stringify({ A: record }))
  return {
    root,
    file,
    record,
    stamp,
    project: {
      dir: root,
      assets: { A: { file: 'media/a.mp4', marks: { focus: [0.5, 0.5] } } },
    },
  }
}

async function rewriteKeepingRecord(fixture) {
  await writeFile(fixture.file, Buffer.from('asset-changed!'))
  await utimes(fixture.file, fixture.stamp, fixture.stamp)
  const info = await stat(fixture.file)
  // The lazy mtime rule must genuinely match, or the test would pass for the
  // wrong reason.
  assert.equal(info.size, fixture.record.size)
  assert.equal(info.mtimeMs, fixture.record.mtimeMs)
}

test('a strict asset whose bytes still match reuses the saved analysis without probing', async (t) => {
  const fixture = await mediaFixture(t)
  // The file is not real media: any probe would fail. Resolving proves the
  // strict path re-hashed the bytes and kept the cached analysis.
  const info = await loadAssetInfo(fixture.project, ['A'], undefined, new Set(['A']))
  assert.equal(info.A.sha256, fixture.record.sha256)
  assert.deepEqual(info.A.marks, { focus: [0.5, 0.5] })
})

test('a strict same-size, same-mtime rewrite never passes the stale digest on', async (t) => {
  const fixture = await mediaFixture(t)
  await rewriteKeepingRecord(fixture)
  // media.json still matches name, size and mtime, so the lazy rule would
  // return the old digest. Strict verification must drop it and try to probe;
  // the synthetic bytes are not media, so the preview fails instead of reusing
  // a chapter master that no longer matches the material.
  await assert.rejects(
    loadAssetInfo(fixture.project, ['A'], undefined, new Set(['A'])),
    (error) => error?.code === 'EDIT_PREVIEW_ASSET',
  )
})

test('without strict verification the mtime shortcut is unchanged', async (t) => {
  const fixture = await mediaFixture(t)
  await rewriteKeepingRecord(fixture)
  const info = await loadAssetInfo(fixture.project, ['A'], undefined)
  assert.equal(info.A.sha256, fixture.record.sha256)
})