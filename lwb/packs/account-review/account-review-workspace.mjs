import { execFile } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { cp, mkdir, readFile, readdir, rename, rm, stat } from 'node:fs/promises'
import { isAbsolute, join, relative, sep } from 'node:path'
import { promisify } from 'node:util'

import {
  RETAINED_DIR,
  ensureWorkspace,
  projectRoot,
  stateRoot,
} from './account-review-paths.mjs'
import { listReports } from './account-review-reports.mjs'

const exec = promisify(execFile)

/**
 * Path segments that never travel with an import.
 *
 * `归档/` alone is 569MB of old implementations; the probe dumps and debug
 * snapshots are not inputs to any report. A user's own project keeps them, but
 * the pack's copy must not.
 */
const IMPORT_EXCLUDED = new Set([
  '归档', '.workbuddy', '.git', 'node_modules',
  '_探针原始', '_调试快照', '__pycache__', '.DS_Store',
])

async function readJson(file) {
  try {
    return JSON.parse(await readFile(file, 'utf8'))
  } catch (error) {
    if (error?.code === 'ENOENT' || error instanceof SyntaxError) return null
    throw error
  }
}

async function readCsvRows(file) {
  try {
    const text = await readFile(file, 'utf8')
    const lines = text.replace(/^\ufeff/u, '').split(/\r?\n/u).filter((line) => line.length > 0)
    return Math.max(0, lines.length - 1)
  } catch (error) {
    if (error?.code === 'ENOENT') return null
    throw error
  }
}

async function fileInfo(file) {
  try {
    const info = await stat(file)
    return info.isFile() ? { bytes: info.size, updatedAt: info.mtime.toISOString() } : null
  } catch (error) {
    if (error?.code === 'ENOENT') return null
    throw error
  }
}

async function exists(file) {
  try {
    await stat(file)
    return true
  } catch (error) {
    if (error?.code === 'ENOENT') return false
    throw error
  }
}

async function isDirectory(file) {
  try {
    return (await stat(file)).isDirectory()
  } catch (error) {
    if (error?.code === 'ENOENT') return false
    throw error
  }
}

async function isEmptyDirectory(dir) {
  try {
    return (await readdir(dir)).length === 0
  } catch (error) {
    if (error?.code === 'ENOENT') return true
    throw error
  }
}

async function probe(command, args) {
  try {
    const { stdout, stderr } = await exec(command, args, { timeout: 5_000 })
    const version = String(stdout || stderr).trim().split(/\r?\n/u)[0] || null
    return { ok: true, version, error: null }
  } catch (error) {
    const missing = error?.code === 'ENOENT'
    return {
      ok: false,
      version: null,
      error: missing ? '未安装或不在 PATH 中' : String(error?.message || error).slice(0, 200),
    }
  }
}

function collectionState(value) {
  if (!value || typeof value !== 'object') return null
  return {
    采集日: value.采集日 ?? null,
    快照: value.快照 ?? null,
    层: value.层 ?? null,
    声明总数: value.声明总数 ?? null,
    实取条数: value.实取条数 ?? null,
    被守卫拦下: value.被守卫拦下 === true,
    警告: Array.isArray(value.警告) ? value.警告 : [],
  }
}

/**
 * One pack workspace, read-only over the imported project.
 *
 * The imported tree is the user's project: the pack never rewrites its files
 * while reading status. Import is the only write, and it lands in a staging
 * directory first so a failed copy cannot leave a half project behind.
 */
export class AccountReviewWorkspace {
  constructor(workspacePath) {
    this.workspacePath = workspacePath
    this.project = projectRoot(workspacePath)
    this.state = stateRoot(workspacePath)
  }

  async init() {
    await ensureWorkspace(this.workspacePath)
    return this
  }

