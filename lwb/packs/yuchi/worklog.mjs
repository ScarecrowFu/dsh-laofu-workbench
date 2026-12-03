/**
 * The record a task carries with it.
 *
 * A task's continuity used to live only in its Session: one long transcript that
 * the host compacts as the context fills, and that disappears from the model's
 * view once a summary replaces the oldest turns. A job that runs for weeks — 运营
 * 一个账号, 每天的日报 — needs something that outlives the transcript, and that
 * is what this module keeps:
 *
 * ```
 * <task>/runs.md          system-written, one line per run, never skipped
 * <task>/runs/<id>.md     system-written, that run's full report
 * <task>/notes.md         her own notes: 当前状态 (≤30 lines) + 流水 (append)
 * ```
 *
 * The division of labour is the design. The system guarantees that a ledger
 * exists and is read back in; what belongs in it is the task's own business, so a
 * B站 operator writes video ids and comment cursors while a daily-report job
 * writes 口径 and 模板 — same files, no schema.
 *
 * Pure formatting lives here so it can be tested without a workspace; the few
 * file helpers at the bottom never throw on a missing file.
 *
 * @module yuchi/worklog
 */

import { appendFile, mkdir, readdir, readFile, rename, stat, writeFile } from 'node:fs/promises'
import { join, relative } from 'node:path'

export const RECORD = Object.freeze({ runs: 'runs.md', notes: 'notes.md', summaries: 'runs' })

/** How many produced files one run is allowed to carry into the record. */
export const OUTPUT_LIMIT = 12
/**
 * What counts as the point of the run.
 *
 * A report is usually built by a script the run wrote on the way — `analysis.py`,
 * `round-12.mjs`, a screenshot — and those are newer than the report itself, so
 * plain newest-first buries the one file the owner wants. Documents come first,
 * pictures next, working files last; time orders each group.
 *
 * A finished film outranks both: it is never a by-product of the thing the owner
 * asked for, it *is* the thing, and it takes long enough to make that it would
 * otherwise sit under whatever script happened to be touched last.
 */
const OUTPUT_RANK = new Map([
  ['.mp4', -1], ['.mov', -1], ['.webm', -1],
  ['.html', 0], ['.htm', 0], ['.pdf', 0], ['.md', 0], ['.docx', 0], ['.xlsx', 0], ['.pptx', 0], ['.csv', 0], ['.txt', 0],
  ['.png', 1], ['.jpg', 1], ['.jpeg', 1], ['.webp', 1], ['.gif', 1], ['.svg', 1],
])
function outputRank(path) {
  const dot = String(path).lastIndexOf('.')
  return dot < 0 ? 2 : (OUTPUT_RANK.get(String(path).slice(dot).toLowerCase()) ?? 2)
}
/**
 * The pond's own bookkeeping: it changes on every run and nobody asked for it.
 *
 * `video` is here although a video job does produce the most interesting file in
 * the workspace. Its directory also holds the narration, the SRT, the project
 * shell, the per-frame renders and this job's own state, and a walk cannot tell
 * the film from the scaffolding. The job records its own output instead; see
 * `VideoJobs.list` and `Tasks#finish`.
 */
const OUTPUT_SKIP_DIRS = new Set(['node_modules', '.git', '.playwright-mcp', 'tasks', 'fish', 'archive', 'voice', 'stars', 'memory', 'video'])
const OUTPUT_SKIP_FILES = new Set(['MEMORY.md', 'SOUL.md', 'USER.md', 'HEARTBEAT.md', 'fish.json', 'pond.json', 'card.png'])

/** How many past runs an injected brief shows. */
export const RUNS_SHOWN = 5

/** Her 「当前状态」 is a state, not a diary: past this the brief crowds the job out. */
export const NOTES_STATE_LINES = 30

/** Lines of her 流水 that ride along with the state. */
export const NOTES_TAIL_LINES = 20

/** Total characters of record text the run prompt may carry. */
export const BRIEF_CHARS = 6_000

/** Longest single line kept from `runs.md`; a summary can be a paragraph. */
const LINE_CHARS = 300

