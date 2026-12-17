/**
 * Background jobs for one pack: produce, preview, import, archive.
 *
 * A long render must survive leaving the page. The record is owned by the pack
 * (not by a page request), written to disk as it progresses, and cancelled
 * through an AbortController combined with the pack lifetime. Unload waits for
 * `scope.background` to settle, so a killed host never leaves a half-written
 * run marked `running`.
 */

import { randomUUID } from 'node:crypto'
import { mkdir, readdir, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { writeJsonAtomic, SerialQueue } from '../../pack-sdk/store.mjs'

const KEEP = 40
const MAX_PROGRESS = 60

export class ReviewFilmRuns {
  constructor({ workspacePath, background, signal }) {
    this.dir = join(workspacePath, 'data', 'runs')
    this.background = background
    this.lifetime = signal
    this.records = new Map()
    this.writes = new SerialQueue()
    this.controllers = new Map()
  }

  async init() {
    await mkdir(this.dir, { recursive: true, mode: 0o700 })
    for (const file of await readdir(this.dir)) {
      if (!/^[a-f0-9-]{36}\.json$/u.test(file)) continue
      const saved = await readFile(join(this.dir, file), 'utf8').then(JSON.parse).catch(() => null)
      if (!saved || saved.id + '.json' !== file || !Array.isArray(saved.progress)) continue
      if (['running', 'queued'].includes(saved.status)) {
        Object.assign(saved, { status: 'failed', phase: 'interrupted', error: '制作被中断，请检查已生成的章节后继续。', endedAt: new Date().toISOString() })
        await this.#persist(saved)
      }
      this.records.set(saved.id, saved)
    }
    this.#trim()
    return this
  }

  list(episodeId) {
    return [...this.records.values()]
      .filter((record) => !episodeId || record.episodeId === episodeId)
      .sort((left, right) => right.createdAt.localeCompare(left.createdAt))
      .slice(0, KEEP)
      .map((record) => this.#view(record))
  }

  get(runId) {
    const record = this.records.get(runId)
    return record ? this.#view(record) : null
  }

  active(episodeId) {
    return [...this.records.values()].some((record) => record.episodeId === episodeId && ['queued', 'running'].includes(record.status))
  }

  /**
   * Start one job. `operation` receives `{ signal, progress }`.
   * Returns the initial view immediately; the caller polls or lists.
   */
  start(kind, episodeId, operation) {
    const id = randomUUID()
    const controller = new AbortController()
    const record = {
      id,
      kind,
      episodeId,
      status: 'queued',
      phase: 'queued',
      progress: [],
      createdAt: new Date().toISOString(),
      startedAt: null,
      endedAt: null,
      error: null,
      result: null,
    }
    this.records.set(id, record)
    this.controllers.set(id, controller)
    const signal = this.lifetime ? AbortSignal.any([controller.signal, this.lifetime]) : controller.signal
    // `scope.background` tracks a promise; it does not invoke a callback.
    this.background(this.#execute(record, operation, signal))
    this.#trim()
    return this.#view(record)
  }

  cancel(runId) {
    const record = this.records.get(runId)
    if (!record) return null
    this.controllers.get(runId)?.abort()
    if (['queued', 'running'].includes(record.status)) {
      record.cancelRequested = true
      record.phase = 'cancelling'
    }
    return this.#view(record)
  }

  cancelAll() {
    for (const [runId, controller] of this.controllers) {
      controller.abort()
      const record = this.records.get(runId)
      if (record && ['queued', 'running'].includes(record.status)) record.phase = 'cancelling'
    }
  }

  async #execute(record, operation, signal) {
    record.status = 'running'
    record.startedAt = new Date().toISOString()
    record.phase = 'starting'
    await this.#persist(record)
    const progress = (update) => {
      if (!update || typeof update !== 'object') return
      if (update.phase) record.phase = String(update.phase)
      record.progress.push({ at: new Date().toISOString(), ...update })
      if (record.progress.length > MAX_PROGRESS) record.progress.splice(0, record.progress.length - MAX_PROGRESS)
      void this.#persist(record)
    }
    try {
      signal.throwIfAborted()
      record.result = await operation({ signal, progress })
      record.status = record.cancelRequested ? 'cancelled' : 'succeeded'
      record.phase = record.status === 'cancelled' ? 'cancelled' : 'completed'
    } catch (error) {
      if (signal.aborted || record.cancelRequested) {
        record.status = 'cancelled'
        record.phase = 'cancelled'
        record.error = null
      } else {
        record.status = 'failed'
        record.phase = 'failed'
        record.error = String(error?.message ?? error)
      }
    } finally {
      record.endedAt = new Date().toISOString()
      this.controllers.delete(record.id)
      await this.#persist(record)
    }
  }

  async #persist(record) {
    try {
      await this.writes.run(record.id, () => writeJsonAtomic(join(this.dir, `${record.id}.json`), {
        ...record,
        // Thumbnails and video bytes never enter a run record.
        result: summarizeResult(record.result),
      }))
    } catch { /* a run record is diagnostic; the operation itself must not fail on it */ }
  }

  #trim() {
    const sorted = [...this.records.values()].sort((left, right) => right.createdAt.localeCompare(left.createdAt))
    for (const record of sorted.slice(KEEP)) {
      if (['queued', 'running'].includes(record.status)) continue
      this.records.delete(record.id)
    }
  }

  #view(record) {
    return {
      id: record.id,
      kind: record.kind,
      episodeId: record.episodeId,
      status: record.status,
      phase: record.phase,
      progress: record.progress.slice(-8),
      createdAt: record.createdAt,
      startedAt: record.startedAt,
      endedAt: record.endedAt,
      error: record.error,
      result: summarizeResult(record.result),
    }
  }
}

function summarizeResult(result) {
  if (!result || typeof result !== 'object') return null
  const summary = {}
  for (const [key, value] of Object.entries(result)) {
    if (key === 'media' || key === 'assetInfo') continue
    if (typeof value === 'string' && value.length > 4000) {
      summary[key] = `${value.slice(0, 4000)}…`
    } else {
      summary[key] = value
    }
  }
  return summary
}
export default ReviewFilmRuns
