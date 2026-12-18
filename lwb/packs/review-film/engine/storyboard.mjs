/**
 * 分镜校验：把「镜头表」约束成引擎能编译的输入。
 *
 * The storyboard is the only place where editorial intent (which footage proves
 * which sentence) becomes machine input. Validation therefore runs before any
 * render and never "repairs" silently: a shot that references an unknown source
 * or an unregistered line is reported, not dropped.
 */

export const BOX = Object.freeze({
  全屏: [[0, 0, 1920, 1080]],
  左右: [[0, 0, 958, 1080], [962, 0, 958, 1080]],
  三联: Array.from({ length: 3 }, (_, index) => [index * 642, 0, 636, 1080]),
  四格: Array.from({ length: 4 }, (_, index) => [(index % 2) * 962, Math.floor(index / 2) * 542, 958, 538]),
  八格: Array.from({ length: 8 }, (_, index) => [(index % 4) * 481, Math.floor(index / 4) * 542, 477, 538]),
  竖屏: [[660, 0, 600, 1080]],
  擦除: [[0, 0, 1920, 1080], [0, 0, 1920, 1080]],
})

export const LAYOUTS = Object.freeze(Object.keys(BOX))

function isObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function diagnostic(level, code, message, extra = {}) {
  return { level, code, message, ...extra }
}

function sourceId(source) {
  if (typeof source === 'string') return source
  if (isObject(source) && typeof source.id === 'string') return source.id
  return null
}

/**
 * Validate a storyboard against the parsed script and the episode's assets.
 *
 * @returns `{ shots, diagnostics }`; `shots` keeps the caller's shot order and is
 * safe to show even when diagnostics are non-empty.
 */
