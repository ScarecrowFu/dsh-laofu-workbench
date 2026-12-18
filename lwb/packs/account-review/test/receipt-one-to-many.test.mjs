import assert from 'node:assert/strict'
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'

import AccountReviewGateway from '../gateway.mjs'
import {
  buildReceiptCrossCheck,
  buildReceiptFeedback,
  parseMappingCsv,
  receiptSupplementCsv,
} from '../account-review-receipts.mjs'

// One content owns a B站 anchor plus two 抖音 works (the second one is a slice).
const mappingCsv = [
  '内容ID,平台,平台作品ID,标题,发布时刻,匹配方式,相似度,配对对象,切片',
  'C-LONG,bili,BV-long,长视频：一次讲透工作流,2026-12-10 20:00:00,锚点,,,',
  '"C-LONG",douyin,dy-main,长视频：一次讲透工作流（正片）,2026-12-10 20:05:00,标题高置信,0.95,BV-long,',
  '"C-LONG",douyin,dy-slice,长视频：一次讲透工作流（切片）,2026-12-11 20:05:00,标题高置信·切片,0.90,BV-long,是',
  'C-OTHER,douyin,dy-other,完全不同的作品,2026-11-01 10:00:00,单平台,,,',
].join('\n')

const sliceReceipt = {
  runId: 'r-slice', platform: 'douyin', title: '长视频：一次讲透工作流（切片）', state: 'submitted',
  observedAt: '2026-12-11T12:00:00.000Z',
}
const biliReceipt = {
  runId: 'r-bili', platform: 'bilibili', title: '长视频：一次讲透工作流', state: 'published', workId: 'BV-long',
}

function gatewayFor(root) {
  return Object.assign(Object.create(AccountReviewGateway.prototype), {
    ctx: {
      accountReviewScope: { request: operation => operation() },
      accountReviewWorkspace: { workspacePath: root },
    },
  })
}

