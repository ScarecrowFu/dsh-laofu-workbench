/**
 * Frame-range preview planning.
 *
 * A cold edit preview used to render the whole chapter and then cut a short
 * window out of it. HyperFrames 0.10.28 can render a half-open frame range
 * (`--start`/`--end` in seconds, rounded to frames by the CLI), so a window
 * that is clearly smaller than its chapter can skip the rest of the picture.
 *
 * These tests only exercise the pure planning helpers. They never start a
 * render: the real long-film baseline is covered elsewhere, and the point here
 * is that ranges stay half-open, chapter-relative, in bounds, and that a
 * partial preview file can never pass itself off as a full chapter master.
 */

import assert from 'node:assert/strict'
import test from 'node:test'
import {
  chapterMasterFilter,
  chapterRenderArgs,
  previewRangeFor,
  validateChapterFrameRange,
  verifyRangeRawFrames,
} from '../engine/render.mjs'
import {
  locatePreviewSegment,
  previewSourceRange,
} from '../engine/edit-preview.mjs'

const FPS = 30

test('a short window inside a long chapter becomes a chapter-relative half-open range', () => {
  const range = previewRangeFor({
    chapterFrames: 300,
    chapterStartFrame: 90,
    windowStartFrame: 190,
    windowEndFrame: 340,
  })
  assert.deepEqual(range, {
    startFrame: 100,
    endFrame: 250,
    frames: 150,
  })
  // Exactly half is still an obvious saving; one frame more must not range.
  assert.equal(previewRangeFor({
    chapterFrames: 300, chapterStartFrame: 0, windowStartFrame: 0, windowEndFrame: 150,
  }).frames, 150)
  assert.equal(previewRangeFor({
    chapterFrames: 300, chapterStartFrame: 0, windowStartFrame: 0, windowEndFrame: 151,
  }), null)
})

test('a window that covers most of the chapter keeps the whole master', () => {
  assert.equal(previewRangeFor({
    chapterFrames: 300, chapterStartFrame: 0, windowStartFrame: 10, windowEndFrame: 400,
  }), null)
  assert.equal(previewRangeFor({
    chapterFrames: 300, chapterStartFrame: 0, windowStartFrame: 0, windowEndFrame: 300,
  }), null)
})

test('the window is clamped to the chapter but never padded outside it', () => {
  const head = previewRangeFor({
    chapterFrames: 300, chapterStartFrame: 120, windowStartFrame: 0, windowEndFrame: 270,
  })
  assert.deepEqual(head, {
    startFrame: 0,
    endFrame: 150,
    frames: 150,
  })
  const tail = previewRangeFor({
    chapterFrames: 300, chapterStartFrame: 120, windowStartFrame: 300, windowEndFrame: 999,
  })
  assert.deepEqual(tail, {
    startFrame: 180,
    endFrame: 300,
    frames: 120,
  })
  // No overlap is an explicit error, not a silent full-chapter render.
  assert.throws(
    () => previewRangeFor({
      chapterFrames: 300, chapterStartFrame: 0, windowStartFrame: 300, windowEndFrame: 400,
    }),
    (error) => error?.code === 'RENDER_RANGE' && /没有交集|越界/u.test(error.message),
  )
})

test('an explicit frame range must be integral, non-empty and inside the chapter', () => {
  assert.equal(validateChapterFrameRange(null, 300), null)
  assert.deepEqual(
    validateChapterFrameRange({ startFrame: 0, endFrame: 150 }, 300),
    { startFrame: 0, endFrame: 150, frames: 150 },
  )
  for (const bad of [
    { startFrame: -1, endFrame: 10 },
    { startFrame: 10, endFrame: 10 },
    { startFrame: 10, endFrame: 9 },
    { startFrame: 0, endFrame: 301 },
    { startFrame: 0.5, endFrame: 10 },
  ]) {
    assert.throws(
      () => validateChapterFrameRange(bad, 300),
      (error) => error?.code === 'RENDER_RANGE' && /帧/u.test(error.message),
      JSON.stringify(bad),
    )
  }
})

