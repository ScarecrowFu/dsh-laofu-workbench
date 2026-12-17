import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import ReviewFilmStore from '../store.mjs'
import ReviewFilmRuns from '../runs.mjs'
import { ReviewFilmGateway } from '../gateway.mjs'
import { encodeWav } from '../engine/timeline.mjs'

function tone(seconds) {
  const rate = 24_000
  const samples = new Int16Array(Math.round(seconds * rate))
  for (let i = 0; i < samples.length; i += 1) samples[i] = Math.round(Math.sin(2 * Math.PI * 440 * i / rate) * 5000)
  return encodeWav(samples, rate)
}

test('smoke test and voiceover build a timeline through a fake LWB service', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'rf-voice-gw-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const store = await new ReviewFilmStore(root).init()
  const created = await store.create('配音集成')
  const saved = await store.saveScript(created.id, '### 开场\n[a] 你好。\n', created.revision)
  await store.saveStoryboard(created.id, { shots: [{ line: 'a', sources: [{ id: '新' }] }] }, saved.revision)
  const wav = tone(0.4)
  const service = {
    async request(path) {
      if (path === '/api/v2/audio/speech') return { jobId: 'job-1' }
      if (path.startsWith('/api/v2/jobs/')) return { status: 'succeeded', result: { audio_url: 'https://cdn.example/a.wav' } }
      throw new Error(`unexpected ${path}`)
    },
  }
  const fetchImpl = async () => ({
    ok: true,
    async arrayBuffer() { return wav.buffer.slice(wav.byteOffset, wav.byteOffset + wav.byteLength) },
  })
  const runs = await new ReviewFilmRuns({ workspacePath: root, background: (promise) => promise }).init()
  const context = { workspacePath: root }
  const scope = {
    request: (operation) => operation(context),
    context: async () => context,
    signal: undefined,
    fetch: fetchImpl,
    account: { status: async () => ({ authenticated: true, configured: true }), open: async () => service },
  }
  const gateway = Object.create(ReviewFilmGateway.prototype)
  gateway.ctx = { reviewFilmScope: scope, reviewFilmStore: store, reviewFilmRuns: runs, reviewFilmDoctor: async () => ({}) }

  const smoke = await gateway.testVoice({ id: created.id })
  assert.equal(smoke.stableId, 'a')
  assert.ok(smoke.data.length > 1000)
  assert.ok(Math.abs(smoke.duration - 0.4) < 0.06)

  const started = await gateway.startVoiceover({ id: created.id })
  let run = started
  for (let attempt = 0; attempt < 50; attempt += 1) {
    await new Promise((resolve) => setTimeout(resolve, 100))
    run = await gateway.runStatus({ runId: started.id })
    if (!['queued', 'running', 'cancelling'].includes(run.status)) break
  }
  assert.equal(run.status, 'succeeded', run.error || '')
  const timeline = JSON.parse(await readFile(join(store.episodeDir(created.id), 'voice', 'build', 'timeline.json'), 'utf8'))
  assert.equal(timeline.total, 1.55)
  assert.deepEqual(timeline.lines.map((line) => line.stable_id), ['a'])
})
