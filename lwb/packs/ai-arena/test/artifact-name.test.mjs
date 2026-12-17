import test from 'node:test'
import assert from 'node:assert/strict'

import { artifactDownloadName } from '../artifact-name.mjs'

const ID = '2dfb7eef-933e-4bb0-ae7d-de4114bc7952'

test('silent and narrated exports of the same match get different names', () => {
  const silent = artifactDownloadName(ID, { kind: 'video', orientation: 'landscape', withAudio: false }, 'landscape')
  const narrated = artifactDownloadName(ID, { kind: 'video', orientation: 'landscape', withAudio: true }, 'landscape')
  assert.notEqual(silent, narrated)
  assert.match(silent, /-video-landscape-silent\.mp4$/u)
  assert.match(narrated, /-video-landscape-audio\.mp4$/u)
})

test('orientation, kind and seconds-per-move all participate in the name', () => {
  const names = new Set([
    artifactDownloadName(ID, { kind: 'video', orientation: 'landscape', withAudio: false, secondsPerMove: 3 }),
    artifactDownloadName(ID, { kind: 'video', orientation: 'portrait', withAudio: false, secondsPerMove: 3 }),
    artifactDownloadName(ID, { kind: 'video', orientation: 'landscape', withAudio: true, secondsPerMove: 3 }),
    artifactDownloadName(ID, { kind: 'video', orientation: 'landscape', withAudio: false, secondsPerMove: 5 }),
    artifactDownloadName(ID, { kind: 'html', orientation: 'landscape', withAudio: false }),
    artifactDownloadName(ID, { kind: 'html', orientation: 'landscape', withAudio: true }),
  ])
  assert.equal(names.size, 6)
  assert.match(artifactDownloadName(ID, { kind: 'html', orientation: 'landscape', withAudio: true }), /-replay-landscape-audio\.html$/u)
})

test('a missing record still produces a safe, stable name', () => {
  assert.equal(artifactDownloadName('', {}, 'portrait'), 'ai-arena-match-video-portrait-silent.mp4')
})