export function validateStoryboard(story, { rows = [], assets = {} } = {}) {
  const diagnostics = []
  if (!isObject(story)) {
    diagnostics.push(diagnostic('error', 'STORYBOARD_INVALID', '分镜必须是对象。'))
    return { shots: [], diagnostics }
  }
  if (story.template !== undefined) {
    diagnostics.push(diagnostic('error', 'STORYBOARD_TEMPLATE', '模板起稿将在下一阶段提供；当前请直接写 shots。'))
    return { shots: [], diagnostics }
  }
  const shots = story.shots ?? []
  if (!Array.isArray(shots)) {
    diagnostics.push(diagnostic('error', 'STORYBOARD_INVALID', 'shots 必须是数组。'))
    return { shots: [], diagnostics }
  }
  if (shots.length === 0) return { shots, diagnostics }
  if (rows.length === 0) {
    diagnostics.push(diagnostic('error', 'STORYBOARD_NO_SCRIPT', '还没有口播稿，分镜无法校验。'))
    return { shots, diagnostics }
  }

  const lineIndex = new Map(rows.map((row, index) => [row.stableId, { row, index }]))
  const assetIds = new Set(Object.keys(assets ?? {}))
  const firstRowOfChapter = new Map()
  for (const row of rows) {
    if (!firstRowOfChapter.has(row.chapterIndex)) firstRowOfChapter.set(row.chapterIndex, row.stableId)
  }
  const firstShotOfChapter = new Map()
  const chaptersWithShots = new Set()
  let previousLine = -1
  let warnedMissingAssets = false
  let warnedNoTiming = false

  shots.forEach((shot, index) => {
    const where = { shot: index + 1 }
    if (!isObject(shot)) {
      diagnostics.push(diagnostic('error', 'SHOT_INVALID', `第 ${index + 1} 个镜头必须是对象。`, where))
      return
    }
    const located = lineIndex.get(shot.line)
    if (!located) {
      diagnostics.push(diagnostic('error', 'SHOT_LINE_MISSING', `第 ${index + 1} 个镜头引用了不存在的口播 ${String(shot.line)}。`, where))
      return
    }
    if (located.index < previousLine) {
      diagnostics.push(diagnostic('error', 'SHOT_ORDER', `第 ${index + 1} 个镜头的口播顺序倒退了。`, where))
    }
    previousLine = located.index

    const chapter = located.row.chapterIndex
    chaptersWithShots.add(chapter)
    if (!firstShotOfChapter.has(chapter)) {
      firstShotOfChapter.set(chapter, shot.line)
      const expected = firstRowOfChapter.get(chapter)
      if (shot.line !== expected) {
        diagnostics.push(diagnostic('error', 'SHOT_CHAPTER_START', `「${located.row.chapter}」的首镜必须绑定该章第一句。`, where))
      }
    }

    const layout = shot.layout ?? '全屏'
    if (!(layout in BOX)) {
      diagnostics.push(diagnostic('error', 'SHOT_LAYOUT', `未知版式「${layout}」。`, where))
      return
    }

    const sources = shot.sources
    if (!Array.isArray(sources) || sources.length === 0) {
      diagnostics.push(diagnostic('error', 'SHOT_SOURCES', `第 ${index + 1} 个镜头没有素材。`, where))
    } else {
      const expected = BOX[layout].length
      if (sources.length !== expected) {
        diagnostics.push(diagnostic('error', 'SHOT_SOURCE_COUNT', `${layout} 需要 ${expected} 个素材，当前 ${sources.length} 个。`, where))
      }
      for (const source of sources) {
        const id = sourceId(source)
        if (!id) {
          diagnostics.push(diagnostic('error', 'SHOT_SOURCE_INVALID', `第 ${index + 1} 个镜头有素材项缺少 id。`, where))
          continue
        }
        if (assetIds.size > 0 && !assetIds.has(id)) {
          diagnostics.push(diagnostic('error', 'SHOT_SOURCE_UNKNOWN', `素材「${id}」没有登记在本期。`, where))
        }
        if (assetIds.size === 0 && !warnedMissingAssets) {
          diagnostics.push(diagnostic('warning', 'SHOT_ASSETS_EMPTY', '本期还没有登记素材，分镜只做了结构校验。', where))
          warnedMissingAssets = true
        }
      }
    }

    if (shot.loupe !== undefined) {
      if (layout !== '全屏') diagnostics.push(diagnostic('error', 'SHOT_LOUPE_LAYOUT', '放大镜只能用于全屏镜头。', where))
      const loupe = shot.loupe
      if (!Array.isArray(loupe) || loupe.length !== 4 || !loupe.every((value) => Number.isFinite(Number(value)) && Number(value) >= 0)) {
        diagnostics.push(diagnostic('error', 'SHOT_LOUPE', '放大镜需要 [x, y, w, h]。', where))
      }
    }

    if (shot.bars !== undefined) {
      if (!isObject(shot.bars)) {
        diagnostics.push(diagnostic('error', 'SHOT_BARS', '比例条必须是对象。', where))
      } else {
        const entries = Object.entries(shot.bars)
        if (entries.length < 1 || entries.length > 4) {
          diagnostics.push(diagnostic('error', 'SHOT_BARS', '比例条需要 1–4 项。', where))
        } else {
          const values = entries.map(([, value]) => Number(value))
          if (values.some((value) => !Number.isFinite(value) || value < 0)) {
            diagnostics.push(diagnostic('error', 'SHOT_BARS', '比例条数值必须是非负数。', where))
          } else if (!values.some((value) => value > 0)) {
            diagnostics.push(diagnostic('error', 'SHOT_BARS', '比例条至少要有一个正数。', where))
          }
        }
      }
    }

    if (shot.number !== undefined) {
      const value = String(shot.number)
      if (!/^\d{1,9}(?:\.\d+)?$/u.test(value)) {
        diagnostics.push(diagnostic('error', 'SHOT_NUMBER', '数字标注需要非负数字。', where))
      }
    }

    if (shot.numberDelay !== undefined) {
      // A shot can carry the setting before it carries a number; the compiler
      // only uses it when `number` is present. Reject impossible values, not
      // an unused default.
      const delay = Number(shot.numberDelay)
      if (!Number.isFinite(delay) || delay < 0 || delay > 30) {
        diagnostics.push(diagnostic('error', 'SHOT_NUMBER_DELAY', 'numberDelay 需要 0–30 秒。', where))
      }
    }
    if (shot.numberEffect !== undefined) {
      if (shot.numberEffect !== 'roll' && shot.numberEffect !== 'pop') {
        diagnostics.push(diagnostic('error', 'SHOT_NUMBER_EFFECT', 'numberEffect 只能是 roll 或 pop。', where))
      }
    }

    if (shot.off !== undefined) {
      const off = Number(shot.off)
      if (!Number.isFinite(off) || Math.abs(off) > 60) {
        diagnostics.push(diagnostic('error', 'SHOT_OFFSET', '镜头偏移 off 需要 -60–60 秒。', where))
      }
    }

    if (shot.pin !== undefined) {
      const pin = shot.pin
      if (!Array.isArray(pin) || pin.length !== 3) {
        diagnostics.push(diagnostic('error', 'SHOT_PIN', '钉标需要 [x, y, 文字]。', where))
      } else {
        const [x, y] = [Number(pin[0]), Number(pin[1])]
        if (!(x > 80 && x < 1770) || !(y > 170 && y < 880)) {
          diagnostics.push(diagnostic('error', 'SHOT_PIN', '钉标超出安全区。', where))
        }
      }
    }

    if (shot.stamp !== undefined && String(shot.stamp).length > 9) {
      diagnostics.push(diagnostic('error', 'SHOT_STAMP', '印章最多 9 个字。', where))
    }
    if (shot.title !== undefined && String(shot.title).length > 30) {
      diagnostics.push(diagnostic('error', 'SHOT_TITLE', '画面标题过长。', where))
    }

    if (!warnedNoTiming && located.row.start === undefined) {
      diagnostics.push(diagnostic('info', 'SHOT_TIMING_PENDING', '镜头时长会在配音完成后按词时间校准。', where))
      warnedNoTiming = true
    }
  })

  for (const [chapterIndex, firstLine] of firstRowOfChapter) {
    if (chaptersWithShots.has(chapterIndex)) continue
    const row = rows.find((item) => item.stableId === firstLine)
    diagnostics.push(diagnostic('error', 'CHAPTER_WITHOUT_SHOT', `「${row?.chapter ?? `第 ${chapterIndex + 1} 章`}」还没有分镜。`))
  }

  return { shots, diagnostics }
}
