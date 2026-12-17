import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { computeFacts } from '../engine/facts.mjs'
import { checkFacts, extractClaims, factCheckSummaryText } from '../engine/fact-check.mjs'
import ReviewFilmStore from '../store.mjs'
import ReviewFilmRuns from '../runs.mjs'
import { ReviewFilmGateway } from '../gateway.mjs'

const RUN_ROWS = [
  [64652416, 137749, 445413],
  [87134080, 216625, 378131],
  [68864512, 125999, 373231],
  [95711616, 393123, 161789],
]

function fixture() {
  const raw = {
    prices: [0.02, 1, 4],
    values: { minutes: 34 },
    runs: Object.fromEntries(RUN_ROWS.map((row, index) => [String(index), {
      source: '本期测试统计',
      scope: '制作首轮',
      read: row[0],
      input: row[1],
      output: row[2],
    }])),
    compare: { 变化: ['0.tokens', '3.tokens'] },
  }
  return { raw, facts: computeFacts(raw) }
}

function rowsOf(sentences) {
  return sentences.map((sub, index) => ({
    stableId: `s${index + 1}`,
    index: index + 1,
    chapter: '实测',
    chapterIndex: 0,
    sub,
  }))
}

function check(sentences, options = {}) {
  const base = fixture()
  return checkFacts({
    rows: rowsOf(sentences),
    facts: options.facts ?? base.facts,
    rawFacts: options.rawFacts ?? (options.facts ? {} : base.raw),
  })
}

test('extractClaims reads thousands, decimals, percentages and 万/亿 magnitudes', () => {
  const claims = extractClaims('四题合计 318,594,684 tokens，成本 12.64 元，占 12.4%。')
  assert.equal(claims.length, 3)
  assert.equal(claims[0].text, '318,594,684 tokens')
  assert.equal(claims[0].value, 318594684)
  assert.equal(claims[0].dimension, 'tokens')
  assert.equal(claims[0].unit, 'tokens')
  assert.equal(claims[1].value, 12.64)
  assert.equal(claims[1].dimension, 'cost')
  assert.equal(claims[1].unit, '元')
  assert.equal(claims[2].value, 12.4)
  assert.equal(claims[2].dimension, 'percent')

  const scaled = extractClaims('3.19 亿 tokens；1,234.5 万 tokens；1.2 万元。')
  assert.deepEqual(scaled.map((claim) => claim.value), [319000000, 12345000, 12000])
  assert.deepEqual(scaled.map((claim) => claim.dimension), ['tokens', 'tokens', 'cost'])
})

test('extractClaims normalizes units and ignores dates, ordinals and identifiers', () => {
  const minute = extractClaims('新版只用了 34 分钟。')[0]
  assert.equal(minute.value, 2040)
  assert.equal(minute.displayValue, 34)
  assert.equal(minute.unit, '秒')
  assert.equal(minute.unitText, '分钟')
  assert.equal(minute.dimension, 'duration')

  const seconds = extractClaims('用了 2040 秒。')[0]
  assert.equal(seconds.value, 2040)

  assert.equal(extractClaims('12.4 个百分点')[0].dimension, 'percent')
  assert.equal(extractClaims('2 小时')[0].value, 7200)

  assert.deepEqual(extractClaims('2026 年 12 月 17 日，第 3 题，v1.2.3，GPT-4o，0 号。'), [])
  // "0 号" is a run label, not a numeric claim; the token count is the only claim.
  const labelled = extractClaims('0 号跑了 65,235,578 tokens。')
  assert.equal(labelled.length, 1)
  assert.equal(labelled[0].value, 65235578)
})

