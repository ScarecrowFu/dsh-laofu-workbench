/**
 * Memory: the dumbest thing that works.
 *
 * Two files, no vectors. `MEMORY.md` is the curated long-term note that is pinned
 * into the system prompt; `memory/YYYY-MM-DD.md` is an append-only diary. The two
 * failure modes this module exists to prevent are the ones every companion project
 * hits: a memory block that stays empty forever, and one that grows until it
 * crowds out the conversation.
 *
 * Her conversation is one long Session, so it already carries everything said in
 * it. The note exists for what that Session loses: the host compacts old turns
 * into a summary as the context fills, and a summary drops the small facts. So the
 * note is rewritten from the conversation itself — on request, and once each time
 * the context fills toward compaction — never on a calendar.
 *
 * @module yuchi/memory
 */

/** Past this the block stops being memory and starts being context bloat. */
export const MEMORY_LIMITS = Object.freeze({ lines: 200, bytes: 16384 })

/**
 * Organise the note once the prompt reaches this share of the context window.
 *
 * Below the host's compaction trigger, which on a 1M window with the default
 * output reservation sits near 54%; a smaller window can compact earlier, and
 * that case is caught by the pressure drop instead (see `flushDecision`).
 */
export const FLUSH_RATIO = 0.4

/** A drop to this share of the last reading means the host compacted in between. */
const COMPACTED_RATIO = 0.7

const DATE_FILE = /^(\d{4}-\d{2}-\d{2})\.md$/u

/** Count what the block costs, and say plainly which limit it hit. */
export function memoryUsage(text) {
  const body = typeof text === 'string' ? text : ''
  const lines = body ? body.split('\n').filter((line) => line.trim()).length : 0
  const bytes = Buffer.byteLength(body, 'utf8')
  const lineRatio = lines / MEMORY_LIMITS.lines
  const byteRatio = bytes / MEMORY_LIMITS.bytes
  const ratio = Math.max(lineRatio, byteRatio)
  return {
    lines,
    bytes,
    ratio: Math.min(1, Number(ratio.toFixed(3))),
    over: lines > MEMORY_LIMITS.lines || bytes > MEMORY_LIMITS.bytes,
    reason: lines > MEMORY_LIMITS.lines ? 'lines' : bytes > MEMORY_LIMITS.bytes ? 'bytes' : null,
  }
}

/**
 * Turn whatever the model produced into one diary line, or nothing.
 *
 * A diary entry is one line starting with `- `. Anything else the model added is
 * dropped here rather than polluting the file, because a diary that accumulates
 * commentary stops being readable and stops being merged.
 */
export function normalizeDiaryLine(text) {
  const raw = typeof text === 'string' ? text : ''
  const line = raw.split('\n').map((item) => item.trim()).find((item) => item.length > 0) || ''
  if (!line) return null
  const body = line.replace(/^[-*·]\s*/u, '').trim()
  return body ? `- ${body}` : null
}

/**
 * Split a heartbeat reply into the three things it can contain.
 *
 * The heartbeat is one model turn doing two jobs, so its output has to be sorted:
 * diary lines are writes, `HEARTBEAT_OK` is silence, and whatever is left is
 * something she wants to say. Treating the whole output as speech is what turns a
 * quiet companion into a notification generator.
 * @param {string} text - raw heartbeat output.
 * @returns {{ spoken: string, diary: string[], quiet: boolean }}
 */
export function parseHeartbeat(text) {
  const lines = String(text ?? '').split('\n').map((line) => line.trim()).filter(Boolean)
  const diary = []
  const speech = []
  let quiet = false
  for (const line of lines) {
    if (/^heartbeat_ok$/iu.test(line.replace(/[`*\s]/gu, ''))) { quiet = true; continue }
    if (/^[-*·]\s+/u.test(line)) {
      const entry = normalizeDiaryLine(line)
      if (entry) diary.push(entry)
      continue
    }
    speech.push(line)
  }
  // No spoken text means nothing to say, whatever the diary did. Only an explicit
  // HEARTBEAT_OK or a silent turn counts as quiet — a turn that wrote a diary line
  // and said nothing must not then have the diary line read out loud.
  return { spoken: speech.join(' ').trim(), diary, quiet: quiet || !speech.length }
}

/** `YYYY-MM-DD` for a Date, in local time — the diary is a human calendar, not UTC. */
export function dateKey(date = new Date()) {
  const pad = (value) => String(value).padStart(2, '0')
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`
}

/** Diary files that exist, newest first. */
export function sortDiaryDates(names) {
  return (Array.isArray(names) ? names : [])
    .map((name) => DATE_FILE.exec(name)?.[1])
    .filter(Boolean)
    .sort((a, b) => b.localeCompare(a))
}

/**
 * Whether this pressure reading should organise the note now.
 *
 * Once per fill: a flush disarms, and only a reading back under the line — the
 * context was compacted — arms it again. A fill that compacted before reaching
 * the line (a small window) shows up as a sharp drop while still armed, and is
 * organised then. Nothing is lost by being late: the source is the Session log,
 * which compaction does not touch.
 * @param {{ pressure: number, window: number, previous?: number, armed?: boolean }} reading
 * @returns {{ flush: boolean, armed: boolean }}
 */
export function flushDecision({ pressure, window, previous = 0, armed = true }) {
  const tokens = Number(pressure) || 0
  const size = Number(window) || 0
  if (!tokens || !size) return { flush: false, armed }
  const high = tokens >= size * FLUSH_RATIO
  const compacted = previous > 0 && tokens < previous * COMPACTED_RATIO
  if (armed && (high || compacted)) return { flush: true, armed: false }
  return { flush: false, armed: armed || !high }
}

/**
 * The instruction for organising the note from the conversation.
 *
 * Explicit about what to keep, because "summarise this" produces a summary nobody
 * wants to read twice. The output replaces the note, so it must also be told to
 * carry the old content forward instead of starting over.
 */
export function flushPrompt({ memory, conversation }) {
  return [
    '把下面这段你们之间的真实对话里值得长期记住的事，更新进你的长期记忆。规则：',
    '1) 只保留会让你下次说话不一样的事：对方的习惯、偏好、忌讳、你们之间的约定、发生过的重要事件。',
    '2) 已有的长期记忆不要丢，该更新的更新，矛盾的以较新的为准。',
    '3) 用短句，一行一条，以「- 」开头。不用标题，不写日期，不写总结。',
    `4) 总数不超过 ${MEMORY_LIMITS.lines} 行。`,
    `5) UTF-8 总大小不超过 ${MEMORY_LIMITS.bytes} 字节，尽量控制在 3500 个汉字以内。只使用给定事实，不编造。`,
    '',
    '【现有长期记忆】',
    String(memory || '（空）').trim(),
    '',
    '【上次整理之后的对话】',
    String(conversation || '（空）').trim(),
    '',
    '只输出更新后的长期记忆正文。',
  ].join('\n')
}
