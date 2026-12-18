import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { mkdir, mkdtemp, readdir, rename, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import {
  RecordingError,
  appendRecording,
  findChromeExecutable,
  isLoopbackHostname,
  normalizeRecordingRequest,
  readRecordings,
  recordPage,
  recordingFileName,
  uniqueRecordingName,
} from '../engine/record.mjs'
import { detectSceneCuts } from '../engine/automarks.mjs'
import { analyzeEpisodeAssets } from '../engine/analyze.mjs'
import { buildStoryboardDraft } from '../engine/draft.mjs'
import { planProject } from '../engine/project.mjs'
import { ReviewFilmGateway } from '../gateway.mjs'

/** A deterministic, high-contrast page: every 1.2s the whole viewport flips so scene detection has cuts to find. */
const DEMO_PAGE = `<!doctype html><html><meta charset="utf-8"><style>
html,body{margin:0;height:100%;background:#101826;color:#fff;font-family:-apple-system,sans-serif}
#stage{height:100%;display:grid;place-items:center;font-size:90px;font-weight:800}
</style><div id="stage">CHAPTER 1</div><script>
const stage=document.getElementById('stage');
const steps=[['#101826','CHAPTER 1','#ffffff'],['#f6e7c1','CHAPTER 2','#111111'],['#101826','CHAPTER 3','#ffffff'],['#e8b83a','CHAPTER 4','#111111']];
const start=performance.now();
function loop(){const i=Math.floor((performance.now()-start)/1200)%steps.length;const s=steps[i];stage.style.background=s[0];stage.style.color=s[2];stage.textContent=s[1];requestAnimationFrame(loop)}
requestAnimationFrame(loop);
</script></html>`

async function demoServer(t) {
  const server = createServer((request, response) => {
    response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' })
    response.end(DEMO_PAGE)
  })
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  t.after(() => new Promise((resolve) => server.close(resolve)))
  return { url: `http://127.0.0.1:${server.address().port}/demo` }
}

test('a recording request only accepts loopback pages and bounded, even dimensions', () => {
  assert.equal(isLoopbackHostname('127.0.0.1'), true)
  assert.equal(isLoopbackHostname('localhost'), true)
  assert.equal(isLoopbackHostname('[::1]'), true)
  assert.equal(isLoopbackHostname('demo.localhost'), true)
  assert.equal(isLoopbackHostname('example.com'), false)
  assert.equal(isLoopbackHostname('127.0.0.1.evil.example'), false)

  const spec = normalizeRecordingRequest({ url: ' http://127.0.0.1:5173/demo?x=1 ', seconds: 3.46, fps: 12, width: 960, height: 540, title: '  演示  ' })
  assert.deepEqual(spec, { url: 'http://127.0.0.1:5173/demo?x=1', seconds: 3.5, fps: 12, width: 960, height: 540, title: '演示' })
  const defaults = normalizeRecordingRequest({ url: 'http://localhost:3000/' })
  assert.equal(defaults.seconds, 8)
  assert.equal(defaults.fps, 10)
  assert.equal(defaults.width, 1280)
  assert.equal(defaults.height, 720)

  for (const [input, pattern] of [
    [{ url: 'https://example.com/demo' }, /只录制本机页面/u],
    [{ url: 'file:///tmp/demo.html' }, /只支持 http/u],
    [{ url: 'http://user:pass@127.0.0.1:3000/' }, /账号或密码/u],
    [{ url: 'http://127.0.0.1:3000/', seconds: 1 }, /录制时长/u],
    [{ url: 'http://127.0.0.1:3000/', seconds: 121 }, /录制时长/u],
    [{ url: 'http://127.0.0.1:3000/', fps: 3 }, /帧率/u],
    [{ url: 'http://127.0.0.1:3000/', fps: 10.5 }, /帧率/u],
    [{ url: 'http://127.0.0.1:3000/', width: 641, height: 540 }, /偶数/u],
    [{ url: 'not a url' }, /有效的 URL/u],
    [{}, /本机页面地址/u],
  ]) {
    assert.throws(() => normalizeRecordingRequest(input), (error) => error instanceof RecordingError && pattern.test(error.message), JSON.stringify(input))
  }
})

test('recording names are unique inside one media directory and the ledger round-trips', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'rf-record-ledger-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  await mkdir(join(root, 'media'), { recursive: true })
  const base = recordingFileName(new Date('2026-12-18T02:03:04Z'))
  assert.match(base, /^record-\d{8}-\d{6}\.mp4$/u)
  assert.equal(await uniqueRecordingName(join(root, 'media'), base), base)
  await writeFile(join(root, 'media', base), 'x')
  assert.equal(await uniqueRecordingName(join(root, 'media'), base), base.replace(/\.mp4$/u, '-2.mp4'))
  await appendRecording(root, { id: 'first', file: `media/${base}`, duration: 3 })
  const list = await readRecordings(root)
  assert.equal(list.length, 1)
  assert.equal(list[0].id, 'first')
  await appendRecording(root, { id: 'second', file: 'media/other.mp4', duration: 4 })
  assert.deepEqual((await readRecordings(root)).map((item) => item.id), ['second', 'first'])
  assert.deepEqual(await readRecordings(join(root, 'missing')), [])
})

