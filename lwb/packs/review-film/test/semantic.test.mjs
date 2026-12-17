import assert from 'node:assert/strict'
import test from 'node:test'
import { buildStoryboardDraft } from '../engine/draft.mjs'
import { planProject } from '../engine/project.mjs'
import { validateStoryboard } from '../engine/storyboard.mjs'
import {
  MAX_SUGGESTION_SHOTS,
  SUGGESTION_SCHEMA,
  SemanticError,
  buildSemanticInput,
  buildSemanticPrompt,
  buildSuggestionFromValue,
  checkSuggestionProject,
  parseSemanticAnswer,
} from '../engine/semantic.mjs'

function fixture() {
  const rows = [
    { index: 1, stableId: 'a', chapterIndex: 0, chapter: '开场', sub: '先看新版录屏的界面。', text: '先看新版录屏的界面。', chars: 10 },
    { index: 2, stableId: 'b', chapterIndex: 0, chapter: '开场', sub: '再看操作细节。', text: '再看操作细节。', chars: 6 },
    { index: 3, stableId: 'c', chapterIndex: 1, chapter: '第一题', sub: '两个版本放在一起对比。', text: '两个版本放在一起对比。', chars: 11 },
    { index: 4, stableId: 'd', chapterIndex: 1, chapter: '第一题', sub: '最后给出结论。', text: '最后给出结论。', chars: 7 },
  ]
  const chapters = [
    { index: 0, name: '开场', lines: 2 },
    { index: 1, name: '第一题', lines: 2 },
  ]
  const media = {
    新版: {
      kind: 'video', duration: 40.4, title: '新版录屏',
      marks: { 开场: 2.5 }, autoMarks: { 对比: 12.3 },
      file: '/Users/private/raw/new.mp4', sha256: 'secret-sha-new', thumb: 'data:image/jpeg;base64,SECRET',
    },
    旧版: { kind: 'video', duration: 30, title: '旧版录屏', marks: {}, autoMarks: { 老界面: 4 } },
    封面: { kind: 'image', title: '封面图' },
    坏素材: { kind: 'video', duration: 10, title: '损坏素材', error: '探测失败', file: '/secret/broken.mp4' },
  }
  const assets = {
    新版: { file: 'media/new.mp4' },
    旧版: { file: 'media/old.mp4' },
    封面: { file: 'media/cover.png' },
    坏素材: { file: 'media/broken.mp4' },
  }
  const draft = buildStoryboardDraft({ rows, chapters, media, episode: { number: 'EP1' } })
  return { rows, chapters, media, assets, draft }
}

function answer() {
  return {
    summary: '优先用新版录屏，对比处左右并排。',
    shots: [
      {
        line: 'a', layout: '全屏', sources: [{ id: '新版', in: '开场' }],
        rationale: '开场先交代新版界面。', confidence: 'high',
      },
      {
        line: 'c', layout: '左右', sources: [{ id: '新版', in: 12.3 }, { id: '旧版', in: 4 }],
        rationale: '两个版本在同一句话并排对照。', confidence: 'medium',
      },
    ],
  }
}

function inputOf(fx, extra = {}) {
  return {
    rows: fx.rows,
    chapters: fx.chapters,
    media: fx.media,
    assets: fx.assets,
    episode: { number: 'EP1' },
    baseRevision: 7,
    ...extra,
  }
}

function expectSemanticError(operation, code, pattern) {
  assert.throws(operation, (error) => {
    assert.ok(error instanceof SemanticError, `expected SemanticError, got ${error?.name}`)
    assert.equal(error.code, code)
    if (pattern) assert.match(error.message, pattern)
    return true
  })
}

