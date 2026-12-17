import assert from 'node:assert/strict'
import test from 'node:test'
import { buildReceiptWorkIndex } from '../auto-publish-review-index.mjs'
import { summarizeRun } from '../auto-publish-assistant.mjs'
import AutoPublishGateway from '../gateway.mjs'

const NOW = Date.parse('2026-12-17T14:10:00.000Z')
const observed = '2026-12-17T13:55:00.000Z'
const task = id => ({ id, copy: { title: `任务 ${id}` }, video: { name: 'sample.mp4' } })
const receipt = (state, extra = {}) => ({ state, evidence: state === 'unverified' ? 'none' : 'platform', source: 'driver', observedAt: observed, extras: [], ...extra })
function run(id, platform, state, extra = {}) {
  return {
    id, taskId: extra.taskId || 't1', platform, mode: 'now', status: state === 'published' ? 'succeeded' : state,
    createdAt: observed, updatedAt: observed, possibleSubmission: true, contentSha256: 'a'.repeat(64),
    result: { platform, title: `${platform} 的作品` },
    receipt: receipt(state, extra.receipt || {}), extras: [],
    authorization: { identity: { expected: '老傅', actual: '老傅', accountKey: 'key-1', profileId: 'Default', checkedAt: observed } },
    ...(extra.lastVerify ? { lastVerify: extra.lastVerify } : {}),
  }
}
const runs = [
  run('r-bili', 'bilibili', 'published', { receipt: { workId: 'BV1abc', url: 'https://www.bilibili.com/video/BV1abc/' }, lastVerify: { at: observed, ok: true, state: 'published', label: '已发布', matchedBy: 'workId', message: '平台列表回读：已发布。' } }),
  run('r-xhs', 'xiaohongshu', 'published', { receipt: { workId: 'note-1' } }),
  run('r-dy', 'douyin', 'submitted', { taskId: 't2' }),
  run('r-rehearsal', 'bilibili', 'rehearsed', { mode: 'rehearsal', receipt: {} }),
  run('r-uncertain', 'bilibili', 'unverified', { receipt: {} }),
]

test('buildReceiptWorkIndex carries work ids, links, account and content digest without rewriting anything', () => {
  const index = buildReceiptWorkIndex({ tasks: [task('t1'), task('t2')], runs, now: NOW })
  assert.equal(index.schema, 'lwb.receipt-work-index/1')
  assert.equal(index.count, 3)
  assert.equal(index.readyForReview, 2)
  assert.equal(index.missingIds, 1)
  assert.equal(index.withWorkId, 2)
  assert.equal(index.withUrl, 1)
  assert.equal(index.skippedRehearsal, 1)
  assert.deepEqual(index.countsByPlatform, { bilibili: 1, xiaohongshu: 1, douyin: 1 })
  const bili = index.rows.find(row => row.runId === 'r-bili')
  assert.equal(bili.workId, 'BV1abc')
  assert.equal(bili.url, 'https://www.bilibili.com/video/BV1abc/')
  assert.equal(bili.account.expected, '老傅')
  assert.equal(bili.contentSha256, 'a'.repeat(64))
  assert.equal(bili.lastVerify.ok, true)
  assert.equal(bili.lastVerify.matchedBy, 'workId')
  const douyin = index.rows.find(row => row.runId === 'r-dy')
  assert.equal(douyin.readyForReview, false)
  assert.equal(douyin.workId, null)
  assert.equal(index.rows.some(row => row.runId === 'r-rehearsal' || row.runId === 'r-uncertain'), false)
  assert.equal(JSON.stringify(index).includes('/Users/'), false)
  assert.equal(JSON.stringify(index).includes('sample.mp4'), false)
})

test('receiptWorkIndex narrows to one task and returns a JSON-safe payload', () => {
  const index = buildReceiptWorkIndex({ tasks: [task('t1'), task('t2')], runs, taskId: 't2', now: NOW })
  assert.equal(index.count, 1)
  assert.equal(index.rows[0].taskId, 't2')
  assert.deepEqual(JSON.parse(JSON.stringify(index)), index)
})

test('assistant run summaries expose workId and lastVerify for conversation answers', () => {
  const summary = summarizeRun(runs[0], NOW)
  assert.equal(summary.workId, 'BV1abc')
  assert.equal(summary.lastVerify.ok, true)
  assert.equal(summary.lastVerify.message, '平台列表回读：已发布。')
  assert.equal(summarizeRun(runs[2], NOW).lastVerify, null)
})

test('the receiptWorkIndex RPC scopes by task and passes a read-only index back', async () => {
  const calls = []
  const gateway = Object.assign(Object.create(AutoPublishGateway.prototype), {
    ctx: {
      autoPublishScope: { request: operation => operation() },
      autoPublishStore: {
        getTask: async (id) => { calls.push(['getTask', id]); return task(id) },
        listTasks: async () => [task('t1')],
      },
      autoPublishRuns: { list: async (query) => { calls.push(['list', query]); return runs } },
    },
  })
  const value = await gateway.receiptWorkIndex({ taskId: 't2' })
  assert.equal(value.count, 1)
  assert.deepEqual(calls, [['getTask', 't2'], ['list', { taskId: 't2', limit: 500 }]])
})