test('ranges, approximations and comparison wording are recognized conservatively', () => {
  const claims = extractClaims('12%–15% 的涨幅，约 30 万 tokens，超过 3 亿。')
  assert.equal(claims[0].kind, 'range')
  assert.equal(claims[0].low, 12)
  assert.equal(claims[0].high, 15)
  assert.equal(claims[0].dimension, 'percent')
  assert.equal(claims[1].approximate, true)
  assert.equal(claims[1].value, 300000)
  assert.equal(claims[2].comparison, 'gt')

  const range = extractClaims('3–5 亿 tokens。')[0]
  assert.equal(range.kind, 'range')
  assert.equal(range.low, 300000000)
  assert.equal(range.high, 500000000)
  assert.equal(range.dimension, 'tokens')

  const money = extractClaims('300 万到 400 万元。')[0]
  assert.equal(money.dimension, 'cost')
  assert.equal(money.low, 3000000)
  assert.equal(money.high, 4000000)

  const malformed = extractClaims('1,23 万 tokens。')[0]
  assert.equal(malformed.kind, 'ambiguous')
  assert.match(malformed.reason, /千分位/u)
})

test('exact values, rounded magnitudes, percentages and units cite the matched fact keys', () => {
  const result = check([
    '四题合计 318,594,684 tokens，成本 12.64 元。',
    '四题合计 3.19 亿 tokens。',
    '较上轮变化 47.57%。',
    '新版只用了 34 分钟。',
    '用了 2040 秒。',
    '0 号跑了 65,235,578 tokens。',
  ])
  assert.deepEqual(result.rows.map((row) => row.status), ['ok', 'ok', 'ok', 'ok', 'ok', 'ok'])
  assert.deepEqual(result.rows[0].factKeys, ['合计.tokens', '合计.cost'])
  assert.deepEqual(result.rows[0].references.map((ref) => ref.factKey), ['合计.tokens', '合计.cost'])
  assert.equal(result.rows[0].references[0].factValue, 318594684)
  assert.equal(result.rows[1].claims[0].match, 'rounded')
  assert.deepEqual(result.rows[1].factKeys, ['合计.tokens'])
  assert.deepEqual(result.rows[2].factKeys, ['变化.pct'])
  assert.deepEqual(result.rows[3].factKeys, ['minutes'])
  assert.deepEqual(result.rows[4].factKeys, ['minutes'])
  assert.deepEqual(result.rows[5].factKeys, ['0.tokens'])
  assert.equal(result.summary.ok, 6)
  assert.equal(result.summary.pass, true)
  assert.equal(result.rows[0].passed, true)
})

test('a readable number that no fact backs is no-source; a sentence without numbers is no-number', () => {
  const result = check([
    '月活 300 万。',
    '月活 300 万人。',
    '另有 999 次。',
    '查无此文。',
    '2026 年 12 月 17 日上线。',
  ])
  assert.deepEqual(result.rows.map((row) => row.status), ['no-source', 'no-source', 'no-source', 'no-number', 'no-number'])
  assert.equal(result.rows[0].hasNumber, true)
  assert.equal(result.rows[3].hasNumber, false)
  assert.deepEqual(result.rows[0].factKeys, [])
  assert.equal(result.summary.noSource, 3)
  assert.equal(result.summary.noNumber, 2)

  const empty = checkFacts({ rows: rowsOf(['新版只用了 34 分钟。']), facts: {} })
  assert.equal(empty.rows[0].status, 'no-source')
  assert.match(empty.rows[0].explanation, /事实表里找不到/u)
})

test('numbers provenance is attached to the row without changing the fact verdict', () => {
  const result = checkFacts({
    rows: rowsOf(['月活 300 万。']),
    facts: {},
    numbers: { s1: { kind: 'stat', source: '运营日报' } },
  })
  assert.equal(result.rows[0].status, 'no-source')
  assert.equal(result.rows[0].passed, false)
  assert.deepEqual(result.rows[0].provenance, { kind: 'stat', source: '运营日报' })
})

