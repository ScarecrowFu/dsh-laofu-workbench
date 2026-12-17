import assert from 'node:assert/strict'
import test from 'node:test'
import { duplicateDecision, outcomeOf, priorForItem } from '../auto-publish-ledger.mjs'

const SHA = 'a'.repeat(64)
const OTHER = 'b'.repeat(64)
const task = { id: 'task-new', copy: { title: '新品 199 元' } }
const oldTask = { id: 'task-old', copy: { title: '另一条同名视频' } }

function item(overrides = {}) {
  return {
    id: 'douyin', contentSha256: SHA,
    identity: { ok: true, expected: '老傅', actual: '老傅', accountKey: 'uid-1', key: 'key:uid-1', profileId: 'work' },
    ...overrides,
  }
}

function run(overrides = {}) {
  return {
    id: 'run-1', taskId: 'task-old', platform: 'douyin', status: 'succeeded', mode: 'now',
    contentSha256: SHA, profileId: 'work',
    authorization: { contentSha256: SHA, identity: { expected: '老傅', actual: '老傅', accountKey: 'uid-1', key: 'key:uid-1', profileId: 'work' } },
    receipt: { state: 'published', observedAt: '2026-12-17T10:00:00.000Z' },
    finishedAt: '2026-12-17T10:00:00.000Z', ...overrides,
  }
}

test('a copied video in another task is still the same substance', () => {
  const prior = priorForItem({ taskId: 'task-new', item: item(), runs: [run()], tasks: [task, oldTask] })
  assert.equal(prior.length, 1)
  assert.equal(prior[0].runId, 'run-1')
  assert.equal(prior[0].sameTask, false)
  assert.equal(prior[0].taskTitle, '另一条同名视频')
  assert.match(prior[0].reason, /已.*发到抖音/u)
})

test('different content, platform or account is not a duplicate', () => {
  assert.equal(priorForItem({ taskId: 'task-new', item: item(), runs: [run({ contentSha256: OTHER })], tasks: [task, oldTask] }).length, 0)
  assert.equal(priorForItem({ taskId: 'task-new', item: item(), runs: [run({ platform: 'bilibili' })], tasks: [task, oldTask] }).length, 0)
  const differentAccount = run({ authorization: { contentSha256: SHA, identity: { expected: '另一个号', actual: '另一个号', accountKey: 'uid-2', key: 'key:uid-2', profileId: 'work' } } })
  assert.equal(priorForItem({ taskId: 'task-new', item: item(), runs: [differentAccount], tasks: [task, oldTask] }).length, 0)
})

test('a prior record without a platform account cannot prove it is a different account', () => {
  const unknown = run({ authorization: { contentSha256: SHA }, profileId: 'other-profile' })
  const prior = priorForItem({ taskId: 'task-new', item: item(), runs: [unknown], tasks: [task, oldTask] })
  assert.equal(prior.length, 1)
  assert.equal(prior[0].identityMatch, 'unknown')
  assert.match(prior[0].reason, /没有可比较的平台账号/u)
})

test('unverified submission blocks until verified, even with a repost acknowledgement', () => {
  const uncertain = run({ status: 'unverified', possibleSubmission: true, receipt: { state: 'unverified' }, finishedAt: '2026-12-17T10:00:00.000Z' })
  const prior = priorForItem({ taskId: 'task-new', item: item(), runs: [uncertain], tasks: [task, oldTask] })
  assert.equal(prior[0].requiresVerification, true)
  assert.equal(duplicateDecision(prior, { confirmed: true, reason: '重发', priorRunIds: ['run-1'] }).code, 'VERIFY_FIRST')
  const verifiedNotFound = run({ status: 'failed', possibleSubmission: false, receipt: { state: 'not_found' }, verifiedNotPublished: true, failure: { code: 'VERIFIED_NOT_PUBLISHED' } })
  assert.equal(priorForItem({ taskId: 'task-new', item: item(), runs: [verifiedNotFound], tasks: [task, oldTask] }).length, 0)
})

test('a verified prior submission requires an explicit, reason-bearing repost acknowledgement', () => {
  const prior = priorForItem({ taskId: 'task-new', item: item(), runs: [run()], tasks: [task, oldTask] })
  assert.equal(duplicateDecision(prior).ok, false)
  assert.equal(duplicateDecision(prior).code, 'REPOST_CONFIRM')
  assert.equal(duplicateDecision(prior, { confirmed: true, reason: '', priorRunIds: ['run-1'] }).ok, false)
  assert.equal(duplicateDecision(prior, { confirmed: true, reason: '修正版重发', priorRunIds: ['nope'] }).ok, false)
  assert.equal(duplicateDecision(prior, { confirmed: true, reason: '修正版重发', priorRunIds: ['run-1'] }).ok, true)
})

test('rehearsals and safe failures do not block, but an uncertain failure does', () => {
  assert.equal(outcomeOf(run({ status: 'rehearsed', receipt: { state: 'rehearsed' }, possibleSubmission: false })).blocking, false)
  assert.equal(outcomeOf(run({ status: 'failed', receipt: null, possibleSubmission: false })).blocking, false)
  assert.equal(outcomeOf(run({ status: 'failed', possibleSubmission: true, receipt: null })).blocking, true)
  assert.equal(outcomeOf(run({ status: 'cancelled', possibleSubmission: true })).blocking, true)
  assert.equal(outcomeOf(run({ status: 'failed', possibleSubmission: true, receipt: { state: 'rejected' } })).blocking, false)
})

test('legacy runs fall back to the task content hash, and unknown content stays conservative', () => {
  const legacy = run({ contentSha256: null, authorization: null, receipt: null })
  const known = priorForItem({ taskId: 'task-new', item: item(), runs: [legacy], tasks: [task, oldTask], contentByTaskId: new Map([['task-old', SHA]]) })
  assert.equal(known.length, 1)
  assert.equal(known[0].contentMatch, 'same')
  const unknown = priorForItem({ taskId: 'task-new', item: item(), runs: [legacy], tasks: [task, oldTask] })
  assert.equal(unknown.length, 1)
  assert.equal(unknown[0].contentMatch, 'unknown')
  assert.match(unknown[0].reason, /缺少素材摘要/u)
})

test('same-task history and multiple acknowledgements are handled together', () => {
  const second = run({ id: 'run-2', taskId: 'task-new', finishedAt: '2026-12-17T11:00:00.000Z' })
  const prior = priorForItem({ taskId: 'task-new', item: item(), runs: [run(), second], tasks: [task, oldTask] })
  assert.equal(prior.length, 2)
  assert.equal(prior[0].sameTask, true)
  assert.equal(duplicateDecision(prior, { confirmed: true, reason: '重发', priorRunIds: ['run-1'] }).ok, false)
  assert.equal(duplicateDecision(prior, { confirmed: true, reason: '重发', priorRunIds: ['run-1', 'run-2'] }).ok, true)
})