async function workspaceWithMapping(t) {
  const root = await mkdtemp(join(tmpdir(), 'ar-one-to-many-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const contract = join(root, 'project', '数据', '契约')
  await mkdir(contract, { recursive: true })
  await writeFile(join(contract, '内容映射.csv'), mappingCsv, 'utf8')
  return { root, contract, gateway: gatewayFor(root) }
}

test('cross-check keeps every work/slice of a content instead of treating the first row as the only one', () => {
  const mapping = parseMappingCsv(mappingCsv)
  assert.equal(mapping.length, 4)
  assert.equal(mapping[2].slice, '是')
  assert.equal(mapping[2].pairObject, 'BV-long')

  const result = buildReceiptCrossCheck({ mapping, receipts: [sliceReceipt, biliReceipt], now: Date.parse('2026-12-17T15:00:00.000Z') })
  assert.equal(result.counts.exact, 1)
  assert.equal(result.counts.candidates, 1)

  const exact = result.results.find(row => row.runId === 'r-bili')
  assert.equal(exact.status, 'exact')
  assert.equal(exact.relatedWorks.length, 3, 'the B站 anchor must list both 抖音 works too')
  assert.deepEqual(exact.relatedWorks.map(work => work.workId).sort(), ['BV-long', 'dy-main', 'dy-slice'])
  assert.equal(exact.relation.workCount, 3)
  assert.equal(exact.relation.sliceCount, 1)
  assert.equal(exact.relation.oneToMany, true)
  assert.match(exact.note, /不是唯一一条/u)

  const slice = result.results.find(row => row.runId === 'r-slice')
  assert.equal(slice.status, 'candidate')
  // Both 抖音 works share one content id and both remain listed with their work id.
  const sameContent = slice.candidates.filter(candidate => candidate.contentId === 'C-LONG')
  assert.equal(sameContent.length, 2)
  assert.deepEqual(sameContent.map(candidate => candidate.workId).sort(), ['dy-main', 'dy-slice'])
  assert.equal(sameContent.find(candidate => candidate.workId === 'dy-slice').slice, '是')
  assert.equal(sameContent.find(candidate => candidate.workId === 'dy-main').slice, null)
  assert.equal(slice.relatedWorks.length, 3)

  assert.equal(result.relationSummary.multiWorkContents, 1)
  assert.equal(result.relationSummary.sliceRows, 1)
  assert.equal(result.relationSummary.sliceContents, 1)
  assert.equal(result.relationSummary.receiptLinkedContents, 1, 'only the exact receipt is linked before confirmation')
  const relation = result.relations.find(item => item.contentId === 'C-LONG')
  assert.equal(relation.workCount, 3)
  assert.equal(relation.sliceCount, 1)
  assert.equal(relation.receipts.length, 1)
  assert.equal(relation.receipts[0].runId, 'r-bili')
})

test('a decision with mappingWorkId confirms only that slice; confirmation counts never borrow the first row', () => {
  const mapping = parseMappingCsv(mappingCsv)
  const now = Date.parse('2026-12-17T15:00:00.000Z')
  const confirmed = buildReceiptCrossCheck({
    mapping, receipts: [sliceReceipt, biliReceipt], now,
    decisions: {
      'r-slice': { runId: 'r-slice', platform: 'douyin', decision: 'confirmed', contentId: 'C-LONG', mappingWorkId: 'dy-slice', confirmedAt: '2026-12-17T14:20:00.000Z' },
      'r-bili': { runId: 'r-bili', platform: 'bilibili', decision: 'confirmed', contentId: 'C-LONG', mappingWorkId: 'BV-long', confirmedAt: '2026-12-17T14:21:00.000Z' },
    },
  })
  const slice = confirmed.results.find(row => row.runId === 'r-slice')
  assert.equal(slice.humanConfirmed, true)
  assert.equal(slice.confirmedContentId, 'C-LONG')
  assert.equal(slice.confirmedWorkId, 'dy-slice')
  assert.equal(slice.confirmedSlice, '是')
  assert.equal(slice.confirmedTitle, '长视频：一次讲透工作流（切片）')
  assert.equal(confirmed.counts.confirmed, 2)

  // A decision pointing at the *other* 抖音 work must not confirm this slice row.
  const wrongWork = buildReceiptCrossCheck({
    mapping, receipts: [sliceReceipt], now,
    decisions: { 'r-slice': { runId: 'r-slice', platform: 'douyin', decision: 'confirmed', contentId: 'C-LONG', mappingWorkId: 'dy-main', confirmedAt: '2026-12-17T14:20:00.000Z' } },
  })
  assert.equal(wrongWork.results[0].humanConfirmed, true)
  assert.equal(wrongWork.results[0].confirmedWorkId, 'dy-main')
  assert.equal(wrongWork.results[0].confirmedSlice, null)

  // A decision whose work id is not in the receipt's candidate list is not a confirmation.
  const unrelated = buildReceiptCrossCheck({
    mapping, receipts: [sliceReceipt], now,
    decisions: { 'r-slice': { runId: 'r-slice', platform: 'douyin', decision: 'confirmed', contentId: 'C-LONG', mappingWorkId: 'dy-other', confirmedAt: '2026-12-17T14:20:00.000Z' } },
  })
  assert.equal(unrelated.results[0].humanConfirmed, false)
  assert.equal(unrelated.counts.confirmed, 0)

  const relation = confirmed.relations.find(item => item.contentId === 'C-LONG')
  assert.equal(relation.receipts.length, 2, 'two receipts for one content are both listed')
  assert.equal(relation.receipts.find(item => item.runId === 'r-slice').workId, 'dy-slice')
  assert.equal(confirmed.relationSummary.multiReceiptContents, 1)
})

test('confirmReceiptLink requires the exact workId when a content owns multiple works', async t => {
  const { root, gateway } = await workspaceWithMapping(t)
  await assert.rejects(
    gateway.confirmReceiptLink({ runId: 'r-slice', platform: 'douyin', contentId: 'C-LONG' }),
    /多条平台作品/u,
  )
  await assert.rejects(
    gateway.confirmReceiptLink({ runId: 'r-slice', platform: 'douyin', contentId: 'C-LONG', workId: 'nope' }),
    /平台作品ID不在当前内容映射/u,
  )
  const confirmed = await gateway.confirmReceiptLink({
    runId: 'r-slice', platform: 'douyin', contentId: 'C-LONG', workId: 'dy-slice',
  })
  assert.equal(confirmed.confirmed, true)
  assert.equal(confirmed.decision.mappingWorkId, 'dy-slice')
  const saved = JSON.parse(await readFile(join(root, 'state', 'receipt-links.json'), 'utf8'))
  assert.equal(saved.links['r-slice'].mappingWorkId, 'dy-slice')

  // Legacy callers with a unique contentId still work without a workId.
  const single = await gateway.confirmReceiptLink({ runId: 'r-other', platform: 'douyin', contentId: 'C-OTHER' })
  assert.equal(single.decision.mappingWorkId, 'dy-other')
})

test('apply keeps the confirmed slice row and lists every work of the content', async t => {
  const { root, gateway } = await workspaceWithMapping(t)
  const mappingFile = join(root, 'project', '数据', '契约', '内容映射.csv')
  const mappingBefore = await readFile(mappingFile, 'utf8')
  await gateway.confirmReceiptLink({ runId: 'r-slice', platform: 'douyin', contentId: 'C-LONG', workId: 'dy-slice' })
  await gateway.confirmReceiptLink({ runId: 'r-bili', platform: 'bilibili', contentId: 'C-LONG', workId: 'BV-long' })

  const applied = await gateway.applyReceiptLinks({ receipts: [sliceReceipt, biliReceipt] })
  assert.equal(applied.counts.applied, 2)
  assert.equal(applied.counts.invalid, 0)
  const slice = applied.applied.find(row => row.runId === 'r-slice')
  assert.equal(slice.workId, 'dy-slice')
  assert.equal(slice.slice, '是')
  assert.equal(slice.title, '长视频：一次讲透工作流（切片）')
  assert.equal(slice.contentWorkCount, 3)
  assert.equal(slice.contentSliceCount, 1)
  assert.deepEqual(slice.relatedWorks.map(work => work.workId).sort(), ['BV-long', 'dy-main', 'dy-slice'])
  const feedback = applied.feedback.find(item => item.runId === 'r-slice')
  assert.equal(feedback.slice, '是')
  assert.ok(feedback.canProve.some(line => line.includes('切片')))
  assert.ok(feedback.canProve.some(line => line.includes('一对多')))
  assert.ok(feedback.cannotProve.some(line => line.includes('唯一平台作品')))
  assert.match(feedback.suggestion, /不能当作已公开|不等于已公开/u)

  const csvText = applied.supplementCsv
  assert.equal(csvText, receiptSupplementCsv(applied))
  const lines = csvText.replace(/^\ufeff/u, '').trimEnd().split('\n')
  assert.match(lines[0], /^内容ID,平台,平台作品ID,标题,回执运行ID,回执状态,回执状态说明,确认时间,应用时间,回执标题,回执作品ID,来源,切片,同内容作品$/u)
  const sliceLine = lines.find(line => line.startsWith('C-LONG,douyin,dy-slice,'))
  assert.match(sliceLine, /,是,bili:BV-long; douyin:dy-main; douyin:dy-slice$/u)
  assert.equal(await readFile(mappingFile, 'utf8'), mappingBefore, 'apply must never rewrite 内容映射.csv')

  // Idempotent re-apply keeps the selected slice and generatedAt.
  const second = await gateway.applyReceiptLinks({ receipts: [sliceReceipt, biliReceipt] })
  assert.equal(second.changed, false)
  assert.equal(second.generatedAt, applied.generatedAt)
  assert.equal(second.applied.find(row => row.runId === 'r-slice').workId, 'dy-slice')
})

test('importing decisions respects mappingWorkId and refuses to guess a slice', async t => {
  const { root, gateway } = await workspaceWithMapping(t)
  const document = {
    schema: 'lwb.receipt-review-decisions/1',
    generatedAt: '2026-12-17T15:30:00.000Z',
    decisions: [
      { runId: 'r-ambiguous', platform: 'douyin', decision: 'confirmed', contentId: 'C-LONG' },
      { runId: 'r-slice', platform: 'douyin', decision: 'confirmed', contentId: 'C-LONG', mappingWorkId: 'dy-slice', decidedAt: '2026-12-17T15:20:00.000Z' },
      { runId: 'r-bad-work', platform: 'douyin', decision: 'confirmed', contentId: 'C-LONG', mappingWorkId: 'dy-nope' },
    ],
  }
  const imported = await gateway.importReceiptDecisions({ document })
  assert.equal(imported.imported, 1)
  assert.equal(imported.skipped, 2)
  assert.match(imported.errors[0].message, /多条平台作品/u)
  assert.match(imported.errors[1].message, /平台作品ID不在当前内容映射/u)
  const saved = JSON.parse(await readFile(join(root, 'state', 'receipt-links.json'), 'utf8'))
  assert.equal(saved.links['r-slice'].mappingWorkId, 'dy-slice')
  assert.equal(saved.links['r-ambiguous'], undefined)
})

test('buildReceiptFeedback matches a decision to its exact workId, not the first row of the content', () => {
  const mapping = parseMappingCsv(mappingCsv)
  const feedback = buildReceiptFeedback({
    mapping, receipts: [sliceReceipt],
    decisions: { 'r-slice': { runId: 'r-slice', platform: 'douyin', decision: 'confirmed', contentId: 'C-LONG', mappingWorkId: 'dy-main', confirmedAt: '2026-12-17T14:20:00.000Z' } },
  })
  assert.equal(feedback.counts.applied, 1)
  assert.equal(feedback.applied[0].workId, 'dy-main')
  assert.equal(feedback.applied[0].slice, null)
  assert.equal(feedback.applied[0].title, '长视频：一次讲透工作流（正片）')
  assert.equal(feedback.applied[0].contentWorkCount, 3)
  // replacing mappingWorkId with a slice selects the slice row, not row 0.
  const sliceFeedback = buildReceiptFeedback({
    mapping, receipts: [sliceReceipt],
    decisions: { 'r-slice': { runId: 'r-slice', platform: 'douyin', decision: 'confirmed', contentId: 'C-LONG', mappingWorkId: 'dy-slice', confirmedAt: '2026-12-17T14:20:00.000Z' } },
  })
  assert.equal(sliceFeedback.applied[0].workId, 'dy-slice')
  assert.equal(sliceFeedback.applied[0].slice, '是')
  assert.equal(sliceFeedback.applied[0].contentWorkCount, 3)
  // If the stored work disappears the conflict is reported, never silently moved to another slice.
  const changed = buildReceiptFeedback({
    mapping: parseMappingCsv(mappingCsv.replace('dy-slice', 'dy-slice-new')),
    receipts: [sliceReceipt],
    decisions: { 'r-slice': { runId: 'r-slice', platform: 'douyin', decision: 'confirmed', contentId: 'C-LONG', mappingWorkId: 'dy-slice', confirmedAt: '2026-12-17T14:20:00.000Z' } },
  })
  assert.equal(changed.counts.applied, 0)
  assert.equal(changed.invalid[0].code, 'mapping-changed')
})

test('evidence CSV keeps the slice column beside the confirmed work', () => {
  const mapping = parseMappingCsv(mappingCsv)
  const result = buildReceiptCrossCheck({
    mapping,
    receipts: [sliceReceipt, biliReceipt],
    now: Date.parse('2026-12-17T15:00:00.000Z'),
    decisions: { 'r-slice': { platform: 'douyin', contentId: 'C-LONG', mappingWorkId: 'dy-slice', confirmedAt: '2026-12-17T15:20:00.000Z' } },
  })
  const lines = result.evidenceCsv.replace(/^\ufeff/u, '').trimEnd().split('\n')
  assert.match(lines[0], /,确认时间,切片$/u)
  const sliceLine = lines.find(line => line.startsWith('r-slice,'))
  assert.match(sliceLine, /,人工已确认,2026-12-17T15:20:00\.000Z,是$/u)
  const exactLine = lines.find(line => line.startsWith('r-bili,'))
  assert.match(exactLine, /,exact,/u)
})

test('a mapping without the 切片 column reports the missing structure instead of guessing slices', () => {
  const legacy = parseMappingCsv('内容ID,平台,平台作品ID,标题,发布时刻,匹配方式,相似度,配对对象\nC1,bili,BV1,B站标题,2026-12-10 20:00:00,锚点,,\n')
  assert.equal(legacy.meta.hasSliceColumn, false)
  assert.equal(legacy.meta.hasPairColumn, true)
  const result = buildReceiptCrossCheck({ mapping: legacy, receipts: [], now: Date.parse('2026-12-17T15:00:00.000Z') })
  assert.equal(result.relationSummary.hasSliceColumn, false)
  assert.equal(result.relationSummary.sliceRows, 0)
  assert.equal(result.relationSummary.oneToMany, undefined)
  assert.equal(result.relations.length, 0)
})
