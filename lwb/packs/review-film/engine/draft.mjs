/**
 * Deterministic first draft of a storyboard.
 *
 * This is what makes "two inputs, one click" true even before a model is
 * involved: chapters are split into a handful of shots, each shot starts from
 * the best available mark, and every shot carries a reason and a confidence so
 * the agent (or the person) knows which ones deserve a second look.
 *
 * The agent refines this draft; it is not the final editorial word.
 */

export class DraftError extends Error {
  constructor(message, code = 'DRAFT') {
    super(message)
    this.name = 'DraftError'
    this.code = code
  }
}

const COMPARE = /对比|相比|左右|两个版本|前后|差异|对照/u
const MAX_SHOTS_PER_CHAPTER = 24
const MAX_SHOTS = 300

function round(value) {
  return Math.round(value * 10) / 10
}

function usableAssets(media) {
  return Object.entries(media ?? {})
    .filter(([, info]) => info && !info.error && ['video', 'image'].includes(info.kind))
    .map(([alias, info]) => ({ alias, ...info }))
}

function marksOf(asset) {
  const manual = Object.entries(asset.marks ?? {}).filter(([, value]) => Number.isFinite(Number(value)))
  const automatic = Object.entries(asset.autoMarks ?? {}).filter(([, value]) => Number.isFinite(Number(value)))
  return { manual, automatic }
}

/** Nearest usable in-point to `target`; prefers a human mark, then an auto mark. */
function chooseIn(asset, target) {
  if (asset.kind === 'image') return { in: undefined, confidence: 'high', why: '图片素材无入点' }
  const { manual, automatic } = marksOf(asset)
  const nearest = (list) => list
    .map(([name, value]) => ({ name, value: Number(value), distance: Math.abs(Number(value) - target) }))
    .sort((left, right) => left.distance - right.distance)[0] ?? null
  const human = nearest(manual)
  if (human && human.distance <= 8) return { in: human.name, confidence: 'high', why: `人工打点「${human.name}」` }
  const auto = nearest(automatic)
  if (auto && auto.distance <= 6) return { in: auto.name, confidence: 'medium', why: `自动打点「${auto.name}」` }
  const max = Math.max(0, Number(asset.duration ?? 0) - 1)
  return { in: round(Math.min(max, Math.max(0, target))), confidence: 'low', why: '按章节位置估的入点' }
}

function splitChapter(rows, shotCount) {
  const groups = []
  const size = Math.ceil(rows.length / shotCount)
  for (let index = 0; index < rows.length; index += size) groups.push(rows.slice(index, index + size))
  return groups.slice(0, MAX_SHOTS_PER_CHAPTER)
}

/**
 * @param rows - script rows with `stableId`, `chapterIndex`, `sub`, `text`.
 * @param chapters - `{ index, name, lines }` from `plan`.
 * @param media - analyzed assets (`build/media.json` shape, may include `autoMarks`).
 * @param episode - `{ number, accent }`.
 */
