import { randomUUID } from 'node:crypto'
import { mkdir, readFile, readdir } from 'node:fs/promises'
import { join } from 'node:path'

import { writeJsonAtomic } from '../../pack-sdk/store.mjs'
import { stateRoot } from './account-review-paths.mjs'
import { CHAINS } from './account-review-collect.mjs'

/**
 * Weekly review, in dependency order.
 *
 * L0 lists are the inputs of everything else; peer collection is independent
 * of L1/L2 but takes longest, so it runs early. Contract and reports run last,
 * on whatever data the chains produced. A guarded or failed chain does not stop
 * the rest: the previous fixed-name data stays valid, and the weekly run is
 * marked `partial` rather than pretending everything worked.
 */
export const WEEKLY_PHASES = Object.freeze([
  { id: 'l0', label: '本号列表', chains: ['douyin-l0', 'bili-l0'] },
  { id: 'peers', label: '对标采集', chains: ['douyin-peers', 'bili-peers', 'youtube-peers'] },
  { id: 'l1', label: '本号详情', chains: ['douyin-l1', 'bili-l1'] },
  { id: 'l2', label: '本号评论', chains: ['douyin-l2', 'bili-l2'] },
  { id: 'report', label: '契约与报告', chains: [] },
])

const ALL_REPORT_KINDS = ['overview', 'douyin', 'bili', 'topics', 'weeklyReview', 'weeklyPeers']

export class AccountReviewWeekly {
  constructor({ workspacePath, scope, runs, buildReport, archiveReports, exportDerived, now = () => new Date() }) {
    this.workspacePath = workspacePath
    this.scope = scope
    this.runs = runs
    this.buildReport = buildReport
    this.archiveReports = archiveReports
    this.exportDerived = exportDerived
    this.now = now
    this.dir = join(stateRoot(workspacePath), 'weekly')
    this.records = new Map()
    this.active = null
    this.cancelled = false
  }

  async init() {
    await mkdir(this.dir, { recursive: true, mode: 0o700 })
    let names = []
    try { names = await readdir(this.dir) } catch { /* fresh */ }
    for (const name of names.filter((entry) => entry.endsWith('.json'))) {
      try {
        const record = JSON.parse(await readFile(join(this.dir, name), 'utf8'))
        if (!record?.id) continue
        if (record.status === 'running' || record.status === 'cancelling') {
          record.status = 'interrupted'
          record.endedAt = this.now().toISOString()
          await this.save(record)
        }
        this.records.set(record.id, record)
      } catch { /* ignore a corrupt record */ }
    }
    return this
  }

  list() {
    return [...this.records.values()]
      .sort((left, right) => String(right.startedAt).localeCompare(String(left.startedAt)))
      .map((record) => this.public(record))
  }

  get(id) {
    return this.records.get(id) || null
  }

  public(record) {
    if (!record) return null
    return JSON.parse(JSON.stringify(record))
  }

  async start() {
    if (this.active) throw new Error('已有一次周更在运行。')
    if (this.runs.activeRun) throw new Error('已有采集在运行，等它结束再启动周更。')
    const record = {
      id: randomUUID(),
      status: 'running',
      startedAt: this.now().toISOString(),
      endedAt: null,
      current: null,
      error: null,
      phases: WEEKLY_PHASES.map((phase) => ({
        id: phase.id, label: phase.label, status: 'pending',
        chains: phase.chains.map((chain) => ({ chain, label: CHAINS[chain].label, status: 'pending', runId: null, seconds: null, error: null, warnings: [] })),
      })),
      report: null,
    }
    this.records.set(record.id, record)
    this.active = record
    this.cancelled = false
    await this.save(record)
    this.scope.background(this._run(record).catch((error) => {
      record.error = String(error?.message || error).slice(0, 1_000)
    }))
    return this.public(record)
  }

  async _run(record) {
    try {
      const failed = []
      for (const [index, phaseSpec] of WEEKLY_PHASES.entries()) {
        const phase = record.phases[index]
        record.current = phase.id
        phase.status = 'running'
        await this.save(record)
        if (phaseSpec.id === 'report') {
          await this._report(record, phase)
          if (phase.status !== 'succeeded') failed.push('report')
          continue
        }
        for (const chain of phase.chains) {
          if (this.cancelled) break
          chain.status = 'running'
          record.current = chain.chain
          await this.save(record)
          try {
            const started = await this.runs.start(chain.chain)
            chain.runId = started.id
            const done = await this.runs.waitFor(started.id)
            chain.status = done.status
            chain.seconds = done.seconds ?? null
            chain.error = done.error ?? null
            chain.warnings = Array.isArray(done.warnings) ? done.warnings : []
            if (done.status !== 'succeeded') failed.push(chain.chain)
          } catch (error) {
            chain.status = 'failed'
            chain.error = String(error?.message || error).slice(0, 500)
            failed.push(chain.chain)
          }
          await this.save(record)
        }
        phase.status = this.cancelled
          ? 'cancelled'
          : phase.chains.every((chain) => chain.status === 'succeeded')
            ? 'succeeded'
            : phase.chains.some((chain) => chain.status === 'succeeded')
              ? 'partial'
              : 'failed'
        await this.save(record)
        if (this.cancelled) break
      }
      record.status = this.cancelled
        ? 'cancelled'
        : failed.length === 0
          ? 'succeeded'
          : failed.length >= record.phases.reduce((sum, phase) => sum + phase.chains.length, 0) + 1
            ? 'failed'
            : 'partial'
    } catch (error) {
      record.status = 'failed'
      record.error = String(error?.message || error).slice(0, 1_000)
    } finally {
      record.endedAt = this.now().toISOString()
      this.active = null
      await this.save(record)
    }
  }

  async _report(record, phase) {
    try {
      const archived = await this.archiveReports(this.workspacePath)
      const result = await this.buildReport(this.workspacePath, ALL_REPORT_KINDS)
      const derived = result.ok && this.exportDerived ? await this.exportDerived(this.workspacePath) : null
      record.report = {
        ok: result.ok === true && (derived ? derived.ok === true : true),
        code: result.code ?? null,
        seconds: result.seconds ?? null,
        archived: archived ?? null,
        output: `${result.output || ''}${derived ? `\n${derived.output || ''}` : ''}`.trim().slice(-8_000),
      }
      phase.status = record.report.ok ? 'succeeded' : 'failed'
    } catch (error) {
      record.report = { ok: false, error: String(error?.message || error).slice(0, 1_000) }
      phase.status = 'failed'
    }
  }

  cancel() {
    if (!this.active) return null
    this.cancelled = true
    // Report the intent immediately: the current collector may take a few
    // seconds to die, and the page must not keep saying "进行中" with an
    // enabled cancel button until then.
    this.active.status = 'cancelling'
    this.save(this.active).catch(() => {})
    const run = this.runs.activeRun
    if (run) this.runs.cancel(run.id)
    return this.public(this.active)
  }

  stopAll() {
    this.cancelled = true
    const run = this.runs.activeRun
    if (run) this.runs.cancel(run.id)
  }

  async save(record) {
    await writeJsonAtomic(join(this.dir, `${record.id}.json`), record)
  }
}
