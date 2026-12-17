import { spawn } from 'node:child_process'
import { readdir, readFile, stat } from 'node:fs/promises'
import { dirname, join } from 'node:path'

import { projectRoot } from './account-review-paths.mjs'

/**
 * The nine collection chains. Every entry names a script in the imported
 * project and the state file that script rewrites when it finishes.
 */
export const CHAINS = Object.freeze({
  'douyin-l0': { label: '抖音 L0 列表', script: 'skills/douyin-self/l0_list.js', state: '数据/douyin/采集状态.json', timeoutMs: 5 * 60_000 },
  'douyin-l1': { label: '抖音 L1 详情', script: 'skills/douyin-self/l1_detail.js', state: '数据/douyin/详情/采集状态.json', timeoutMs: 30 * 60_000 },
  'douyin-l2': { label: '抖音 L2 评论', script: 'skills/douyin-self/l2_comments.js', state: '数据/douyin/评论/采集状态.json', timeoutMs: 30 * 60_000 },
  'bili-l0': { label: 'B站 L0 列表', script: 'skills/bili-self/l0_list.js', state: '数据/bili/采集状态.json', timeoutMs: 5 * 60_000 },
  'bili-l1': { label: 'B站 L1 详情', script: 'skills/bili-self/l1_detail.js', state: '数据/bili/详情/采集状态.json', timeoutMs: 30 * 60_000 },
  'bili-l2': { label: 'B站 L2 评论', script: 'skills/bili-self/l2_comments.js', state: '数据/bili/评论/采集状态.json', timeoutMs: 30 * 60_000 },
  'douyin-peers': { label: '抖音对标', script: 'skills/douyin-peers/l0_peers.js', state: '数据/douyin-对标/采集状态.json', timeoutMs: 30 * 60_000 },
  'bili-peers': { label: 'B站对标', script: 'skills/bili-peers/l0_peers.js', state: '数据/bili-对标/采集状态.json', timeoutMs: 30 * 60_000 },
  'youtube-peers': { label: 'YouTube 对标', script: 'skills/youtube-peers/l0_peers.js', state: '数据/youtube-对标/采集状态.json', timeoutMs: 40 * 60_000 },
})

/**
 * Read the state file a chain writes. Missing or unreadable is null, not an
 * error. `sinceMs` rejects a state file left over from an earlier run, so a
 * stale guard cannot turn today's failure into a "partial".
 */
export async function readChainState(workspacePath, chainId, options = {}) {
  const spec = CHAINS[chainId]
  if (!spec) return null
  const root = projectRoot(workspacePath)
  const fixed = join(root, spec.state)
  const candidates = [fixed]
  // A guard keeps the fixed-name file untouched and writes its state beside
  // the snapshot instead. Look at the newest snapshots so a guarded run is
  // still visible, while the mtime filter keeps yesterday's guard out.
  try {
    const snapRoot = join(root, dirname(spec.state), '快照')
    const stamps = (await readdir(snapRoot)).sort().slice(-3)
    for (const stamp of stamps) candidates.push(join(snapRoot, stamp, '采集状态.json'))
  } catch { /* no snapshot directory */ }
  let best = null
  for (const file of candidates) {
    try {
      const info = await stat(file)
      if (options.sinceMs && info.mtimeMs < options.sinceMs) continue
      const data = JSON.parse(await readFile(file, 'utf8'))
      if (!best || info.mtimeMs > best.mtimeMs) best = { data, mtimeMs: info.mtimeMs }
    } catch { /* missing or malformed candidate */ }
  }
  return best?.data || null
}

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