  async status() {
    const imported = await isDirectory(join(this.project, '数据'))
    const reports = await listReports(this.workspacePath)
    const dependencies = await this.dependencies()
    if (!imported) {
      return {
        imported: false,
        account: null,
        chains: [],
        contract: null,
        reports,
        dependencies,
        updatedAt: null,
      }
    }

    const account = await readJson(join(this.project, '数据/douyin/账号.json'))
    const contract = await readJson(join(this.project, '数据/契约/契约状态.json'))
    const chains = [
      { id: 'douyin-l0', group: '本号', label: '抖音 L0 列表', count: await readCsvRows(join(this.project, '数据/douyin/作品清单.csv')), state: collectionState(await readJson(join(this.project, '数据/douyin/采集状态.json'))) },
      { id: 'douyin-l1', group: '本号', label: '抖音 L1 详情', count: await readCsvRows(join(this.project, '数据/douyin/详情/详情.csv')), state: collectionState(await readJson(join(this.project, '数据/douyin/详情/采集状态.json'))) },
      { id: 'douyin-l2', group: '本号', label: '抖音 L2 评论', count: await readCsvRows(join(this.project, '数据/douyin/评论/评论.csv')), state: collectionState(await readJson(join(this.project, '数据/douyin/评论/采集状态.json'))) },
      { id: 'bili-l0', group: '本号', label: 'B站 L0 列表', count: await readCsvRows(join(this.project, '数据/bili/作品清单.csv')), state: collectionState(await readJson(join(this.project, '数据/bili/采集状态.json'))) },
      { id: 'bili-l1', group: '本号', label: 'B站 L1 详情', count: await readCsvRows(join(this.project, '数据/bili/详情/详情.csv')), state: collectionState(await readJson(join(this.project, '数据/bili/详情/采集状态.json'))) },
      { id: 'bili-l2', group: '本号', label: 'B站 L2 评论', count: await readCsvRows(join(this.project, '数据/bili/评论/评论.csv')), state: collectionState(await readJson(join(this.project, '数据/bili/评论/采集状态.json'))) },
      { id: 'douyin-peers', group: '对标', label: '抖音对标', count: await readCsvRows(join(this.project, '数据/douyin-对标/视频清单.csv')), state: collectionState(await readJson(join(this.project, '数据/douyin-对标/采集状态.json'))) },
      { id: 'bili-peers', group: '对标', label: 'B站对标', count: await readCsvRows(join(this.project, '数据/bili-对标/视频清单.csv')), state: collectionState(await readJson(join(this.project, '数据/bili-对标/采集状态.json'))) },
      { id: 'youtube-peers', group: '对标', label: 'YouTube 对标', count: await readCsvRows(join(this.project, '数据/youtube-对标/视频清单.csv')), state: collectionState(await readJson(join(this.project, '数据/youtube-对标/采集状态.json'))) },
    ]

    const stamps = [
      await fileInfo(join(this.project, '数据/douyin/作品清单.csv')),
      await fileInfo(join(this.project, '数据/douyin/详情/详情.csv')),
      await fileInfo(join(this.project, '数据/契约/契约状态.json')),
      ...reports.filter((report) => report.exists).map((report) => ({ updatedAt: report.updatedAt })),
    ].filter(Boolean).map((entry) => entry.updatedAt).filter(Boolean).sort()

    return {
      imported: true,
      account: account ? {
        nick: account.nick ?? null,
        uniqueId: account.unique_id ?? null,
        follower: account.follower ?? null,
        totalFavorited: account.total_favorited ?? null,
        works: account.n_works ?? null,
        fetchedAt: account.fetched_at ?? null,
      } : null,
      chains,
      contract: contract ? {
        generatedAt: contract.生成时刻 ?? null,
        platforms: contract.平台 ?? null,
        works: contract.合计条数 ?? null,
        contents: contract.合计内容 ?? null,
        warnings: Array.isArray(contract.警告) ? contract.警告 : [],
      } : null,
      reports,
      dependencies,
      updatedAt: stamps.length ? stamps[stamps.length - 1] : null,
    }
  }

  async dependencies() {
    const python = await probe(process.env.LWB_PYTHON || 'python3', ['--version'])
    const ego = await probe('ego-browser', ['--version'])
    return { python, ego }
  }

  /**
   * Copy a user's existing review project into this pack's workspace.
   *
   * `sourcePath` comes from the owner, not from a pack route, so it is allowed
   * to be absolute. Everything under it is copied into a staging directory with
   * archive/debug trees excluded; only a complete copy is promoted to
   * `project/`.
   */
  async importProject({ sourcePath, replace = false } = {}) {
    if (typeof sourcePath !== 'string' || !isAbsolute(sourcePath)) {
      throw new Error('请提供复盘项目的绝对路径。')
    }
    if (!await isDirectory(sourcePath)) throw new Error('找不到这个目录。')
    if (!await isDirectory(join(sourcePath, '配置'))) {
      throw new Error('这个目录不像复盘项目：缺少 配置/。')
    }

    const staging = join(this.workspacePath, `.import-${Date.now()}-${randomUUID().slice(0, 8)}`)
    await mkdir(staging, { recursive: true, mode: 0o700 })
    try {
      await cp(sourcePath, staging, {
        recursive: true,
        filter: (source) => {
          const rel = relative(sourcePath, source)
          return !rel.split(sep).some((part) => IMPORT_EXCLUDED.has(part))
        },
      })
      if (!await isDirectory(join(staging, '配置')) || !await isDirectory(join(staging, '数据'))) {
        throw new Error('导入不完整：复制后缺少 配置/ 或 数据/。')
      }
      if (await exists(this.project)) {
        if (!await isEmptyDirectory(this.project)) {
          if (!replace) throw new Error('已经导入过项目。确认替换后再试。')
          const retained = join(this.state, RETAINED_DIR, `project-${new Date().toISOString().replace(/[:.]/gu, '-')}`)
          await mkdir(join(this.state, RETAINED_DIR), { recursive: true, mode: 0o700 })
          await rename(this.project, retained)
        } else {
          await rm(this.project, { recursive: true, force: true })
        }
      }
      await rename(staging, this.project)
      return await this.status()
    } catch (error) {
      await rm(staging, { recursive: true, force: true }).catch(() => {})
      throw error
    }
  }
}
