/**
 * The channel slice used to be one flat Feishu object. This is the test that the
 * old files still open, because getting it wrong is invisible: `normalizeState`
 * would produce a `channels` map with nothing in it, the settings page would show
 * an empty form, and the owner would re-type an App ID that was never lost.
 *
 * The other half is the decision that `openId` became `peerId` on the way through.
 * A migration that silently dropped the binding would leave every existing fish
 * unable to speak until someone talked to her again.
 */

import assert from 'node:assert/strict'
import test from 'node:test'

import { blankState, normalizeState } from '../store.mjs'

/* --------------------------------------------------------------- the migration */

/** What a `fish.json` written before the split actually contains. */
function legacyChannel(patch = {}) {
  return {
    channel: {
      appId: 'cli_old',
      openId: 'ou_old',
      enabled: true,
      seenIds: ['om-1', 'om-2'],
      lastAt: '2026-10-30T12:00:00.000Z',
      lastError: null,
      lastVoiceError: '积分不足',
      ...patch,
    },
  }
}

test('a pre-split fish keeps its app, its binding and its retry window', () => {
  const state = normalizeState(legacyChannel())
  assert.deepEqual(state.channels.feishu, {
    appId: 'cli_old',
    peerId: 'ou_old',
    enabled: true,
    seenIds: ['om-1', 'om-2'],
    lastAt: '2026-10-30T12:00:00.000Z',
    lastError: null,
    lastVoiceError: '积分不足',
  })
})

/**
 * Rolling back to the previous build must find the old block where it left it:
 * that build reads `channel.appId` and would show an empty form otherwise.
 */
test('the old block is left in place for a rollback to find', () => {
  const state = normalizeState(legacyChannel())
  assert.equal(state.channel.appId, 'cli_old')
})

/** A fish that never connected anything has no `channels.feishu` to invent. */
test('a fish that never had a channel gets an empty map, not a hollow Feishu entry', () => {
  const state = normalizeState({ profile: { name: '阿鱼' } })
  assert.deepEqual(state.channels, {})
})

/** The migration runs once: a fish already on `channels` is not overwritten by a stale block. */
test('a migrated fish is not re-migrated over its newer state', () => {
  const state = normalizeState({
    channel: { appId: 'cli_old', openId: 'ou_old', enabled: true },
    channels: { feishu: { appId: 'cli_new', peerId: 'ou_new', enabled: false, seenIds: ['om-9'] } },
  })
  assert.equal(state.channels.feishu.appId, 'cli_new')
  assert.equal(state.channels.feishu.peerId, 'ou_new')
  assert.deepEqual(state.channels.feishu.seenIds, ['om-9'])
})

/* -------------------------------------------------------------------- the rules */

/** The retry window is the one capped field, and it is per channel. */
test('each channel keeps its own bounded retry window', () => {
  const many = Array.from({ length: 140 }, (_, index) => `om-${index}`)
  const state = normalizeState({
    channels: {
      feishu: { seenIds: many },
      wecom: { seenIds: ['w-1'] },
    },
  })
  assert.equal(state.channels.feishu.seenIds.length, 100)
  assert.equal(state.channels.feishu.seenIds.at(-1), 'om-139')
  assert.deepEqual(state.channels.wecom.seenIds, ['w-1'], '一个渠道的窗口不该动另一个')
})

/** Junk in the file must not become junk in the page. */
test('non-string ids and non-object slices are dropped rather than trusted', () => {
  const state = normalizeState({
    channels: { feishu: { seenIds: ['om-1', 42, null, { id: 'x' }] }, wecom: 'nonsense' },
  })
  assert.deepEqual(state.channels.feishu.seenIds, ['om-1'])
  assert.deepEqual(state.channels.wecom, { seenIds: [] })
})

/** A fresh fish still starts with nothing configured. */
test('a new fish starts with no channels at all', () => {
  assert.deepEqual(blankState().channels, {})
})