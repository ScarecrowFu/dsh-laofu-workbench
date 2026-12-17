import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { AutoPublishStore, defaultAccounts } from '../auto-publish-store.mjs'
import { blankTask, normalizeTask, contractOf, assertVideoPath } from '../auto-publish-task.mjs'

async function freshStore(t) {
  const dir = await mkdtemp(join(tmpdir(), 'ap-store-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  return { store: await new AutoPublishStore(dir).init(), dir }
}

function draft(overrides = {}) {
  return {
    video: { path: '/somewhere/film.mp4', bytes: 846_813_442, name: 'film.mp4' },
    copy: { title: '标题？', description: '正文。', tags: ['AI'], hashtags: ['#AI'] },
    covers: { '16:9': '/a.png', '4:3': '/b.png', '3:4': '/c.png' },
    ...overrides,
  }
}

test('a new task gets an id and revision 1; saving bumps the revision', async (t) => {
  const { store } = await freshStore(t)
  const created = await store.createTask(draft())
  assert.match(created.id, /^[a-f0-9-]{36}$/u)
  assert.equal(created.revision, 1)
  assert.equal((await store.listTasks()).length, 1)
  assert.equal(created.platforms.douyin.enabled, true, 'every platform is on by default')

  const saved = await store.saveTask(created.id, { ...created, copy: { ...created.copy, title: '改过' } }, 1)
  assert.equal(saved.revision, 2)
  assert.equal(saved.copy.title, '改过')
})

test('a stale revision cannot overwrite a newer edit', async (t) => {
  const { store } = await freshStore(t)
  const created = await store.createTask(draft())
  await store.saveTask(created.id, { ...created, copy: { ...created.copy, title: 'v2' } }, 1)
  await assert.rejects(() => store.saveTask(created.id, { ...created, copy: { ...created.copy, title: 'v3' } }, 1), /已经改过/u)
  assert.equal((await store.getTask(created.id, { refresh: true })).copy.title, 'v2')
})

test('two saves in parallel do not interleave: one wins, one is rejected', async (t) => {
  const { store } = await freshStore(t)
  const created = await store.createTask(draft())
  const results = await Promise.allSettled([
    store.saveTask(created.id, { ...created, copy: { ...created.copy, title: 'A' } }, 1),
    store.saveTask(created.id, { ...created, copy: { ...created.copy, title: 'B' } }, 1),
  ])
  assert.equal(results.filter((item) => item.status === 'fulfilled').length, 1)
  assert.equal(results.filter((item) => item.status === 'rejected').length, 1)
})

test('deleting a task removes it from the list', async (t) => {
  const { store } = await freshStore(t)
  const created = await store.createTask(draft())
  await store.deleteTask(created.id)
  assert.deepEqual(await store.listTasks(), [])
})

test('the task file lives under the pack workspace, one file per task', async (t) => {
  const { store, dir } = await freshStore(t)
  const created = await store.createTask(draft())
  const stored = JSON.parse(await readFile(join(dir, 'data', 'tasks', `${created.id}.json`), 'utf8'))
  assert.equal(stored.id, created.id)
  assert.equal(stored.video.name, 'film.mp4')
})

test('the baseline accounts document carries no author-specific names', () => {
  const accounts = defaultAccounts()
  assert.deepEqual(accounts.lists.playlists, [])
  assert.equal(accounts.defaults.bilibili.zone, '人工智能')
  assert.equal(accounts.defaults.youtube.visibility, 'private', 'the safe default: private until chosen')
})

test('account settings merge per platform and de-duplicate lists', async (t) => {
  const { store } = await freshStore(t)
  const updated = await store.saveAccounts({ defaults: { youtube: { playlist: '我的列表' } }, lists: { douyinCollections: ['A', 'A', 'B'] } })
  assert.equal(updated.defaults.youtube.playlist, '我的列表')
  assert.deepEqual(updated.lists.douyinCollections, ['A', 'B'])
  assert.equal(updated.defaults.youtube.visibility, 'private')
  await store.saveDefaults('bilibili', { season: 'AI 合集' })
  assert.equal(store.getAccounts().defaults.bilibili.season, 'AI 合集')
})

test('optionsFor exposes only the lists that platform picks from', async (t) => {
  const { store } = await freshStore(t)
  await store.saveAccounts({ lists: { douyinCollections: ['抖音合集'], playlists: ['YT 列表'] } })
  assert.deepEqual(store.optionsFor('douyin').lists.collection, ['抖音合集'])
  assert.equal(store.optionsFor('douyin').lists.playlist, undefined)
  assert.deepEqual(store.optionsFor('youtube').lists.playlist, ['YT 列表'])
})

/* --------------------------------------------------------------- task shape */

test('a blank task is a complete, editable record', () => {
  const task = blankTask()
  assert.equal(Object.keys(task.platforms).length, 6)
  assert.deepEqual(task.covers, { '16:9': '', '4:3': '', '3:4': '' })
  assert.equal(task.publish.confirmEachTime, true)
})

test('normalising an edited task keeps known fields and drops unknown ones', () => {
  const task = normalizeTask({
    video: { path: ' /v.mp4 ', bytes: 12, name: 'v.mp4' },
    copy: { title: ' 标题 ', description: '正文', tags: ['AI', 'AI', ''], hashtags: ['#AI'] },
    covers: { '3:4': '/c.png' },
    platforms: { douyin: { enabled: false, schedule: { date: '2026-12-20', time: '19:30' }, collection: '合集' } },
    junk: 'dropped',
  })
  assert.equal(task.video.path, '/v.mp4')
  assert.equal(task.copy.title, '标题')
  assert.deepEqual(task.copy.tags, ['AI'])
  assert.equal(task.covers['3:4'], '/c.png')
  assert.equal(task.covers['16:9'], '')
  assert.equal(task.platforms.douyin.enabled, false)
  assert.equal(task.platforms.douyin.schedule.at, '2026-12-20T19:30')
  assert.equal(task.platforms.douyin.collection, '合集')
  assert.equal('junk' in task, false)
})

test('an invalid schedule is dropped instead of stored half-formed', () => {
  const task = normalizeTask({ platforms: { douyin: { schedule: { date: '明天', time: '晚上' } } } })
  assert.equal(task.platforms.douyin.schedule, null)
})

test('the contract carries the id, the revision and the flat publish fields', () => {
  const task = normalizeTask({ video: { path: '/v.mp4', bytes: 1, name: 'v.mp4' }, copy: { title: 'T', description: 'D', tags: ['a'], hashtags: ['#a'] } })
  task.id = 'abc'
  task.revision = 3
  const contract = contractOf(task)
  assert.equal(contract.id, 'abc')
  assert.equal(contract.revision, 3)
  assert.equal(contract.title, 'T')
  assert.equal(contract.video, '/v.mp4')
  assert.equal(contract.platforms.douyin.enabled, true)
})

test('the video path must be a local file, not a URL', () => {
  assert.throws(() => assertVideoPath(''), /还没有选视频/u)
  assert.throws(() => assertVideoPath('https://example.com/a.mp4'), /本机文件/u)
  assert.equal(assertVideoPath('/Users/me/a.mp4').name, 'a.mp4')
})