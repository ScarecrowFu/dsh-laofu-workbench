import assert from 'node:assert/strict'
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { buildReceiptCrossCheck, normalizeTitle, parseCsv, parseMappingCsv, titleSimilarity } from '../account-review-receipts.mjs'
import AccountReviewGateway from '../gateway.mjs'

const mappingCsv = [
  '内容ID,平台,平台作品ID,标题,发布时刻,匹配方式,相似度,配对对象,切片',
  'C1,bili,BV1exact,B站标题,2026-12-17 19:45:00,锚点,,,',
  '"C2",douyin,"dy-2","抖音标题 实测",2026-12-16 19:40:00,单平台,,,',
  'C3,douyin,dy-3,完全不同的视频,2026-10-01 10:00:00,单平台,,,',
].join('\n')

test('parseCsv handles quotes, commas and newlines inside fields', () => {
  const rows = parseCsv('a,b\n"x, y","line1\nline2"\n')
  assert.deepEqual(rows, [['a', 'b'], ['x, y', 'line1\nline2']])
  const mapping = parseMappingCsv('内容ID,平台,平台作品ID,标题,发布时刻\nC1,bili,BV1,"标题, 带逗号",2026-12-17 19:45:00\n')
  assert.equal(mapping.length, 1)
  assert.equal(mapping[0].contentId, 'C1')
  assert.equal(mapping[0].title, '标题, 带逗号')
})

test('normalized titles compare with hashtags/punctuation ignored', () => {
  assert.equal(normalizeTitle('抖音标题 实测 #AI'), '抖音标题实测')
  assert.ok(titleSimilarity('抖音标题 实测', '抖音标题 实测！') >= 0.9)
  assert.equal(titleSimilarity('', '标题'), 0)
})

test('only a matching work id is exact; title/time lookup stays a manual candidate', () => {
  const mapping = parseMappingCsv(mappingCsv)
  const receipts = [
    { runId: 'r-bili', platform: 'bilibili', title: 'B站标题', state: 'published', workId: 'BV1exact', observedAt: '2026-12-17T11:50:00.000Z' },
    { runId: 'r-dy', platform: 'douyin', title: '抖音标题 实测', state: 'submitted', workId: null, observedAt: '2026-12-16T11:45:00.000Z' },
    { runId: 'r-xhs', platform: 'xiaohongshu', title: '小红书笔记', state: 'published', workId: 'note-1' },
    { runId: 'r-unknown', platform: 'bilibili', title: '不复存在的标题', state: 'published', workId: 'BVunknown' },
  ]
  const result = buildReceiptCrossCheck({ mapping, receipts, now: Date.parse('2026-12-17T14:30:00.000Z') })
  assert.equal(result.schema, 'lwb.receipt-review-crosscheck/1')
  assert.equal(result.mappingRows, 3)
  assert.deepEqual(result.counts, { receipts: 4, exact: 1, candidates: 1, unmatched: 1, unsupported: 1, confirmed: 0, rejected: 0 })
  const bili = result.results.find(row => row.runId === 'r-bili')
  assert.equal(bili.status, 'exact')
  assert.equal(bili.contentId, 'C1')
  assert.equal(bili.matchedWorkId, 'BV1exact')
  assert.equal(bili.matchMethod, 'workId')
  const dy = result.results.find(row => row.runId === 'r-dy')
  assert.equal(dy.status, 'candidate')
  assert.notEqual(dy.status, 'exact')
  assert.equal(dy.contentId, 'C2')
  assert.ok(dy.similarity >= 0.8)
  assert.match(dy.note, /人工确认/u)
  assert.equal(result.results.find(row => row.runId === 'r-xhs').status, 'unsupported')
  assert.equal(result.results.find(row => row.runId === 'r-unknown').status, 'unmatched')
  assert.equal(JSON.stringify(result).includes('不改写'), true)
})

