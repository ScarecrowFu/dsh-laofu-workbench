import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import {
  DEFAULT_VOICE,
  VOICE_COST_NOTE,
  VOICE_QUOTE_TTL_MS,
  VOICE_TEXT_LIMIT,
  VoiceApprovalError,
  accountUserId,
  assertQuoteUsable,
  claimQuote,
  clearVoiceWords,
  finishVoiceQuote,
  knownMinimumPoints,
  knownPointsBalance,
  makeVoiceQuote,
  normalizeVoiceSettings,
  publicVoiceQuote,
  readVoiceFingerprints,
  readVoiceQuote,
  voiceBindings,
  voiceMismatch,
  writeVoiceQuote,
} from '../engine/voice-approval.mjs'

const project = { id: 'ep-1', number: 'EP01', title: '合成样本', revision: 3 }
const rows = [
  { stableId: 'a', index: 1, chapterIndex: 0, chapter: '开场', sub: '第一句。', text: '第一句。', chars: 4 },
  { stableId: 'b', index: 2, chapterIndex: 0, chapter: '开场', sub: '第二句。', text: '第二句。', chars: 4 },
]
const route = { provider: 'lwb', service: 'tts', model: 'qwen-audio-3.1-tts-plus', userId: 'user-1' }

function quote(overrides = {}) {
  return makeVoiceQuote({
    project,
    action: 'full',
    rows,
    allRows: rows,
    fingerprints: [
      { stableId: 'a', sha256: 'old-a', bytes: 10 },
      { stableId: 'b', sha256: null, bytes: 0 },
    ],
    model: route.model,
    voice: DEFAULT_VOICE,
    route,
    service: { authenticated: true, configured: true, userId: 'user-1', minimumPoints: 10 },
    balance: 120,
    now: Date.parse('2026-12-18T10:00:00.000Z'),
    ...overrides,
  })
}

test('a quote binds exact text, range, voice, model, account and existing WAVs', () => {
  const value = quote()
  assert.equal(value.range.sent, 2)
  assert.equal(value.range.chars, 8)
  assert.equal(value.replaces.count, 1)
  assert.equal(value.replaces.rows[0].stableId, 'a')
  assert.equal(value.preserves.count, 0)
  assert.equal(value.cost.known, false)
  assert.equal(value.cost.estimated, null)
  assert.equal(value.cost.note, VOICE_COST_NOTE)
  assert.equal(value.cost.balance.available, 120)
  assert.equal(value.route.userId, 'user-1')
  assert.equal(value.bindings.existing[0].sha256, 'old-a')

  const shown = publicVoiceQuote(value)
  assert.equal(shown.bindings, undefined)
  assert.equal(shown.route.userId, undefined)
  assert.equal(shown.route.accountBound, true)
  assert.equal(shown.actionLabel, '全篇重新配音')
  assert.equal(shown.limits.textChars, VOICE_TEXT_LIMIT)
  assert.equal(JSON.stringify(shown).includes('user-1'), false, 'a public quote must not leak the account id')

  const changedText = { ...rows[0], text: '改写的一句。' }
  const mismatch = voiceMismatch(value, voiceBindings({
    project,
    action: 'full',
    rows: [changedText, rows[1]],
    fingerprints: [
      { stableId: 'a', sha256: 'old-a' },
      { stableId: 'b', sha256: null },
    ],
    model: route.model,
    voice: DEFAULT_VOICE,
    route,
  }))
  assert.match(mismatch, /句子或文字/u)

  const changedVoice = voiceMismatch(value, voiceBindings({
    project, action: 'full', rows,
    fingerprints: [{ stableId: 'a', sha256: 'old-a' }, { stableId: 'b', sha256: null }],
    model: route.model,
    voice: { ...DEFAULT_VOICE, rate: 1.2 },
    route,
  }))
  assert.match(changedVoice, /音色|语速/u)

  const changedModel = voiceMismatch(value, voiceBindings({
    project, action: 'full', rows,
    fingerprints: [{ stableId: 'a', sha256: 'old-a' }, { stableId: 'b', sha256: null }],
    model: 'other-model',
    voice: DEFAULT_VOICE,
    route: { ...route, model: 'other-model' },
  }))
  assert.match(changedModel, /模型/u)

  const changedAccount = voiceMismatch(value, voiceBindings({
    project, action: 'full', rows,
    fingerprints: [{ stableId: 'a', sha256: 'old-a' }, { stableId: 'b', sha256: null }],
    model: route.model,
    voice: DEFAULT_VOICE,
    route: { ...route, userId: 'user-2' },
  }))
  assert.match(changedAccount, /账号/u)

  const signedOut = voiceMismatch(value, voiceBindings({
    project, action: 'full', rows,
    fingerprints: [{ stableId: 'a', sha256: 'old-a' }, { stableId: 'b', sha256: null }],
    model: route.model,
    voice: DEFAULT_VOICE,
    route: { provider: 'lwb', service: 'tts', model: route.model, userId: null },
  }))
  assert.match(signedOut, /账号/u, 'a quote bound to an account cannot be claimed after sign-out')

  const changedVoiceFile = voiceMismatch(value, voiceBindings({
    project, action: 'full', rows,
    fingerprints: [{ stableId: 'a', sha256: 'manual-later' }, { stableId: 'b', sha256: null }],
    model: route.model,
    voice: DEFAULT_VOICE,
    route,
  }))
  assert.match(changedVoiceFile, /变化|覆盖/u)
})

