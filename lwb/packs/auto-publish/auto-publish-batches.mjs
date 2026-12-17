/**
 * A batch is the order the user approved for one task, kept on disk.
 *
 * The browser rounds can outlive a page, but not the local host. When the host
 * stops, this record is what keeps three facts straight:
 *  - which destinations already settled (their run receipts stay untouched);
 *  - which destination was in flight (recover from its own safe checkpoint);
 *  - which destinations were never started (they stay queued and are NOT run
 *    again automatically on the next boot).
 *
 * A queued item is not a promise to submit. Starting again is a new, explicit
 * confirmation against the remaining platforms.
 */
import { randomUUID } from 'node:crypto'
import { mkdir, readFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { SerialQueue, writeJsonAtomic } from '../../pack-sdk/store.mjs'

const STATES = new Set(['running', 'stopped', 'attention', 'completed', 'interrupted'])
const MAX_BATCHES = 60

function nowIso() { return new Date().toISOString() }
function clone(value) { return value === undefined ? undefined : JSON.parse(JSON.stringify(value)) }

function blank() { return { schemaVersion: 1, batches: [] } }

export class AutoPublishBatchStore {
  constructor(workspacePath) {
    this.file = join(workspacePath, 'data', 'batches.json')
    this.writes = new SerialQueue()
    this.batches = null
  }

  async #read() {
    try {
      const value = JSON.parse(await readFile(this.file, 'utf8'))
      if (!value || !Array.isArray(value.batches)) return blank()
      return { schemaVersion: 1, batches: value.batches.filter(row => row && typeof row.id === 'string').slice(0, MAX_BATCHES) }
    } catch (error) {
      if (error?.code === 'ENOENT') return blank()
      throw error
    }
  }

  async #write(data) {
    await mkdir(dirname(this.file), { recursive: true, mode: 0o700 })
    await writeJsonAtomic(this.file, { schemaVersion: 1, batches: data.batches.slice(0, MAX_BATCHES) })
  }

  /**
   * Read the store and close any batch that was live in a previous process.
   * Queued destinations stay queued on purpose: only a person can authorize
   * starting them after a restart.
   */
  async init() {
    await this.writes.run('init', async () => {
      const data = await this.#read()
      let changed = false
      for (const batch of data.batches) {
        if (batch.state !== 'running') continue
        const pending = (batch.items || []).filter(item => ['queued', 'running'].includes(item.status))
        const failed = (batch.items || []).filter(item => ['failed', 'unverified', 'cancelled'].includes(item.status))
        batch.state = batch.stopRequested ? 'stopped'
          : pending.length ? 'interrupted'
            : failed.length ? 'attention' : 'completed'
        batch.endedAt = batch.endedAt || nowIso()
        batch.updatedAt = nowIso()
        for (const item of batch.items || []) {
          if (item.status === 'running') {
            item.status = 'interrupted'
            item.finishedAt = item.finishedAt || nowIso()
          }
        }
        changed = true
      }
      if (changed) await this.#write(data)
      this.batches = data.batches
    })
    return this
  }

  async #load() {
    if (!this.batches) this.batches = (await this.#read()).batches
    return this.batches
  }

  async list({ taskId, limit = 20 } = {}) {
    const rows = await this.#load()
    return clone(rows.filter(row => !taskId || row.taskId === taskId).slice(0, limit))
  }

  async latest(taskId) {
    return (await this.list({ taskId, limit: 1 }))[0] || null
  }

  async active() {
    return (await this.#load()).find(row => row.state === 'running' && !row.stopRequested) || null
  }

  async get(id) {
    const row = (await this.#load()).find(item => item.id === id)
    if (!row) throw new Error('找不到这批发布。')
    return clone(row)
  }

  /** Persist the one approved order before any browser round starts. */
  async create({ taskId, taskRevision, mode, digest, platforms, authorization = null }) {
    return this.writes.run('batch', async () => {
      const rows = await this.#load()
      if (rows.some(row => row.state === 'running')) throw new Error('已有一批发布在执行中。')
      const at = nowIso()
      const batch = {
        id: randomUUID(), taskId, taskRevision, mode, digest,
        state: 'running', stopRequested: false,
        authorization: authorization ? clone(authorization) : null,
        items: [...new Set(platforms)].map(platform => ({ platform, status: 'queued', runId: null, startedAt: null, finishedAt: null })),
        createdAt: at, updatedAt: at, endedAt: null,
      }
      rows.unshift(batch)
      rows.length = Math.min(rows.length, MAX_BATCHES)
      await this.#write({ batches: rows })
      this.batches = rows
      return clone(batch)
    })
  }

  async #mutate(id, mutate) {
    return this.writes.run('batch', async () => {
      const rows = await this.#load()
      const batch = rows.find(row => row.id === id)
      if (!batch) throw new Error('找不到这批发布。')
      mutate(batch)
      batch.updatedAt = nowIso()
      await this.#write({ batches: rows })
      return clone(batch)
    })
  }

  async startItem(id, platform, runId) {
    return this.#mutate(id, batch => {
      const item = batch.items.find(row => row.platform === platform)
      if (!item) throw new Error('这批发布不含这个平台。')
      item.status = 'running'
      item.runId = runId || null
      item.startedAt = item.startedAt || nowIso()
    })
  }

  async settleItem(id, platform, { runId = null, status } = {}) {
    if (!status) throw new Error('缺少平台结果。')
    return this.#mutate(id, batch => {
      const item = batch.items.find(row => row.platform === platform)
      if (!item) throw new Error('这批发布不含这个平台。')
      item.status = status
      if (runId) item.runId = runId
      item.finishedAt = nowIso()
    })
  }

  async requestStop(id) {
    return this.#mutate(id, batch => { batch.stopRequested = true })
  }

  async finish(id, state) {
    if (!STATES.has(state) || state === 'running') throw new Error('批次结束状态无效。')
    return this.#mutate(id, batch => {
      batch.state = state
      batch.endedAt = nowIso()
    })
  }
}
