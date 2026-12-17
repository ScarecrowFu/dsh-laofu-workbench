import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { encodeWav, parseWav } from '../engine/timeline.mjs'
import { synthesizeVoiceover } from '../engine/tts.mjs'

function tone(seconds) {
  const rate = 24_000
  const samples = new Int16Array(Math.round(seconds * rate))
  for (let i = 0; i < samples.length; i += 1) samples[i] = Math.round(Math.sin(2 * Math.PI * 440 * i / rate) * 5000)
  return encodeWav(samples, rate)
}

async function fixture(t) {
  const root = await mkdtemp(join(tmpdir(), 'rf-tts-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const wav = tone(0.4)
  const calls = []
  const service = {
    async request(path, init) {
      calls.push(path)
      if (path === '/api/v2/audio/speech') return { jobId: 'job-1' }
      if (path === '/api/v2/jobs/job-1') return { status: 'succeeded', result: { audio_url: 'https://cdn.example/a.wav' } }
      throw new Error(`unexpected ${path}`)
    },
  }
  const fetchImpl = async () => ({
    ok: true,
    async arrayBuffer() {
      return wav.buffer.slice(wav.byteOffset, wav.byteOffset + wav.byteLength)
    },
  })
  return { root, service, fetchImpl, calls }
}

test('one line becomes a contract WAV and is cached', async (t) => {
  const { root, service, fetchImpl, calls } = await fixture(t)
  const voiceDir = join(root, 'voice')
  const cacheDir = join(root, 'voice', 'tts')
  const rows = [{ stableId: 'a', index: 1, text: '这是第一句话。' }]
  const first = await synthesizeVoiceover({
    service, fetchImpl, rows, voiceDir, cacheDir, pollMs: 10,
    voice: { source: 'system', rate: 1, volume: 1, pitch: 1 },
  })
  assert.equal(first.voiced, 1, JSON.stringify(first.errors))
  assert.deepEqual(first.errors, [])
  const file = join(voiceDir, 'a.wav')
  assert.ok(await stat(file).then(() => true, () => false))
  const wav = parseWav(await readFile(file))
  assert.equal(wav.rate, 24_000)
  assert.equal(wav.channels, 1)
  assert.ok(Math.abs(wav.frames / 24_000 - 0.4) < 0.06)
  const posts = calls.filter((path) => path === '/api/v2/audio/speech').length
  assert.equal(posts, 1)

  const second = await synthesizeVoiceover({
    service, fetchImpl, rows, voiceDir, cacheDir, pollMs: 10,
    voice: { source: 'system', rate: 1, volume: 1, pitch: 1 },
  })
  assert.equal(second.voiced, 1)
  assert.equal(calls.filter((path) => path === '/api/v2/audio/speech').length, posts)
})

test('a service failure is reported per line, not thrown away', async (t) => {
  const { root } = await fixture(t)
  const service = { async request() { throw new Error('未登录') } }
  const result = await synthesizeVoiceover({
    service,
    fetchImpl: async () => { throw new Error('unreachable') },
    rows: [{ stableId: 'a', index: 1, text: '一句。' }],
    voiceDir: join(root, 'voice'),
    cacheDir: join(root, 'voice', 'tts'),
    pollMs: 10,
  })
  assert.equal(result.voiced, 0)
  assert.equal(result.errors.length, 1)
  assert.match(result.errors[0].message, /未登录/u)
})

test('no account service is a readable failure', async () => {
  await assert.rejects(
    () => synthesizeVoiceover({ service: null, rows: [{ stableId: 'a', index: 1, text: 'x' }], voiceDir: '/tmp/x', cacheDir: '/tmp/x/tts' }),
    /LWB 配音服务不可用/u,
  )
})
test('a rate-limited submission is retried after the service cooldown', async (t) => {
  const wav = tone(0.4)
  let posts = 0
  const service = {
    async request(path) {
      if (path === '/api/v2/audio/speech') {
        posts += 1
        if (posts === 1) return { code: 429, message: 'Rate limit exceeded. Please retry after 0 seconds.' }
        return { jobId: 'job-rl' }
      }
      if (path === '/api/v2/jobs/job-rl') return { status: 'succeeded', result: { audio_url: 'https://cdn.example/rl.wav' } }
      throw new Error(`unexpected ${path}`)
    },
  }
  const root = await mkdtemp(join(tmpdir(), 'rf-tts-rl-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const result = await synthesizeVoiceover({
    service,
    fetchImpl: async () => ({ ok: true, async arrayBuffer() { return wav.buffer.slice(wav.byteOffset, wav.byteOffset + wav.byteLength) } }),
    rows: [{ stableId: 'a', index: 1, text: '限流重试。' }],
    voiceDir: join(root, 'voice'),
    cacheDir: join(root, 'voice', 'tts'),
    pollMs: 10,
    submitGapMs: 0,
  })
  assert.equal(result.voiced, 1)
  assert.deepEqual(result.errors, [])
  assert.equal(posts, 2)
})
