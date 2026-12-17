/**
 * Render, mix, and verify a compiled episode.
 *
 * The audio path is the source engine's mix in JS: loop the music with a 4 s
 * cross-fade, duck to `low` while a sentence speaks, blend the registered sound
 * effects, then let ffmpeg's loudnorm/limiter finish. Picture is rendered one
 * chapter at a time and cached by scene id, exactly like the compiler cache.
 */

import { execFile, spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { runCommand, hyperframes } from './scene-compiler.mjs'

const execFileAsync = promisify(execFile)
const PACK_ROOT = dirname(dirname(fileURLToPath(import.meta.url)))
const SR = 48_000

export class RenderError extends Error {
  constructor(message, code = 'RENDER') {
    super(message)
    this.name = 'RenderError'
    this.code = code
  }
}

function ffmpeg() { return process.env.LWB_FFMPEG?.trim() || 'ffmpeg' }
function ffprobe() { return process.env.LWB_FFPROBE?.trim() || 'ffprobe' }

async function sha256(path) {
  const buffer = await readFile(path)
  return createHash('sha256').update(buffer).digest('hex')
}

/** Run a command with binary stdout. */
async function stdioBuffer(command, args, { signal, maxBuffer = 256 * 1024 * 1024 } = {}) {
  const { stdout, stderr } = await execFileAsync(command, args, { encoding: 'buffer', signal, maxBuffer, windowsHide: true })
  return { stdout, stderr }
}

/** Run a command with a Buffer on stdin, returning its buffers. */
function stdioInput(command, args, input, { signal } = {}) {
  return new Promise((resolvePromise, reject) => {
    const child = spawn(command, args, { stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true })
    const out = []
    const err = []
    child.stdout.on('data', (chunk) => out.push(chunk))
    child.stderr.on('data', (chunk) => err.push(chunk))
    // ffmpeg may exit before consuming stdin (bad arguments, missing input);
    // the close handler reports why. Without this listener that becomes an
    // unhandled EPIPE that hides the real error.
    child.stdin.on('error', () => {})
    child.once('error', reject)
    child.once('close', (code) => {
      if (code === 0) resolvePromise({ stdout: Buffer.concat(out), stderr: Buffer.concat(err) })
      else reject(new RenderError(`${command} 失败：${Buffer.concat(err).toString().trim().split('\n').slice(-3).join(' ')}`, 'COMMAND'))
    })
    signal?.addEventListener('abort', () => child.kill('SIGTERM'), { once: true })
    if (input) child.stdin.end(input)
    else child.stdin.end()
  })
}

/** Decode an audio/video source into stereo 48 kHz float32 (interleaved). */
async function decodeAudio(path, { signal } = {}) {
  const { stdout } = await stdioBuffer(ffmpeg(), ['-v', 'error', '-i', path, '-ac', '2', '-ar', String(SR), '-f', 'f32le', '-'], { signal })
  return new Float32Array(stdout.buffer, stdout.byteOffset, stdout.byteLength / 4)
}

async function encodeAudio(samples, path) {
  const input = Buffer.from(samples.buffer, samples.byteOffset, samples.byteLength)
  await stdioInput(ffmpeg(), ['-v', 'error', '-y', '-f', 'f32le', '-ar', String(SR), '-ac', '2', '-i', '-', '-c:a', 'pcm_s16le', path], input)
}

function hann(length) {
  const window = new Float32Array(length)
  for (let i = 0; i < length; i += 1) window[i] = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / Math.max(1, length - 1))
  return window
}

/**
 * Loop the music to the timeline length, duck it under speech, fade it.
 * Returns the stereo sample array written to `film/assets/music.wav`.
 */
