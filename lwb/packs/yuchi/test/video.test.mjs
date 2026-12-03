/**
 * The video job as a state machine.
 *
 * The renderer and the two services are stubbed: what is under test is which
 * stage follows which, what a stage that gave up leaves on disk, and whether a
 * film that failed the preflight can still be queued. Whether Remotion actually
 * encodes is a different question, answered by `test/render-harness.mjs` and by
 * running one film for real.
 */
import assert from 'node:assert/strict'
import test from 'node:test'
import { mkdir, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { mkdtemp } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { STAGE_WORDS, VideoJobs, blankJob, isVideoBookkeeping } from '../video.mjs'
import { CREATIVE_FILE } from '../preflight.mjs'

async function workspace(t) {
  const dir = await realpath(await mkdtemp(join(tmpdir(), 'yuchi-video-')))
  t.after(() => rm(dir, { recursive: true, force: true }))
  return dir
}

/** A kit that says yes to everything and points nowhere: nothing here renders. */
async function fakeKit(root) {
  const nodeModules = join(root, 'fake-node_modules')
  await mkdir(nodeModules, { recursive: true })
  return { ok: true, nodeModules, cli: join(nodeModules, '.bin', 'remotion'), ffmpeg: 'ffmpeg', ffprobe: 'ffprobe', reason: null }
}

/** A pond of one, with every slow dependency answering from this file. */
async function jobsOn(root, overrides = {}) {
  return new VideoJobs({
    scope: { background: () => {} },
    root,
    store: { root, stateOf: () => ({ voice: {} }) },
    kit: await fakeKit(root),
    now: () => new Date('2026-11-01T10:00:00.000Z'),
    narrate: async () => ({ ok: true, bytes: Buffer.from('fake-mp3'), cached: false }),
    measure: async () => 12.5,
    align: async () => ({ srt: '1\n00:00:00,000 --> 00:00:02,000\n开场\n', cues: [{ id: 'c1', startMs: 0, endMs: 2000, text: '开场' }] }),
    ...overrides,
  }).init()
}

test('一支新片子的初始状态是空模板，而不是半支做过的片子', () => {
  const job = blankJob()
  assert.equal(job.status, 'voicing')
  assert.equal(job.orientation, 'portrait')
  assert.equal(job.subtitleEnabled, true)
  assert.deepEqual(job.stills, [])
  assert.equal(job.output, null)
  assert.equal(STAGE_WORDS.rendering, '正在渲染')
})

test('起片子时就把不能渲染的机器挡在门口，免得多花了配音的钱才发现', async t => {
  const root = await workspace(t)
  const jobs = await jobsOn(root, { kit: { ok: false, reason: '这台机器上找不到 Remotion 渲染器，做不了视频。' } })
  await assert.rejects(() => jobs.create({ title: '片子', script: '一段稿子' }), /找不到 Remotion/u)
})

test('标题、稿子空着或太长，都在这里就拒绝，不留一个做不下去的 job', async t => {
  const root = await workspace(t)
  const jobs = await jobsOn(root)
  await assert.rejects(() => jobs.create({ title: '   ', script: '稿子' }), /标题/u)
  await assert.rejects(() => jobs.create({ title: '片子', script: '稿子'.repeat(1_200) }), /最多 2000 字/u)
})

test('配音对字幕搭工程：一趟走到「等它写画面」，并把该保护的都记下来', async t => {
  const root = await workspace(t)
  const jobs = await jobsOn(root)
  const created = await jobs.create({ title: '第一期', script: '第一句。\n第二句。', visualBrief: '明亮、手写感', orientation: 'landscape' })
  assert.equal(created.status, 'voicing')
  assert.equal(created.orientation, 'landscape')

  const { job, pending, pendingReason } = await jobs.advance(created.id)
  assert.equal(pending, false)
  assert.equal(pendingReason, STAGE_WORDS.writing)
  assert.equal(job.status, 'writing')
  assert.equal(job.durationSeconds, 12.5, '时长来自真量出来的旁白')
  assert.equal(job.narration.file, 'narration.mp3')
  assert.equal(job.subtitles.cues, 1)
  assert.equal(job.creativeFile, `video/${created.id}/.project/${CREATIVE_FILE}`)
  assert.equal(job.output, `video/${created.id}/final.mp4`)
  assert.ok(Object.keys(job.protected).includes('src/VideoShell.tsx'), '外壳是受保护的')

  // The shell it wrote is the shell it will hash: the two must agree or every
  // later edit of `CreativeVideo.tsx` is blamed on a protected file.
  const written = await readFile(join(root, job.project, 'preflight-manifest.json'), 'utf8')
  assert.deepEqual(JSON.parse(written).protected, job.protected)
  const source = await readFile(join(root, job.creativeFile), 'utf8')
  assert.match(source, /data-agent-placeholder/u, '交给她的是一个明确的占位画面')
})

test('配音没成，这支片子当场结束，不会挂在一个永远好不了的状态上', async t => {
  const root = await workspace(t)
  const jobs = await jobsOn(root, { narrate: async () => ({ ok: false, reason: 'LWB 积分不足，请购买积分后重试。' }) })
  const created = await jobs.create({ title: '片子', script: '一句稿子' })
  const { job, pending } = await jobs.advance(created.id)
  assert.equal(pending, false)
  assert.equal(job.status, 'failed')
  assert.match(job.error, /积分不足/u)
})

test('旁白太长，就在量出时长的那一刻停掉——不是渲一条七十分钟的片子', async t => {
  const root = await workspace(t)
  const jobs = await jobsOn(root, { measure: async () => 420 })
  const created = await jobs.create({ title: '长片', script: '一句稿子' })
  const { job } = await jobs.advance(created.id)
  assert.equal(job.status, 'failed')
  assert.match(job.error, /超过 300 秒的上限/u)
  assert.equal(job.durationSeconds, 420, '量出来的数字留在账上，她才说得清下次要减到多短')
})

test('字幕没对上就降级成无声字幕，片子照样往下走——但记录里写明是没对上', async t => {
  const root = await workspace(t)
  const jobs = await jobsOn(root, { align: async () => { throw new Error('字幕服务等太久了') } })
  const created = await jobs.create({ title: '片子', script: '一句稿子' })
  const { job } = await jobs.advance(created.id)
  assert.equal(job.status, 'writing')
  assert.equal(job.subtitleEnabled, false)
  assert.equal(job.subtitles.cues, 0)
  assert.match(job.subtitles.error, /等太久/u)
})

test('已经到「等她写画面」，再问几次也不推进，也不重复收一次钱', async t => {
  const root = await workspace(t)
  let narrated = 0
  const jobs = await jobsOn(root, { narrate: async () => { narrated += 1; return { ok: true, bytes: Buffer.from('fake-mp3') } } })
  const created = await jobs.create({ title: '片子', script: '一句稿子' })
  await jobs.advance(created.id)
  await jobs.advance(created.id)
  await jobs.advance(created.id)
  assert.equal(narrated, 1)
})

test('画面还是占位图就交不出来：render 把 preflight 的结论原样退回去，不排队', async t => {
  const root = await workspace(t)
  const jobs = await jobsOn(root)
  const created = await jobs.create({ title: '片子', script: '一句稿子' })
  await jobs.advance(created.id)
  const queued = await jobs.render(created.id)
  assert.equal(queued.queued, false)
  assert.ok(queued.failures.some((line) => line.includes('占位')), '占位画面被点名')
  assert.equal((await jobs.read(created.id)).status, 'writing', '状态没有被改成渲染中')
})

test('工作台关掉时正在渲染的那支，重启后记成失败——不然永远重试不了', async t => {
  const root = await workspace(t)
  const dir = join(root, 'video', 'v-dead12')
  await mkdir(dir, { recursive: true })
  await writeFile(join(dir, 'job.json'), JSON.stringify({ ...blankJob(), id: 'v-dead12', title: '断掉的', status: 'rendering' }))
  const jobs = await new VideoJobs({ scope: {}, root, store: {} }).init()
  const job = await jobs.read('v-dead12')
  assert.equal(job.status, 'failed')
  assert.match(job.error, /还没渲染完/u)
})

test('配音对字幕没跑完的，重启后留着不动——那两步是可以接着做的', async t => {
  const root = await workspace(t)
  const dir = join(root, 'video', 'v-half12')
  await mkdir(dir, { recursive: true })
  await writeFile(join(dir, 'job.json'), JSON.stringify({ ...blankJob(), id: 'v-half12', title: '半路', status: 'subtitling' }))
  const jobs = await new VideoJobs({ scope: {}, root, store: {} }).init()
  assert.equal((await jobs.read('v-half12')).status, 'subtitling')
})

test('清单按新到旧排，认不出的目录不算片子', async t => {
  const root = await workspace(t)
  const jobs = await jobsOn(root)
  const older = await jobs.create({ title: '旧的', script: '一句稿子' })
  await jobs.save({ ...(await jobs.read(older.id)), createdAt: '2026-10-01T00:00:00.000Z' })
  const newer = await jobs.create({ title: '新的', script: '一句稿子' })
  // A directory without a job file is somebody else's mess, not a film.
  await mkdir(join(root, 'video', 'not-a-job'), { recursive: true })
  const list = await jobs.list()
  assert.deepEqual(list.map((job) => job.id), [newer.id, older.id])
})

test('片子目录里的账本不算产出：外壳、字幕、旁白都不是主人要的东西', () => {
  assert.equal(isVideoBookkeeping('job.json'), true)
  assert.equal(isVideoBookkeeping('src/VideoShell.tsx'), true)
  assert.equal(isVideoBookkeeping('final.mp4'), false)
})
