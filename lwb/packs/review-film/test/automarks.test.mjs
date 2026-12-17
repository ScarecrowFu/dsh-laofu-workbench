import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { autoMarksFor, detectSceneCuts, sampleTimes } from '../engine/automarks.mjs'

const exec = promisify(execFile)

async function video(t) {
  const root = await mkdtemp(join(tmpdir(), 'rf-cuts-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const path = join(root, 'two-scenes.mp4')
  await exec('ffmpeg', [
    '-v', 'error', '-y',
    '-f', 'lavfi', '-i', 'color=c=red:s=320x180:d=2:r=30',
    '-f', 'lavfi', '-i', 'color=c=blue:s=320x180:d=2:r=30',
    '-filter_complex', '[0:v][1:v]concat=n=2:v=1:a=0',
    '-pix_fmt', 'yuv420p', path,
  ])
  return path
}

test('scene detection finds the cut', async (t) => {
  const path = await video(t)
  const cuts = await detectSceneCuts(path)
  assert.ok(cuts.length >= 1)
  assert.ok(cuts.some((time) => Math.abs(time - 2) < 0.2), JSON.stringify(cuts))
})

test('automatic marks name cuts and sample long recordings', async (t) => {
  const path = await video(t)
  const marks = await autoMarksFor(path, { kind: 'video', duration: 4 })
  assert.ok(Object.keys(marks).some((key) => key.startsWith('cut')))
  assert.deepEqual(sampleTimes(30), [5, 10, 15, 20, 25])
  assert.deepEqual(sampleTimes(4), [])
  const long = await autoMarksFor(path, { kind: 'video', duration: 30 })
  assert.ok(Object.keys(long).some((key) => key.startsWith('t')))
})

test('an image has no automatic marks', async () => {
  assert.deepEqual(await autoMarksFor('/does/not/matter.png', { kind: 'image', width: 1, height: 1 }), {})
})