export async function makeBgm({ work, total, lines, signal, options = {} }) {
  const gapDb = options.gapDb ?? -27
  const duckDb = options.duckDb ?? -8
  const fadeIn = options.fadeIn ?? 0.25
  const fadeOut = options.fadeOut ?? 2.5
  const musicPath = options.musicPath ?? join(PACK_ROOT, 'resources', 'music.mp3')
  const n = Math.floor(total * SR)
  const x = await decodeAudio(musicPath, { signal })
  const frames = x.length / 2
  const xf = Math.round(4 * SR)
  let out = new Float32Array(x)
  const sourceFrames = frames
  const blend = new Float32Array(xf)
  for (let i = 0; i < xf; i += 1) blend[i] = i / Math.max(1, xf - 1)
  while (out.length / 2 < n + xf) {
    const current = out.length / 2
    const tail = out.subarray((current - xf) * 2)
    const next = new Float32Array(out.length + (sourceFrames - xf) * 2)
    next.set(out, 0)
    for (let i = 0; i < xf; i += 1) {
      for (let c = 0; c < 2; c += 1) {
        const idx = (current - xf + i) * 2 + c
        next[idx] = tail[i * 2 + c] * (1 - blend[i]) + x[i * 2 + c] * blend[i]
      }
    }
    next.set(x.subarray(xf * 2), current * 2)
    out = next
  }
  out = out.subarray(0, n * 2)

  let sum = 0
  for (let i = 0; i < out.length; i += 1) sum += out[i] * out[i]
  const rms = Math.sqrt(sum / Math.max(1, out.length)) + 1e-9
  const gain = 10 ** (gapDb / 20) / rms
  for (let i = 0; i < out.length; i += 1) out[i] *= gain

  // Envelope: 1 → low while any sentence speaks, smoothed at 200 Hz then interpolated.
  const envelope = new Float32Array(n).fill(1)
  const low = 10 ** (duckDb / 20)
  for (const line of lines) {
    const a = Math.max(0, Math.floor((line.start - 0.12) * SR))
    const b = Math.min(n, Math.floor((line.start + line.dur + 0.08) * SR))
    for (let i = a; i < b; i += 1) envelope[i] = low
  }
  const step = SR / 200
  const downLength = Math.ceil(n / step)
  const down = new Float32Array(downLength)
  for (let i = 0; i < downLength; i += 1) down[i] = envelope[Math.min(n - 1, Math.round(i * step))]
  const kernelLength = Math.min(90, downLength)
  const kernel = hann(kernelLength)
  let kernelSum = 0
  for (let i = 0; i < kernelLength; i += 1) kernelSum += kernel[i]
  const smoothed = new Float32Array(downLength)
  for (let i = 0; i < downLength; i += 1) {
    let acc = 0
    const from = i - Math.floor(kernelLength / 2)
    for (let k = 0; k < kernelLength; k += 1) {
      const j = from + k
      if (j >= 0 && j < downLength) acc += down[j] * kernel[k]
    }
    smoothed[i] = acc / kernelSum
  }
  for (let i = 0; i < n; i += 1) {
    const position = i / step
    const lower = Math.floor(position)
    const upper = Math.min(downLength - 1, lower + 1)
    const t = position - lower
    const value = smoothed[lower] * (1 - t) + smoothed[upper] * t
    out[i * 2] *= value
    out[i * 2 + 1] *= value
  }

  const fadeInSamples = Math.min(n, Math.round(fadeIn * SR))
  const fadeOutSamples = Math.min(n, Math.round(fadeOut * SR))
  for (let i = 0; i < fadeInSamples; i += 1) {
    const k = i / Math.max(1, fadeInSamples - 1)
    out[i * 2] *= k
    out[i * 2 + 1] *= k
  }
  for (let i = 0; i < fadeOutSamples; i += 1) {
    const k = 1 - i / Math.max(1, fadeOutSamples - 1)
    const idx = (n - fadeOutSamples + i) * 2
    out[idx] *= k
    out[idx + 1] *= k
  }

  const dest = join(work, 'film', 'assets', 'music.wav')
  await encodeAudio(out, dest)
  return dest
}

/** Blend the registered sound effects (already scaled by the template volumes). */
export async function makeSfx({ work, total, cues, signal }) {
  const config = JSON.parse(await readFile(join(PACK_ROOT, 'templates', 'default.json'), 'utf8'))
  const cfg = config.sfx
  const keep = []
  for (const [time, sound] of [...cues].sort((a, b) => a[0] - b[0])) {
    if (keep.length && time - keep[keep.length - 1][0] < cfg.minGap) {
      const previous = keep[keep.length - 1][1]
      if (cfg.priority.indexOf(sound) < cfg.priority.indexOf(previous)) keep[keep.length - 1] = [time, sound]
    } else {
      keep.push([time, sound])
    }
  }
  const out = new Float32Array(Math.round(total * SR))
  const cache = new Map()
  for (const [time, sound] of keep) {
    let samples = cache.get(sound)
    if (!samples) {
      const { stdout } = await stdioBuffer(ffmpeg(), [
        '-v', 'error', '-i', join(PACK_ROOT, 'resources', 'sfx', `${sound}.wav`),
        '-ac', '1', '-ar', String(SR), '-f', 'f32le', '-',
      ], { signal })
      const raw = new Float32Array(stdout.buffer, stdout.byteOffset, stdout.byteLength / 4)
      const scale = (cfg.volume[sound] ?? 0) * cfg.master
      samples = raw.map((value) => value * scale)
      cache.set(sound, samples)
    }
    const at = Math.round(time * SR)
    for (let i = 0; i < samples.length && at + i < out.length; i += 1) out[at + i] += samples[i]
  }
  const dest = join(work, 'sfx.wav')
  // mono output, mirror to both channels at encode time via a stereo f32 buffer
  const stereo = new Float32Array(out.length * 2)
  for (let i = 0; i < out.length; i += 1) {
    stereo[i * 2] = out[i]
    stereo[i * 2 + 1] = out[i]
  }
  await encodeAudio(stereo, dest)
  return { dest, kept: keep.length, total: cues.length }
}

/**
 * Render all scenes, mix the soundtrack and write `out/成片.mp4`.
 * Returns `{scenes, frames, sha256, audio}`.
 */