export function buildStoryboardDraft({ rows, chapters, media, episode = {} }) {
  const assets = usableAssets(media)
  if (assets.length === 0) throw new DraftError('本期还没有可用素材。先上传录屏或图片，再开始制作。', 'DRAFT_NO_ASSET')
  if (!rows?.length || !chapters?.length) throw new DraftError('还没有口播稿，无法生成分镜。', 'DRAFT_NO_SCRIPT')

  const rowIndex = new Map(rows.map((row, index) => [row.stableId, index]))
  const shots = []
  const chapterReports = []
  const exceptions = []
  const useCount = new Map()

  for (const chapter of chapters) {
    const chapterRows = rows.filter((row) => row.chapterIndex === chapter.index)
    if (chapterRows.length === 0) continue
    const density = episode.shotDensity === 'detailed' ? 1 : 4
    const count = Math.min(MAX_SHOTS_PER_CHAPTER, Math.max(1, Math.ceil(chapterRows.length / density)))
    const groups = splitChapter(chapterRows, count)
    const chapterShots = []
    for (let groupIndex = 0; groupIndex < groups.length; groupIndex += 1) {
      const group = groups[groupIndex]
      const text = group.map((row) => row.sub).join(' ')
      const matching = assets.filter(asset => [asset.alias, asset.title].some(label =>
        label && label.length >= 2 && (text.includes(label) || chapter.name.includes(label))))
      const primary = matching[0] ?? assets[(chapter.index + groupIndex) % assets.length]
      const secondary = assets.length > 1 ? assets[(assets.indexOf(primary) + 1) % assets.length] : null
      const compare = COMPARE.test(text) && secondary !== null && groupIndex === Math.floor(groups.length / 2)
      const target = (chapter.index + (groupIndex + 1) / (groups.length + 1)) / Math.max(1, chapters.length) * Math.max(4, primary.duration ?? 4)
      const first = chooseIn(primary, target)
      const sources = [{ id: primary.alias, ...(first.in === undefined ? {} : { in: first.in }) }]
      let confidence = first.confidence
      if (compare) {
        const second = chooseIn(secondary, target)
        sources.push({ id: secondary.alias, ...(second.in === undefined ? {} : { in: second.in }) })
        confidence = first.confidence === 'low' || second.confidence === 'low' ? 'low' : first.confidence
      }
      if (compare && sources.length === 2) {
        sources[0].label = String(primary.title ?? primary.alias).slice(0, 8)
        sources[1].label = String(secondary.title ?? secondary.alias).slice(0, 8)
      }
      const shot = {
        line: group[0].stableId,
        chapterIndex: chapter.index,
        order: rowIndex.get(group[0].stableId) ?? 0,
        layout: compare ? '左右' : '全屏',
        auto: true,
        sources,
        rationale: `覆盖第 ${group[0].index}–${group[group.length - 1].index} 句；${first.why}${compare ? '；两个版本对照' : ''}`,
        confidence,
      }
      shots.push(shot)
      chapterShots.push(shot)
      for (const source of sources) useCount.set(source.id, (useCount.get(source.id) ?? 0) + 1)
      if (!matching.length && groupIndex === 0) {
        exceptions.push({ chapter: chapter.index, chapterName: chapter.name, line: shot.line, reason: '画面按位置暂配，请核对本章素材是否支持口播结论。' })
      }
      if (confidence === 'low') {
        exceptions.push({ chapter: chapter.index, chapterName: chapter.name, line: shot.line, reason: first.why })
      }
    }
    const chapterConfidence = chapterShots.every((shot) => shot.confidence === 'high')
      ? 'high'
      : chapterShots.some((shot) => shot.confidence === 'low') ? 'low' : 'medium'
    chapterReports.push({
      index: chapter.index,
      name: chapter.name,
      lines: chapterRows.length,
      firstLine: chapterRows[0].stableId,
      lastLine: chapterRows[chapterRows.length - 1].stableId,
      shotCount: chapterShots.length,
      confidence: chapterConfidence,
      approved: false,
    })
  }

  for (const [alias, count] of useCount) {
    if (count > 6) {
      exceptions.push({ chapter: null, chapterName: '全片', line: null, reason: `素材「${alias}」被用了 ${count} 次，可能需要补素材` })
    }
  }

  if (shots.length > MAX_SHOTS) throw new DraftError(`镜头数超过 ${MAX_SHOTS}，请先精简稿件或分章。`, 'DRAFT_TOO_MANY')
  return {
    schema: 'lwb.review-film.storyboard-draft/1',
    createdAt: new Date().toISOString(),
    source: 'auto',
    status: 'proposed',
    episode: { number: episode.number ?? null },
    shots: shots.sort((left, right) => left.order - right.order),
    chapters: chapterReports,
    approvedChapters: [],
    exceptions,
    summary: `${chapterReports.length} 章 · ${shots.length} 镜 · ${exceptions.length} 个需要确认`,
  }
}