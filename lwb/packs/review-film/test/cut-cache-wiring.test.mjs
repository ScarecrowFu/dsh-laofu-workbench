/**
 * Wiring of the preview cut cache through the real `cutClip` symbol.
 *
 * A tiny executable stand-in for ffmpeg writes a hash of its argv to the last
 * argument. That lets the test count actual cut invocations: the first call
 * must run it, an identical second call must reuse the cached cut without
 * running it, and a changed duration or crop must miss and run it again.
 * Production ffmpeg is not invoked and no browser/render is started.
 */

import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { chmod, mkdtemp, mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { cutClip } from '../engine/scene-compiler.mjs'

const sha = (data) => createHash('sha256').update(data).digest('hex')

async function fakeFfmpeg(root) {
  const script = join(root, 'fake-ffmpeg.mjs')
  const log = join(root, 'ffmpeg-calls.log')
  await writeFile(script, [
    `#!${process.execPath}`,
    "import { appendFileSync, writeFileSync } from 'node:fs'",
    "import { createHash } from 'node:crypto'",
    'const argv = process.argv.slice(2)',
    'appendFileSync(process.env.FAKE_FFMPEG_LOG, JSON.stringify(argv) + "\\n")',
    'const dest = argv.at(-1)',
    'writeFileSync(dest, "fakecut:" + createHash("sha256").update(JSON.stringify(argv)).digest("hex").slice(0, 24))',
    '',
  ].join('\n'))
  await chmod(script, 0o755)
  return { script, log }
}

async function lineCount(path) {
  try {
    const text = await readFile(path, 'utf8')
    return text.trim() ? text.trim().split('\n').length : 0
  } catch { return 0 }
}

test('cutClip reuses a verified cut, re-runs after a changed argument, and never caches a changed source', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'rf-cut-wiring-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const cacheDir = join(root, 'cache')
  const source = join(root, 'media', 'source.mp4')
  await mkdir(join(root, 'media'), { recursive: true })
  const sourceBytes = Buffer.from('source-video-bytes')
  await writeFile(source, sourceBytes)
  const { script, log } = await fakeFfmpeg(root)
  const previousFfmpeg = process.env.LWB_FFMPEG
  const previousLog = process.env.FAKE_FFMPEG_LOG
  process.env.LWB_FFMPEG = script
  process.env.FAKE_FFMPEG_LOG = log
  t.after(() => {
    if (previousFfmpeg === undefined) delete process.env.LWB_FFMPEG
    else process.env.LWB_FFMPEG = previousFfmpeg
    if (previousLog === undefined) delete process.env.FAKE_FFMPEG_LOG
    else process.env.FAKE_FFMPEG_LOG = previousLog
  })

  const info = {
    file: 'media/source.mp4', sha256: sha(sourceBytes), duration: 10, width: 1920, height: 1080,
    kind: 'video', marks: {}, autoMarks: {},
  }
  const src = { id: 'A', in: 2, fit: 'cover' }
  let sequence = 0
  const call = async (overrides = {}) => {
    const dest = join(root, 'work', `cut-${sequence++}.mp4`)
    await mkdir(join(root, 'work'), { recursive: true })
    await cutClip({
      sourcePath: source, info, src, duration: 2, dest, size: [320, 180],
      auto: false, cutCacheDir: cacheDir, ...overrides,
    })
    return dest
  }

  const first = await call()
  assert.equal(await lineCount(log), 1, 'the first cut runs ffmpeg')
  const firstBytes = await readFile(first)

  const second = await call()
  assert.equal(await lineCount(log), 1, 'an identical cut reuses the cache without ffmpeg')
  assert.deepEqual(await readFile(second), firstBytes, 'the reused cut is the same bytes')

  const changedDuration = await call({ duration: 2.5 })
  assert.equal(await lineCount(log), 2, 'a different duration is a new cut')
  assert.notDeepEqual(await readFile(changedDuration), firstBytes)

  const cropped = await call({ src: { ...src, crop: [0, 0, 640, 360] } })
  assert.equal(await lineCount(log), 3, 'a different crop is a new cut')
  assert.notDeepEqual(await readFile(cropped), firstBytes)

  const cachedBefore = (await readdir(join(cacheDir, 'cuts'))).filter((name) => name.endsWith('.mp4')).length
  assert.equal(cachedBefore, 3)

  // Same size, different bytes: the verified source digest no longer matches,
  // so neither the old cut nor a new cache entry may stand for it.
  await writeFile(source, Buffer.from('source-video-BYTES'))
  await call()
  assert.equal(await lineCount(log), 4, 'a changed source cannot reuse the old cut')
  const cachedAfter = (await readdir(join(cacheDir, 'cuts'))).filter((name) => name.endsWith('.mp4')).length
  assert.equal(cachedAfter, cachedBefore, 'a cut from the changed source is not published under the old key')
})