test('the model payload carries only the whitelisted script, assets and draft summary', () => {
  const fx = fixture()
  const input = buildSemanticInput({
    rows: fx.rows,
    chapters: fx.chapters,
    media: fx.media,
    draft: fx.draft,
    episode: { number: 'EP1', title: '不该发送的期标题' },
  })
  assert.equal(input.rows.length, 4)
  assert.equal(input.chapters.length, 2)
  assert.equal(input.assets.length, 3, 'broken assets are not offered to the model')
  assert.equal(input.assets.some((asset) => asset.id === '坏素材'), false)
  assert.deepEqual(input.assets.find((asset) => asset.id === '新版').marks.manual, [{ name: '开场', at: 2.5 }])
  assert.deepEqual(input.assets.find((asset) => asset.id === '新版').marks.auto, [{ name: '对比', at: 12.3 }])
  assert.equal(input.assets.find((asset) => asset.id === '新版').title, '新版录屏')
  assert.equal(input.assets.find((asset) => asset.id === '新版').duration, 40.4)
  assert.equal(input.draft.summary, fx.draft.summary)
  assert.equal(input.draft.shotCount, fx.draft.shots.length)
  assert.ok(input.draft.sampleShots.length > 0)

  const serialized = JSON.stringify(input)
  for (const secret of ['/Users/private', 'secret-sha-new', 'base64,SECRET', '不该发送的期标题', 'media/new.mp4']) {
    assert.equal(serialized.includes(secret), false, `payload must not expose ${secret}`)
  }
  const prompt = buildSemanticPrompt(input)
  assert.ok(prompt.includes('"summary"'))
  assert.ok(prompt.includes('"layout"'))
  assert.ok(prompt.includes('"confidence"'))
  assert.ok(prompt.includes('只输出'))
})

test('input limits are explicit and make no model call', () => {
  const fx = fixture()
  const tooManyRows = Array.from({ length: 301 }, (_, index) => ({ ...fx.rows[0], stableId: `r${index}`, index: index + 1 }))
  expectSemanticError(
    () => buildSemanticInput({ rows: tooManyRows, chapters: fx.chapters, media: fx.media, draft: fx.draft }),
    'SEMANTIC_TOO_LARGE', /300/u,
  )
  const tooManyAssets = Object.fromEntries(Array.from({ length: 61 }, (_, index) => [
    `素材${index}`, { kind: 'video', duration: 10, title: `素材 ${index}` },
  ]))
  expectSemanticError(
    () => buildSemanticInput({ rows: fx.rows, chapters: fx.chapters, media: tooManyAssets, draft: fx.draft }),
    'SEMANTIC_TOO_LARGE', /60/u,
  )
  expectSemanticError(
    () => buildSemanticInput({ rows: [], chapters: fx.chapters, media: fx.media, draft: fx.draft }),
    'SEMANTIC_NO_SCRIPT',
  )
  expectSemanticError(
    () => buildSemanticInput({ rows: fx.rows, chapters: fx.chapters, media: {}, draft: fx.draft }),
    'SEMANTIC_NO_ASSET',
  )
  const longRows = Array.from({ length: 300 }, (_, index) => ({
    ...fx.rows[0], stableId: `r${index}`, index: index + 1, chapterIndex: 0, chapter: '长章',
    sub: '长'.repeat(300), text: '长'.repeat(300),
  }))
  const longInput = buildSemanticInput({
    rows: longRows, chapters: [{ index: 0, name: '长章', lines: 300 }], media: fx.media, draft: { ...fx.draft, shots: [], chapters: [] },
  })
  expectSemanticError(() => buildSemanticPrompt(longInput), 'SEMANTIC_TOO_LARGE', /上限/u)
})

test('a strict answer becomes a suggested (not approved) model record', () => {
  const fx = fixture()
  const raw = `\`\`\`json\n${JSON.stringify(answer())}\n\`\`\``
  const suggestion = parseSemanticAnswer(raw, inputOf(fx))
  assert.equal(suggestion.schema, SUGGESTION_SCHEMA)
  assert.equal(suggestion.source, 'model')
  assert.equal(suggestion.status, 'suggested')
  assert.equal(suggestion.baseRevision, 7)
  assert.equal(suggestion.shots.length, 2)
  assert.equal(suggestion.chapters.length, 2)
  assert.ok(suggestion.chapters.every((chapter) => chapter.approved === false))
  assert.equal('approvedChapters' in suggestion, false)
  assert.equal('approved' in suggestion, false)
  assert.equal(suggestion.stats.high, 1)
  assert.equal(suggestion.stats.medium, 1)
  assert.equal(suggestion.stats.low, 0)
  assert.deepEqual(suggestion.shots[0].sources, [{ id: '新版', in: '开场' }])
  assert.deepEqual(suggestion.shots[1].sources, [{ id: '新版', in: 12.3 }, { id: '旧版', in: 4 }])
  assert.deepEqual(
    Object.keys(suggestion.shots[0]).sort(),
    ['auto', 'chapterIndex', 'confidence', 'layout', 'line', 'order', 'rationale', 'sources'],
    'only whitelisted, validated shot fields survive',
  )
  assert.equal(suggestion.shots[0].chapterIndex, 0)
  assert.equal(suggestion.shots[0].order, 0)
  assert.equal(suggestion.shots[1].chapterIndex, 1)
  assert.equal(suggestion.shots[1].order, 2)
  assert.equal(suggestion.shots[0].auto, true)
  assert.deepEqual(
    validateStoryboard({ shots: suggestion.shots }, { rows: fx.rows, assets: fx.assets })
      .diagnostics.filter((item) => item.level === 'error'),
    [],
  )
})

