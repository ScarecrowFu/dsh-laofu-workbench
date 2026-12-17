/**
 * One round = one `ego-browser nodejs` process.
 *
 * ego lite is the browser the original scripts already run on, and its contract
 * is its own ("This is not Playwright"): the driver bodies under drivers/ speak
 * that API. A round is a whole driver run; if it does not finish (a large upload
 * outlives the round budget) the next round attaches to the same TaskSpace and
 * the driver's own state detection skips what is already done.
 *
 * Two quirks the original Python wrappers had to work around, kept here:
 *  - `ego-browser nodejs` reads the script from stdin (an open stdin hangs);
 *  - it prints console.log to **stderr**, so stdout alone is always empty.
 */
import { spawn } from 'node:child_process'

/** Default budget for one round. Kept well under ego's own 10-minute ceiling. */
export const DEFAULT_ROUND_MS = 8 * 60_000

export class EgoUnavailableError extends Error {
  constructor(message) {
    super(message)
    this.name = 'EgoUnavailableError'
  }
}

/**
 * Run one ego script to completion, kill it at the deadline, and give back
 * everything it printed (stdout + stderr joined, in arrival order).
 *
 * @param {object} options
 * @param {string} options.command     absolute path to the ego-browser binary
 * @param {string} options.script      the whole script, stdin payload
 * @param {number} [options.timeoutMs]
 * @param {AbortSignal} [options.signal]
 * @param {(line:string)=>void} [options.onLine]
 * @returns {Promise<{code:number|null, output:string, timedOut:boolean, killed:boolean, error?:Error}>}
 */
export function runEgoRound({ command, script, timeoutMs = DEFAULT_ROUND_MS, signal, onLine, cwd }) {
  if (!command) return Promise.reject(new EgoUnavailableError('没有找到 ego-browser：这台电脑还没装 ego lite。'))
  return new Promise((resolve, reject) => {
    let child
    try {
      child = spawn(command, ['nodejs'], { stdio: ['pipe', 'pipe', 'pipe'], cwd, env: process.env })
    } catch (error) {
      reject(error)
      return
    }
    let output = ''
    const carry = { out: '', err: '' }
    let timedOut = false
    let killed = false
    let settled = false
    let timer = null
    let killTimer = null

    const feed = (chunk, key) => {
      const text = String(chunk)
      output += text
      carry[key] += text
      const lines = carry[key].split('\n')
      carry[key] = lines.pop() ?? ''
      for (const line of lines) {
        try { onLine?.(line.replace(/\r$/u, '')) } catch { /* a listener must not break the run */ }
      }
    }
    child.stdout.on('data', (chunk) => feed(chunk, 'out'))
    child.stderr.on('data', (chunk) => feed(chunk, 'err'))

    const kill = () => {
      if (killed || child.exitCode !== null) return
      killed = true
      child.kill('SIGTERM')
      killTimer = setTimeout(() => { try { child.kill('SIGKILL') } catch {} }, 5000)
      killTimer.unref?.()
    }

    const onAbort = () => kill()
    if (signal) {
      if (signal.aborted) kill()
      else signal.addEventListener('abort', onAbort, { once: true })
    }
    if (timeoutMs > 0) {
      timer = setTimeout(() => { timedOut = true; kill() }, timeoutMs)
      timer.unref?.()
    }

    child.on('error', (error) => {
      if (settled) return
      settled = true
      if (timer) clearTimeout(timer)
      if (killTimer) clearTimeout(killTimer)
      signal?.removeEventListener('abort', onAbort)
      reject(error)
    })
    child.stdin.on('error', () => {})
    child.stdin.end(script)

    child.on('close', (code) => {
      if (settled) return
      settled = true
      if (timer) clearTimeout(timer)
      if (killTimer) clearTimeout(killTimer)
      signal?.removeEventListener('abort', onAbort)
      resolve({ code, output, timedOut, killed })
    })
  })
}

/** Run a round when the host has already resolved the ego command. */
export function egoRunner({ status, timeoutMs } = {}) {
  return async function spawnRound({ script, signal, onLine }) {
    const ego = status?.ego
    if (!ego?.available) throw new EgoUnavailableError('没有找到 ego-browser：这台电脑还没装 ego lite。')
    return runEgoRound({ command: ego.command, script, timeoutMs, signal, onLine })
  }
}
