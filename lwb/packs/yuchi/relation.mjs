/**
 * Relationship stages: time and conversation behind one gate.
 *
 * The stage is not a single counter — days spent together and turns spoken both
 * have to clear their own bar before it moves. That is what makes the fish feel
 * like it grew up rather than levelled up: coming back every day without a word
 * does not advance it, and neither does talking all through one afternoon.
 *
 * Feeding is not a signal. It counts tokens, and every model call re-reads the
 * whole context, so one turn fed tens of thousands: the feeding bar was full
 * after a turn or two and never decided anything. Tokens are what she costs, not
 * how close you are; `fed` is still counted (`applyFeed`) and shown, as a bill.
 *
 * Within a stage the progress is `min(ratios)` (a barrel: the shortest stave
 * decides), and the inputs are monotonic cumulative counters, so promotion keeps
 * whatever overflow exists without any extra bookkeeping.
 *
 * Pure functions only — no I/O, no clock. The caller passes `today`.
 *
 * @module yuchi/relation
 */

/** The gate each stage must clear to reach the next one. */
export const GATES = Object.freeze([
  { to: 'familiar', days: 3, turns: 30 },
  { to: 'close', days: 14, turns: 200 },
  { to: 'bonded', days: 45, turns: 800 },
])

/** Ordered stages; `born` is reached by the birth ritual, not by a gate. */
export const STAGES = Object.freeze(['born', ...GATES.map((gate) => gate.to)])

/** Signal order also decides ties for `weakest`, so the UI never flickers. */
const SIGNALS = Object.freeze(['days', 'turns'])

const SIGNAL_LABELS = Object.freeze({ days: '相处', turns: '对话' })

function clamp01(value) {
  if (!Number.isFinite(value) || value <= 0) return 0
  return value >= 1 ? 1 : Number(value.toFixed(4))
}

/** Index of a stage, or -1 when the name is unknown. */
export function stageIndex(stage) {
  return STAGES.indexOf(String(stage || ''))
}

/** Human-facing label for a signal key. */
export function signalLabel(signal) {
  return SIGNAL_LABELS[signal] || signal
}

/**
 * Read the counters off a `fish.json`-shaped relation block, defensively.
 * Missing or corrupt values read as 0 rather than throwing, because a progress
 * bar with no data is better than a page that will not load.
 */
function counters(relation) {
  const source = relation && typeof relation === 'object' ? relation : {}
  return {
    fed: Math.max(0, Number(source.fed) || 0),
    days: Math.max(0, Number(source.activeDays) || 0),
    turns: Math.max(0, Number(source.turns) || 0),
  }
}

/**
 * How far along the current stage is, and whether the gate is clear.
 * @param {object} relation - the `relation` block of `fish.json`.
 * @returns {{ stage: string, next: string|null, ratios: object, weakest: string,
 *   weakestLabel: string, stageProgress: number, canPromote: boolean, gate: object|null }}
 */
export function progress(relation) {
  const stage = STAGES.includes(relation?.stage) ? relation.stage : 'born'
  const index = stageIndex(stage)
  // GATES[i] is the gate that takes stage i to stage i+1; `bonded` has none.
  const gate = GATES[index] ?? null
  const values = counters(relation)
  if (!gate) {
    return {
      stage, next: null, ratios: { days: 1, turns: 1 }, weakest: 'days',
      weakestLabel: SIGNAL_LABELS.days, stageProgress: 1, canPromote: false, gate: null,
    }
  }
  const ratios = {
    days: clamp01(values.days / gate.days),
    turns: clamp01(values.turns / gate.turns),
  }
  let weakest = SIGNALS[0]
  for (const signal of SIGNALS) if (ratios[signal] < ratios[weakest]) weakest = signal
  const stageProgress = ratios[weakest]
  return {
    stage,
    next: gate.to,
    ratios,
    weakest,
    weakestLabel: SIGNAL_LABELS[weakest],
    stageProgress,
    canPromote: stageProgress >= 1,
    gate: { days: gate.days, turns: gate.turns },
  }
}

/**
 * Move up one stage when the gate is clear.
 *
 * Counters are never reset: they are cumulative, so the next stage simply starts
 * with whatever surplus already exists. Promotes at most one stage per call —
 * a single burst must not skip a whole stage of the relationship.
 * @returns {{ stage: string, milestone: number, promoted: boolean }}
 */
export function promote(relation) {
  const current = progress(relation)
  const milestone = Math.max(0, Number(relation?.milestone) || 0)
  if (!current.canPromote || !current.next) {
    return { stage: current.stage, milestone, promoted: false }
  }
  return { stage: current.next, milestone: milestone + 1, promoted: true }
}

/**
 * Count feeding: what her conversation cost, shown beside growth, never a gate.
 * Tokens are additive and never negative.
 * Returns only the changed field, already in `fish.json` naming, so callers can
 * spread it straight into the relation block.
 */
export function applyFeed(relation, tokens) {
  const values = counters(relation)
  const amount = Number(tokens)
  if (!Number.isFinite(amount) || amount <= 0) return { fed: values.fed }
  return { fed: values.fed + Math.round(amount) }
}

/**
 * Credit one calendar day, at most once, and only forwards.
 *
 * `activeDays` counts distinct days with at least one turn — a day of lurking
 * without speaking is not time spent together. A clock that moves backwards must
 * not mint extra days, so `lastActiveDate` only advances.
 * @param {object} relation - the relation block.
 * @param {string} date - `YYYY-MM-DD`, caller-supplied.
 * @param {string|null} at - ISO timestamp of the activity.
 * @returns {{ activeDays: number, lastActiveDate: string, newDay: boolean }}
 */
export function creditDay(relation, date, at = null) {
  const values = counters(relation)
  const today = typeof date === 'string' ? date : ''
  const lastDate = typeof relation?.lastActiveDate === 'string' ? relation.lastActiveDate : ''
  const newDay = Boolean(today) && today > lastDate
  return {
    activeDays: newDay ? values.days + 1 : values.days,
    lastActiveDate: newDay ? today : lastDate,
    newDay,
    ...(at && newDay ? { lastTurnAt: at } : {}),
  }
}

/**
 * Count one valid turn, and credit the day the first turn lands on.
 * @param {object} relation - the relation block.
 * @param {{ date: string, at?: string }} now - caller-supplied clock (`YYYY-MM-DD`).
 */
export function applyTurn(relation, now) {
  const values = counters(relation)
  const date = typeof now?.date === 'string' ? now.date : ''
  const day = creditDay(relation, date, typeof now?.at === 'string' ? now.at : null)
  return {
    turns: values.turns + 1,
    ...day,
    lastTurnAt: typeof now?.at === 'string' ? now.at : relation?.lastTurnAt ?? null,
  }
}

/**
 * Merge a computed relation patch back into a `fish.json`-shaped object.
 *
 * Keeps `stage`/`milestone` alongside the counters so callers do not have to
 * remember which fields live where.
 */
export function mergeRelation(relation, patch) {
  const base = relation && typeof relation === 'object' ? relation : {}
  const merged = { ...base, ...patch }
  merged.stage = STAGES.includes(merged.stage) ? merged.stage : 'born'
  merged.milestone = Math.max(0, Number(merged.milestone) || 0)
  const values = counters(merged)
  return { ...merged, fed: values.fed, activeDays: values.days, turns: values.turns }
}
