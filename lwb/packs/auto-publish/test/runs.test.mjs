import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { AutoPublishRunStore, PublishEngine, parseLine, readProtocol } from '../auto-publish-runs.mjs'
import { buildDriverInput, withInput, rehearsalSupported, jsLiteral } from '../auto-publish-drivers.mjs'
import { defaultAccounts } from '../auto-publish-store.mjs'
import { blankTask, contractOf, normalizeTask } from '../auto-publish-task.mjs'

function makeTask(overrides = {}) {
  const base = normalizeTask({
    ...blankTask(),
    video: { path: '/v.mp4', bytes: 100, name: 'v.mp4' },
    copy: {
      title: '测试标题？',
      description: '一段正文。',
      tags: ['AI', '科技'],
      hashtags: ['#AI', '#科技'],
    },
    covers: { '16:9': '/c169.png', '4:3': '/c43.png', '3:4': '/c34.png' },
    platforms: {
      youtube: { playlist: '列表', channelUrl: 'https://studio.youtube.com/channel/UC1', visibility: 'private' },
      douyin: { hashtags: ['#AI', '#科技', '#视频', '#知识', '#干货'], collection: '合集' },
      bilibili: { tags: ['AI'], zone: '人工智能', season: '合集' },
      wechat: { hashtags: ['#AI'], shortTitle: '一句短标题啊', album: '合集' },
      xiaohongshu: { hashtags: ['#AI'], collection: '合集' },
      kuaishou: { hashtags: ['#AI'], collection: '合集' },
    },
  })
  base.id = '11111111-1111-4111-8111-111111111111'
  base.revision = 1
  return Object.assign(base, overrides)
}

/** The engine takes the flat contract (what the rules and drivers read). */
function contractOfTask(overrides = {}) {
  return contractOf(makeTask(overrides))
}

function makeWork(overrides = {}) {
  return {
    id: '11111111-1111-4111-8111-111111111111',
    revision: 1,
    episode: 'EP01',
    title: '测试标题？',
    description: '一段正文。',
    hashtags: ['#AI', '#科技'],
    tags: ['AI', '科技'],
    covers: { '16:9': '/c169.png', '4:3': '/c43.png', '3:4': '/c34.png' },
    video: '/v.mp4',
    platforms: {
      youtube: {},
      douyin: { hashtags: ['#AI', '#科技', '#视频', '#知识', '#干货'], collection: '合集' },
      bilibili: { tags: ['AI'], zone: '人工智能', season: '合集' },
      wechat: { hashtags: ['#AI'], shortTitle: '一句短标题啊', album: '合集' },
      xiaohongshu: { hashtags: ['#AI'], collection: '合集' },
      kuaishou: { hashtags: ['#AI'], collection: '合集', declaration: '' },
    },
    ...overrides,
  }
}

/* ------------------------------------------------------------- protocol */

test('protocol lines become typed events; ordinary logs stay logs', () => {
  assert.deepEqual(parseLine('STAGE upload_video'), { type: 'stage', name: 'upload_video', data: null })
  assert.deepEqual(parseLine('STAGE title {"n":1}'), { type: 'stage', name: 'title', data: { n: 1 } })
  assert.deepEqual(parseLine('DONE {"videoId":"abc"}'), { type: 'done', data: { videoId: 'abc' } })
  assert.deepEqual(parseLine('FAILED_AT 设置封面 元素未找到'), { type: 'failed', message: '设置封面 元素未找到' })
  assert.equal(parseLine('NEED_LOGIN 请登录').type, 'need_login')
  assert.deepEqual(parseLine('SPACE 85'), { type: 'space', spaceId: 85 })
  assert.deepEqual(parseLine('TaskSpace 12 ownership: agent'), { type: 'space', spaceId: 12 })
  assert.deepEqual(parseLine('{"spaceId":77,"page":"p1"}'), { type: 'space', spaceId: 77 })
  assert.deepEqual(parseLine('some ordinary driver log'), { type: 'log', text: 'some ordinary driver log' })
  assert.equal(parseLine(''), null)
})

test('readProtocol folds the whole round and keeps the last stage', () => {
  const protocol = readProtocol([
    '{"spaceId":85,"page":"p1"}',
    'STAGE open_home',
    'STAGE upload_video',
    'DONE {"videoId":"abc","url":"https://youtu.be/abc"}',
  ].join('\n'))
  assert.equal(protocol.spaceId, 85)
  assert.equal(protocol.lastStage, 'upload_video')
  assert.equal(protocol.done.videoId, 'abc')
  assert.equal(protocol.failed, null)
  assert.equal(protocol.events.length, 4)
})

