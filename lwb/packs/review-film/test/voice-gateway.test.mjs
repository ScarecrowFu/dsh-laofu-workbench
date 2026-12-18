import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm, writeFile, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import ReviewFilmStore from '../store.mjs'
import ReviewFilmRuns from '../runs.mjs'
import { ReviewFilmGateway } from '../gateway.mjs'
import { VOICE_COST_NOTE, readVoiceQuote } from '../engine/voice-approval.mjs'
import { encodeWav, parseWav } from '../engine/timeline.mjs'

function tone(seconds, frequency = 440) {
  const rate = 24_000
  const samples = new Int16Array(Math.round(seconds * rate))
  for (let i = 0; i < samples.length; i += 1) samples[i] = Math.round(Math.sin(2 * Math.PI * frequency * i / rate) * 5000)
  return encodeWav(samples, rate)
}

const MANUAL = tone(0.5, 220)
const SCRIPT = '### 开场\n[a] 第一句。\n[b] 第二句。\n'
const STORYBOARD = { shots: [{ line: 'a', sources: [{ id: '新' }] }, { line: 'b', sources: [{ id: '新' }] }] }

async function fixture(t, options = {}) {
  const root = await mkdtemp(join(tmpdir(), 'rf-voice-consent-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const store = await new ReviewFilmStore(root).init()
  const created = await store.create('配音确认')
  const saved = await store.saveScript(created.id, options.script ?? SCRIPT, created.revision)
  const story = await store.saveStoryboard(created.id, options.storyboard ?? STORYBOARD, saved.revision)

  const calls = []
  const opened = []
  let statusCalls = 0
  let pointsValue = options.points ?? null
  const jobAudio = new Map()
  let sequence = 0
  let speechHook = null
  const service = {
    async request(path, init = {}) {
      const body = typeof init.body === 'string' ? JSON.parse(init.body) : null
      calls.push({ path, body })
      if (path === '/api/v2/audio/speech') {
        sequence += 1
        const jobId = `job-${sequence}`
        jobAudio.set(jobId, tone(0.4, 330 + sequence))
        if (speechHook) await speechHook({ body })
        return { jobId }
      }
      const job = /^\/api\/v2\/jobs\/(.+)$/u.exec(path)
      if (job) return { status: 'succeeded', result: { audio_url: `https://cdn.example/${job[1]}.wav` } }
      throw new Error(`unexpected ${path}`)
    },
  }
  const fetchImpl = async (url) => {
    const name = String(url).split('/').pop().replace(/\.wav$/u, '')
    const wav = jobAudio.get(name) ?? tone(0.4)
    return {
      ok: true,
      async arrayBuffer() { return wav.buffer.slice(wav.byteOffset, wav.byteOffset + wav.byteLength) },
    }
  }
  const account = {
    async status() {
      statusCalls += 1
      if (options.statusError) throw new Error('account.status must not be called')
      return {
        authenticated: options.authenticated ?? true,
        configured: options.configured ?? true,
        userId: Object.hasOwn(options, 'userId') ? options.userId : ((options.authenticated ?? true) ? 'user-1' : null),
        minimumPoints: options.minimumPoints ?? null,
        reason: options.reason ?? null,
      }
    },
    async open(serviceName, openOptions = {}) {
      opened.push({ service: serviceName, userId: openOptions.userId ?? null })
      const userId = Object.hasOwn(options, 'openUserId') ? options.openUserId : (openOptions.userId ?? null)
      return { userId, request: service.request }
    },
    async points() { return pointsValue },
  }
  const runs = await new ReviewFilmRuns({ workspacePath: root, background: (promise) => promise }).init()
  const context = { workspacePath: root }
  const scope = {
    request: (operation) => operation(context),
    context: async () => context,
    signal: undefined,
    fetch: fetchImpl,
    account,
  }
  const gateway = Object.create(ReviewFilmGateway.prototype)
  gateway.ctx = { reviewFilmScope: scope, reviewFilmStore: store, reviewFilmRuns: runs, reviewFilmDoctor: async () => ({}) }
  gateway.produceProject = async () => ({ produced: true })
  const id = created.id
  const dir = store.episodeDir(id)
  return {
    root, store, created, story, gateway, id, dir, calls, account, opened,
    setSpeechHook: (hook) => { speechHook = hook },
    setPoints: (value) => { pointsValue = value },
    statusCalls: () => statusCalls,
    speechBodies: () => calls.filter((call) => call.path === '/api/v2/audio/speech').map((call) => call.body),
    speechCount: () => calls.filter((call) => call.path === '/api/v2/audio/speech').length,
  }
}

async function waitRun(gateway, runId) {
  let run = gateway.runStatus({ runId })
  for (let attempt = 0; attempt < 80; attempt += 1) {
    if (!['queued', 'running', 'cancelling'].includes(run.status)) return run
    await new Promise((resolve) => setTimeout(resolve, 50))
    run = gateway.runStatus({ runId })
  }
  return run
}

async function previewQuote(gateway, id, action = 'preview') {
  const result = await gateway.voiceQuote({ id, action })
  assert.equal(result.needed, true)
  return result.quote
}

test('the original smoke and voiceover assertions hold after an explicit confirmation', async (t) => {
  const box = await fixture(t, {
    script: '### 开场\n[a] 你好。\n',
    storyboard: { shots: [{ line: 'a', sources: [{ id: '新' }] }] },
  })
  const preview = await previewQuote(box.gateway, box.id)
  const smoke = await box.gateway.testVoice({
    id: box.id,
    quoteId: preview.id,
    expectedRevision: preview.project.revision,
  })
  assert.equal(smoke.stableId, 'a')
  assert.ok(smoke.data.length > 1000)
  assert.ok(Math.abs(smoke.duration - 0.4) < 0.06)

  const full = await previewQuote(box.gateway, box.id, 'full')
  const started = await box.gateway.startVoiceover({
    id: box.id,
    quoteId: full.id,
    expectedRevision: full.project.revision,
  })
  const run = await waitRun(box.gateway, started.id)
  assert.equal(run.status, 'succeeded', run.error || '')
  const timeline = JSON.parse(await readFile(join(box.dir, 'voice', 'build', 'timeline.json'), 'utf8'))
  assert.equal(timeline.total, 1.55)
  assert.deepEqual(timeline.lines.map((line) => line.stable_id), ['a'])
})

test('first-sentence preview needs an explicit one-shot quote and sends only that sentence', async (t) => {
  const box = await fixture(t)
  const quote = await previewQuote(box.gateway, box.id)
  assert.equal(quote.action, 'preview')
  assert.equal(quote.range.sent, 1)
  assert.equal(quote.range.preview.text, '第一句。')
  assert.equal(quote.range.chars, 4)
  assert.equal(quote.replaces.count, 0)
  assert.equal(quote.route.providerLabel, 'LWB 配音')
  assert.ok(quote.route.model)
  assert.equal(quote.cost.known, false)
  assert.equal(quote.cost.estimated, null)
  assert.match(quote.cost.note, /未知/u)
  assert.equal(quote.cost.balance.known, false)

  // Viewing the range is not permission: the old no-argument call must stop.
  await assert.rejects(box.gateway.testVoice({ id: box.id }), /确认|范围/u)
  assert.equal(box.speechCount(), 0)

  const smoke = await box.gateway.testVoice({
    id: box.id,
    quoteId: quote.id,
    expectedRevision: quote.project.revision,
  })
  assert.equal(smoke.stableId, 'a')
  assert.ok(smoke.data.length > 1000)
  assert.ok(Math.abs(smoke.duration - 0.4) < 0.06)
  assert.deepEqual(box.speechBodies().map((body) => body.text), ['第一句。'])

  // A consent is consumed once, even after a successful call.
  await assert.rejects(box.gateway.testVoice({
    id: box.id,
    quoteId: quote.id,
    expectedRevision: quote.project.revision,
  }), /使用过/u)
  assert.equal(box.speechCount(), 1)
})

test('full re-record shows replacements, binds the revision and replaces only after a fresh confirmation', async (t) => {
  const box = await fixture(t)
  await box.store.saveVoice(box.id, 'a', MANUAL)
  const quote = await previewQuote(box.gateway, box.id, 'full')
  assert.equal(quote.range.sent, 2)
  assert.equal(quote.replaces.count, 1)
  assert.deepEqual(quote.replaces.rows.map((row) => row.stableId), ['a'])

  // A script edit makes the old confirmation stale before any service call.
  const revised = await box.store.saveScript(box.id, '### 开场\n[a] 改过的第一句。\n[b] 第二句。\n', box.story.revision)
  await assert.rejects(box.gateway.startVoiceover({
    id: box.id,
    quoteId: quote.id,
    expectedRevision: quote.project.revision,
  }), /更新|版本|确认/u)
  assert.equal(box.speechCount(), 0)
  assert.deepEqual(await readFile(join(box.dir, 'voice', 'a.wav')), MANUAL)

  const fresh = await previewQuote(box.gateway, box.id, 'full')
  assert.equal(fresh.project.revision, revised.revision)
  const started = await box.gateway.startVoiceover({
    id: box.id,
    quoteId: fresh.id,
    expectedRevision: fresh.project.revision,
  })
  const run = await waitRun(box.gateway, started.id)
  assert.equal(run.status, 'succeeded', run.error || '')
  assert.deepEqual(box.speechBodies().map((body) => body.text).sort(), ['第二句。', '改过的第一句。'].sort())
  const wav = parseWav(await readFile(join(box.dir, 'voice', 'a.wav')))
  assert.ok(Math.abs(wav.frames / 24_000 - 0.4) < 0.06, 'the manual recording must have been replaced by the confirmed re-record')
})

test('missing-only fill preserves manual WAV and word timings and sends only the missing sentence', async (t) => {
  const box = await fixture(t)
  await box.store.saveVoice(box.id, 'a', MANUAL)
  const wordsPath = join(box.dir, 'voice', 'words.json')
  const words = { a: [{ w: '第', t: 0 }, { w: '一', t: 0.1 }] }
  await writeFile(wordsPath, JSON.stringify(words), { mode: 0o600 })

  const quote = await previewQuote(box.gateway, box.id, 'fill')
  assert.equal(quote.range.sent, 1)
  assert.equal(quote.range.sentences[0].stableId, 'b')
  assert.equal(quote.replaces.count, 0)
  assert.equal(quote.preserves.count, 1)

  const started = await box.gateway.continueProduction({
    id: box.id,
    quoteId: quote.id,
    expectedRevision: quote.project.revision,
  })
  const run = await waitRun(box.gateway, started.id)
  assert.equal(run.status, 'succeeded', run.error || '')
  assert.deepEqual(box.speechBodies().map((body) => body.text), ['第二句。'])
  assert.deepEqual(await readFile(join(box.dir, 'voice', 'a.wav')), MANUAL)
  assert.deepEqual(JSON.parse(await readFile(wordsPath, 'utf8')), words)
  assert.ok(await stat(join(box.dir, 'voice', 'b.wav')).then(() => true, () => false))
})

test('complete voice continues production fully locally without a quote, account check or TTS call', async (t) => {
  const box = await fixture(t, { statusError: true })
  await box.store.saveVoice(box.id, 'a', tone(0.4))
  await box.store.saveVoice(box.id, 'b', tone(0.4))
  const started = await box.gateway.continueProduction({ id: box.id })
  const run = await waitRun(box.gateway, started.id)
  assert.equal(run.status, 'succeeded', run.error || '')
  assert.equal(box.speechCount(), 0)
  assert.equal(box.statusCalls(), 0)
  assert.equal(await readVoiceQuote(box.dir), null)
})

test('a later manual upload after the quote blocks the fill before any service call', async (t) => {
  const box = await fixture(t)
  const quote = await previewQuote(box.gateway, box.id, 'fill')
  await box.store.saveVoice(box.id, 'a', MANUAL)
  await assert.rejects(box.gateway.continueProduction({
    id: box.id,
    quoteId: quote.id,
    expectedRevision: quote.project.revision,
  }), /变化|录音|确认/u)
  assert.equal(box.speechCount(), 0)
  assert.deepEqual(await readFile(join(box.dir, 'voice', 'a.wav')), MANUAL)
})

test('a manual upload while the job is pending wins and the stale synthesis is never committed', async (t) => {
  const box = await fixture(t)
  box.setSpeechHook(async () => {
    await box.store.saveVoice(box.id, 'a', MANUAL)
  })
  const quote = await previewQuote(box.gateway, box.id, 'fill')
  const started = await box.gateway.continueProduction({
    id: box.id,
    quoteId: quote.id,
    expectedRevision: quote.project.revision,
  })
  const run = await waitRun(box.gateway, started.id)
  assert.equal(run.status, 'failed')
  assert.match(run.error || '', /录音|变化的配音|停止/u)
  assert.deepEqual(await readFile(join(box.dir, 'voice', 'a.wav')), MANUAL)
  assert.equal(await stat(join(box.dir, 'voice', 'b.wav')).then(() => true, () => false), false)
  // The claimed consent is not reusable after a failure.
  await assert.rejects(box.gateway.continueProduction({
    id: box.id,
    quoteId: quote.id,
    expectedRevision: quote.project.revision,
  }), /使用|重复|变化/u)
})

test('a duplicate concurrent start loses to the single-use claim', async (t) => {
  const box = await fixture(t)
  const quote = await previewQuote(box.gateway, box.id, 'full')
  const request = { id: box.id, quoteId: quote.id, expectedRevision: quote.project.revision }
  const results = await Promise.allSettled([
    box.gateway.startVoiceover(request),
    box.gateway.startVoiceover(request),
  ])
  const fulfilled = results.filter((result) => result.status === 'fulfilled')
  const rejected = results.filter((result) => result.status === 'rejected')
  assert.equal(fulfilled.length, 1)
  assert.equal(rejected.length, 1)
  assert.match(rejected[0].reason.message, /使用|重复|任务在跑/u)
  const run = await waitRun(box.gateway, fulfilled[0].value.id)
  assert.equal(run.status, 'succeeded', run.error || '')
  assert.equal(box.speechCount(), 2)
})

test('a changed account, known insufficient balance or expired quote is refused before the service', async (t) => {
  const box = await fixture(t)
  const quote = await previewQuote(box.gateway, box.id)
  box.account.status = async () => ({ authenticated: true, configured: true, userId: 'user-2' })
  await assert.rejects(box.gateway.testVoice({
    id: box.id,
    quoteId: quote.id,
    expectedRevision: quote.project.revision,
  }), /账号/u)
  assert.equal(box.speechCount(), 0)

  const broke = await fixture(t, { points: { availablePoints: 0 }, minimumPoints: 10 })
  const brokeQuote = await previewQuote(broke.gateway, broke.id)
  assert.equal(brokeQuote.blocked, true)
  assert.match(brokeQuote.blockReason, /积分不足/u)
  await assert.rejects(broke.gateway.testVoice({
    id: broke.id,
    quoteId: brokeQuote.id,
    expectedRevision: brokeQuote.project.revision,
  }), /积分不足|不能使用/u)
  assert.equal(broke.speechCount(), 0)

  const expired = await fixture(t)
  const expiredQuote = await previewQuote(expired.gateway, expired.id)
  const saved = await readVoiceQuote(expired.dir)
  saved.expiresAt = new Date(Date.now() - 1000).toISOString()
  await writeFile(join(expired.dir, 'voice', 'approval.json'), JSON.stringify(saved), { mode: 0o600 })
  await assert.rejects(expired.gateway.testVoice({
    id: expired.id,
    quoteId: expiredQuote.id,
    expectedRevision: expiredQuote.project.revision,
  }), /过期/u)
  assert.equal(expired.speechCount(), 0)
})

test('without an LWB account the range is still visible and a local WAV can still be uploaded', async (t) => {
  const box = await fixture(t, { authenticated: false, configured: false, reason: '请先登录 LWB 账号。' })
  const quote = await previewQuote(box.gateway, box.id)
  assert.equal(quote.blocked, true)
  assert.match(quote.blockReason, /登录/u)
  assert.equal(quote.range.sent, 1)

  const view = await box.gateway.uploadVoice({ id: box.id, stableId: 'a', data: MANUAL.toString('base64') })
  assert.ok(view.rows.find((row) => row.stableId === 'a').voice)
  assert.deepEqual(await readFile(join(box.dir, 'voice', 'a.wav')), MANUAL)

  await assert.rejects(box.gateway.testVoice({
    id: box.id,
    quoteId: quote.id,
    expectedRevision: quote.project.revision,
  }), /登录/u)
  assert.equal(box.speechCount(), 0)
})

test('the quote copy is explicit that no reliable price is known', async (t) => {
  const box = await fixture(t, { points: { availablePoints: 880 } })
  const quote = await previewQuote(box.gateway, box.id, 'full')
  assert.equal(quote.cost.known, false)
  assert.equal(quote.cost.estimated, null)
  assert.equal(quote.cost.charged, false)
  assert.equal(quote.cost.note, VOICE_COST_NOTE)
  assert.equal(quote.cost.balance.known, true)
  assert.equal(quote.cost.balance.available, 880)
})

test('paid voice opens ATS with the account identity bound into the quote', async (t) => {
  const box = await fixture(t)
  const quote = await previewQuote(box.gateway, box.id)
  const smoke = await box.gateway.testVoice({
    id: box.id,
    quoteId: quote.id,
    expectedRevision: quote.project.revision,
  })
  assert.equal(smoke.stableId, 'a')
  assert.deepEqual(box.opened, [{ service: 'tts', userId: 'user-1' }])
})

test('an authenticated status without a user id cannot open the paid service', async (t) => {
  const box = await fixture(t, { userId: null })
  const quote = await previewQuote(box.gateway, box.id)
  assert.equal(quote.blocked, true)
  assert.match(quote.blockReason, /身份/u)
  assert.equal(quote.route.accountBound, false)
  await assert.rejects(box.gateway.testVoice({
    id: box.id,
    quoteId: quote.id,
    expectedRevision: quote.project.revision,
  }), /身份|不能使用|登录/u)
  assert.equal(box.opened.length, 0)
  assert.equal(box.speechCount(), 0)
})

test('a service handle for another account is refused before any synthesis', async (t) => {
  const box = await fixture(t, { openUserId: 'user-2' })
  const quote = await previewQuote(box.gateway, box.id)
  await assert.rejects(box.gateway.testVoice({
    id: box.id,
    quoteId: quote.id,
    expectedRevision: quote.project.revision,
  }), /账号|不一致/u)
  assert.deepEqual(box.opened, [{ service: 'tts', userId: 'user-1' }])
  assert.equal(box.speechCount(), 0)
})

test('a balance that drops after the quote is blocked at confirmation, not only in the card', async (t) => {
  const box = await fixture(t, { points: { availablePoints: 120 }, minimumPoints: 10 })
  const quote = await previewQuote(box.gateway, box.id)
  assert.equal(quote.blocked, false)
  assert.equal(quote.cost.balance.available, 120)

  const confirm = () => box.gateway.testVoice({
    id: box.id,
    quoteId: quote.id,
    expectedRevision: quote.project.revision,
  })

  box.setPoints({ availablePoints: 0 })
  await assert.rejects(confirm(), /积分不足|余额/u)
  assert.equal(box.opened.length, 0)
  assert.equal(box.speechCount(), 0)

  box.setPoints({ availablePoints: 5 })
  await assert.rejects(confirm(), /积分不足|至少需要/u)
  assert.equal(box.opened.length, 0)
  assert.equal(box.speechCount(), 0)

  // A null/empty points field is unknown, not zero; it must not lock voice.
  box.setPoints({ availablePoints: null })
  const smoke = await confirm()
  assert.equal(smoke.stableId, 'a')
  assert.equal(box.opened.length, 1)
  assert.equal(box.speechCount(), 1)
})

test('an in-use claim cannot be replaced by a new quote; after expiry a fresh quote is allowed', async (t) => {
  const box = await fixture(t)
  const quote = await previewQuote(box.gateway, box.id)
  const claim = await box.gateway.voiceClaimFor(box.id, 'preview', {
    quoteId: quote.id,
    expectedRevision: quote.project.revision,
  })
  assert.equal(claim.quote.status, 'claimed')
  await assert.rejects(box.gateway.voiceQuote({ id: box.id, action: 'preview' }), /正在使用|重新报价|任务/u)
  assert.equal(box.speechCount(), 0)

  const saved = await readVoiceQuote(box.dir)
  saved.expiresAt = new Date(Date.now() - 1000).toISOString()
  await writeFile(join(box.dir, 'voice', 'approval.json'), JSON.stringify(saved), { mode: 0o600 })
  const fresh = await previewQuote(box.gateway, box.id)
  assert.notEqual(fresh.id, quote.id)
})

test('a sentence over the service text limit is refused before it is quoted or sent', async (t) => {
  const longText = '字'.repeat(6001)
  const box = await fixture(t, {
    script: `### 开场\n[a] ${longText}\n`,
    storyboard: { shots: [{ line: 'a', sources: [{ id: '新' }] }] },
  })
  await assert.rejects(box.gateway.voiceQuote({ id: box.id, action: 'full' }), /上限|6000/u)
  assert.equal(box.opened.length, 0)
  assert.equal(box.speechCount(), 0)
})

test('viewing a range without an account never opens the service or submits speech', async (t) => {
  const box = await fixture(t, { authenticated: false, configured: false, reason: '请先登录 LWB 账号。' })
  const quote = await previewQuote(box.gateway, box.id, 'fill')
  assert.equal(quote.blocked, true)
  assert.equal(quote.route.accountBound, false)
  assert.equal(quote.range.sent, 2)
  assert.equal(box.opened.length, 0)
  assert.equal(box.speechCount(), 0)
})