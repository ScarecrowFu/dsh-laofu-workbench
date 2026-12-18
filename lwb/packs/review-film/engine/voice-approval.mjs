/**
 * One-shot consent for LWB voice calls.
 *
 * Voice synthesis costs the creator's LWB points and writes into the episode's
 * voice folder, so it must never start from a stale page or a retry. This
 * module builds a short-lived quote that shows exactly what will be read,
 * which existing recordings would be replaced, and the route; the gateway
 * claims that quote once, re-checks the whole binding immediately before the
 * paid call, and rejects reuse. It records consent, not payment: it never
 * charges, never reads a balance for billing, and never talks to the service.
 */

import { createHash, randomUUID } from 'node:crypto'
import { mkdir, readFile, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { SerialQueue, writeJsonAtomic } from '../../../pack-sdk/store.mjs'

export const VOICE_ACTIONS = Object.freeze({
  preview: Object.freeze({ id: 'preview', label: '试听第一句' }),
  full: Object.freeze({ id: 'full', label: '全篇重新配音' }),
  fill: Object.freeze({ id: 'fill', label: '只补缺失配音' }),
})

/** Long enough to read the range, short enough that a forgotten tab cannot fire. */
export const VOICE_QUOTE_TTL_MS = 3 * 60 * 1000
/** ATS `AI_TRANSFER_TTS_MAX_TEXT_CHARS`: one synthesis request over this is a hard 400. */
export const VOICE_TEXT_LIMIT = 6_000
export const VOICE_COST_NOTE = '没有取得可靠的 LWB 配音单价，本次费用未知；不按 0 元或模拟账单展示，实际以 LWB 账号积分结算为准。'
export const DEFAULT_VOICE = Object.freeze({ source: 'system', voiceId: null, rate: 1, volume: 1, pitch: 1 })

export class VoiceApprovalError extends Error {
  constructor(message, code = 'VOICE_APPROVAL') {
    super(message)
    this.name = 'VoiceApprovalError'
    this.code = code
  }
}

const queue = new SerialQueue()

function sha256(value) {
  return createHash('sha256').update(value).digest('hex')
}

function stableJson(value) {
  const sort = (item) => {
    if (Array.isArray(item)) return item.map(sort)
    if (item && typeof item === 'object') {
      return Object.fromEntries(Object.keys(item).sort().map((key) => [key, sort(item[key])]))
    }
    return item
  }
  return JSON.stringify(sort(value))
}

function iso(ms) {
  return new Date(ms).toISOString()
}

export function normalizeVoiceSettings(voice = {}) {
  const source = voice.source === 'preset' ? 'preset' : 'system'
  const setting = (value, fallback) => {
    const number = Number(value)
    return Number.isFinite(number) && number > 0 && number <= 4 ? number : fallback
  }
  return {
    source,
    voiceId: typeof voice.voiceId === 'string' && voice.voiceId.trim() ? voice.voiceId.trim().slice(0, 160) : null,
    rate: setting(voice.rate, 1),
    volume: setting(voice.volume, 1),
    pitch: setting(voice.pitch, 1),
  }
}

/** The exact text and sentence range a confirmation is bound to. */
export function voiceReadings(rows = []) {
  return rows.map((row) => ({
    stableId: String(row.stableId),
    index: Number(row.index),
    chapterIndex: Number(row.chapterIndex ?? 0),
    chapter: String(row.chapter ?? ''),
    sub: String(row.sub ?? ''),
    text: String(row.text ?? ''),
    chars: Number(row.chars ?? String(row.text ?? '').length),
  }))
}

/** SHA-256 of every existing sentence WAV, or null when it is missing. */
export async function readVoiceFingerprints(episodeDir, rows = []) {
  const fingerprints = []
  for (const row of rows) {
    const path = join(episodeDir, 'voice', `${row.stableId}.wav`)
    try {
      const bytes = await readFile(path)
      fingerprints.push({ stableId: row.stableId, sha256: sha256(bytes), bytes: bytes.length })
    } catch (error) {
      if (error?.code !== 'ENOENT') throw error
      fingerprints.push({ stableId: row.stableId, sha256: null, bytes: 0 })
    }
  }
  return fingerprints
}

/** A non-empty account identity, or null. Numbers are accepted for old hosts. */
export function accountUserId(value) {
  if (typeof value === 'number' && Number.isFinite(value)) return String(value)
  if (typeof value !== 'string') return null
  const text = value.trim()
  return text ? text.slice(0, 200) : null
}

/**
 * A known point balance, or null when the host cannot confirm one.
 *
 * `Number(null)` and `Number('')` are both 0, so absence must be rejected
 * before conversion: an empty points field means "unknown", not "broke".
 */
export function knownPointsBalance(points) {
  if (!points || typeof points !== 'object') return null
  for (const key of ['availablePoints', 'balance', 'points', 'remainingPoints']) {
    const raw = points[key]
    if (typeof raw !== 'number' && typeof raw !== 'string') continue
    if (typeof raw === 'string' && !raw.trim()) continue
    const value = Number(raw)
    if (Number.isFinite(value) && value >= 0) return value
  }
  return null
}

/** A real positive service minimum, or null when the field is absent/empty. */
export function knownMinimumPoints(value) {
  if (typeof value !== 'number' && typeof value !== 'string') return null
  if (typeof value === 'string' && !value.trim()) return null
  const parsed = Number(value)
  return Number.isFinite(parsed) && parsed > 0 ? parsed : null
}

function costSnapshot({ balance, minimumPoints, rows, chars }) {
  const known = Number.isFinite(balance)
  return {
    // The amount itself is unknown without a reliable unit price; only the
    // account balance is reported as known or unknown.
    known: false,
    estimated: null,
    unit: null,
    charged: false,
    note: VOICE_COST_NOTE,
    basis: `按句提交 ${rows} 句、发送 ${chars} 字；没有可靠的 LWB 配音单价，无法估算金额。`,
    balance: {
      known,
      available: known ? balance : null,
      unit: 'LWB 积分',
      minimumPoints: knownMinimumPoints(minimumPoints),
    },
  }
}

function blockReasonFor({ service, balance }) {
  if (!service.authenticated) return service.reason || '请先登录 LWB 账号。范围仍可查看，也可以逐句上传本地 WAV。'
  // An authenticated response without an identity cannot bind a paid call.
  if (!accountUserId(service.userId)) {
    return '无法确认当前登录的 LWB 账号身份，不能提交配音；请重新登录后查看范围，或逐句上传本地 WAV。'
  }
  if (!service.configured) return service.reason || 'LWB 配音服务暂不可用。范围仍可查看，也可以逐句上传本地 WAV。'
  if (Number.isFinite(balance)) {
    const minimum = knownMinimumPoints(service.minimumPoints)
    if (balance <= 0) return 'LWB 积分不足，无法提交配音；请先充值，或改为逐句上传本地 WAV。'
    if (minimum !== null && balance < minimum) {
      return `LWB 积分不足：当前 ${balance}，配音服务至少需要 ${minimum}。请先充值，或改为逐句上传本地 WAV。`
    }
  }
  return ''
}

/**
 * Build one quote. `rows` are exactly the sentences this action would send;
 * `allRows` and `fingerprints` are for showing preserved/replaced sounds.
 */
export function makeVoiceQuote({
  project, action, rows, allRows = rows, fingerprints = [], model, voice = DEFAULT_VOICE,
  route, service = {}, balance = null, now = Date.now(), ttlMs = VOICE_QUOTE_TTL_MS,
}) {
  const meta = VOICE_ACTIONS[action]
  if (!meta) throw new VoiceApprovalError('未知的配音操作。', 'VOICE_ACTION')
  const readings = voiceReadings(rows)
  if (readings.length === 0) throw new VoiceApprovalError('没有需要提交的句子。', 'VOICE_INPUT')
  const tooLong = readings.find((row) => row.text.length > VOICE_TEXT_LIMIT)
  if (tooLong) {
    throw new VoiceApprovalError(
      `第 ${tooLong.index ?? tooLong.stableId} 句有 ${tooLong.text.length} 字，超过 LWB 单次配音上限 ${VOICE_TEXT_LIMIT} 字；请先拆分或缩短这句。`,
      'VOICE_TEXT_LIMIT',
    )
  }
  const settings = normalizeVoiceSettings(voice)
  const userId = accountUserId(route?.userId)
  const fingerprintOf = new Map(fingerprints.map((entry) => [entry.stableId, entry.sha256 ?? null]))
  const targetIds = new Set(readings.map((row) => row.stableId))
  const existing = readings.map((row) => ({
    stableId: row.stableId,
    sha256: fingerprintOf.has(row.stableId) ? fingerprintOf.get(row.stableId) : null,
  }))
  const chapters = []
  for (const row of readings) {
    const found = chapters.find((chapter) => chapter.index === row.chapterIndex)
    if (found) {
      found.lines += 1
      found.chars += row.text.length
    } else {
      chapters.push({ index: row.chapterIndex, name: row.chapter, lines: 1, chars: row.text.length })
    }
  }
  const chars = readings.reduce((sum, row) => sum + row.text.length, 0)
  // A preview writes to a throwaway folder, so it replaces nothing in the
  // episode; a full re-record replaces every target sentence that has sound.
  const replaces = action === 'full' ? readings.filter((row) => fingerprintOf.get(row.stableId)) : []
  const preserves = action === 'preview'
    ? allRows.filter((row) => fingerprintOf.get(row.stableId))
    : allRows.filter((row) => !targetIds.has(row.stableId) && fingerprintOf.get(row.stableId))
  const blockedReason = blockReasonFor({ service, balance })
  const at = now
  const requestedTtl = Number(ttlMs)
  const ttl = Number.isFinite(requestedTtl) && requestedTtl > 0
    ? Math.min(requestedTtl, VOICE_QUOTE_TTL_MS)
    : VOICE_QUOTE_TTL_MS
  const record = {
    schema: 1,
    id: randomUUID(),
    action,
    actionLabel: meta.label,
    status: 'quoted',
    createdAt: iso(at),
    expiresAt: iso(at + ttl),
    ttlMs: ttl,
    limits: { textChars: VOICE_TEXT_LIMIT },
    project: {
      id: project.id,
      number: project.number,
      title: project.title,
      revision: Number(project.revision ?? 0),
    },
    range: {
      total: allRows.length,
      sent: readings.length,
      firstIndex: readings[0].index,
      lastIndex: readings[readings.length - 1].index,
      chapters,
      chars,
      sentences: readings.map((row) => ({
        stableId: row.stableId,
        index: row.index,
        chapter: row.chapter,
        sub: row.sub,
        chars: row.text.length,
      })),
      preview: action === 'preview'
        ? { stableId: readings[0].stableId, index: readings[0].index, sub: readings[0].sub, text: readings[0].text }
        : null,
    },
    replaces: {
      count: replaces.length,
      rows: replaces.map((row) => ({ stableId: row.stableId, index: row.index, sub: row.sub })),
    },
    preserves: { count: preserves.length },
    route: {
      provider: 'lwb',
      service: 'tts',
      providerLabel: 'LWB 配音',
      model,
      userId,
    },
    voice: settings,
    cost: costSnapshot({ balance, minimumPoints: service.minimumPoints, rows: readings.length, chars }),
    service: {
      authenticated: Boolean(service.authenticated),
      configured: Boolean(service.configured),
      reason: service.reason ?? null,
      minimumPoints: knownMinimumPoints(service.minimumPoints),
    },
    bindings: {
      digest: sha256(stableJson({
        projectId: project.id,
        revision: Number(project.revision ?? 0),
        action,
        rows: readings,
        model,
        voice: settings,
        route: { provider: 'lwb', service: 'tts', model, userId },
        existing,
      })),
      rows: readings,
      existing,
    },
    blocked: Boolean(blockedReason),
    blockReason: blockedReason,
    claim: null,
  }
  return record
}

/** Current binding values for the same action, read just before claiming. */
export function voiceBindings({ project, action, rows, fingerprints, model, voice, route }) {
  const readings = voiceReadings(rows)
  return {
    projectId: project.id,
    revision: Number(project.revision ?? 0),
    action,
    rows: readings,
    existing: readings.map((row) => ({
      stableId: row.stableId,
      sha256: fingerprints.find((entry) => entry.stableId === row.stableId)?.sha256 ?? null,
    })),
    model,
    voice: normalizeVoiceSettings(voice),
    route: { provider: 'lwb', service: 'tts', model, userId: accountUserId(route?.userId) },
  }
}

/** Null when the quote still matches what would be sent; otherwise why not. */
export function voiceMismatch(quote, current) {
  if (!quote) return '找不到这次配音确认，请重新查看范围后再确认。'
  if (quote.project.id !== current.projectId) return '这次配音确认属于另一期作品。'
  if (Number(quote.project.revision) !== Number(current.revision)) {
    return `作品已从 r${quote.project.revision} 更新到 r${current.revision}；请重新查看配音范围后再确认。`
  }
  if (quote.action !== current.action) return '这次确认的配音操作已变化，请重新确认。'
  const before = quote.bindings?.existing || []
  if (stableJson(quote.bindings?.rows) !== stableJson(current.rows)) {
    return '要朗读的句子或文字已经变化，原确认不再适用；请重新查看范围后再确认。'
  }
  if (quote.route?.provider !== 'lwb' || quote.route?.service !== 'tts') {
    return '这次确认的配音服务路由无效；请重新查看范围后再确认。'
  }
  if (quote.route?.model !== current.model) {
    return `配音模型已从 ${quote.route?.model || '未知'} 变为 ${current.model}；请重新确认。`
  }
  // Identity is bound even when only one side has it: a signed-out page must
  // not inherit a quote that named an account.
  if (accountUserId(quote.route?.userId) !== accountUserId(current.route?.userId)) {
    return '登录的 LWB 账号已变化，原确认不再适用；请重新确认。'
  }
  if (stableJson(quote.voice) !== stableJson(current.voice)) return '音色或语速设置已变化，请重新确认。'
  const after = new Map(current.existing.map((row) => [row.stableId, row.sha256]))
  for (const entry of before) {
    if (after.get(entry.stableId) !== entry.sha256) {
      const sentence = quote.range?.sentences?.find((row) => row.stableId === entry.stableId)
      return `第 ${sentence?.index ?? entry.stableId} 句的已有配音在确认后发生变化（可能新上传了录音）；为防止覆盖，已停止。请重新确认。`
    }
  }
  return null
}

export function assertQuoteUsable(quote, { quoteId, expectedRevision, now = Date.now() } = {}) {
  if (!quote || quote.id !== quoteId) {
    throw new VoiceApprovalError('找不到这次配音确认，请重新查看范围后再确认。', 'VOICE_APPROVAL_MISSING')
  }
  if (quote.status === 'consumed') {
    throw new VoiceApprovalError('这次配音确认已经使用过；每次提交都需要重新确认范围。', 'VOICE_APPROVAL_USED')
  }
  if (quote.status === 'claimed') {
    throw new VoiceApprovalError('这次配音确认正在使用或已经提交，请勿重复点击。', 'VOICE_APPROVAL_BUSY')
  }
  if (quote.status !== 'quoted') {
    throw new VoiceApprovalError('这次配音确认已失效，请重新查看范围后再确认。', 'VOICE_APPROVAL_STATE')
  }
  if (!Number.isFinite(Date.parse(quote.expiresAt)) || Date.parse(quote.expiresAt) <= now) {
    throw new VoiceApprovalError('这次配音确认已过期，请重新查看范围后再确认。', 'VOICE_APPROVAL_EXPIRED')
  }
  if (expectedRevision !== undefined && expectedRevision !== null
    && Number(expectedRevision) !== Number(quote.project.revision)) {
    throw new VoiceApprovalError(
      `作品已更新到 r${expectedRevision}，原确认基于 r${quote.project.revision}；请刷新后重新确认。`,
      'VOICE_APPROVAL_STALE',
    )
  }
  return quote
}

export function claimQuote(quote, now = Date.now()) {
  quote.status = 'claimed'
  quote.claimedAt = iso(now)
  return quote
}

export function publicVoiceQuote(quote) {
  if (!quote || typeof quote !== 'object') return null
  const copy = JSON.parse(JSON.stringify(quote))
  delete copy.bindings
  delete copy.claim
  copy.route = {
    provider: quote.route?.provider ?? 'lwb',
    service: quote.route?.service ?? 'tts',
    providerLabel: quote.route?.providerLabel ?? 'LWB 配音',
    model: quote.route?.model ?? null,
    accountBound: Boolean(accountUserId(quote.route?.userId)),
  }
  copy.actionLabel = VOICE_ACTIONS[quote.action]?.label ?? quote.action
  copy.limits = { textChars: VOICE_TEXT_LIMIT, ...(quote.limits ?? {}) }
  return copy
}

function approvalPath(episodeDir) {
  return join(episodeDir, 'voice', 'approval.json')
}

/** Serialize quote/claim read-modify-write for one episode. */
export function withVoiceApproval(episodeDir, operation) {
  return queue.run(episodeDir, operation)
}

export async function readVoiceQuote(episodeDir) {
  try {
    const value = JSON.parse(await readFile(approvalPath(episodeDir), 'utf8'))
    return value && typeof value === 'object' && typeof value.id === 'string' ? value : null
  } catch (error) {
    if (error?.code === 'ENOENT' || error instanceof SyntaxError) return null
    throw error
  }
}

export async function writeVoiceQuote(episodeDir, quote) {
  await mkdir(join(episodeDir, 'voice'), { recursive: true, mode: 0o700 })
  await writeJsonAtomic(approvalPath(episodeDir), quote)
  return quote
}

export async function clearVoiceQuote(episodeDir) {
  await rm(approvalPath(episodeDir), { force: true })
}

/**
 * Remove word timings for sentences whose audio was just synthesized. Other
 * sentences keep their manual recordings and timings untouched.
 */
export async function clearVoiceWords(episodeDir, stableIds = []) {
  const path = join(episodeDir, 'voice', 'words.json')
  let words
  try {
    words = JSON.parse(await readFile(path, 'utf8'))
  } catch (error) {
    if (error?.code === 'ENOENT') return false
    // A corrupt table already fails the timeline build; do not rewrite it here.
    return false
  }
  if (!words || typeof words !== 'object' || Array.isArray(words)) return false
  let changed = false
  for (const stableId of stableIds) {
    if (Object.prototype.hasOwnProperty.call(words, stableId)) {
      delete words[stableId]
      changed = true
    }
  }
  if (changed) {
    await mkdir(join(episodeDir, 'voice'), { recursive: true, mode: 0o700 })
    await writeJsonAtomic(path, words)
  }
  return changed
}

/** Mark a claimed quote consumed; a failure stays claimed so a retry needs a new quote. */
export async function finishVoiceQuote(episodeDir, quoteId, status = 'consumed', now = Date.now()) {
  return withVoiceApproval(episodeDir, async () => {
    const quote = await readVoiceQuote(episodeDir)
    if (!quote || quote.id !== quoteId || quote.status !== 'claimed') return false
    quote.status = status
    quote.finishedAt = iso(now)
    await writeVoiceQuote(episodeDir, quote)
    return true
  })
}