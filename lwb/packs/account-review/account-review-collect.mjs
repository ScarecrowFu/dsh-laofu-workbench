import { spawn } from 'node:child_process'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'

import { projectRoot } from './account-review-paths.mjs'

/**
 * The chains this slice can run. Every entry names a script that already
 * exists in the imported project; the pack does not ship a second copy.
 */
export const CHAINS = Object.freeze({
  'douyin-l0': {
    label: '抖音 L0 列表',
    script: 'skills/douyin-self/l0_list.js',
    timeoutMs: 5 * 60_000,
  },
})

/**
 * Replace the hard-coded project root in a collector before it is piped to
 * `ego-browser nodejs`.
 *
 * The collector cannot receive argv or environment variables through ego, so
 * the only portable way to point it at this pack's workspace is to rewrite the
 * one line that defines `ROOT`. A missing line is an error rather than a
 * silently wrong collection.
 */
export function injectRoot(source, root) {
  const pattern = /^const ROOT = .*;$/mu
  if (!pattern.test(source)) throw new Error('采集脚本里找不到 ROOT 定义。')
  return source.replace(pattern, `const ROOT = ${JSON.stringify(root)};`)
}

function killTree(child) {
  try {
    if (process.platform === 'win32') {
      spawn('taskkill', ['/pid', String(child.pid), '/T', '/F'], { stdio: 'ignore' })
    } else {
      process.kill(-child.pid, 'SIGKILL')
    }
  } catch {
    try { child.kill('SIGKILL') } catch { /* already gone */ }
  }
}

/**
 * Run one collector against the owner's signed-in ego browser.
 *
 * The script is passed on stdin because `ego-browser nodejs` has no argv and no
 * environment channel. `detached` is deliberate: a cancelled collection has to
 * take its browser-driving child processes with it, or the next run finds the
 * page budget exhausted.
 */
export function runChain(workspacePath, chainId, options = {}) {
  const spec = CHAINS[chainId]
  if (!spec) throw new Error('未知的采集链路。')
  const root = projectRoot(workspacePath)
  const scriptPath = join(root, spec.script)
  const ego = options.egoCommand || process.env.LWB_EGO_BROWSER || 'ego-browser'
  const timeoutMs = options.timeoutMs ?? spec.timeoutMs

  return new Promise((resolve) => {
    const startedAt = Date.now()
    let output = ''
    let settled = false
    const finish = (value) => {
      if (settled) return
      settled = true
      resolve({ ...value, chain: chainId, seconds: Number(((Date.now() - startedAt) / 1000).toFixed(2)) })
    }
    readFile(scriptPath, 'utf8').then((source) => {
      let script
      try {
        script = injectRoot(source, root)
      } catch (error) {
        finish({ ok: false, code: null, output: error.message })
        return
      }
      const child = spawn(ego, ['nodejs'], {
        cwd: root,
        env: process.env,
        stdio: ['pipe', 'pipe', 'pipe'],
        detached: process.platform !== 'win32',
      })
      const append = (chunk) => {
        const text = String(chunk)
        output = `${output}${text}`.slice(-200_000)
        if (typeof options.onChunk === 'function') options.onChunk(text)
      }
      child.stdout.on('data', append)
      child.stderr.on('data', append)
      child.stdin.on('error', () => {})
      child.stdin.end(script)

      const timer = setTimeout(() => {
        killTree(child)
        finish({ ok: false, code: null, timedOut: true, output: `${output}\n采集超时。`.trim() })
      }, timeoutMs)
      const abort = () => {
        killTree(child)
        finish({ ok: false, code: null, cancelled: true, output: `${output}\n采集已取消。`.trim() })
      }
      if (options.signal) {
        if (options.signal.aborted) abort()
        else options.signal.addEventListener('abort', abort, { once: true })
      }
      child.on('error', (error) => {
        clearTimeout(timer)
        if (options.signal) options.signal.removeEventListener('abort', abort)
        finish({ ok: false, code: null, output: `${output}\n${error.message}`.trim() })
      })
      child.on('close', (code) => {
        clearTimeout(timer)
        if (options.signal) options.signal.removeEventListener('abort', abort)
        finish({ ok: code === 0, code, output: output.trim() })
      })
    }, (error) => {
      finish({ ok: false, code: null, output: `读不到采集脚本：${error.message}` })
    })
  })
}