test('a claim tied to a concrete fact is mismatch, including a wrong scope label', () => {
  const result = check([
    '合计 300,000,000 tokens。',
    '新版只用了 35 分钟。',
    '合计 65,235,578 tokens。',
    '0 号跑了 318,594,684 tokens。',
  ])
  assert.deepEqual(result.rows.map((row) => row.status), ['mismatch', 'mismatch', 'mismatch', 'mismatch'])
  assert.deepEqual(result.rows[0].factKeys, ['合计.tokens'])
  assert.equal(result.rows[0].factValue, 318594684)
  assert.equal(result.rows[0].claims[0].value, 300000000)
  assert.deepEqual(result.rows[1].factKeys, ['minutes'])
  assert.deepEqual(result.rows[2].factKeys, ['合计.tokens'])
  assert.match(result.rows[2].explanation, /口径不符/u)
  assert.deepEqual(result.rows[3].factKeys, ['0.tokens'])
  assert.equal(result.summary.mismatch, 4)
  assert.equal(result.summary.pass, false)
})

test('percentages and custom plain facts match by value', () => {
  const facts = { '合计.tokens': 318594684, '合计.cost': '12.64', '变化.pct': '12.40', minutes: 34 }
  const result = check([
    '涨幅 12.4%。',
    '成本 12.64 元。',
    '新版只用了 34 分钟。',
    '涨幅 13%。',
    '变化 13%。',
  ], { facts, rawFacts: {} })
  assert.deepEqual(result.rows.map((row) => row.status), ['ok', 'ok', 'ok', 'needs-review', 'mismatch'])
  assert.deepEqual(result.rows[0].factKeys, ['变化.pct'])
  assert.deepEqual(result.rows[1].factKeys, ['合计.cost'])
  assert.deepEqual(result.rows[2].factKeys, ['minutes'])
  // Without a qualifier a percentage may describe another ratio; do not hard-fail it.
  assert.deepEqual(result.rows[3].claims[0].candidates, ['变化.pct'])
  assert.deepEqual(result.rows[4].factKeys, ['变化.pct'])
})

test('fuzzy wording and ranges never hard-fail; they are ok inside the range and needs-review otherwise', () => {
  const facts = { '合计.tokens': 318594684, '变化.pct': '12.40' }
  const result = check([
    '涨幅在 12%–15% 之间。',
    '涨幅在 20%–25% 之间。',
    '约 12%。',
    '约 30%。',
    '约 30 万 tokens。',
    '超过 12%。',
    '不到 12%。',
  ], { facts, rawFacts: {} })
  assert.deepEqual(
    result.rows.map((row) => row.status),
    ['ok', 'needs-review', 'ok', 'needs-review', 'needs-review', 'ok', 'mismatch'],
  )
  assert.equal(result.rows[0].claims[0].match, 'range')
  assert.equal(result.rows[2].claims[0].match, 'approximate')
  assert.equal(result.rows[4].claims[0].status, 'needs-review')
  assert.match(result.rows[4].explanation, /约数或区间/u)
  assert.equal(result.rows[6].claims[0].status, 'mismatch')
})

test('ambiguous scopes and Chinese numerals ask for review instead of guessing', () => {
  const facts = { '旧版.tokens': 100, '新版.tokens': 200 }
  const ambiguous = check(['旧版和 新版一共 50 tokens。', '省了三十万元。', '另有 500 tokens。'], { facts, rawFacts: {} })
  assert.equal(ambiguous.rows[0].status, 'needs-review')
  assert.match(ambiguous.rows[0].explanation, /多条事实/u)
  assert.deepEqual(ambiguous.rows[0].claims[0].candidates, ['旧版.tokens', '新版.tokens'])

  assert.equal(ambiguous.rows[1].status, 'needs-review')
  assert.equal(ambiguous.rows[1].hasNumber, true)
  assert.match(ambiguous.rows[1].explanation, /中文数字/u)

  // 500 has no matching value and no qualifier; 500 is also not a token total.
  assert.equal(ambiguous.rows[2].status, 'no-source')
})