test('a person can confirm a candidate, but it stays a candidate annotation and never becomes exact', () => {
  const mapping = parseMappingCsv(mappingCsv)
  const receipts = [{ runId: 'r-dy', platform: 'douyin', title: '抖音标题 实测', state: 'submitted', workId: null, observedAt: '2026-12-16T11:45:00.000Z' }]
  const result = buildReceiptCrossCheck({
    mapping, receipts, now: Date.parse('2026-12-17T14:30:00.000Z'),
    decisions: { 'r-dy': { platform: 'douyin', contentId: 'C2', confirmedAt: '2026-12-17T14:20:00.000Z' } },
  })
  const row = result.results[0]
  assert.equal(result.counts.confirmed, 1)
  assert.equal(row.status, 'candidate')
  assert.equal(row.humanConfirmed, true)
  assert.equal(row.confirmedContentId, 'C2')
  assert.equal(row.matchMethod, 'title-time-candidate')
  assert.equal(row.confirmedAt, '2026-12-17T14:20:00.000Z')
})

test('a rejected candidate is recorded as humanRejected and is still not exact or confirmed', () => {
  const mapping = parseMappingCsv(mappingCsv)
  const receipts = [{ runId: 'r-dy', platform: 'douyin', title: '抖音标题 实测', state: 'submitted', workId: null, observedAt: '2026-12-16T11:45:00.000Z' }]
  const result = buildReceiptCrossCheck({
    mapping, receipts,
    decisions: { 'r-dy': { platform: 'douyin', decision: 'rejected', confirmedAt: '2026-12-17T14:20:00.000Z' } },
  })
  const row = result.results[0]
  assert.equal(result.counts.rejected, 1)
  assert.equal(result.counts.confirmed, 0)
  assert.equal(row.status, 'candidate')
  assert.equal(row.humanRejected, true)
  assert.equal(row.humanConfirmed, false)
})

test('receiptCrossCheck reads 内容映射.csv and does not fail with no exported mapping', async t => {
  const root = await mkdtemp(join(tmpdir(), 'ar-receipt-crosscheck-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const gateway = Object.assign(Object.create(AccountReviewGateway.prototype), {
    ctx: {
      accountReviewScope: { request: operation => operation() },
      accountReviewWorkspace: { workspacePath: root },
    },
  })
  const missing = await gateway.receiptCrossCheck({ receipts: [] })
  assert.equal(missing.available, false)
  assert.match(missing.reason, /内容映射\.csv/u)
  const contract = join(root, 'project', '数据', '契约')
  await mkdir(contract, { recursive: true })
  await writeFile(join(contract, '内容映射.csv'), mappingCsv, 'utf8')
  const result = await gateway.receiptCrossCheck({ receipts: [
    { runId: 'r-bili', platform: 'bilibili', title: 'B站标题', state: 'published', workId: 'BV1exact' },
  ] })
  assert.equal(result.available, true)
  assert.equal(result.counts.exact, 1)
  assert.equal(result.results[0].contentId, 'C1')

  const before = await readFile(join(contract, '内容映射.csv'), 'utf8')
  const confirmed = await gateway.confirmReceiptLink({ runId: 'r-dy', platform: 'douyin', contentId: 'C2' })
  assert.equal(confirmed.confirmed, true)
  assert.equal(confirmed.confirmedCount, 1)
  const cross = await gateway.receiptCrossCheck({ receipts: [
    { runId: 'r-dy', platform: 'douyin', title: '抖音标题 实测', state: 'submitted', observedAt: '2026-12-16T11:45:00.000Z' },
  ] })
  assert.equal(cross.counts.confirmed, 1)
  assert.equal(cross.counts.exact, 0)
  assert.equal(cross.results[0].humanConfirmed, true)
  assert.equal(cross.results[0].status, 'candidate')
  const after = await readFile(join(contract, '内容映射.csv'), 'utf8')
  assert.equal(after, before, 'confirmation must not rewrite 内容映射.csv')
  await gateway.confirmReceiptLink({ runId: 'r-dy', clear: true })
  const cleared = await gateway.receiptCrossCheck({ receipts: [
    { runId: 'r-dy', platform: 'douyin', title: '抖音标题 实测', state: 'submitted', observedAt: '2026-12-16T11:45:00.000Z' },
  ] })
  assert.equal(cleared.counts.confirmed, 0)
  const rejected = await gateway.confirmReceiptLink({ runId: 'r-dy', platform: 'douyin', action: 'reject' })
  assert.equal(rejected.rejected, true)
  const rejectedCross = await gateway.receiptCrossCheck({ receipts: [
    { runId: 'r-dy', platform: 'douyin', title: '抖音标题 实测', state: 'submitted', observedAt: '2026-12-16T11:45:00.000Z' },
  ] })
  assert.equal(rejectedCross.counts.rejected, 1)
  assert.equal(rejectedCross.results[0].humanRejected, true)
  assert.equal(await readFile(join(contract, '内容映射.csv'), 'utf8'), before, 'rejection must not rewrite 内容映射.csv')
  const clearedAll = await gateway.clearReceiptLinks()
  assert.deepEqual(clearedAll, { cleared: 1, total: 0 })
  const afterClear = await gateway.receiptCrossCheck({ receipts: [
    { runId: 'r-dy', platform: 'douyin', title: '抖音标题 实测', state: 'submitted', observedAt: '2026-12-16T11:45:00.000Z' },
  ] })
  assert.equal(afterClear.counts.rejected, 0)
  assert.equal(afterClear.counts.confirmed, 0)
  assert.equal(afterClear.results[0].humanRejected, false)
  await assert.rejects(gateway.confirmReceiptLink({ runId: 'r-dy', platform: 'douyin', contentId: 'NOPE' }), /不在当前内容映射/u)
})

