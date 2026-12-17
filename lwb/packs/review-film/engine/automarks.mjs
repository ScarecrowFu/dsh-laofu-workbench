/**
 * Automatic marks: candidates the storyboard can start from.
 *
 * The point is not to understand the footage — it is to remove the "you must
 * scrub the whole recording yourself" step. Two kinds are produced:
 *
 * - scene cuts, where the picture changes enough that a new shot is plausible;
 * - uniform samples, so a long screen recording with almost no cuts still has
 *   usable in-points.
 *
 * They live beside human marks, never overwrite them.
 */

import { execFile } from 'node:child_process'
import { promisify } from 'node:util'

const execFileAsync = promisify(execFile)

export class AutoMarkError extends Error {
  constructor(message) {
    super(message)
    this.name = 'AutoMarkError'
  }
}

function ffmpeg() {
  return process.env.LWB_FFMPEG?.trim() || 'ffmpeg'
}

function round(value) {
  return Math.round(value * 100) / 100
}

/** Timestamps where the scene score exceeds `threshold`. Never throws on codec quirks. */
export async function detectSceneCuts(path, { signal, threshold = 0.35, max = 40, timeout = 120_000 } = {}) {
  let stdout = ''
  try {
    ;({ stdout } = await execFileAsync(ffmpeg(), [
      '-hide_banner', '-nostdin', '-i', path,
      '-filter:v', `select='gt(scene,${threshold})',metadata=print:file=-`,
      '-an', '-f', 'null', '-',
    ], { signal, timeout, maxBuffer: 8 * 1024 * 1024, windowsHide: true }))
  } catch (error) {
    // ffmpeg exits non-zero for a truncated file while still printing the cuts
    // it found; keep them rather than dropping every mark on one bad tail.
    stdout = String(error?.stdout ?? '')
    if (!stdout) return []
  }
  const times = []
  for (const match of stdout.matchAll(/pts_time:([0-9]+(?:\.[0-9]+)?)/gu)) {
    const time = Number(match[1])
    if (Number.isFinite(time) && time > 0.05) times.push(time)
  }
  return [...new Set(times.map(round))].sort((left, right) => left - right).slice(0, max)
}

/** Even samples so a recording with no cuts still has candidate in-points. */
export function sampleTimes(duration, { step = 5, max = 40 } = {}) {
  const times = []
  if (!Number.isFinite(duration) || duration <= 0) return times
  if (duration < step * 2) return times
  for (let time = step; time < duration - 0.5 && times.length < max; time += step) times.push(round(time))
  return times
}

/**
 * Marks for one asset: `cut01…` from scene cuts and `t05…` from samples.
 * Values are seconds; keys are stable and human-readable in the storyboard.
 */
export async function autoMarksFor(path, info, options = {}) {
  if (!info || info.kind !== 'video' || !(info.duration > 0)) return {}
  const marks = {}
  const cuts = await detectSceneCuts(path, options).catch(() => [])
  cuts.forEach((time, index) => {
    marks[`cut${String(index + 1).padStart(2, '0')}`] = time
  })
  for (const time of sampleTimes(info.duration, options)) {
    const nearCut = cuts.some((cut) => Math.abs(cut - time) < 0.6)
    if (nearCut) continue
    marks[`t${String(Math.round(time)).padStart(2, '0')}`] = time
  }
  return Object.fromEntries(Object.entries(marks).slice(0, options.max ?? 40))
}