test('recordingEnvironment reports the host browser or an actionable reason', async () => {
  const gateway = Object.create(ReviewFilmGateway.prototype)
  const original = process.env.LWB_CHROME_PATH
  {
    try {
      process.env.LWB_CHROME_PATH = '/nonexistent/chrome-for-test'
      gateway.ctx = {
        reviewFilmScope: {
          request: (operation) => operation({ workspacePath: '/workspace' }),
          browser: { status: async () => ({ chromium: { available: false } }) },
        },
      }
      const unavailable = await gateway.recordingEnvironment()
      assert.equal(unavailable.available, false)
      assert.match(unavailable.reason, /Chrome/u)
      assert.equal(unavailable.mode, 'cdp-viewport')

      gateway.ctx.reviewFilmScope.browser = {
        status: async () => ({ chromium: { available: true, name: 'Google Chrome', executable: '/fake/chrome' } }),
      }
      const available = await gateway.recordingEnvironment()
      assert.equal(available.available, true)
      assert.equal(available.name, 'Google Chrome')
      assert.equal(available.source, 'scope.browser')
      assert.equal(available.maxSeconds, 120)
    } finally {
      if (original === undefined) delete process.env.LWB_CHROME_PATH
      else process.env.LWB_CHROME_PATH = original
    }
  }
})

test('startRecording rejects a remote page before it creates a run', async () => {
  let started = 0
  const gateway = Object.create(ReviewFilmGateway.prototype)
  gateway.ctx = {
    reviewFilmScope: { request: (operation) => operation({ workspacePath: '/workspace' }) },
    reviewFilmStore: { assertWorkspace: () => {} },
    reviewFilmRuns: { active: () => false, start: () => { started += 1 } },
  }
  await assert.rejects(
    () => gateway.startRecording({ id: 'a0f6e36f-58a0-496a-8688-8ecf61462bd6', url: 'https://example.com/demo', seconds: 3 }),
    (error) => error instanceof RecordingError && error.code === 'RECORD_URL',
  )
  assert.equal(started, 0)
})

const CHROME = findChromeExecutable()

test('a loopback page records to a real h264 mp4 that analyze and automarks accept', { skip: CHROME ? false : 'Chrome/Chromium is not installed on this host' }, async (t) => {
  const { url } = await demoServer(t)
  const work = await mkdtemp(join(tmpdir(), 'rf-record-page-'))
  t.after(() => rm(work, { recursive: true, force: true }))
  let updates = 0
  const record = await recordPage({
    url, seconds: 3, fps: 10, width: 960, height: 540, title: '合成录屏',
    workDir: work,
    onProgress: () => { updates += 1 },
  })
  assert.equal(record.mode, 'cdp-viewport')
  assert.equal(record.url, url)
  assert.equal(record.width, 960)
  assert.equal(record.height, 540)
  assert.equal(record.fps, 10)
  assert.equal(record.frames, 30)
  assert.ok(Math.abs(record.duration - 3) < 0.05, `duration ${record.duration}`)
  assert.equal(record.bytes, (await stat(record.file)).size)
  assert.match(record.sha256, /^[a-f0-9]{64}$/u)
  assert.match(record.browser, /Chrome|Chromium|HeadlessChrome/u)
  assert.ok(updates >= 2)
  // Only the finished mp4 stays in the work directory; frames and the browser profile are gone.
  assert.deepEqual(await readdir(work), ['recording.mp4'])

  const cuts = await detectSceneCuts(record.file)
  assert.ok(cuts.length >= 1, `expected at least one scene cut, got ${JSON.stringify(cuts)}`)

  // Move it into a real episode media folder and run the same analysis uploaded media goes through.
  const episodeDir = join(work, 'episode')
  await mkdir(join(episodeDir, 'media'), { recursive: true })
  await rename(record.file, join(episodeDir, 'media', 'demo.mp4'))
  const assets = { 演示录屏: { file: 'media/demo.mp4', title: '演示录屏', marks: {} } }
  const { media } = await analyzeEpisodeAssets({ episodeDir, assets })
  const info = media['演示录屏']
  assert.equal(info.kind, 'video')
  assert.equal(info.width, 960)
  assert.equal(info.height, 540)
  assert.equal(info.sha256, record.sha256)
  assert.equal(info.error, undefined)
  assert.ok(Object.keys(info.autoMarks).length >= 1, `autoMarks: ${JSON.stringify(info.autoMarks)}`)
  assert.ok(Object.keys(info.autoMarks).some((key) => key.startsWith('cut')))

  // The deterministic draft can actually pick the recording and one of its automatic marks.
  const script = '### 第一章\n先看这一页演示。\n再来一句收尾。\n'
  const plan = planProject({ episode: { accent: '#5B7CFA' }, script, facts: {}, assets, storyboard: { shots: [] } })
  const draft = buildStoryboardDraft({ rows: plan.rows, chapters: plan.chapters, media, episode: { number: 'EP1' } })
  assert.equal(draft.shots.length, 1)
  assert.equal(draft.shots[0].sources[0].id, '演示录屏')
  assert.ok(draft.shots[0].rationale.includes('自动打点') || draft.shots[0].sources[0].in !== undefined)
})

test('cancelling a recording kills the browser and leaves no media or temp directory', { skip: CHROME ? false : 'Chrome/Chromium is not installed on this host' }, async (t) => {
  const { url } = await demoServer(t)
  const work = await mkdtemp(join(tmpdir(), 'rf-record-cancel-'))
  t.after(() => rm(work, { recursive: true, force: true }))
  const controller = new AbortController()
  setTimeout(() => controller.abort(), 700).unref?.()
  await assert.rejects(
    () => recordPage({ url, seconds: 12, fps: 10, width: 960, height: 540, workDir: work, signal: controller.signal }),
    (error) => error instanceof RecordingError && error.code === 'RECORD_CANCELLED',
  )
  await assert.rejects(() => stat(work), (error) => error.code === 'ENOENT')
})
