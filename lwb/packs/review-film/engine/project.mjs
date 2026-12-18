/**
 * Turn the five episode files into one answer the page can render.
 *
 * `plan` is the only place that decides whether an episode is ready, what is
 * missing, and which chapter carries the problem. It is pure: the caller reads
 * files and persists the returned line-id mapping.
 */

import { FactsError, computeFacts, factWarnings, fill } from './facts.mjs'
import { ScriptError, parseScript, validateCuts } from './script.mjs'
import { validateStoryboard } from './storyboard.mjs'
import { numberChecks, numberSummary } from './numbers.mjs'
import { checkFacts, factCheckSummaryText } from './fact-check.mjs'

const ACCENT = /^#[a-fA-F0-9]{6}$/u

const STAGES = [
  { id: 'script', label: '稿件' },
  { id: 'evidence', label: '证据' },
  { id: 'storyboard', label: '分镜' },
  { id: 'voice', label: '声音' },
  { id: 'cut', label: '成片' },
]

function isObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function diagnostic(level, code, message, extra = {}) {
  return { level, code, message, ...extra }
}

function stage(id, state, detail) {
  const meta = STAGES.find((item) => item.id === id)
  return { id, label: meta.label, state, detail }
}

/**
 * @param input.episode - record from `episode.json`.
 * @param input.script - raw Markdown.
 * @param input.facts - parsed `facts.json` (may be null).
 * @param input.assets - parsed `assets.json` (may be null).
 * @param input.storyboard - parsed `storyboard.json` (may be null).
 */
