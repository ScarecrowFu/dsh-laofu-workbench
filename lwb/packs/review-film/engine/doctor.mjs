/**
 * What this machine can actually do.
 *
 * The page only needs three answers: can we edit (always yes), can we render
 * (ffmpeg + hyperframes + a browser), and is there room for chapter builds.
 * Missing renderers are reported as warnings until the render milestone lands;
 * an editor that refuses to open because a renderer is absent would be useless.
 */

import { execFile } from 'node:child_process'
import { existsSync } from 'node:fs'
import { readFile, statfs } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { promisify } from 'node:util'

const execFileAsync = promisify(execFile)
const HYPERFRAMES_VERSION = '0.10.28'

async function binaryVersion(command, args = ['-version']) {
  try {
    const { stdout } = await execFileAsync(command, args, { timeout: 5_000, windowsHide: true })
    return { ok: true, value: String(stdout).split(/\r?\n/u)[0]?.trim() ?? '' }
  } catch (error) {
    return { ok: false, error: error?.code === 'ENOENT' ? 'not found' : String(error?.message ?? error) }
  }
}

function candidateHyperframes(packRoot) {
  return [
    process.env.LWB_HYPERFRAMES?.trim(),
    resolve(packRoot, '../../../node_modules/hyperframes/package.json'),
    resolve(process.cwd(), 'node_modules/hyperframes/package.json'),
  ].filter(Boolean)
}

async function hyperframesStatus(packRoot) {
  for (const candidate of candidateHyperframes(packRoot)) {
    const manifestPath = candidate.endsWith('package.json') ? candidate : join(candidate, 'package.json')
    if (!existsSync(manifestPath)) continue
    try {
      const manifest = JSON.parse(await readFile(manifestPath, 'utf8'))
      return {
        ok: manifest.version === HYPERFRAMES_VERSION,
        value: `${manifest.name ?? 'hyperframes'} ${manifest.version}`,
        path: manifestPath,
        mismatch: manifest.version !== HYPERFRAMES_VERSION,
      }
    } catch {
      continue
    }
  }
  return { ok: false, value: '未安装' }
}

function browserCandidates(packRoot) {
  const roots = [resolve(packRoot, '../../../node_modules'), resolve(process.cwd(), 'node_modules')]
  const shells = [
    'chrome-headless-shell/mac-arm64/chrome-headless-shell-mac-arm64/chrome-headless-shell',
    'chrome-headless-shell/mac-x64/chrome-headless-shell-mac-x64/chrome-headless-shell',
    'chrome-headless-shell/linux64/chrome-headless-shell-linux64/chrome-headless-shell',
    'chrome-headless-shell/win64/chrome-headless-shell-win64/chrome-headless-shell.exe',
  ]
  const candidates = []
  const explicit = process.env.HYPERFRAMES_BROWSER_PATH?.trim()
  if (explicit) candidates.push(explicit)
  for (const root of roots) {
    for (const shell of shells) candidates.push(join(root, '.remotion', shell))
  }
  candidates.push('/Applications/Google Chrome.app/Contents/MacOS/Google Chrome')
  candidates.push('/usr/bin/google-chrome', '/usr/bin/chromium')
  return candidates
}

function browserStatus(packRoot) {
  for (const path of browserCandidates(packRoot)) {
    if (existsSync(path)) return { ok: true, value: path }
  }
  return { ok: false, value: '未找到' }
}

async function libraryCount(workspacePath) {
  const path = join(workspacePath, 'data', 'library', 'catalog.json')
  try {
    const catalog = JSON.parse(await readFile(path, 'utf8'))
    return Object.keys(catalog).length
  } catch {
    return 0
  }
}

async function freeBytes(workspacePath) {
  try {
    const info = await statfs(workspacePath)
    return Number(info.bavail) * Number(info.bsize)
  } catch {
    return null
  }
}

export async function runDoctor({ workspacePath, packRoot }) {
  const checks = []
  const nodeMajor = Number(process.versions.node.split('.')[0])
  checks.push({
    id: 'node',
    label: 'Node',
    status: nodeMajor >= 24 ? 'ok' : 'warn',
    value: process.version,
    fix: nodeMajor >= 24 ? null : '桌面发行版要求 Node 24.9 及以上；开发态可先继续。',
  })

  const ffmpegCommand = process.env.LWB_FFMPEG?.trim() || 'ffmpeg'
  const ffmpeg = await binaryVersion(ffmpegCommand)
  checks.push({
    id: 'ffmpeg',
    label: 'ffmpeg',
    status: ffmpeg.ok ? 'ok' : 'warn',
    value: ffmpeg.ok ? ffmpeg.value : `${ffmpegCommand} 不可用`,
    fix: ffmpeg.ok ? null : '安装 FFmpeg 并确认启动工作台的终端能执行 ffmpeg -version，然后重启服务。',
  })

  const ffprobeCommand = process.env.LWB_FFPROBE?.trim() || 'ffprobe'
  const ffprobe = await binaryVersion(ffprobeCommand, ['-version'])
  checks.push({
    id: 'ffprobe',
    label: 'ffprobe',
    status: ffprobe.ok ? 'ok' : 'warn',
    value: ffprobe.ok ? ffprobe.value : `${ffprobeCommand} 不可用`,
    fix: ffprobe.ok ? null : '安装 FFmpeg（含 ffprobe），或用 LWB_FFPROBE 指定绝对路径。',
  })

  const hyperframes = await hyperframesStatus(packRoot)
  checks.push({
    id: 'hyperframes',
    label: 'HyperFrames',
    status: hyperframes.ok ? 'ok' : 'warn',
    value: hyperframes.mismatch ? `${hyperframes.value}（需要 ${HYPERFRAMES_VERSION}）` : hyperframes.value,
    fix: hyperframes.ok ? null : `出片需要 hyperframes ${HYPERFRAMES_VERSION}；它会随工作台依赖一起安装。`,
  })

  const browser = browserStatus(packRoot)
  checks.push({
    id: 'browser',
    label: '渲染浏览器',
    status: browser.ok ? 'ok' : 'warn',
    value: browser.value,
    fix: browser.ok ? null : '出片需要一个 Chrome/Chromium；可设 HYPERFRAMES_BROWSER_PATH 指到可执行文件。',
  })

  const count = await libraryCount(workspacePath)
  checks.push({
    id: 'library',
    label: '素材库',
    status: 'ok',
    value: count === 0 ? '空库' : `${count} 条`,
    fix: count === 0 ? '导入现有素材库后，分镜才能引用历史画面。' : null,
  })

  const bytes = await freeBytes(workspacePath)
  checks.push({
    id: 'disk',
    label: '可用空间',
    status: bytes === null ? 'warn' : bytes > 5 * 1024 ** 3 ? 'ok' : 'warn',
    value: bytes === null ? '未知' : `${(bytes / 1024 ** 3).toFixed(1)} GB`,
    fix: bytes !== null && bytes > 5 * 1024 ** 3 ? null : '逐章渲染会占用较多空间，建议至少留 5 GB。',
  })

  return {
    ok: checks.every((check) => check.status !== 'error'),
    renderReady: ffmpeg.ok && ffprobe.ok && hyperframes.ok && browser.ok,
    checks,
    library: { count },
  }
}