export async function renderEpisode({ episodeDir, signal, onProgress }) {
  const buildDir = join(episodeDir, 'build')
  const scenes = JSON.parse(await readFile(join(buildDir, 'scenes.json'), 'utf8'))
  const timeline = JSON.parse(await readFile(join(episodeDir, 'voice', 'build', 'timeline.json'), 'utf8'))
  const outDir = join(episodeDir, 'out')
  await mkdir(outDir, { recursive: true })
  const listing = []
  for (const scene of scenes) {
    signal?.throwIfAborted?.()
    const work = join(buildDir, scene.name)
    const master = join(work, 'master.mp4')
    let state = null
    try { state = JSON.parse(await readFile(join(work, 'master.json'), 'utf8')) } catch { /* no state */ }
    let reuse = Boolean(state && state.id === scene.id && await stat(master).then(() => true, () => false))
    if (reuse) reuse = await sha256(master) === state.sha256
    if (!reuse) {
      onProgress?.({ phase: 'render', chapter: scene.name })
      await mkdir(work, { recursive: true })
      const raw = join(work, 'raw.mp4')
      await hyperframes(['render', '.', '-o', raw, '-q', 'high', '--fps', '30', '--video-frame-format', 'png'], {
        cwd: join(work, 'film'), signal, timeout: 1_800_000,
      })
      await runCommand(ffmpeg(), [
        '-nostdin', '-v', 'error', '-y', '-i', raw, '-an',
        '-vf', 'fps=30,tpad=stop_mode=clone:stop_duration=0.15',
        '-frames:v', String(scene.frames),
        '-c:v', 'libx264', '-crf', '22', '-pix_fmt', 'yuv420p', '-preset', 'medium',
        master,
      ], { signal })
      await rm(raw, { force: true })
      state = { id: scene.id, sha256: await sha256(master) }
      await writeFile(join(work, 'master.json'), JSON.stringify(state, null, 2))
    } else {
      onProgress?.({ phase: 'reuse', chapter: scene.name })
    }
    listing.push(`file '${scene.name}/master.mp4'`)
  }
  await writeFile(join(buildDir, 'concat.txt'), listing.join('\n') + '\n')

  const cues = JSON.parse(await readFile(join(buildDir, 'sounds.json'), 'utf8'))
  onProgress?.({ phase: 'mix' })
  // The mix phase owns a small film folder of its own: music and effects are
  // generated against the whole-episode timeline, not any chapter's copy.
  await mkdir(join(buildDir, 'film', 'assets'), { recursive: true })
  await mkdir(join(buildDir, 'voice', 'build'), { recursive: true })
  await writeFile(join(buildDir, 'voice', 'build', 'timeline.json'), JSON.stringify(timeline))
  await makeBgm({ work: buildDir, total: timeline.total, lines: timeline.lines, signal })
  await makeSfx({ work: buildDir, total: timeline.total, cues, signal })

  const duration = scenes.reduce((sum, scene) => sum + scene.frames, 0) / 30
  const filter = `[1:a][2:a][3:a]amix=inputs=3:weights=0.9 0.9 0.8:normalize=0,loudnorm=I=-14:TP=-2:LRA=11,alimiter=limit=0.71:attack=5:release=50:level=false:latency=true,aresample=48000,apad,atrim=duration=${duration}[a]`
  const temporary = join(buildDir, 'final.mp4')
  await runCommand(ffmpeg(), [
    '-nostdin', '-v', 'error', '-y',
    '-f', 'concat', '-safe', '1', '-i', join(buildDir, 'concat.txt'),
    '-i', join(episodeDir, 'voice', 'build', 'voice_full.wav'),
    '-i', join(buildDir, 'film', 'assets', 'music.wav'),
    '-i', join(buildDir, 'sfx.wav'),
    '-filter_complex', filter,
    '-map', '0:v:0', '-map', '[a]',
    '-c:v', 'copy', '-c:a', 'aac', '-ar', '48000', '-ac', '2', '-b:a', '192k',
    '-movflags', '+faststart', temporary,
  ], { signal, timeout: 900_000 })
  await rename(temporary, join(outDir, '成片.mp4'))
  const result = {
    frames: Math.round(duration * 30),
    sha256: await sha256(join(outDir, '成片.mp4')),
    scenes,
  }
  await writeFile(join(buildDir, 'render.json'), JSON.stringify(result, null, 2))
  return result
}


/** A browser-sized proxy: the master can be far beyond the 80 MiB preview limit. */
export async function makePreview({ episodeDir, signal, onProgress }) {
  const source = join(episodeDir, 'out', '成片.mp4')
  const dest = join(episodeDir, 'out', '审片版.mp4')
  onProgress?.({ phase: 'preview', label: '生成审片版' })
  await runCommand(ffmpeg(), [
    '-nostdin', '-v', 'error', '-y', '-i', source,
    '-vf', 'scale=720:-2',
    '-c:v', 'libx264', '-crf', '30', '-preset', 'veryfast',
    '-c:a', 'aac', '-b:a', '96k', '-movflags', '+faststart',
    dest,
  ], { signal, timeout: 1_800_000 })
  return dest
}
