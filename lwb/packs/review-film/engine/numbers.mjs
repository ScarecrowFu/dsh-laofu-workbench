/**
 * Number provenance.
 *
 * A review film's credibility rests on its numbers. The rule this module
 * implements is deliberately narrow: a sentence that states a *statistic*
 * (token counts, durations, prices, percentages, scores) must name where the
 * number came from; a sentence that merely counts things ("三只鹈鹕") does not.
 *
 * The classifier is a safety net, not a judge: the author can override any
 * sentence to `descriptive` or attach a source explicitly.
 */

const STAT_UNITS = /[零一二三四五六七八九十百千万亿]+(?:万|亿|元|美元|分|秒|倍|圈|次|名)/u
const STAT_WORDS = /(?:token|tokens|Token|TOKEN|毫秒|ms|%|％)/u

export class NumberError extends Error {
  constructor(message, code = 'NUMBER') {
    super(message)
    this.name = 'NumberError'
    this.code = code
  }
}

/** `stat` when the sentence quotes a measurement, `descriptive` when it counts prose objects. */
export function classifyNumberText(text) {
  const value = String(text ?? '')
  if (/[0-9]/u.test(value)) return 'stat'
  if (STAT_WORDS.test(value) || STAT_UNITS.test(value)) return 'stat'
  return 'descriptive'
}

/**
 * @param rows - parsed script rows (`hasNumber` marks candidates).
 * @param config - `episode.numbers`: `{ [stableId]: { kind, source } }`.
 * @returns checks with `resolved` for every number sentence.
 */
export function numberChecks(rows, config = {}) {
  return rows
    .filter((row) => row.hasNumber)
    .map((row) => {
      const saved = config?.[row.stableId] ?? {}
      const kind = saved.kind === 'descriptive' ? 'descriptive' : saved.kind === 'stat' ? 'stat' : classifyNumberText(row.sub)
      const source = typeof saved.source === 'string' ? saved.source.trim() : ''
      return {
        stableId: row.stableId,
        index: row.index,
        chapter: row.chapter,
        chapterIndex: row.chapterIndex,
        text: row.sub,
        kind,
        source: source || null,
        resolved: kind === 'descriptive' || Boolean(source),
      }
    })
}

export function numberSummary(checks) {
  const statistical = checks.filter((check) => check.kind === 'stat')
  const descriptive = checks.filter((check) => check.kind === 'descriptive')
  const unresolved = statistical.filter((check) => !check.resolved)
  return {
    total: checks.length,
    statistical: statistical.length,
    descriptive: descriptive.length,
    unresolved: unresolved.length,
  }
}

/** The one gate shared by every production path. */
export function assertNumbersSourced(plan) {
  const unresolved = (plan.numberChecks ?? []).filter((check) => !check.resolved)
  if (unresolved.length === 0) return
  const first = unresolved.slice(0, 3).map((check) => `第 ${check.index} 句「${check.text.slice(0, 24)}」`).join('；')
  throw new NumberError(
    `还有 ${unresolved.length} 个统计数字没有来源，出片前必须补齐：${first}${unresolved.length > 3 ? '…' : ''}`,
    'NUMBERS_UNSOURCED',
  )
}