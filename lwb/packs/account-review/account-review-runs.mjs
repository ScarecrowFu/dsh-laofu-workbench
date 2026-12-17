import { randomUUID } from 'node:crypto'
import { appendFile, mkdir, readFile, readdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'

import { writeJsonAtomic } from '../../pack-sdk/store.mjs'
import { stateRoot } from './account-review-paths.mjs'
import { CHAINS, readChainState, runChain } from './account-review-collect.mjs'

const MAX_LOG_BYTES = 200_000
const TAIL_BYTES = 8_000

function tail(text, limit = TAIL_BYTES) {
  const value = String(text || '')
  return value.length > limit ? value.slice(-limit) : value
}

/**
 * Collection runs, one at a time.
 *
 * A run is a durable record on disk plus a live child process. The record is
 * written before the process starts and again when it settles, so a host
 * restart turns a stale `running` row into `interrupted` instead of pretending
 * the collection succeeded. Only one run may be active: the collector writes
 * fixed-name files, and two writers would race.
 */
export class AccountReviewRuns {
  constructor({ workspacePath, scope, collect = runChain, now = () => new Date() }) {
    this.workspacePath = workspacePath
    this.scope = scope
    this.collect = collect
    this.now = now
    this.dir = join(stateRoot(workspacePath), 'runs')
    this.records = new Map()
    this.activeRun = null
    this.controller = null
    this.waiters = new Map()
    this.logChains = new Map()
  }

  async init() {
    await mkdir(this.dir, { recursive: true, mode: 0o700 })
    await this.load()
    return this
  }

  async load() {
    let names
    try {
      names = await readdir(this.dir)
    } catch (error) {
      if (error?.code === 'ENOENT') return
      throw error
    }
    for (const name of names.filter((entry) => entry.endsWith('.json'))) {
      let record
      try {
        record = JSON.parse(await readFile(join(this.dir, name), 'utf8'))
      } catch {
        continue
      }
      if (!record?.id || !record?.chain) continue
      record.output = await readFile(join(this.dir, `${record.id}.log`), 'utf8').catch(() => '')
      if (record.status === 'running') {
        record.status = 'interrupted'
        record.endedAt = this.now().toISOString()
        await this.save(record)
      }
      this.records.set(record.id, record)
    }
  }

  list() {
    return [...this.records.values()]
      .sort((left, right) => String(right.startedAt).localeCompare(String(left.startedAt)))
      .map((record) => this.public(record))
  }

  get(id) {
    return this.records.get(id) || null
  }

  active() {
    return this.activeRun ? this.public(this.activeRun) : null
  }

  public(record) {
    if (!record) return null
    const seconds = record.endedAt && record.startedAt
      ? Math.max(0, Math.round((Date.parse(record.endedAt) - Date.parse(record.startedAt)) / 1000))
      : null
    return {
      id: record.id,
      chain: record.chain,
      label: record.label,
      status: record.status,
      startedAt: record.startedAt,
      endedAt: record.endedAt,
      seconds,
      exitCode: record.exitCode,
      error: record.error,
      outputTail: tail(record.output),
      guarded: record.guarded === true,
      warnings: Array.isArray(record.warnings) ? record.warnings : [],
    }
  }

  async start(chainId, options = {}) {
    if (this.activeRun) throw new Error('已有采集在运行，等它结束再试。')
    const spec = CHAINS[chainId]
    if (!spec) throw new Error('未知的采集链路。')
    const record = {
      id: randomUUID(),
      chain: chainId,
      label: spec.label,
      status: 'running',
      startedAt: this.now().toISOString(),
      endedAt: null,
      exitCode: null,
      error: null,
      output: '',
    }
    this.records.set(record.id, record)
    this.activeRun = record
    this.controller = new AbortController()
    await writeFile(join(this.dir, `${record.id}.log`), '', 'utf8')
    await this.save(record)
    this.scope.background(this._run(record, options).catch(() => {}))
    return this.public(record)
  }

  /**
   * Resolve when one run settles. `start` returns immediately for the page;
   * the weekly orchestrator needs to wait for each stage before the next.
   */
  waitFor(id) {
    const record = this.get(id)
    if (!record) return Promise.resolve(null)
    if (record.status !== 'running') return Promise.resolve(this.public(record))
    if (!this.waiters.has(id)) {
      let resolve
      const promise = new Promise((done) => { resolve = done })
      this.waiters.set(id, { promise, resolve })
    }
    return this.waiters.get(id).promise.then(() => this.public(this.get(id)))
  }

  async _run(record, options) {
    try {
      const result = await this.collect(this.workspacePath, record.chain, {
        egoCommand: options.egoCommand,
        signal: this.controller.signal,
        onChunk: (chunk) => {
          record.output = `${record.output}${chunk}`.slice(-MAX_LOG_BYTES)
          const path = join(this.dir, `${record.id}.log`)
          const previous = this.logChains.get(record.id) || Promise.resolve()
          this.logChains.set(record.id, previous.then(() => appendFile(path, chunk)).catch(() => {}))
        },
      })
      record.exitCode = result.code ?? null
      record.output = result.output || record.output
      if (result.timedOut) record.error = '采集超时。'
      else if (result.error) record.error = String(result.error).slice(0, 1_000)
      // A non-zero exit is not automatically a failure: the collector exits 2
      // when a guard kept the old fixed-name file. Read the state file it just
      // wrote (not one left from an earlier run) and call that `partial`.
      const state = await readChainState(this.workspacePath, record.chain, {
        sinceMs: Date.parse(record.startedAt),
      })
      record.warnings = Array.isArray(state?.警告) ? state.警告 : []
      record.guarded = state?.被守卫拦下 === true
      const declared = Number(state?.声明总数)
      const actual = Number(state?.实取条数)
      const incomplete = state?.是否取全 === false
        || (Number.isFinite(declared) && declared > 0 && Number.isFinite(actual) && actual < declared)
      if (record.guarded) {
        record.status = 'partial'
        record.error = '本次条数异常，被守卫拦下；固定名文件保留旧数据，快照已留档。'
      } else if (incomplete) {
        record.status = 'partial'
        record.error = `本次只采到 ${actual}/${declared} 条，页面可能没有加载完整；请重试。`
      } else {
        record.status = result.cancelled ? 'cancelled' : result.ok ? 'succeeded' : 'failed'
      }
    } catch (error) {
      record.status = this.controller.signal.aborted ? 'cancelled' : 'failed'
      record.error = String(error?.message || error).slice(0, 1_000)
    } finally {
      record.endedAt = this.now().toISOString()
      this.activeRun = null
      this.controller = null
      await (this.logChains.get(record.id) || Promise.resolve()).catch(() => {})
      this.logChains.delete(record.id)
      await writeFile(join(this.dir, `${record.id}.log`), record.output || '', 'utf8').catch(() => {})
      await this.save(record)
      const waiter = this.waiters.get(record.id)
      if (waiter) {
        this.waiters.delete(record.id)
        waiter.resolve()
      }
    }
  }

  cancel(id) {
    const record = this.get(id)
    if (!record || record.status !== 'running') return this.public(record)
    this.controller?.abort()
    return this.public(record)
  }

  stopAll() {
    this.controller?.abort()
  }

  async save(record) {
    await writeJsonAtomic(join(this.dir, `${record.id}.json`), { ...record, output: undefined })
  }
}