/* ----------------------------------------------------------- driver input */

test('the driver input is generated per platform, with the override applied', () => {
  const work = makeWork()
  work.platforms.douyin.title = '抖音标题？'
  const input = buildDriverInput({ work, platform: 'douyin', accounts: defaultAccounts(), spaceId: 85 })
  assert.equal(input.title, '抖音标题？')
  assert.equal(input.spaceId, 85)
  assert.equal(input.platforms.douyin.collection, '合集')
  assert.equal(input.platforms.douyin.cover, '/c34.png')
  assert.deepEqual(input.platforms.douyin.hashtags, work.platforms.douyin.hashtags)
  assert.equal(input.noSubmit, false, 'douyin gets noSubmit:false unless rehearsal is requested')
  assert.equal(rehearsalSupported('douyin'), true)
  assert.equal(rehearsalSupported('bilibili'), true)
  assert.equal(rehearsalSupported('youtube'), false)
})

test('buildDriverInput fills platform defaults rather than leaving them undefined', () => {
  const input = buildDriverInput({ work: makeWork(), platform: 'youtube', accounts: { defaults: { youtube: { channelUrl: 'https://studio.youtube.com/channel/UC1', playlist: '列表', visibility: 'private' } } } })
  assert.equal(input.platforms.youtube.visibility, 'private')
  assert.equal(input.platforms.youtube.playlist, '列表')
  assert.equal(input.platforms.youtube.madeForKids, false)
})

test('the generated literal cannot break out of the script through quotes or line breaks', () => {
  const value = { title: 'a"b\nc\u2028d</script>', n: 1 }
  const literal = jsLiteral(value)
  assert.equal(literal.includes('\u2028'), false)
  assert.deepEqual(JSON.parse(literal), value)
})

test('withInput replaces exactly the one injection point in the driver source', () => {
  const source = 'const INPUT = __INPUT__;\nconsole.log(INPUT.title)'
  const out = withInput(source, { title: 'x' })
  assert.equal(out.startsWith('const INPUT = {"title":"x"};'), true)
  assert.throws(() => withInput('no placeholder here', {}), /注入点/u)
})

/* --------------------------------------------------------------- engine */

