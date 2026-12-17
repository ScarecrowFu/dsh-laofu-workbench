import { copyFile, mkdir, readFile, readdir, rm, stat } from 'node:fs/promises'
import { basename, join } from 'node:path'

import { childPath, projectRoot } from './account-review-paths.mjs'

/**
 * The six report files the engine writes. Weekly reports carry their date in
 * the name, so they are resolved by pattern and the newest one wins.
 */
export const REPORT_KINDS = Object.freeze({
  first: { label: '首次复盘', file: '首次复盘.html' },
  overview: { label: '账号总览', file: '账号总览.html' },
  douyin: { label: '平台 · 抖音', file: '平台_抖音.html' },
  bili: { label: '平台 · B站', file: '平台_B站.html' },
  topics: { label: '对标选题', file: '对标选题报告.html' },
  weeklyReview: { label: '全平台周更', pattern: /^全平台账号复盘_\d{8}\.html$/u },
  weeklyPeers: { label: '对标博主周更', pattern: /^对标博主数据分析_\d{8}\.html$/u },
})

const MAX_REPORT_BYTES = 4 * 1024 * 1024
const HISTORY_KEEP = 12

function reportDir(workspacePath) {
  return childPath(projectRoot(workspacePath), '报告')
}

async function newestMatching(dir, pattern) {
  let names
  try {
    names = await readdir(dir)
  } catch (error) {
    if (error?.code === 'ENOENT') return null
    throw error
  }
  const matches = names.filter((name) => pattern.test(name)).sort()
  return matches.length ? join(dir, matches[matches.length - 1]) : null
}

/** The file a kind points at, or null when it has not been generated yet. */
export async function findReportFile(workspacePath, kind) {
  const spec = REPORT_KINDS[kind]
  if (!spec) throw new Error('未知的报告类型。')
  const dir = reportDir(workspacePath)
  if (spec.file) {
    const file = childPath(dir, spec.file)
    try {
      const info = await stat(file)
      return info.isFile() ? file : null
    } catch (error) {
      if (error?.code === 'ENOENT') return null
      throw error
    }
  }
  return newestMatching(dir, spec.pattern)
}

/** What the report tabs show: one row per kind, present or not. */
export async function listReports(workspacePath) {
  const rows = []
  for (const [kind, spec] of Object.entries(REPORT_KINDS)) {
    const file = await findReportFile(workspacePath, kind)
    if (!file) {
      rows.push({ kind, label: spec.label, exists: false, name: null, bytes: 0, updatedAt: null })
      continue
    }
    const info = await stat(file)
    rows.push({
      kind,
      label: spec.label,
      exists: true,
      name: basename(file),
      bytes: info.size,
      updatedAt: info.mtime.toISOString(),
    })
  }
  return rows
}

/**
 * Read one report as text for the page's sandboxed iframe.
 *
 * The report is self-contained and can be 250KB; it is returned as text rather
 * than served from a URL because a pack workspace file has no HTTP address, and
 * a `file://` iframe would inherit a different origin than the workbench.
 */
export async function readReport(workspacePath, kind) {
  const spec = REPORT_KINDS[kind]
  if (!spec) throw new Error('未知的报告类型。')
  const file = await findReportFile(workspacePath, kind)
  if (!file) throw new Error(`${spec.label}还没有生成。先导入项目或生成报告。`)
  const info = await stat(file)
  if (!info.isFile()) throw new Error('报告文件无效。')
  if (info.size > MAX_REPORT_BYTES) throw new Error('报告文件过大，暂不在页面内打开。')
  const html = await readFile(file, 'utf8')
  return {
    kind,
    label: spec.label,
    name: basename(file),
    bytes: info.size,
    updatedAt: info.mtime.toISOString(),
    html,
  }
}

/**
 * Keep what the next build is about to overwrite.
 *
 * Four reports have fixed names, so rebuilding loses the previous version
 * silently. Copy the current files under `报告/历史/<stamp>/` first and keep
 * the most recent twelve stamps. Weekly reports already carry a date, but
 * copying them too keeps one complete set per build.
 */
export async function archiveReports(workspacePath, now = new Date()) {
  const dir = reportDir(workspacePath)
  let names
  try {
    names = (await readdir(dir)).filter((name) => name.endsWith('.html'))
  } catch (error) {
    if (error?.code === 'ENOENT') return null
    throw error
  }
  if (!names.length) return null
  const pad = (value) => String(value).padStart(2, '0')
  const stamp = `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}_${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}`
  const target = join(dir, '历史', stamp)
  await mkdir(target, { recursive: true, mode: 0o700 })
  for (const name of names) await copyFile(join(dir, name), join(target, name))
  const historyRoot = join(dir, '历史')
  const stamps = (await readdir(historyRoot)).sort()
  for (const old of stamps.slice(0, Math.max(0, stamps.length - HISTORY_KEEP))) {
    await rm(join(historyRoot, old), { recursive: true, force: true })
  }
  return stamp
}

/** The most recent archived builds, newest first. */
export async function listReportHistory(workspacePath) {
  const historyRoot = join(reportDir(workspacePath), '历史')
  let stamps
  try {
    stamps = (await readdir(historyRoot)).filter((name) => /^\d{8}_\d{6}$/u.test(name)).sort().reverse()
  } catch (error) {
    if (error?.code === 'ENOENT') return []
    throw error
  }
  const out = []
  for (const stamp of stamps.slice(0, HISTORY_KEEP)) {
    const files = (await readdir(join(historyRoot, stamp))).filter((name) => name.endsWith('.html')).sort()
    out.push({ stamp, files })
  }
  return out
}
