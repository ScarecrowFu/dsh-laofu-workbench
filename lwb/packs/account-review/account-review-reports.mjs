import { readFile, readdir, stat } from 'node:fs/promises'
import { basename, join } from 'node:path'

import { childPath, projectRoot } from './account-review-paths.mjs'

/**
 * The six report files the engine writes. Weekly reports carry their date in
 * the name, so they are resolved by pattern and the newest one wins.
 */
export const REPORT_KINDS = Object.freeze({
  overview: { label: '账号总览', file: '账号总览.html' },
  douyin: { label: '平台 · 抖音', file: '平台_抖音.html' },
  bili: { label: '平台 · B站', file: '平台_B站.html' },
  topics: { label: '对标选题', file: '对标选题报告.html' },
  weeklyReview: { label: '全平台周更', pattern: /^全平台账号复盘_\d{8}\.html$/u },
  weeklyPeers: { label: '对标博主周更', pattern: /^对标博主数据分析_\d{8}\.html$/u },
})

const MAX_REPORT_BYTES = 4 * 1024 * 1024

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