async function engineWith(t, spawn, { maxRounds = 3 } = {}) {
  const dir = await mkdtemp(join(tmpdir(), 'ap-runs-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const runs = await new AutoPublishRunStore(dir).init()
  const work = makeWork()
  const engine = new PublishEngine({
    runs,
    loadTask: async () => (work.id ? contractOf(work) : work),
    loadAccounts: () => defaultAccounts(),
    sourceFor: async () => 'const INPUT = __INPUT__;\n/*fake driver*/',
    spawn,
    maxRounds,
    roundMs: 1000,
    sleep: async () => {},
  })
  return { engine, runs, work, dir }
}

test('a timed-out round becomes a checkpoint and the next round finishes the run', async (t) => {
  let calls = 0
  const spawn = async ({ script, onLine }) => {
    calls += 1
    assert.match(script, /const INPUT = \{/u)
    if (calls === 1) {
      const lines = ['{"spaceId":85,"page":"p1"}', 'STAGE upload_video']
      lines.forEach(onLine)
      return { code: null, output: lines.join('\n'), timedOut: true }
    }
    const lines = ['STAGE verify', 'DONE {"videoId":"abc","url":"https://youtu.be/abc","card":"已发布","manageUrl":"https://creator.douyin.com/content/manage"}']
    lines.forEach(onLine)
    return { code: 0, output: lines.join('\n'), timedOut: false }
  }
  const { engine, runs } = await engineWith(t, spawn)
  const { run, driving } = await engine.start({ task: contractOfTask(), platform: 'douyin' })
  const finished = await driving
  assert.equal(calls, 2)
  assert.equal(finished.status, 'succeeded')
  assert.equal(finished.round.n, 2)
  assert.equal(finished.round.spaceId, 85, 'the space id from the first round is carried into the next')
  assert.equal(finished.result.url, 'https://youtu.be/abc')
  assert.equal(finished.failure, null)
  const stored = await runs.get(run.id, { refresh: true })
  assert.equal(stored.status, 'succeeded')
  const log = await runs.readLog(run.id)
  assert.ok(log.some((event) => event.type === 'stage' && event.name === 'verify'))
})

test('FAILED_AT ends the run as failed and records the stage', async (t) => {
  const spawn = async ({ onLine }) => {
    const lines = ['STAGE covers', 'FAILED_AT 设置 3:4 封面 点不动']
    lines.forEach(onLine)
    return { code: 0, output: lines.join('\n'), timedOut: false }
  }
  const { engine } = await engineWith(t, spawn)
  const { driving } = await engine.start({ task: contractOfTask(), platform: 'douyin' })
  const finished = await driving
  assert.equal(finished.status, 'failed')
  assert.equal(finished.failure.at, 'covers')
  assert.equal(finished.failure.resumable, true)
  assert.match(finished.failure.message, /设置 3:4 封面/u)
})

test('NEED_LOGIN ends the run and says what to do next', async (t) => {
  const spawn = async ({ onLine }) => {
    onLine('NEED_LOGIN 这个 space 没有登录态')
    return { code: 0, output: 'NEED_LOGIN 这个 space 没有登录态', timedOut: false }
  }
  const { engine } = await engineWith(t, spawn)
  const { driving } = await engine.start({ task: contractOfTask(), platform: 'douyin' })
  const finished = await driving
  assert.equal(finished.status, 'failed')
  assert.equal(finished.failure.code, 'NEED_LOGIN')
  assert.match(finished.failure.message, /续跑/u)
})

test('a clean exit with no DONE or FAILED_AT is not treated as success', async (t) => {
  const spawn = async () => ({ code: 0, output: 'STAGE submit', timedOut: false })
  const { engine } = await engineWith(t, spawn)
  const { driving } = await engine.start({ task: contractOfTask(), platform: 'douyin' })
  const finished = await driving
  assert.equal(finished.status, 'unverified')
  assert.equal(finished.failure.code, 'VERIFY_FIRST')
})

test('the loop stops at maxRounds with a resumable failure instead of spinning', async (t) => {
  let calls = 0
  const spawn = async () => { calls += 1; return { code: null, output: 'SPACE 37\nSTAGE upload_video', timedOut: true } }
  const { engine } = await engineWith(t, spawn, { maxRounds: 2 })
  const { driving } = await engine.start({ task: contractOfTask(), platform: 'douyin' })
  const finished = await driving
  assert.equal(calls, 2)
  assert.equal(finished.status, 'failed')
  assert.equal(finished.failure.code, 'ROUND_LIMIT')
})

test('preflight refuses a work that still has a blocker', async (t) => {
  const work = makeWork()
  work.title = '这'.repeat(40)
  const { engine } = await engineWith(t, async () => ({ code: 0, output: 'DONE {}', timedOut: false }))
  await assert.rejects(() => engine.start({ task: contractOf(work), platform: 'douyin' }), /阻塞/u)
})

test('preflight refuses rehearsal on a platform whose driver has no no-submit switch', async (t) => {
  const { engine } = await engineWith(t, async () => ({ code: 0, output: 'DONE {}', timedOut: false }))
  await assert.rejects(() => engine.start({ task: contractOfTask(), platform: 'youtube', mode: 'rehearsal' }), /预演/u)
})

test('only one run may be in flight for the same platform', async (t) => {
  let release
  const gate = new Promise((resolve) => { release = resolve })
  const spawn = async ({ onLine }) => {
    await gate
    onLine('DONE {"videoId":"x"}')
    return { code: 0, output: 'DONE {"videoId":"x"}', timedOut: false }
  }
  const { engine } = await engineWith(t, spawn)
  const first = await engine.start({ task: contractOfTask(), platform: 'douyin' })
  await assert.rejects(() => engine.start({ task: contractOfTask(), platform: 'douyin' }), /在跑|还有一条/u)
  release()
  await first.driving
})

test('cancelling aborts the round and records the run as cancelled', async (t) => {
  const spawn = ({ signal }) => new Promise((resolve) => {
    if (signal.aborted) { resolve({ code: null, output: '', timedOut: false }); return }
    signal.addEventListener('abort', () => resolve({ code: null, output: 'STAGE upload_video', timedOut: false }), { once: true })
  })
  const { engine } = await engineWith(t, spawn)
  const { run, driving } = await engine.start({ task: contractOfTask(), platform: 'douyin' })
  engine.cancel(run.id)
  const finished = await driving
  assert.equal(finished.status, 'cancelled')
})
