import assert from 'node:assert/strict'
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises'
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
  assert.deepEqual(result.counts, { receipts: 4, exact: 1, candidates: 1, unmatched: 1, unsupported: 1 })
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
  assert.equal(JSON.stringify(result).includes('不会改写'), true)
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
})
