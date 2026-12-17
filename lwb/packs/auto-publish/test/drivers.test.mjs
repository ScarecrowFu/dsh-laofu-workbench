import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { DRIVERS, DRIVER_INPUT_LINE, buildDriverInput, readDriverSource, stageLabel, withInput } from '../auto-publish-drivers.mjs'
import { PLATFORM_ORDER } from '../auto-publish-constraints.mjs'
import { defaultAccounts } from '../auto-publish-store.mjs'

function work(overrides = {}) {
  return {
    id: 'w', revision: 1, episode: 'EP01',
    title: '标题？',
    description: '正文。',
    hashtags: ['#AI', '#科技'],
    tags: ['AI', '科技'],
    covers: { '16:9': '/c169.png', '4:3': '/c43.png', '3:4': '/c34.png' },
    video: '/v.mp4',
    platforms: {
      youtube: {},
      douyin: { hashtags: ['#AI', '#科技', '#三', '#四', '#五'], collection: '合集' },
      bilibili: { tags: ['AI'], zone: '人工智能', season: '合集' },
      wechat: { hashtags: ['#AI'], shortTitle: '一句短标题', album: '合集' },
      xiaohongshu: { hashtags: ['#AI'], collection: '合集' },
      kuaishou: { hashtags: ['#AI'], collection: '合集' },
    },
    ...overrides,
  }
}

const REQUIRED = {
  youtube: ['video', 'title', 'description', 'covers.16:9', 'platforms.youtube.channelUrl', 'platforms.youtube.visibility'],
  douyin: ['video', 'title', 'description', 'covers.3:4', 'covers.4:3', 'platforms.douyin.hashtags', 'platforms.douyin.homeUrl'],
  bilibili: ['video', 'title', 'description', 'covers.4:3', 'platforms.bilibili.zone', 'platforms.bilibili.tags'],
  wechat: ['video', 'description', 'covers.3:4', 'covers.4:3', 'platforms.wechat.shortTitle', 'platforms.wechat.hashtags'],
  xiaohongshu: ['video', 'title', 'description', 'covers.3:4', 'platforms.xiaohongshu.hashtags'],
  kuaishou: ['video', 'title', 'description', 'covers.3:4', 'platforms.kuaishou.hashtags'],
}

function accountsFor() {
  const accounts = defaultAccounts()
  accounts.defaults.youtube.channelUrl = 'https://studio.youtube.com/channel/UC1'
  accounts.defaults.bilibili.zone = '人工智能'
  accounts.defaults.wechat.shortTitle = '一句短标题'
  return accounts
}

function pick(input, path) {
  return path.split('.').reduce((value, key) => (value == null ? value : value[key]), input)
}

test('every platform driver exists and carries exactly one injection point', async () => {
  assert.deepEqual(Object.keys(DRIVERS), PLATFORM_ORDER)
  for (const platform of PLATFORM_ORDER) {
    const source = await readDriverSource(platform)
    const hits = source.split(DRIVER_INPUT_LINE).length - 1
    assert.equal(hits, 1, `${platform} must have exactly one ${DRIVER_INPUT_LINE}`)
    assert.ok(source.length > 5_000, `${platform} looks truncated`)
  }
})

test('buildDriverInput fills every field its driver reads', () => {
  for (const platform of PLATFORM_ORDER) {
    const input = buildDriverInput({ work: work(), platform, accounts: accountsFor(), spaceId: 7 })
    for (const path of REQUIRED[platform]) {
      const value = pick(input, path)
      assert.ok(value !== undefined && value !== null && value !== '' && !(Array.isArray(value) && value.length === 0),
        `${platform}.${path} is empty`)
    }
    assert.equal(input.spaceId, 7)
  }
})

test('youtube refuses to run without a channel url instead of opening a blank studio', () => {
  assert.throws(() => buildDriverInput({ work: work(), platform: 'youtube', accounts: defaultAccounts() }), /channelUrl/u)
})

test('only the five drivers with a no-submit switch get a rehearsal input', () => {
  for (const platform of PLATFORM_ORDER) {
    const input = buildDriverInput({ work: work(), platform, accounts: accountsFor(), rehearsal: true })
    const supported = ['bilibili', 'douyin', 'wechat', 'xiaohongshu', 'kuaishou'].includes(platform)
    assert.equal('noSubmit' in input, supported, `${platform} rehearsal flag`)
    if (supported) assert.equal(input.noSubmit, true)
  }
})

test('the injected script still parses when the work contains quotes, newlines and U+2028', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'ap-drivers-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const nasty = work({
    title: '带"引号"和\n换行\u2028以及 emoji 🎬',
    description: '正文 "quoted"\n\n第二段\u2028 #AI',
  })
  for (const platform of PLATFORM_ORDER) {
    const script = withInput(await readDriverSource(platform), buildDriverInput({ work: nasty, platform, accounts: accountsFor(), spaceId: 1 }))
    const file = join(dir, `${platform}.mjs`)
    await writeFile(file, script, 'utf8')
    assert.doesNotThrow(() => execFileSync(process.execPath, ['--check', file], { stdio: 'pipe' }), `${platform} script does not parse`)
  }
})

test('simulated content inside the work cannot END the literal early', () => {
  const script = withInput('const INPUT = __INPUT__;\n', { title: 'a"};process.exit(1);const x="' })
  assert.equal(script, 'const INPUT = {"title":"a\\"};process.exit(1);const x=\\""};\n')
})

test('stage names get a readable label, unknown ones are de-snake-cased', () => {
  assert.equal(stageLabel('upload_video'), '上传视频')
  assert.equal(stageLabel('some_new_step'), 'some new step')
  assert.equal(stageLabel(''), '')
})