test('HyperFrames renders a range in seconds; a full render keeps the old arguments', () => {
  // Anti-regression: the official chapter render passes exactly these flags and
  // no range at all, so changing the preview cannot change the final film.
  assert.deepEqual(chapterRenderArgs({ output: 'raw.mp4' }), [
    'render', '.', '-o', 'raw.mp4', '-q', 'high', '--fps', '30', '--video-frame-format', 'png',
  ])
  const args = chapterRenderArgs({
    output: 'raw.mp4',
    range: { startFrame: 100, endFrame: 250 },
  })
  assert.deepEqual(args.slice(0, 10), [
    'render', '.', '-o', 'raw.mp4', '-q', 'high', '--fps', '30', '--video-frame-format', 'png',
  ])
  assert.equal(args[10], '--start')
  assert.equal(args[12], '--end')
  // The CLI converts seconds back with Math.round(seconds * fps); both ends
  // must land on the requested frames so the output has 150 frames.
  assert.equal(Math.round(Number(args[11]) * FPS), 100)
  assert.equal(Math.round(Number(args[13]) * FPS), 250)
})

test('a partial preview covers only its own frames and cannot stand in for the chapter', () => {
  const fullSource = { frames: 300 }
  const partialSource = {
    frames: 300,
    range: { startFrame: 100, endFrame: 250 },
  }
  assert.deepEqual(previewSourceRange(fullSource), { startFrame: 0, endFrame: 300 })
  assert.deepEqual(previewSourceRange(partialSource), { startFrame: 100, endFrame: 250 })
  assert.deepEqual(
    locatePreviewSegment({ source: partialSource, segmentStartFrame: 120, segmentEndFrame: 240 }),
    { localStartFrame: 20, frames: 120 },
  )
  // The same file is fine for a full source but not for a window before it.
  assert.deepEqual(
    locatePreviewSegment({ source: fullSource, segmentStartFrame: 100, segmentEndFrame: 250 }),
    { localStartFrame: 100, frames: 150 },
  )
  for (const [start, end] of [[50, 120], [200, 260], [250, 300]]) {
    assert.throws(
      () => locatePreviewSegment({ source: partialSource, segmentStartFrame: start, segmentEndFrame: end }),
      (error) => error?.code === 'EDIT_PREVIEW_RANGE' && /覆盖|无法截取/u.test(error.message),
      `${start}-${end}`,
    )
  }
})

test('a damaged or inverted source range is rejected before cutting', () => {
  for (const source of [
    { frames: 300, range: { startFrame: 200, endFrame: 100 } },
    { frames: 300, range: { startFrame: 0, endFrame: 301 } },
    { frames: 0 },
  ]) {
    assert.throws(
      () => previewSourceRange(source),
      (error) => error?.code === 'EDIT_PREVIEW_RANGE',
      JSON.stringify(source),
    )
  }
})

test('a short range raw is rejected before normalization can pad it', () => {
  const range = { startFrame: 100, endFrame: 250, frames: 150 }
  assert.throws(
    () => verifyRangeRawFrames({ range, rawFrames: 149, expected: 150 }),
    (error) => error?.code === 'RENDER_RANGE_FRAMES' && /149/u.test(error.message) && /150/u.test(error.message),
  )
  assert.throws(
    () => verifyRangeRawFrames({ range, rawFrames: 0, expected: 150 }),
    (error) => error?.code === 'RENDER_RANGE_FRAMES',
  )
  // An unreadable count is missing evidence, not a pass.
  assert.throws(
    () => verifyRangeRawFrames({ range, rawFrames: Number.NaN, expected: 150 }),
    (error) => error?.code === 'RENDER_RANGE_FRAMES',
  )
  // Extra raw frames are trimmed to the requested half-open window later.
  assert.equal(verifyRangeRawFrames({ range, rawFrames: 150, expected: 150 }), 150)
  assert.equal(verifyRangeRawFrames({ range, rawFrames: 151, expected: 150 }), 151)
})

test('only a full chapter keeps the tail-clone padding; a range never pads', () => {
  const full = chapterMasterFilter(null)
  assert.equal(full, 'fps=30,tpad=stop_mode=clone:stop_duration=0.15')
  const range = chapterMasterFilter({ startFrame: 100, endFrame: 250 })
  assert.equal(range, 'fps=30')
  assert.ok(!range.includes('tpad'))
})