test('checkFacts is deterministic and leaves its inputs untouched', () => {
  const input = {
    rows: rowsOf(['四题合计 3.19 亿 tokens。', '合计 300,000,000 tokens。', '查无此文。', '约 30 万 tokens。']),
    facts: fixture().facts,
    rawFacts: fixture().raw,
  }
  const before = JSON.stringify(input)
  const first = checkFacts(input)
  const second = checkFacts(input)
  assert.deepEqual(first, second)
  assert.equal(JSON.stringify(first), JSON.stringify(second))
  assert.equal(JSON.stringify(input), before)
})

test('summary counts and the summary text cover every outcome', () => {
  const result = check([
    '四题合计 318,594,684 tokens。',
    '合计 300,000,000 tokens。',
    '月活 300 万。',
    '约 30 万 tokens。',
    '查无此文。',
  ])
  assert.deepEqual(
    {
      total: result.summary.total,
      numbered: result.summary.numbered,
      ok: result.summary.ok,
      mismatch: result.summary.mismatch,
      noSource: result.summary.noSource,
      needsReview: result.summary.needsReview,
      noNumber: result.summary.noNumber,
      pass: result.summary.pass,
    },
    { total: 5, numbered: 4, ok: 1, mismatch: 1, noSource: 1, needsReview: 1, noNumber: 1, pass: false },
  )
  const text = factCheckSummaryText(result.summary)
  assert.match(text, /4 句含数字/u)
  assert.match(text, /1 句与事实不符/u)
  assert.match(text, /1 句无事实来源/u)
  assert.match(text, /1 句需人工确认/u)
})

test('plan and gateway carry factCheck through script/facts saves without blocking them', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'rf-fact-check-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const store = await new ReviewFilmStore(root).init()
  const runs = await new ReviewFilmRuns({ workspacePath: root, background: (promise) => promise }).init()
  const context = { workspacePath: root }
  const scope = { request: (operation) => operation(context), context: async () => context, signal: undefined }
  const gateway = Object.create(ReviewFilmGateway.prototype)
  gateway.ctx = {
    reviewFilmScope: scope,
    reviewFilmStore: store,
    reviewFilmRuns: runs,
    reviewFilmDoctor: async () => ({}),
  }

  const created = await store.create('事实回查')
  const script = await gateway.saveScript({
    id: created.id,
    text: '### 实测\n[a] 新版只用了 35 分钟。\n[b] 查无此文。\n',
    expectedRevision: created.revision,
  })
  assert.equal(script.plan.factCheck.summary.noSource, 1)
  assert.equal(script.plan.factCheck.rows[0].status, 'no-source')
  assert.equal(script.plan.factCheck.rows[1].status, 'no-number')

  const saved = await gateway.saveFacts({
    id: created.id,
    source: JSON.stringify({ prices: [0, 0, 0], values: { minutes: 34 }, runs: {}, expect: {} }),
    expectedRevision: script.episode.revision,
  })
  assert.equal(saved.plan.factCheck.rows[0].status, 'mismatch')
  assert.deepEqual(saved.plan.factCheck.rows[0].factKeys, ['minutes'])
  assert.deepEqual(saved.plan.summary.factCheck, saved.plan.factCheck.summary)
  assert.ok(saved.plan.diagnostics.some((item) => item.code === 'FACT_CHECK' && item.level === 'warning'))
  // A mismatch is reported as a warning: it never turns the save into an error.
  assert.equal(saved.plan.summary.issues, 0)
  assert.equal(saved.plan.summary.factCheck.mismatch, 1)
  assert.equal(saved.plan.summary.factCheck.pass, false)
  assert.equal(saved.plan.summary.ready, false)

  const direct = await gateway.factCheck({ id: created.id })
  assert.deepEqual(direct, saved.plan.factCheck)
  const episode = await gateway.getEpisode({ id: created.id })
  assert.deepEqual(episode.plan.factCheck, direct)
})
