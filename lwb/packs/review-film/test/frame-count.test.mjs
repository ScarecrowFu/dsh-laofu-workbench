/**
 * Exact frame counting used by the preview and render range gates.
 *
 * The cheap paths must return the same count as the decoded count, and a
 * file with no video stream is an error rather than a zero.
 */

import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { promisify } from 'node:util'
import { probeFrameCount } from '../engine/render.mjs'

const execFileAsync = promisify(execFile)
const ffmpeg = process.env.LWB_FFMPEG?.trim() || 'ffmpeg'
const ffprobe = process.env.LWB_FFPROBE?.trim() || 'ffprobe'

async function makeFixture(t) {
  const root = await mkdtemp(join(tmpdir(), 'rf-frame-count-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const mp4 = join(root, 'clip.mp4')
  const mkv = join(root, 'clip.mkv')
  const audio = join(root, 'audio.wav')
  await execFileAsync(ffmpeg, ['-y', '-v', 'error', '-f', 'lavfi', '-i', 'testsrc2=size=160x90:rate=30:duration=1',
    '-frames:v', '30', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', mp4])
  await execFileAsync(ffmpeg, ['-y', '-v', 'error', '-f', 'lavfi', '-i', 'testsrc2=size=160x90:rate=30:duration=1',
    '-frames:v', '30', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', mkv])
  await execFileAsync(ffmpeg, ['-y', '-v', 'error', '-f', 'lavfi', '-i', 'sine=frequency=440:duration=0.2', audio])
  return { root, mp4, mkv, audio }
}

test('the mp4 header count and the fallback agree with the decoded count', async (t) => {
  const f = await makeFixture(t)
  assert.equal(await probeFrameCount(f.mp4), 30)
  // Matroska has no nb_frames header entry, so this exercises a fallback path.
  assert.equal(await probeFrameCount(f.mkv), 30)
  const { stdout } = await execFileAsync(ffprobe, ['-v', 'error', '-select_streams', 'v:0', '-count_frames',
    '-show_entries', 'stream=nb_read_frames', '-of', 'default=nokey=1:noprint_wrappers=1', f.mp4])
  assert.equal(Number(String(stdout).trim()), 30)
})

test('a file without a video stream fails instead of reporting zero frames', async (t) => {
  const f = await makeFixture(t)
  await assert.rejects(probeFrameCount(f.audio), /帧数失败/u)
  await writeFile(join(f.root, 'empty.bin'), '')
  await assert.rejects(probeFrameCount(join(f.root, 'empty.bin')), /帧数失败/u)
})