test('low confidence is surfaced as an exception instead of silently accepted', () => {
  const fx = fixture()
  const value = answer()
  value.shots[1].confidence = 'low'
  const suggestion = buildSuggestionFromValue(value, inputOf(fx))
  assert.equal(suggestion.stats.low, 1)
  assert.equal(suggestion.chapters[1].confidence, 'low')
  assert.equal(suggestion.exceptions.length, 1)
  assert.equal(suggestion.exceptions[0].line, 'c')
  assert.match(suggestion.exceptions[0].reason, /AI 置信度低/u)
})

test('every sentence belongs to one suggested shot window, even when a shot groups several sentences', () => {
  const fx = fixture()
  const suggestion = parseSemanticAnswer(JSON.stringify(answer()), inputOf(fx))
  const anchors = new Map(suggestion.shots.map((shot) => [shot.line, shot]))
  let active = null
  for (const row of fx.rows) {
    if (anchors.has(row.stableId)) active = anchors.get(row.stableId)
    assert.ok(active, `sentence ${row.stableId} has no shot`)
    assert.equal(active.chapterIndex, row.chapterIndex, `sentence ${row.stableId} is covered by a shot from another chapter`)
  }
  assert.equal(suggestion.stats.shots, 2)
  assert.equal(fx.rows.length, 4)
})

test('malformed JSON, prose and model-empty output are rejected explicitly', () => {
  const fx = fixture()
  const input = inputOf(fx)
  expectSemanticError(() => parseSemanticAnswer('', input), 'SEMANTIC_EMPTY', /没有返回任何内容/u)
  expectSemanticError(() => parseSemanticAnswer('   \n ', input), 'SEMANTIC_EMPTY')
  expectSemanticError(() => parseSemanticAnswer('我把镜头列好了', input), 'SEMANTIC_INVALID_JSON')
  expectSemanticError(() => parseSemanticAnswer('{"summary":"x"', input), 'SEMANTIC_INVALID_JSON')
  expectSemanticError(() => parseSemanticAnswer('好的：\n{"summary":"x","shots":[]}', input), 'SEMANTIC_INVALID_JSON')
})