const STATUS_WORDS = Object.freeze({
  done: '完成',
  failed: '没做成',
  cancelled: '你叫停了',
  interrupted: '中断了（工作台关了）',
  running: '还在做',
})

const NOTES_HEAD = /^##\s*(当前状态|现状|流水|记录)\s*$/u

function pad(value) {
  return String(value).padStart(2, '0')
}

/** `2026-10-30 08:12` in local time — a ledger a person reads, not a UTC stamp. */
export function clockText(iso) {
  const date = new Date(String(iso || ''))
  if (!Number.isFinite(date.getTime())) return '（时间不明）'
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`
}

/** Token counts the way the page writes them: `96.2 万`. */
export function wanTokens(value) {
  const n = Number(value) || 0
  if (n <= 0) return ''
  return n >= 10_000 ? `${(n / 10_000).toFixed(1)} 万` : String(Math.round(n))
}

/** First meaningful line of a report, cut to one line: it is a heading, not the report. */
export function firstLine(text, max = 70) {
  const body = typeof text === 'string' ? text : ''
  const line = body.split('\n').map((item) => item.trim()).find(Boolean) || ''
  const plain = line.replace(/^[-*·]\s*/u, '').replace(/\s+/gu, ' ').trim()
  return plain.length > max ? `${plain.slice(0, max)}…` : plain
}

/**
 * One run as one line.
 *
 * Written for a human scanning a month of runs, and for the model reading the
 * last five: when, why it ran, how it ended, what it cost, and the first thing it
 * said. A failure carries its own error, because「没做成」without a reason only
 * invites a blind retry.
 */
export function runLine(run = {}) {
  const bits = [clockText(run.at), run.trigger === 'schedule' ? '定时' : '手动', STATUS_WORDS[run.status] || run.status || '做过']
  const tokens = wanTokens(run.tokens)
  if (tokens) bits.push(`${tokens} token`)
  const said = run.status === 'done' ? firstLine(run.summary) : (String(run.error || '').trim() || firstLine(run.summary))
  if (said) bits.push(said)
  return `- ${bits.join(' · ')}`
}

/**
 * Split her note into the two halves that are read differently.
 *
 * `## 当前状态` is the present tense — what is done, what is next, what was agreed
 * — and is replaced each time. `## 流水` is the log and is only appended. A note
 * written without headings is treated as state, so a model that ignores the
 * format still contributes something instead of nothing.
 * @returns {{ state: string[], log: string[] }}
 */
export function parseNotes(text) {
  const lines = String(text || '').split('\n').map((line) => line.trimEnd())
  const state = []
  const log = []
  let bucket = state
  let seen = false
  for (const line of lines) {
    const head = NOTES_HEAD.exec(line.trim())
    if (head) {
      seen = true
      bucket = head[1] === '流水' || head[1] === '记录' ? log : state
      continue
    }
    if (!line.trim()) continue
    bucket.push(line.trim())
  }
  return { state: seen ? state : lines.map((line) => line.trim()).filter(Boolean), log }
}

/** Trim a list to `max` lines, keeping the newest at the end. */
function keepTail(lines, max) {
  return lines.length > max ? lines.slice(-max) : lines
}

function cut(lines, max) {
  return lines.map((line) => (line.length > LINE_CHARS ? `${line.slice(0, LINE_CHARS)}…` : line))
}

/**
 * The block a run is handed before it starts.
 *
 * This is the whole point of the record: the model does not have to decide to go
 * and read a file — the last few runs and her own note are already in the
 * instruction. What it does not get is the archive; that stays on disk, with a
 * line saying so.
 *
 * `last` is the most recent closed run: when it did not end as `done`, that fact
 * is stated before anything else, or the next run reads like a fresh start.
 * @param {{ runs?: string[], notes?: string, last?: object }} input
 * @returns {string} '' when there is nothing on record yet.
 */
export function briefText({ runs = [], notes = '', last = null } = {}) {
  const past = cut(keepTail(runs.filter((line) => typeof line === 'string' && line.trim()), RUNS_SHOWN))
  const parsed = parseNotes(notes)
  const state = cut(keepTail(parsed.state.filter((line) => !/^##/u.test(line)), NOTES_STATE_LINES))
  const flow = cut(keepTail(parsed.log, NOTES_TAIL_LINES))
  const failure = last && last.status && last.status !== 'done'
    ? {
        sentence: last.status === 'failed'
          ? `上一次是「没做成」，原因：${String(last.error || last.summary || '').trim() || '没有留下原因'}。`
          : `上一次是「${STATUS_WORDS[last.status] || last.status}」，没有正常跑完。`,
        tail: '先判断这次是补做还是重做，不要当成上一次已经成功。',
      }
    : null

  const blocks = []
  if (past.length) {
    const label = past.length === 1 ? '上次运行：' : `最近 ${past.length} 次运行（旧→新）：`
    blocks.push(['## 这件事之前做到哪', label, ...past, '', '更早的记在 runs.md 里，需要时自己读。'].join('\n'))
  }
  if (failure) blocks.push(['## 上次的结尾', failure.sentence, failure.tail].join('\n'))
  if (state.length || flow.length) {
    const lines = ['## 你自己的工作笔记（notes.md）']
    if (state.length) lines.push('当前状态：', ...state)
    if (flow.length) lines.push('', '最近流水：', ...flow)
    blocks.push(lines.join('\n'))
  }
  return clamp(blocks.join('\n\n'), BRIEF_CHARS)
}

/**
 * Keep the newest material when the budget is exceeded.
 *
 * Dropping from the top is not the same as dropping by section: the failure note
 * and her current state are the part that changes behaviour, so the oldest log
 * lines go first, then the oldest runs.
 */
function clamp(body, budget) {
  if (body.length <= budget) return body
  const lines = body.split('\n')
  while (lines.join('\n').length > budget && lines.length > 8) lines.shift()
  return `（更早的记录已省略，完整内容在 runs.md 和 notes.md 里。）\n${lines.join('\n')}`.slice(0, budget)
}

/** The last `limit` lines of a file, or `[]` when it is not there. */
export async function readLines(path, limit = Infinity) {
  try {
    const text = await readFile(path, 'utf8')
    const lines = text.split('\n').map((line) => line.trimEnd()).filter((line) => line.trim() && !line.startsWith('# '))
    return limit === Infinity ? lines : lines.slice(-limit)
  } catch { return [] }
}

/**
 * How many runs the ledger holds.
 *
 * Deleting a task deletes its record with it, so the page says how much goes —
 * a count read from the ledger itself, not from the last thirty runs `task.json`
 * still keeps.
 */
export async function countRuns(dir) {
  return (await readLines(join(dir, RECORD.runs))).length
}

export async function readNotes(dir) {
  try { return await readFile(join(dir, RECORD.notes), 'utf8') } catch { return '' }
}

/** Modification stamp of her note, or `null` when she has not made one. */
export async function notesStamp(dir) {
  try { return (await stat(join(dir, RECORD.notes))).mtimeMs } catch { return null }
}

const NOTES_SKELETON = [
  '## 当前状态',
  '',
  '（这里写：现在做到哪、下一步做什么、有哪些约定和口径。每次开跑前会整段读进去，写完覆盖这里。）',
  '',
  '## 流水',
  '',
].join('\n')

/** Give a task a note to write in, once. Never overwrites what she wrote. */
export async function ensureNotes(dir) {
  if ((await notesStamp(dir)) !== null) return false
  await mkdir(dir, { recursive: true })
  await writeFile(join(dir, RECORD.notes), NOTES_SKELETON, { encoding: 'utf8', mode: 0o600 })
  return true
}

/**
 * Replace her note, from the page.
 *
 * The owner editing the note is the one write the system accepts as-is: it is
 * the same file she writes, and the next run reads it exactly as it stands.
 * An emptied note goes back to the skeleton rather than becoming a zero-byte
 * file, so the two headings the parser looks for are still there.
 */
export async function writeNotes(dir, text) {
  const body = typeof text === 'string' ? text : ''
  await mkdir(dir, { recursive: true })
  const path = join(dir, RECORD.notes)
  const temporary = `${path}.tmp-${process.pid}-${Date.now()}`
  await writeFile(temporary, body.trim() ? body : NOTES_SKELETON, { encoding: 'utf8', mode: 0o600 })
  await rename(temporary, path)
  return readNotes(dir)
}

/**
 * Append one run to the ledger.
 *
 * The only write in the whole record that is never skipped, including for a run
 * that died on a network error — that is the case where the next run most needs
 * to know what happened.
 */
export async function appendRunLine(dir, line) {
  await mkdir(dir, { recursive: true })
  const path = join(dir, RECORD.runs)
  let fresh = false
  try { await stat(path) } catch { fresh = true }
  await appendFile(path, `${fresh ? '# 运行记录\n\n' : ''}${line}\n`, { encoding: 'utf8', mode: 0o600 })
  return line
}

/** This run's report, whole, next to the ledger. Absent when the run said nothing. */
export async function writeRunSummary(dir, run) {
  const body = String(run?.summary || '').trim()
  if (!body || !run?.id) return null
  const folder = join(dir, RECORD.summaries)
  await mkdir(folder, { recursive: true })
  const lines = [`# ${clockText(run.at)} · ${STATUS_WORDS[run.status] || run.status}`, '', body, '']
  if (run.error) lines.push(`错误：${run.error}`, '')
  await writeFile(join(folder, `${run.id}.md`), lines.join('\n'), { encoding: 'utf8', mode: 0o600 })
  return run.id
}

/**
 * Rebuild `runs.md` for a task that predates it.
 *
 * Older tasks kept their history in `task.json` only; the file is generated from
 * those records once, so a task mid-flight does not restart its memory at upgrade
 * time.
 */
export async function backfill(dir, runs = []) {
  if (!Array.isArray(runs) || !runs.length) return false
  const path = join(dir, RECORD.runs)
  try { await stat(path); return false } catch { /* not there: write it */ }
  await mkdir(dir, { recursive: true })
  const body = ['# 运行记录', '', ...runs.map((run) => runLine(run)), ''].join('\n')
  await writeFile(path, body, { encoding: 'utf8', mode: 0o600 })
  return true
}

/**
 * What the run left behind, found instead of declared.
 *
 * A report is normally produced by a shell command — `python build_report.py` —
 * so no tool call names the file and no ledger line carries it: the file on disk
 * is the only evidence that this run produced anything at all. Walking the
 * workspace is what lets the page say "这件活这次做出来的是这个", which is the
 * difference between a report the owner can open and one they have to go
 * digging through the run's transcript for.
 *
 * The pond's own bookkeeping is skipped: another fish's directory, the archive,
 * this task's record, her diary. All of it changes on every run and none of it
 * is something the owner asked for. Files are returned workspace-relative so the
 * record stays readable and survives the workspace being moved.
 *
 * @param {string} root - the pack workspace.
 * @param {number} since - epoch ms; the run's start.
 * @returns {Promise<Array<{ path: string, bytes: number, at: number }>>} documents first, then pictures, then working files — newest first within each, bounded.
 */
export async function listOutputs(root, since, { limit = OUTPUT_LIMIT, depth = 4 } = {}) {
  const found = []
  const walk = async (dir, level) => {
    if (level > depth) return
    let entries
    try { entries = await readdir(dir, { withFileTypes: true }) } catch { return }
    for (const entry of entries) {
      if (entry.name.startsWith('.')) continue
      const path = join(dir, entry.name)
      if (entry.isDirectory()) {
        if (!OUTPUT_SKIP_DIRS.has(entry.name)) await walk(path, level + 1)
        continue
      }
      if (!entry.isFile() || OUTPUT_SKIP_FILES.has(entry.name)) continue
      try {
        const info = await stat(path)
        if (info.mtimeMs >= since) found.push({ path: relative(root, path), bytes: info.size, at: Math.round(info.mtimeMs) })
      } catch { /* a file that vanished mid-walk is not an output */ }
    }
  }
  await walk(root, 0)
  return found.sort((a, b) => outputRank(a.path) - outputRank(b.path) || b.at - a.at).slice(0, limit)
}
