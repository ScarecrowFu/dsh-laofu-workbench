import assert from 'node:assert/strict'
import test from 'node:test'
import { SESSION_BUSY, humanReason, isSessionBusy } from '../wording.mjs'

test('a write lease held elsewhere becomes an instruction, not an internal id', () => {
  const error = Object.assign(
    new Error('session "lwb-yuchi-main-b75abd81-72ff-4ae0-a00f-98edf77c0588" is already owned by an active write handle'),
    { code: 'session/writer-held' },
  )
  assert.equal(isSessionBusy(error), true)
  assert.equal(humanReason(error), SESSION_BUSY)
  assert.doesNotMatch(humanReason(error), /lwb-yuchi-main/u)
})

test('the raw sentence alone is enough to recognise it', () => {
  assert.equal(isSessionBusy(new Error('session "x" is already owned by an active write handle')), true)
  assert.equal(humanReason(new Error('session "x" is already owned by an active write handle')), SESSION_BUSY)
})

test('every other failure keeps its own words', () => {
  const error = Object.assign(new Error('model listing failed: 401'), { code: 'llm/unauthorized' })
  assert.equal(isSessionBusy(error), false)
  assert.equal(humanReason(error), 'model listing failed: 401')
  assert.equal(humanReason(error, '换个说法'), 'model listing failed: 401')
})

test('a failure with nothing to say falls back to the caller\'s line', () => {
  assert.equal(humanReason(undefined), '没回上来')
  assert.equal(humanReason(new Error('   ')), '没回上来')
  assert.equal(humanReason(undefined, '会话暂不可用，请检查模型设置。'), '会话暂不可用，请检查模型设置。')
  assert.equal(humanReason({ message: 42 }), '没回上来')
})