test('the confirmation is short-lived, revision-bound and single use', () => {
  const value = quote()
  const lifetime = Date.parse(value.expiresAt) - Date.parse(value.createdAt)
  assert.equal(lifetime, VOICE_QUOTE_TTL_MS)
  const capped = quote({ ttlMs: 30 * 60 * 1000 })
  assert.equal(Date.parse(capped.expiresAt) - Date.parse(capped.createdAt), VOICE_QUOTE_TTL_MS, 'a caller cannot extend the 3-minute window')
  assert.throws(
    () => assertQuoteUsable(value, { quoteId: 'other', now: Date.parse('2026-12-18T10:00:30.000Z') }),
    (error) => error instanceof VoiceApprovalError && error.code === 'VOICE_APPROVAL_MISSING',
  )
  assert.throws(
    () => assertQuoteUsable(value, { quoteId: value.id, expectedRevision: 4, now: Date.parse('2026-12-18T10:00:30.000Z') }),
    /刷新后重新确认|更新/u,
  )
  assert.throws(
    () => assertQuoteUsable(value, { quoteId: value.id, now: Date.parse('2026-12-18T10:10:00.000Z') }),
    /过期/u,
  )
  claimQuote(value, Date.parse('2026-12-18T10:00:10.000Z'))
  assert.equal(value.status, 'claimed')
  assert.throws(
    () => assertQuoteUsable(value, { quoteId: value.id, now: Date.parse('2026-12-18T10:00:30.000Z') }),
    /重复|使用/u,
  )
  value.status = 'consumed'
  assert.throws(
    () => assertQuoteUsable(value, { quoteId: value.id, now: Date.parse('2026-12-18T10:00:30.000Z') }),
    /使用过/u,
  )
})

test('a fill quote with an existing sentence lists it as preserved, not replaced', () => {
  const value = quote({
    action: 'fill',
    rows: [rows[1]],
    allRows: rows,
    fingerprints: [
      { stableId: 'a', sha256: 'old-a' },
      { stableId: 'b', sha256: null },
    ],
  })
  assert.equal(value.range.sent, 1)
  assert.equal(value.replaces.count, 0)
  assert.equal(value.preserves.count, 1)
})

test('a preview never claims to replace an existing sentence', () => {
  const value = quote({
    action: 'preview',
    rows: [rows[0]],
    allRows: rows,
    fingerprints: [
      { stableId: 'a', sha256: 'old-a' },
      { stableId: 'b', sha256: 'old-b' },
    ],
  })
  assert.equal(value.replaces.count, 0)
  assert.equal(value.preserves.count, 2)
  assert.equal(value.range.preview.text, '第一句。')
})

test('bindings reject a stale action and an unconfirmed replacement', () => {
  const value = quote()
  const actionMismatch = voiceMismatch(value, voiceBindings({
    project, action: 'fill', rows,
    fingerprints: [{ stableId: 'a', sha256: 'old-a' }, { stableId: 'b', sha256: null }],
    model: route.model, voice: DEFAULT_VOICE, route,
  }))
  assert.match(actionMismatch, /操作|句子或文字/u)

  const revisionMismatch = voiceMismatch(value, voiceBindings({
    project: { ...project, revision: 4 }, action: 'full', rows,
    fingerprints: [{ stableId: 'a', sha256: 'old-a' }, { stableId: 'b', sha256: null }],
    model: route.model, voice: DEFAULT_VOICE, route,
  }))
  assert.match(revisionMismatch, /r3|r4/u)
})

test('known balance only comes from a real numeric field; unknown stays null', () => {
  assert.equal(knownPointsBalance({ availablePoints: 0 }), 0)
  assert.equal(knownPointsBalance({ balance: 42 }), 42)
  assert.equal(knownPointsBalance({ points: 7 }), 7)
  assert.equal(knownPointsBalance({ availablePoints: '12' }), 12)
  assert.equal(knownPointsBalance({ availablePoints: null }), null, 'null is unknown, not zero')
  assert.equal(knownPointsBalance({ availablePoints: '' }), null, 'an empty field is unknown, not zero')
  assert.equal(knownPointsBalance({ availablePoints: '   ' }), null)
  assert.equal(knownPointsBalance({ availablePoints: 'n/a' }), null)
  assert.equal(knownPointsBalance({ availablePoints: true }), null)
  assert.equal(knownPointsBalance(null), null)
  assert.equal(knownMinimumPoints(10), 10)
  assert.equal(knownMinimumPoints('10'), 10)
  assert.equal(knownMinimumPoints(0), null)
  assert.equal(knownMinimumPoints(null), null)
  assert.equal(knownMinimumPoints(''), null)
  assert.equal(accountUserId(' user-1 '), 'user-1')
  assert.equal(accountUserId(7), '7')
  assert.equal(accountUserId(null), null)
  assert.equal(accountUserId('   '), null)
})