test('an exported decisions file imports into state only after validating against the mapping', async t => {
  const root = await mkdtemp(join(tmpdir(), 'ar-receipt-import-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const contract = join(root, 'project', '数据', '契约')
  await mkdir(contract, { recursive: true })
  await writeFile(join(contract, '内容映射.csv'), mappingCsv, 'utf8')
  const before = await readFile(join(contract, '内容映射.csv'), 'utf8')
  const gateway = Object.assign(Object.create(AccountReviewGateway.prototype), {
    ctx: {
      accountReviewScope: { request: operation => operation() },
      accountReviewWorkspace: { workspacePath: root },
    },
  })
  const document = {
    schema: 'lwb.receipt-review-decisions/1', generatedAt: '2026-12-17T15:30:00.000Z',
    decisions: [
      { runId: 'r-dy', platform: 'douyin', decision: 'confirmed', contentId: 'C2', decidedAt: '2026-12-17T15:20:00.000Z' },
      { runId: 'r-other', platform: 'douyin', decision: 'rejected', decidedAt: '2026-12-17T15:21:00.000Z' },
      { runId: 'r-bad', platform: 'douyin', decision: 'confirmed', contentId: 'NOPE' },
    ],
  }
  const imported = await gateway.importReceiptDecisions({ document })
  assert.equal(imported.imported, 2)
  assert.equal(imported.skipped, 1)
  assert.equal(imported.errors[0].index, 2)
  assert.equal(imported.total, 2)
  assert.equal(await readFile(join(contract, '内容映射.csv'), 'utf8'), before, 'import must not rewrite 内容映射.csv')
  const cross = await gateway.receiptCrossCheck({ receipts: [
    { runId: 'r-dy', platform: 'douyin', title: '抖音标题 实测', state: 'submitted', observedAt: '2026-12-16T11:45:00.000Z' },
  ] })
  assert.equal(cross.counts.confirmed, 1)
  assert.equal(cross.results[0].humanConfirmed, true)
  await assert.rejects(gateway.importReceiptDecisions({ document: { schema: 'wrong', decisions: [] } }), /不是有效的人工判断文件/u)
})

test('slice rows are surfaced and equally close candidates are flagged ambiguous', () => {
  const mapping = parseMappingCsv([
    '内容ID,平台,平台作品ID,标题,发布时刻,匹配方式,相似度,配对对象,切片',
    'C-SLICE1,douyin,dy-a,同一标题的切片,2026-12-16 19:40:00,单平台,,,是',
    'C-SLICE2,douyin,dy-b,同一标题的切片,2026-12-16 19:41:00,单平台,,,是',
    'C-BILI-SLICE,bili,BVslice,B站切片标题,2026-12-17 19:45:00,锚点,,,是',
  ].join('\n'))
  const result = buildReceiptCrossCheck({ mapping, now: Date.parse('2026-12-17T15:00:00.000Z'), receipts: [
    { runId: 'r-bili', platform: 'bilibili', title: 'B站切片标题', state: 'published', workId: 'BVslice' },
    { runId: 'r-dy', platform: 'douyin', title: '同一标题的切片', state: 'submitted', observedAt: '2026-12-16T11:40:00.000Z' },
  ] })
  const bili = result.results.find(row => row.runId === 'r-bili')
  assert.equal(bili.status, 'exact')
  assert.equal(bili.slice, '是')
  assert.match(bili.note, /切片/u)
  const dy = result.results.find(row => row.runId === 'r-dy')
  assert.equal(dy.status, 'candidate')
  assert.equal(dy.slice, '是')
  assert.equal(dy.candidateAmbiguous, true)
  assert.equal(dy.candidates.length, 2)
  assert.match(dy.note, /多个候选/u)
})

test('evidence CSV mirrors the read-only result with human decisions and no file paths', () => {
  const mapping = parseMappingCsv(mappingCsv)
  const receipts = [
    { runId: 'r-bili', platform: 'bilibili', title: 'B站标题', state: 'published', workId: 'BV1exact' },
    { runId: 'r-dy', platform: 'douyin', title: '抖音标题 实测', state: 'submitted', observedAt: '2026-12-16T11:45:00.000Z' },
  ]
  const result = buildReceiptCrossCheck({
    mapping, receipts, now: Date.parse('2026-12-17T15:00:00.000Z'),
    decisions: { 'r-dy': { platform: 'douyin', contentId: 'C2', confirmedAt: '2026-12-17T15:20:00.000Z' } },
  })
  const lines = result.evidenceCsv.replace(/^\ufeff/u, '').trimEnd().split('\n')
  assert.equal(lines[0].split(',').length, 14)
  assert.match(lines[0], /回执运行ID.*人工判断/u)
  assert.match(lines[0], /,切片$/u)
  const exact = lines.find(line => line.startsWith('r-bili,'))
  const confirmed = lines.find(line => line.startsWith('r-dy,'))
  assert.match(exact, /,exact,C1,/u)
  assert.match(confirmed, /,candidate,C2,/u)
  assert.match(confirmed, /,人工已确认,2026-12-17T15:20:00\.000Z,$/u)
  assert.equal(result.evidenceCsv.includes('原视频'), false)
  assert.equal(result.evidenceCsv.includes('sha256'), false)
})

test('all supplied receipts are returned up to the documented 300 limit, and truncation is explicit', () => {
  const receipts = Array.from({ length: 305 }, (_, index) => ({
    runId: `r-${index}`, platform: 'wechat', title: `视频号回执 ${index}`, state: 'published',
  }))
  const result = buildReceiptCrossCheck({ mapping: [], receipts })
  assert.equal(result.receiptLimit, 300)
  assert.equal(result.truncated, true)
  assert.equal(result.counts.receipts, 300)
  assert.equal(result.results.length, 300)
  assert.equal(result.results[299].runId, 'r-299')
  const small = buildReceiptCrossCheck({ mapping: [], receipts: receipts.slice(0, 30) })
  assert.equal(small.truncated, false)
  assert.equal(small.results.length, 30, 'the result must not silently drop rows after 24')
})
