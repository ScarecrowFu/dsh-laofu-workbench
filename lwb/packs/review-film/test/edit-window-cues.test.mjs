/**
 * Sound cues for a preview window.
 *
 * A long episode only renders masters for the chapters that intersect the
 * preview window. The cue list must therefore read the masters that exist and
 * never assume a chapter outside the window was compiled, while still placing
 * each cue at its absolute time via that chapter's bound start.
 */

import assert from 'node:assert/strict'
import test from 'node:test'
import { chapterWindowCues } from '../engine/edit-preview.mjs'

const BOUNDS = [
  { sec: 1, name: '第一章', start: 0, startFrame: 0, frames: 300 },
  { sec: 2, name: '第二章', start: 12, startFrame: 360, frames: 120 },
  { sec: 3, name: '第三章', start: 28, startFrame: 840, frames: 120 },
]

test('only the middle chapter is in the window: cues shift by its bound start', () => {
  const chapterMasters = new Map([
    [2, { sounds: [[0.5, 'impact'], [2.25, 'riser']] }],
  ])
  assert.deepEqual(
    chapterWindowCues(BOUNDS, chapterMasters),
    [[12.5, 'impact'], [14.25, 'riser']],
  )
})

test('a window master with no cues contributes nothing', () => {
  assert.deepEqual(chapterWindowCues(BOUNDS, new Map([[2, { sounds: [] }]])), [])
  assert.deepEqual(chapterWindowCues(BOUNDS, new Map([[2, {}]])), [])
  assert.deepEqual(chapterWindowCues(BOUNDS, new Map()), [])
})

test('cues follow bound order, then cue order, regardless of master insertion order', () => {
  const chapterMasters = new Map([
    [3, { sounds: [[0.2, 'close']] }],
    [1, { sounds: [[0.1, 'open'], [0.9, 'beat']] }],
  ])
  assert.deepEqual(
    chapterWindowCues(BOUNDS, chapterMasters),
    [[0.1, 'open'], [0.9, 'beat'], [28.2, 'close']],
  )
})