test('a sentence over the LWB single-request limit is refused before a quote exists', () => {
  const longRow = { ...rows[0], text: '字'.repeat(VOICE_TEXT_LIMIT + 1), chars: VOICE_TEXT_LIMIT + 1 }
  assert.throws(
    () => quote({ rows: [longRow], allRows: [longRow], fingerprints: [] }),
    (error) => error instanceof VoiceApprovalError && error.code === 'VOICE_TEXT_LIMIT' && error.message.includes(String(VOICE_TEXT_LIMIT)),
  )
  const atLimit = quote({
    rows: [{ ...rows[0], text: '字'.repeat(VOICE_TEXT_LIMIT), chars: VOICE_TEXT_LIMIT }],
    allRows: rows,
    fingerprints: [],
  })
  assert.equal(atLimit.range.chars, VOICE_TEXT_LIMIT)
})

test('an authenticated account without an identity is blocked for paid voice', () => {
  const value = quote({
    route: { ...route, userId: null },
    service: { authenticated: true, configured: true, userId: null, minimumPoints: 10 },
  })
  assert.equal(value.blocked, true)
  assert.match(value.blockReason, /身份/u)
  assert.equal(value.route.userId, null)
  assert.equal(value.cost.balance.known, true, 'the balance itself is still reported')
})

test('a known zero balance blocks the quote while an unknown balance does not', () => {
  const broke = quote({ balance: 0 })
  assert.equal(broke.blocked, true)
  assert.match(broke.blockReason, /积分不足/u)
  const below = quote({ balance: 5 })
  assert.equal(below.blocked, true)
  assert.match(below.blockReason, /至少需要 10/u)
  const unknown = quote({ balance: null })
  assert.equal(unknown.blocked, false)
  assert.equal(unknown.cost.balance.known, false)
  assert.equal(unknown.cost.balance.available, null)
})

test('quotes persist, expire as files and can clear synthesized word timings only', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'rf-voice-approval-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const value = quote()
  await writeVoiceQuote(root, value)
  const loaded = await readVoiceQuote(root)
  assert.equal(loaded.id, value.id)
  assert.equal(loaded.bindings.rows[0].text, '第一句。')

  // A missing file reads as "no quote", not a crash.
  await rm(join(root, 'voice', 'approval.json'))
  assert.equal(await readVoiceQuote(root), null)

  await writeVoiceQuote(root, value)
  await claimQuote(value)
  await writeVoiceQuote(root, value)
  assert.equal(await finishVoiceQuote(root, value.id, 'consumed'), true)
  assert.equal((await readVoiceQuote(root)).status, 'consumed')
  assert.equal(await finishVoiceQuote(root, value.id, 'consumed'), false)

  const wordsPath = join(root, 'voice', 'words.json')
  await writeFile(wordsPath, JSON.stringify({ a: [{ w: '旧', t: 0 }], b: [{ w: '留', t: 0 }] }))
  assert.equal(await clearVoiceWords(root, ['a']), true)
  assert.deepEqual(JSON.parse(await readFile(wordsPath, 'utf8')), { b: [{ w: '留', t: 0 }] })
  assert.equal(await clearVoiceWords(root, ['missing']), false)
})

test('voice fingerprints distinguish a missing sentence from an existing WAV', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'rf-voice-fingerprint-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  await writeVoiceQuote(root, quote({ action: 'fill', rows: [rows[0], rows[1]] }))
  await writeFile(join(root, 'voice', 'a.wav'), Buffer.from('manual'))
  const fingerprints = await readVoiceFingerprints(root, rows)
  assert.match(fingerprints[0].sha256, /^[a-f0-9]{64}$/u)
  assert.equal(fingerprints[1].sha256, null)
})

test('default voice settings are fixed and numeric settings stay bounded', () => {
  assert.deepEqual(normalizeVoiceSettings({}), DEFAULT_VOICE)
  assert.equal(normalizeVoiceSettings({ rate: -1 }).rate, 1)
  assert.equal(normalizeVoiceSettings({ rate: 1.2 }).rate, 1.2)
  assert.equal(normalizeVoiceSettings({ voiceId: '  voice-1  ' }).voiceId, 'voice-1')
})