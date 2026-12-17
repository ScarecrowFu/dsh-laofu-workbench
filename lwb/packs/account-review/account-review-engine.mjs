import { spawn } from 'node:child_process'

import { projectRoot } from './account-review-paths.mjs'

/**
 * Report kinds the page knows, mapped to the engine's own keys.
 *
 * The Python entry point names the weekly reports `review` and `peers`; the
 * page uses names that say what they are. Keeping the translation here means
 * neither side has to know the other's vocabulary.
 */
export const REPORT_COMMANDS = Object.freeze({
  overview: 'overview',
  douyin: 'douyin',
  bili: 'bili',
  topics: 'topics',
  weeklyReview: 'review',
  weeklyPeers: 'peers',
})

export function reportArgs(kinds) {
  const list = Array.isArray(kinds) ? kinds : [kinds]
  const keys = [...new Set(list.map((kind) => REPORT_COMMANDS[kind]).filter(Boolean))]
  if (!keys.length) throw new Error('没有可生成的报告。')
  return ['scripts/报告/build_report.py', '--only', keys.join(',')]
}

/**
 * Run the Python report engine inside the imported project.
 *
 * The engine is the only thing that computes the numbers; Node starts it with
 * an argument list (never a shell), pins UTF-8 so Chinese file names survive
 * the pipe on Windows, and returns the combined log for the page to show.
 * Cancellation kills the process so an unload does not leave a writer behind.
 */
export function buildReport(workspacePath, kinds, options = {}) {
  const python = options.python || process.env.LWB_PYTHON || 'python3'
  const timeoutMs = options.timeoutMs ?? 120_000
  const signal = options.signal
  const cwd = projectRoot(workspacePath)
  const args = reportArgs(kinds)

  return new Promise((resolve) => {
    const startedAt = Date.now()
    let output = ''
    let settled = false
    const finish = (value) => {
      if (settled) return
      settled = true
      resolve({ ...value, seconds: Number(((Date.now() - startedAt) / 1000).toFixed(2)) })
    }
    const child = spawn(python, args, {
      cwd,
      env: { ...process.env, PYTHONIOENCODING: 'utf-8', PYTHONUNBUFFERED: '1' },
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    const append = (chunk) => {
      output += chunk
      // A failing engine can print a traceback; keep the tail the page shows
      // bounded rather than growing without limit.
      if (output.length > 200_000) output = output.slice(-200_000)
    }
    child.stdout.on('data', append)
    child.stderr.on('data', append)
    const timer = setTimeout(() => child.kill('SIGKILL'), timeoutMs)
    const abort = () => child.kill('SIGKILL')
    if (signal) {
      if (signal.aborted) abort()
      else signal.addEventListener('abort', abort, { once: true })
    }
    child.on('error', (error) => {
      clearTimeout(timer)
      finish({ ok: false, code: null, output: `${output}\n${error.message}`.trim() })
    })
    child.on('close', (code) => {
      clearTimeout(timer)
      if (signal) signal.removeEventListener('abort', abort)
      finish({ ok: code === 0, code, output: output.trim() })
    })
  })
}
