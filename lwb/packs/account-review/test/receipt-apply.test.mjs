import assert from 'node:assert/strict'
import { mkdtemp, mkdir, readdir, readFile, rm, stat, unlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import AccountReviewGateway from '../gateway.mjs'

const mappingCsv = [
  '内容ID,平台,平台作品ID,标题,发布时刻,匹配方式,相似度,配对对象,切片',
  'C1,bili,BV1exact,B站标题,2026-12-17 19:45:00,锚点,,,',
  '"C2",douyin,"dy-2","抖音标题 实测",2026-12-16 19:40:00,单平台,,,',
  'C3,douyin,dy-3,完全不同的视频,2026-10-01 10:00:00,单平台,,,',
].join('\n')

const dyReceipt = { runId: 'r-dy', platform: 'douyin', title: '抖音标题 实测', state: 'submitted', workId: null, observedAt: '2026-12-16T11:45:00.000Z' }
const biliReceipt = { runId: 'r-bili', platform: 'bilibili', title: 'B站标题', state: 'published', workId: 'BV1exact' }

function gatewayFor(root) {
  return Object.assign(Object.create(AccountReviewGateway.prototype), {
    ctx: {
      accountReviewScope: { request: operation => operation() },
      accountReviewWorkspace: { workspacePath: root },
    },
  })
}

async function filesUnder(root) {
  const files = []
  async function walk(dir) {
    for (const entry of await readdir(dir, { withFileTypes: true })) {
      const path = join(dir, entry.name)
      if (entry.isDirectory()) await walk(path)
      else files.push(path.slice(root.length + 1))
    }
  }
  await walk(root)
  return files.sort()
}

async function setup(t, { csv = mappingCsv } = {}) {
  const root = await mkdtemp(join(tmpdir(), 'ar-receipt-apply-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const contract = join(root, 'project', '数据', '契约')
  await mkdir(contract, { recursive: true })
  if (csv !== null) await writeFile(join(contract, '内容映射.csv'), csv, 'utf8')
  await mkdir(join(root, 'project', '报告'), { recursive: true })
  await writeFile(join(root, 'project', '报告', '诊断.md'), 'sentinel report', 'utf8')
  await writeFile(join(root, 'project', '旧库.sqlite'), 'sentinel old db', 'utf8')
  return {
    root,
    contract,
    mappingFile: join(contract, '内容映射.csv'),
    feedbackFile: join(root, 'state', 'receipt-feedback.json'),
    supplementFile: join(contract, '回执映射.csv'),
    gateway: gatewayFor(root),
  }
}

test('confirm → apply writes derived feedback, is idempotent and leaves original artifacts untouched', async (t) => {
  const { root, contract, mappingFile, feedbackFile, supplementFile, gateway } = await setup(t)
  const receipts = [dyReceipt]
  const mappingBefore = await readFile(mappingFile, 'utf8')
  const reportBefore = await readFile(join(root, 'project', '报告', '诊断.md'), 'utf8')
  const dbBefore = await readFile(join(root, 'project', '旧库.sqlite'), 'utf8')

  const empty = await gateway.receiptCrossCheck({ receipts })
  assert.equal(empty.receiptFeedback.status, 'none')
  assert.equal(empty.receiptFeedback.confirmed, 0)
  assert.match(empty.receiptFeedback.summary, /还没有已确认/u)

  await gateway.confirmReceiptLink({ runId: 'r-dy', platform: 'douyin', contentId: 'C2' })
  const pending = await gateway.receiptCrossCheck({ receipts })
  assert.equal(pending.receiptFeedback.status, 'none')
  assert.equal(pending.receiptFeedback.confirmed, 1)
  assert.equal(pending.receiptFeedback.applicable, 1)
  assert.equal(pending.receiptFeedback.suggestions.length, 1)
  assert.equal(pending.receiptFeedback.suggestions[0].applied, false)
  assert.ok(pending.receiptFeedback.suggestions[0].cannotProve.some(line => line.includes('播放')))

  const beforeFiles = await filesUnder(root)
  const first = await gateway.applyReceiptLinks({ receipts })
  assert.equal(first.schema, 'lwb.receipt-feedback/1')
  assert.equal(first.changed, true)
  assert.deepEqual(first.counts, { links: 1, confirmed: 1, rejected: 0, applied: 1, invalid: 0, receiptMissing: 0 })
  assert.equal(first.applied.length, 1)
  const applied = first.applied[0]
  assert.equal(applied.contentId, 'C2')
  assert.equal(applied.platform, 'douyin')
  assert.equal(applied.platformName, '抖音')
  assert.equal(applied.workId, 'dy-2')
  assert.equal(applied.runId, 'r-dy')
  assert.equal(applied.receiptState, 'submitted')
  assert.equal(applied.receiptStateLabel, '已提交（待核实）')
  assert.equal(applied.receiptTitle, '抖音标题 实测')
  assert.equal(applied.source, 'human-confirmed')
  assert.ok(applied.confirmedAt)
  assert.ok(applied.appliedAt)
  assert.equal(first.invalid.length, 0)
  assert.equal(first.feedback.length, 1)
  assert.match(first.feedback[0].suggestion, /不能当作已公开|不等于已公开/u)

  const feedbackRaw = await readFile(feedbackFile, 'utf8')
  const feedback = JSON.parse(feedbackRaw)
  assert.equal(feedback.schema, 'lwb.receipt-feedback/1')
  assert.equal(feedback.generatedAt, first.generatedAt)
  assert.equal(feedback.applied.length, 1)
  assert.equal(feedback.applied[0].runId, 'r-dy')
  const csvText = await readFile(supplementFile, 'utf8')
  assert.equal(csvText, first.supplementCsv)
  assert.ok(csvText.startsWith('\ufeff'))
  const csvLines = csvText.replace(/^\ufeff/u, '').trimEnd().split('\n')
  assert.equal(csvLines.length, 2)
  assert.match(csvLines[0], /^内容ID,平台,平台作品ID,标题,回执运行ID,回执状态,回执状态说明,确认时间,应用时间,回执标题,回执作品ID,来源,切片,同内容作品$/u)
  assert.match(csvLines[1], /^C2,douyin,dy-2,抖音标题 实测,r-dy,submitted,已提交（待核实）,/u)
  assert.match(csvLines[1], /,人工确认,,douyin:dy-2$/u, 'the supplement keeps the content work list, not only the first row')

  // Original mapping, report and old database are untouched; only the two derived files are new.
  assert.equal(await readFile(mappingFile, 'utf8'), mappingBefore)
  assert.equal(await readFile(join(root, 'project', '报告', '诊断.md'), 'utf8'), reportBefore)
  assert.equal(await readFile(join(root, 'project', '旧库.sqlite'), 'utf8'), dbBefore)
  const afterFiles = await filesUnder(root)
  assert.deepEqual(afterFiles.filter(file => !beforeFiles.includes(file)), [
    'project/数据/契约/回执映射.csv', 'state/receipt-feedback.json',
  ])

  // Re-applying the same inputs changes nothing and does not duplicate rows.
  const second = await gateway.applyReceiptLinks({ receipts })
  assert.equal(second.changed, false)
  assert.equal(second.generatedAt, first.generatedAt)
  assert.deepEqual(second.applied, first.applied)
  assert.equal(second.counts.applied, 1)
  assert.equal(second.applied.length, 1)
  assert.equal(await readFile(feedbackFile, 'utf8'), feedbackRaw)
  assert.equal(await readFile(supplementFile, 'utf8'), csvText)

  const cross = await gateway.receiptCrossCheck({ receipts })
  assert.equal(cross.receiptFeedback.status, 'applied')
  assert.equal(cross.receiptFeedback.confirmed, 1)
  assert.equal(cross.receiptFeedback.applied, 1)
  assert.equal(cross.receiptFeedback.applicable, 1)
  assert.equal(cross.receiptFeedback.invalid, 0)
  assert.equal(cross.receiptFeedback.suggestions[0].applied, true)
  assert.match(cross.receiptFeedback.summary, /已确认 1 条回执关联，已应用 1 条/u)
  assert.equal(cross.receiptFeedback.supplementCsv, csvText)

  const read = await gateway.receiptFeedback()
  assert.equal(read.available, true)
  assert.equal(read.counts.applied, 1)
  assert.equal(read.supplementCsv, csvText)
  assert.equal(read.applied[0].contentId, 'C2')
})

test('mapping changes mark applied feedback stale; conflicts are not re-pointed and the original mapping is never rewritten', async (t) => {
  const { mappingFile, feedbackFile, supplementFile, gateway } = await setup(t)
  const receipts = [dyReceipt]
  await gateway.confirmReceiptLink({ runId: 'r-dy', platform: 'douyin', contentId: 'C2' })
  const first = await gateway.applyReceiptLinks({ receipts })
  assert.equal(first.counts.applied, 1)

  const changedMapping = mappingCsv.replace('dy-2', 'dy-9')
  assert.notEqual(changedMapping, mappingCsv)
  await writeFile(mappingFile, changedMapping, 'utf8')
  const cross = await gateway.receiptCrossCheck({ receipts })
  assert.equal(cross.receiptFeedback.status, 'stale')
  assert.ok(cross.receiptFeedback.staleReasons.some(reason => reason.includes('内容映射')))
  assert.equal(cross.receiptFeedback.invalid, 1)
  assert.equal(cross.receiptFeedback.invalidRows[0].code, 'mapping-changed')
  assert.equal(cross.receiptFeedback.suggestions.length, 0)

  const afterChange = await gateway.applyReceiptLinks({ receipts })
  assert.equal(afterChange.counts.applied, 0)
  assert.equal(afterChange.counts.invalid, 1)
  assert.equal(afterChange.invalid[0].code, 'mapping-changed')
  assert.match(afterChange.invalid[0].reason, /dy-2.*dy-9/u)
  assert.equal(await readFile(mappingFile, 'utf8'), changedMapping, 'apply must not rewrite 内容映射.csv')
  const afterChangeCsv = (await readFile(supplementFile, 'utf8')).replace(/^\ufeff/u, '').trimEnd().split('\n')
  assert.equal(afterChangeCsv.length, 1, 'a stale applied row is removed from 回执映射.csv')
  assert.equal(JSON.parse(await readFile(feedbackFile, 'utf8')).applied.length, 0)

  // A mapping row that disappeared is reported as mapping-missing, not silently re-linked.
  const withoutC2 = mappingCsv.split('\n').filter(line => !line.includes('C2')).join('\n')
  await writeFile(mappingFile, withoutC2, 'utf8')
  const removed = await gateway.applyReceiptLinks({ receipts })
  assert.equal(removed.counts.applied, 0)
  assert.equal(removed.invalid[0].code, 'mapping-missing')
  assert.equal(await readFile(mappingFile, 'utf8'), withoutC2)

  // Restoring the original mapping lets the still-confirmed link apply again.
  await writeFile(mappingFile, mappingCsv, 'utf8')
  const restored = await gateway.applyReceiptLinks({ receipts })
  assert.equal(restored.counts.applied, 1)
  assert.equal(restored.applied[0].workId, 'dy-2')
  const restoredCross = await gateway.receiptCrossCheck({ receipts })
  assert.equal(restoredCross.receiptFeedback.status, 'applied')
})

test('invalid links, missing mapping, missing links and missing receipt state are handled explicitly', async (t) => {
  const { root, contract, mappingFile, gateway } = await setup(t)
  await mkdir(join(root, 'state'), { recursive: true })
  const at = '2026-12-17T15:00:00.000Z'
  await writeFile(join(root, 'state', 'receipt-links.json'), JSON.stringify({
    schemaVersion: 1,
    links: {
      'r-bili': { runId: 'r-bili', platform: 'bilibili', reviewPlatform: 'bili', decision: 'confirmed', contentId: 'C1', mappingWorkId: 'BV1exact', title: 'B站标题', confirmedAt: at },
      'r-missing': { runId: 'r-missing', platform: 'douyin', reviewPlatform: 'douyin', decision: 'confirmed', contentId: 'NOPE', mappingWorkId: 'dy-x', confirmedAt: at },
      'r-moved': { runId: 'r-moved', platform: 'douyin', reviewPlatform: 'douyin', decision: 'confirmed', contentId: 'C2', mappingWorkId: 'dy-old', confirmedAt: at },
      'r-nowork': { runId: 'r-nowork', platform: 'douyin', reviewPlatform: 'douyin', decision: 'confirmed', contentId: 'C3', confirmedAt: at },
      'r-xhs': { runId: 'r-xhs', platform: 'xiaohongshu', decision: 'confirmed', contentId: 'C1', mappingWorkId: 'x', confirmedAt: at },
      'r-reject': { runId: 'r-reject', platform: 'douyin', decision: 'rejected', contentId: null, confirmedAt: at },
    },
  }, null, 2), 'utf8')
  const mappingBefore = await readFile(mappingFile, 'utf8')

  const applied = await gateway.applyReceiptLinks({ receipts: [biliReceipt] })
  assert.deepEqual(applied.counts, { links: 6, confirmed: 5, rejected: 1, applied: 1, invalid: 4, receiptMissing: 0 })
  assert.equal(applied.applied[0].contentId, 'C1')
  assert.equal(applied.applied[0].platform, 'bili')
  assert.equal(applied.applied[0].platformName, 'B站')
  assert.equal(applied.applied[0].receiptState, 'published')
  assert.equal(applied.applied[0].receiptStateLabel, '已公开')
  assert.deepEqual(applied.invalid.map(item => item.code).sort(), [
    'mapping-changed', 'mapping-missing', 'missing-mapping-work-id', 'unsupported-platform',
  ])
  assert.match(applied.feedback[0].suggestion, /不要用回执状态推断/u)
  assert.equal(applied.feedback[0].cannotProve.some(line => line.includes('表现')), true)

  // Without the receipt ledger the link still applies, but its receipt state is explicitly unknown.
  const noReceipts = await gateway.applyReceiptLinks({ receipts: [] })
  assert.equal(noReceipts.counts.applied, 1)
  assert.equal(noReceipts.counts.receiptMissing, 1)
  assert.equal(noReceipts.applied[0].receiptState, null)
  assert.equal(noReceipts.applied[0].receiptStateLabel, '未知')
  assert.equal(noReceipts.feedback[0].cannotProve.some(line => line.includes('回执状态未知')), true)

  // A missing receipt-links.json behaves like no confirmations and invalidates the old derived row.
  await unlink(join(root, 'state', 'receipt-links.json'))
  const stale = await gateway.receiptCrossCheck({ receipts: [biliReceipt] })
  assert.equal(stale.receiptFeedback.status, 'stale')
  assert.ok(stale.receiptFeedback.staleReasons.some(reason => reason.includes('不再成立')))
  const cleared = await gateway.applyReceiptLinks({ receipts: [biliReceipt] })
  assert.equal(cleared.counts.confirmed, 0)
  assert.equal(cleared.counts.applied, 0)
  assert.equal((await readFile(join(contract, '回执映射.csv'), 'utf8')).replace(/^\ufeff/u, '').trimEnd().split('\n').length, 1)
  assert.equal(await readFile(mappingFile, 'utf8'), mappingBefore)
  const zeroFeedback = JSON.parse(await readFile(join(root, 'state', 'receipt-feedback.json'), 'utf8'))
  assert.equal(zeroFeedback.counts.applied, 0)
  assert.equal(zeroFeedback.applied.length, 0)

  // No mapping CSV: apply fails loudly and writes nothing derived.
  const bare = await mkdtemp(join(tmpdir(), 'ar-receipt-apply-bare-'))
  t.after(() => rm(bare, { recursive: true, force: true }))
  const bareGateway = gatewayFor(bare)
  await assert.rejects(bareGateway.applyReceiptLinks({ receipts: [] }), /还没有 数据\/契约\/内容映射\.csv/u)
  await assert.rejects(stat(join(bare, 'state', 'receipt-feedback.json')), error => error.code === 'ENOENT')
})

test('clearReceiptLinks also removes the applied feedback artifacts and receipts report nothing applied', async (t) => {
  const { mappingFile, feedbackFile, supplementFile, gateway } = await setup(t)
  const receipts = [dyReceipt]
  const mappingBefore = await readFile(mappingFile, 'utf8')
  await gateway.confirmReceiptLink({ runId: 'r-dy', platform: 'douyin', contentId: 'C2' })
  await gateway.applyReceiptLinks({ receipts })
  assert.ok((await stat(feedbackFile)).isFile())
  assert.ok((await stat(supplementFile)).isFile())
  assert.equal((await gateway.receiptFeedback()).available, true)

  const cleared = await gateway.clearReceiptLinks()
  assert.deepEqual(cleared, { cleared: 1, total: 0 })
  await assert.rejects(stat(feedbackFile), error => error.code === 'ENOENT')
  await assert.rejects(stat(supplementFile), error => error.code === 'ENOENT')
  assert.equal((await gateway.receiptFeedback()).available, false)
  const cross = await gateway.receiptCrossCheck({ receipts })
  assert.equal(cross.receiptFeedback.status, 'none')
  assert.equal(cross.receiptFeedback.confirmed, 0)
  assert.equal(cross.receiptFeedback.applied, 0)
  assert.equal(await readFile(mappingFile, 'utf8'), mappingBefore)
})
