import assert from 'node:assert/strict'
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

import AccountReviewGateway from '../gateway.mjs'

const PACK = dirname(dirname(fileURLToPath(import.meta.url)))
const mappingCsv = [
  '内容ID,平台,平台作品ID,标题,发布时刻,匹配方式,相似度,配对对象,切片',
  'C1,bili,BV1exact,B站标题,2026-12-17 19:45:00,锚点,,,',
  'C2,douyin,dy-2,抖音标题 实测,2026-12-16 19:40:00,单平台,,,',
].join('\n')
const exactReceipt = {
  runId: 'r-bili', platform: 'bilibili', title: 'B站标题', state: 'published', workId: 'BV1exact',
}

// Mirrors the ReceiptCrossCheck `canApply` expression (client.js) so the
// exact-only UI flow can be asserted without a browser.
function canApply(receiptFeedback) {
  return Boolean(receiptFeedback && (receiptFeedback.status === 'stale'
    || (receiptFeedback.status === 'none' && receiptFeedback.confirmed > 0)))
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
  const root = await mkdtemp(join(tmpdir(), 'ar-exact-confirm-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const contract = join(root, 'project', '数据', '契约')
  await mkdir(contract, { recursive: true })
  await writeFile(join(contract, '内容映射.csv'), mappingCsv, 'utf8')
  return { root, gateway: gatewayFor(root) }
}

test('exact-only receipts have a UI confirm entry wired to contentId+workId, not just candidate rows', async () => {
  const client = await readFile(join(PACK, 'client.js'), 'utf8')
  // The exact row (status === 'exact') must render an action button: before
  // this fix decisionCell fell through to "—" and exact-only receipts could
  // never become decisions → applyReceiptLinks could never consume them.
  assert.match(client, /row\.status === 'exact'[\s\S]{0,650}?确认这条精确匹配/u)
  assert.match(client, /onClick: \(\) => void decide\(row, \{ contentId: row\.contentId, workId: exactWorkId \}\)/u)
  assert.match(client, /const exactWorkId = row\.matchedWorkId \|\| row\.workId/u)
  assert.match(client, /人工已确认（ID 精确匹配）/u)
  assert.match(client, /撤销确认/u)
})

test('exact-only flow: confirm → canApply true → apply → applied; undo goes back to not applied', async t => {
  const { root, gateway } = await workspaceWithMapping(t)
  const before = await gateway.receiptCrossCheck({ receipts: [exactReceipt] })
  const exact = before.results[0]
  assert.equal(exact.status, 'exact')
  assert.equal(exact.humanConfirmed, false, 'an exact ID match is not a human decision until confirmed')
  assert.equal(exact.confirmedContentId, null)
  assert.equal(exact.confirmedWorkId, null)
  assert.equal(before.receiptFeedback.status, 'none')
  assert.equal(before.receiptFeedback.confirmed, 0)
  assert.equal(canApply(before.receiptFeedback), false, 'exact-only before confirm is not applyable')

  // What the new exact-row button does: decide(row, { contentId: row.contentId, workId: exactWorkId }).
  const confirmed = await gateway.confirmReceiptLink({
    runId: exact.runId, platform: exact.platform, contentId: exact.contentId, workId: exact.matchedWorkId,
  })
  assert.equal(confirmed.confirmed, true)
  assert.equal(confirmed.decision.contentId, 'C1')
  assert.equal(confirmed.decision.mappingWorkId, 'BV1exact')
  const saved = JSON.parse(await readFile(join(root, 'state', 'receipt-links.json'), 'utf8'))
  assert.equal(saved.links['r-bili'].decision, 'confirmed')
  assert.equal(saved.links['r-bili'].contentId, 'C1')
  assert.equal(saved.links['r-bili'].mappingWorkId, 'BV1exact')

  const afterConfirm = await gateway.receiptCrossCheck({ receipts: [exactReceipt] })
  const exactConfirmed = afterConfirm.results[0]
  assert.equal(exactConfirmed.status, 'exact')
  assert.equal(exactConfirmed.humanConfirmed, true)
  assert.equal(exactConfirmed.confirmedContentId, 'C1')
  assert.equal(exactConfirmed.confirmedWorkId, 'BV1exact')
  assert.ok(exactConfirmed.confirmedAt, 'confirmedAt is recorded for the exact row')
  assert.equal(afterConfirm.counts.confirmed, 1)
  assert.equal(afterConfirm.receiptFeedback.status, 'none')
  assert.equal(afterConfirm.receiptFeedback.confirmed, 1)
  assert.equal(canApply(afterConfirm.receiptFeedback), true, 'confirming the exact row must enable 应用已确认回执')

  // 撤销确认 is the same clear path used by candidate rows.
  await gateway.confirmReceiptLink({ runId: exact.runId, clear: true })
  const afterUndo = await gateway.receiptCrossCheck({ receipts: [exactReceipt] })
  assert.equal(afterUndo.results[0].humanConfirmed, false)
  assert.equal(afterUndo.receiptFeedback.confirmed, 0)
  assert.equal(canApply(afterUndo.receiptFeedback), false)

  // Confirm again and apply exactly as the UI's 应用已确认回执 button does.
  await gateway.confirmReceiptLink({
    runId: exact.runId, platform: exact.platform, contentId: exact.contentId, workId: exact.matchedWorkId,
  })
  const applied = await gateway.applyReceiptLinks({ receipts: [exactReceipt] })
  assert.equal(applied.counts.confirmed, 1)
  assert.equal(applied.counts.applied, 1)
  assert.equal(applied.counts.invalid, 0)
  assert.equal(applied.applied[0].runId, 'r-bili')
  assert.equal(applied.applied[0].contentId, 'C1')
  assert.equal(applied.applied[0].workId, 'BV1exact')
  assert.equal(applied.applied[0].source, 'human-confirmed')
  const afterApply = await gateway.receiptCrossCheck({ receipts: [exactReceipt] })
  assert.equal(afterApply.receiptFeedback.status, 'applied')
  assert.equal(afterApply.receiptFeedback.applied, 1)
  assert.equal(canApply(afterApply.receiptFeedback), false, 'applied state shows 下载回执补充映射, not 应用')
  assert.equal(afterApply.receiptFeedback.suggestions[0].applied, true)
  assert.match(applied.supplementCsv, /C1,bili,BV1exact,B站标题,r-bili,published,已公开,/u)
})