test('the strict output contract rejects unsafe or incomplete answers', () => {
  const fx = fixture()
  const input = inputOf(fx)
  const parsed = () => JSON.parse(JSON.stringify(answer()))
  const cases = [
    ['top-level extra key', (value) => { value.notes = '额外说明' }, /顶层/u],
    ['top-level array', () => [], /顶层/u],
    ['missing summary', (value) => { delete value.summary }, /summary/u],
    ['missing shots', (value) => { delete value.shots }, /shots/u],
    ['empty shots', (value) => { value.shots = [] }, /不能为空/u],
    ['extra shot field', (value) => { value.shots[0].auto = false }, /不允许的键/u],
    ['unknown line', (value) => { value.shots[0].line = 'zz' }, /不存在的句子/u],
    ['duplicate line', (value) => { value.shots[1].line = 'a' }, /重复引用/u],
    ['out-of-order lines', (value) => { value.shots.reverse() }, /口播顺序/u],
    ['wrong chapter start', (value) => { value.shots[0].line = 'b' }, /首镜/u],
    ['missing chapter', (value) => { value.shots = [value.shots[0]] }, /还没有分镜/u],
    ['wrong source arity', (value) => { value.shots[1].sources = [{ id: '新版' }] }, /需要 2 个素材/u],
    ['unknown source', (value) => { value.shots[0].sources[0].id = '不存在' }, /未登记或不可用/u],
    ['error source', (value) => { value.shots[0].sources[0].id = '坏素材' }, /未登记或不可用/u],
    ['unknown mark', (value) => { value.shots[0].sources[0].in = '不存在打点' }, /没有打点/u],
    ['out-of-range seconds', (value) => { value.shots[0].sources[0].in = 999 }, /超出素材时长/u],
    ['image with in', (value) => { value.shots[0].sources = [{ id: '封面', in: 1 }] }, /图片素材/u],
    ['bad confidence', (value) => { value.shots[0].confidence = 'certain' }, /confidence/u],
    ['unknown layout', (value) => { value.shots[0].layout = '画中画' }, /版式/u],
    ['bad in type', (value) => { value.shots[0].sources[0].in = { at: 1 } }, /打点名或秒数/u],
    ['missing rationale', (value) => { delete value.shots[0].rationale }, /rationale/u],
    ['source extra key', (value) => { value.shots[0].sources[0].start = 1 }, /不允许的键/u],
    ['one invalid source rejects the whole answer', (value) => { value.shots[1].sources[1].id = '不存在' }, /未登记或不可用/u],
  ]
  for (const [name, mutate, pattern] of cases) {
    const draft = parsed()
    const result = mutate(draft)
    const value = result === undefined ? draft : result
    expectSemanticError(() => buildSuggestionFromValue(value, input), 'SEMANTIC_INVALID', pattern)
  }
})

test('the suggestion cannot exceed the 300-shot limit', () => {
  const fx = fixture()
  const rows = Array.from({ length: MAX_SUGGESTION_SHOTS + 1 }, (_, index) => ({
    index: index + 1,
    stableId: `r${index}`,
    chapterIndex: 0,
    chapter: '长章',
    sub: `第 ${index + 1} 句。`,
    text: `第 ${index + 1} 句。`,
    chars: 5,
  }))
  const chapters = [{ index: 0, name: '长章', lines: rows.length }]
  const value = {
    summary: '逐句给镜头。',
    shots: rows.map((row) => ({
      line: row.stableId,
      layout: '全屏',
      sources: [{ id: '新版' }],
      rationale: '逐句配画面。',
      confidence: 'high',
    })),
  }
  expectSemanticError(
    () => buildSuggestionFromValue(value, { rows, chapters, media: fx.media, assets: fx.assets }),
    'SEMANTIC_INVALID', /300/u,
  )
})

test('the project model accepts a valid suggestion and rejects a tampered shot', () => {
  const fx = fixture()
  const project = {
    dir: '/tmp/not-sent-anywhere',
    episode: {
      id: 'ep', number: 'EP1', title: '测试', accent: '#5B7CFA', coverAt: 3, tail: 1,
      voiceMode: 'local', revision: 7, cuts: {}, pronounce: {}, lineIds: {},
    },
    script: '### 开场\n[a] 先看新版录屏的界面。\n[b] 再看操作细节。\n### 第一题\n[c] 两个版本放在一起对比。\n[d] 最后给出结论。\n',
    facts: { values: {}, prices: [0, 0, 0], runs: {}, expect: {} },
    assets: fx.assets,
    storyboard: { shots: [] },
  }
  const plan = planProject(project)
  assert.deepEqual(plan.rows.map((row) => row.stableId), ['a', 'b', 'c', 'd'])
  const suggestion = buildSuggestionFromValue(answer(), {
    rows: plan.rows,
    chapters: plan.chapters,
    media: fx.media,
    assets: fx.assets,
    episode: plan.episode,
    baseRevision: 7,
  })
  const checked = checkSuggestionProject({ project, suggestion })
  assert.equal(checked.shots.length, 2)

  const tampered = { ...suggestion, shots: [{ ...suggestion.shots[0], line: 'zz' }] }
  expectSemanticError(() => checkSuggestionProject({ project, suggestion: tampered }), 'SEMANTIC_INVALID', /项目校验/u)
})
