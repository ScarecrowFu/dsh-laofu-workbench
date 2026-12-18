import { spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { join } from 'node:path'

import { projectRoot } from './account-review-paths.mjs'

const ENGINE_DIR = fileURLToPath(new URL('./engine/', import.meta.url))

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

/** The pack's own export scripts, run from the imported project root. */
export const EXPORTERS = Object.freeze({
  first: 'export_first_review.py',
  facts: 'export_facts.py',
  topics: 'export_topics.py',
})

function runPython(cwd, args, options = {}) {
  const python = options.python || process.env.LWB_PYTHON || 'python3'
  const timeoutMs = options.timeoutMs ?? 120_000
  const signal = options.signal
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
      // Keep __pycache__ out of the pack template / copied project: the report
      // engine is spawned often and the template dir is shipped source, not cache.
      env: { ...process.env, PYTHONIOENCODING: 'utf-8', PYTHONUNBUFFERED: '1', PYTHONDONTWRITEBYTECODE: '1' },
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    const append = (chunk) => {
      output += chunk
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

/**
 * Run the Python report engine inside the imported project.
 *
 * The engine is the only thing that computes the numbers; Node starts it with
 * an argument list (never a shell), pins UTF-8 so Chinese file names survive
 * the pipe on Windows, and returns the combined log for the page to show.
 * Cancellation kills the process so an unload does not leave a writer behind.
 */
export function buildReport(workspacePath, kinds, options = {}) {
  const list = Array.isArray(kinds) ? kinds : [kinds]
  if (list.length === 1 && list[0] === 'first') {
    // The first report reads the contract layer, not platform CSVs. Build the
    // contract first and include every self-account platform that has a real
    // L0 snapshot, so a first review after also collecting Bilibili does not
    // silently drop those rows from the mapping.
    const project = projectRoot(workspacePath)
    const platforms = []
    for (const platform of ['douyin', 'bili']) {
      if (existsSync(join(project, '数据', platform, '采集状态.json'))) platforms.push(platform)
    }
    if (!platforms.length) platforms.push('douyin')
    return runPython(project, ['scripts/契约/build_contract.py', '--platforms', platforms.join(',')], options)
      .then(async (contract) => {
        if (!contract.ok) return contract
        const first = await runExporter(workspacePath, 'first', options)
        return {
          ...first,
          output: `${contract.output}\n${first.output}`.trim(),
          seconds: Number(((contract.seconds || 0) + (first.seconds || 0)).toFixed(2)),
        }
      })
  }
  return runPython(projectRoot(workspacePath), reportArgs(kinds), options)
}

/** Run one of the pack's export scripts (facts / topics) from the project root. */
export function runExporter(workspacePath, name, options = {}) {
  const script = EXPORTERS[name]
  if (!script) throw new Error('未知的导出器。')
  return runPython(projectRoot(workspacePath), [join(ENGINE_DIR, script)], options)
}

/** facts.json + topics.json, in one call; the page and the weekly both use it. */
export async function exportDerived(workspacePath, options = {}) {
  const facts = await runExporter(workspacePath, 'facts', options)
  if (!facts.ok) return facts
  const topics = await runExporter(workspacePath, 'topics', options)
  return {
    ok: topics.ok,
    code: topics.code ?? null,
    output: `${facts.output}\n${topics.output}`.trim(),
    seconds: Number(((facts.seconds || 0) + (topics.seconds || 0)).toFixed(2)),
  }
}