export function planProject(input = {}) {
  const episode = input.episode ?? {}
  const factsSource = isObject(input.facts) ? input.facts : {}
  const assets = isObject(input.assets) ? input.assets : {}
  const storyboard = isObject(input.storyboard) ? input.storyboard : { shots: [] }
  const diagnostics = []

  let facts = {}
  let factsOk = true
  try {
    facts = computeFacts(factsSource)
  } catch (error) {
    factsOk = false
    if (error instanceof FactsError) diagnostics.push(diagnostic('error', 'FACTS', error.message))
    else throw error
  }
  for (const message of factWarnings(factsSource)) {
    diagnostics.push(diagnostic('warning', 'FACTS_PRICE', message))
  }

  if (!ACCENT.test(String(episode.accent ?? ''))) {
    diagnostics.push(diagnostic('error', 'EPISODE_ACCENT', '主题色需要 #RRGGBB。'))
  }
  try {
    validateCuts(episode.cuts ?? {})
  } catch (error) {
    if (error instanceof ScriptError) diagnostics.push(diagnostic('error', 'EPISODE_CUTS', error.message))
    else throw error
  }

  let parsed = { chapters: [], rows: [], numbers: [], nextIds: {}, warnings: [] }
  try {
    parsed = parseScript(input.script ?? '', {
      facts,
      pronounce: episode.pronounce ?? {},
      knownIds: episode.lineIds ?? {},
    })
    for (const message of parsed.warnings) diagnostics.push(diagnostic('warning', 'SCRIPT_HEADING', message))
  } catch (error) {
    if (error instanceof ScriptError) diagnostics.push(diagnostic('error', 'SCRIPT', error.message))
    else throw error
  }

  let shots = []
  try {
    const filled = fill(storyboard, facts)
    const result = validateStoryboard(filled, { rows: parsed.rows, assets })
    shots = result.shots
    diagnostics.push(...result.diagnostics)
  } catch (error) {
    if (error instanceof FactsError) {
      diagnostics.push(diagnostic('error', 'STORYBOARD_FACT', error.message))
    } else {
      throw error
    }
  }

  const checks = numberChecks(parsed.rows, isObject(episode.numbers) ? episode.numbers : {})
  const numbers = numberSummary(checks)
  if (numbers.total > 0) {
    if (numbers.unresolved > 0) {
      diagnostics.push(diagnostic(
        'warning',
        'SCRIPT_NUMBERS',
        `${numbers.total} 句含数字：${numbers.statistical} 条统计、${numbers.descriptive} 条描述；${numbers.unresolved} 条统计还没有来源，出片前必须补齐。`,
      ))
    } else {
      diagnostics.push(diagnostic(
        'info',
        'SCRIPT_NUMBERS',
        `${numbers.total} 句含数字：${numbers.statistical} 条统计均有来源，${numbers.descriptive} 条为描述性数字。`,
      ))
    }
  }

  // Sentence-level fact checking is read-only: it annotates the plan and adds
  // a warning diagnostic, but never blocks a save or the existing number gate.
  const factCheck = checkFacts({
    rows: parsed.rows,
    facts,
    rawFacts: factsSource,
    numbers: isObject(episode.numbers) ? episode.numbers : {},
  })
  if (factsOk && factCheck.summary.numbered > 0 && !factCheck.summary.pass) {
    diagnostics.push(diagnostic('warning', 'FACT_CHECK', factCheckSummaryText(factCheck.summary)))
  }

  const errors = diagnostics.filter((item) => item.level === 'error')
  const scriptIssues = errors.some((item) => item.code === 'SCRIPT' || item.code === 'EPISODE_CUTS' || item.code === 'EPISODE_ACCENT')
  const evidenceIssues = !factsOk
  const storyboardIssues = errors.some((item) => item.code.startsWith('SHOT') || item.code === 'CHAPTER_WITHOUT_SHOT' || item.code === 'STORYBOARD_FACT')
  const hasRuns = Object.keys(factsSource.runs ?? {}).length > 0
  const hasAssets = Object.keys(assets).length > 0

  const stages = [
    stage('script', scriptIssues ? 'issues' : parsed.rows.length === 0 ? 'empty' : 'ready',
      scriptIssues ? '稿件有错误' : parsed.rows.length === 0 ? '还没有句子' : `${parsed.chapters.length} 章 · ${parsed.rows.length} 句`),
    stage('evidence', evidenceIssues ? 'issues' : !hasRuns && !hasAssets ? 'empty' : 'ready',
      evidenceIssues ? '事实表有错误' : !hasRuns && !hasAssets ? '还没有事实或素材' : `${Object.keys(factsSource.runs ?? {}).length} 组数字 · ${Object.keys(assets).length} 个素材`),
    stage('storyboard', storyboardIssues ? 'issues' : shots.length === 0 ? 'empty' : 'ready',
      storyboardIssues ? '分镜有错误' : shots.length === 0 ? '还没有镜头' : `${shots.length} 个镜头`),
    stage('voice', 'empty', '还没有配音'),
    stage('cut', 'empty', '还未出片'),
  ]

  const firstOpen = stages.find((item) => item.state !== 'ready')
  const summary = {
    stage: firstOpen ? firstOpen.id : 'cut',
    chapters: parsed.chapters.length,
    lines: parsed.rows.length,
    shots: shots.length,
    issues: errors.length,
    numbers,
    factCheck: factCheck.summary,
    // "Ready to cut" means every stage is ready. Editing stages alone are not
    // enough: until voice and render land, an episode is never deliverable.
    ready: errors.length === 0 && parsed.rows.length > 0 && shots.length > 0
      && numbers.unresolved === 0 && stages.every((item) => item.state === 'ready'),
  }

  return {
    episode: {
      id: episode.id,
      number: episode.number,
      title: episode.title,
      subtitle: episode.subtitle ?? '',
      summary: episode.summary ?? '',
      accent: episode.accent,
      coverAt: episode.coverAt,
      tail: episode.tail,
      voiceMode: episode.voiceMode,
      revision: episode.revision,
    },
    chapters: parsed.chapters.map((name, index) => ({
      index,
      name,
      lines: parsed.rows.filter((row) => row.chapterIndex === index).length,
      chars: parsed.rows.filter((row) => row.chapterIndex === index).reduce((sum, row) => sum + row.chars, 0),
    })),
    rows: parsed.rows.map((row) => ({
      index: row.index,
      stableId: row.stableId,
      chapterIndex: row.chapterIndex,
      chapter: row.chapter,
      // The editor must start from the unresolved source line, not the
      // spoken/filled form: `{{fact}}` variables and pronounce rules belong
      // to the script and are re-applied by the parser on the next plan.
      raw: row.raw,
      text: row.text,
      sub: row.sub,
      chars: row.chars,
      hasNumber: row.hasNumber,
    })),
    numbers: parsed.numbers,
    numberChecks: checks,
    factCheck,
    facts,
    shots: shots.map((shot, index) => ({
      index: index + 1,
      line: shot.line,
      layout: shot.layout ?? '全屏',
      sources: shot.sources ?? [],
      title: shot.title ?? null,
      stamp: shot.stamp ?? null,
      bars: shot.bars ?? null,
      number: shot.number ?? null,
      // Edit controls need the stored timing, not a zero default. Absent
      // values stay null so the client can apply the engine's own defaults
      // without silently resetting a shot that was already nudged.
      off: shot.off ?? null,
      numberDelay: shot.numberDelay ?? null,
      numberEffect: shot.numberEffect ?? null,
    })),
    diagnostics,
    stages,
    summary,
    lineIds: parsed.nextIds,
  }
}

export { STAGES }
