import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { AutoPublishStore, defaultAccounts } from '../auto-publish-store.mjs'

async function freshStore(t) {
  const dir = await mkdtemp(join(tmpdir(), 'ap-store-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  return new AutoPublishStore(dir).init()
}

const work = {
  title: '一条作品',
  episode: 'EP01',
  video: '/v.mp4',
  description: '',
  hashtags: [],
  tags: [],
  covers: {},
  platforms: {},
  source: { kind: 'directory', path: '/somewhere/EP01', importedAt: '2026-12-17T00:00:00Z' },
}

test('a new work gets an id and revision 1; saving it bumps the revision', async (t) => {
  const store = await freshStore(t)
  const created = await store.createWork(work)
  assert.match(created.id, /^[a-f0-9-]{36}$/u)
  assert.equal(created.revision, 1)
  assert.equal(created.createdAt, created.updatedAt)
  assert.equal((await store.listWorks()).length, 1)

  const saved = await store.saveWork(created.id, { ...created, title: '改过' }, 1)
  assert.equal(saved.revision, 2)
  assert.equal(saved.title, '改过')
  const loaded = await store.getWork(created.id, { refresh: true })
  assert.equal(loaded.title, '改过')
})

test('a stale revision cannot overwrite a newer edit', async (t) => {
  const store = await freshStore(t)
  const created = await store.createWork(work)
  await store.saveWork(created.id, { ...created, title: 'v2' }, 1)
  await assert.rejects(() => store.saveWork(created.id, { ...created, title: 'v3' }, 1), /已经改过/u)
  assert.equal((await store.getWork(created.id, { refresh: true })).title, 'v2')
})

test('two saves in parallel do not interleave: the second sees the first', async (t) => {
  const store = await freshStore(t)
  const created = await store.createWork(work)
  const results = await Promise.allSettled([
    store.saveWork(created.id, { ...created, title: 'A' }, 1),
    store.saveWork(created.id, { ...created, title: 'B' }, 1),
  ])
  assert.equal(results.filter((r) => r.status === 'fulfilled').length, 1)
  assert.equal(results.filter((r) => r.status === 'rejected').length, 1)
})

test('findWorkBySource matches the same directory and ignores others', async (t) => {
  const store = await freshStore(t)
  const created = await store.createWork(work)
  assert.equal((await store.findWorkBySource('/somewhere/EP01')).id, created.id)
  assert.equal(await store.findWorkBySource('/somewhere/EP02'), null)
})

test('deleting a work removes it from the list', async (t) => {
  const store = await freshStore(t)
  const created = await store.createWork(work)
  await store.deleteWork(created.id)
  assert.deepEqual(await store.listWorks(), [])
})

test('the baseline accounts document carries no author-specific names', () => {
  const accounts = defaultAccounts()
  assert.deepEqual(accounts.lists.playlists, [])
  assert.equal(accounts.defaults.bilibili.zone, '人工智能')
  assert.equal(accounts.defaults.youtube.visibility, 'private', 'the safe default: private until chosen')
  assert.deepEqual(accounts.defaults.douyin.collection, '')
})

test('account settings merge per platform and lists are de-duplicated', async (t) => {
  const store = await freshStore(t)
  const updated = await store.saveAccounts({ defaults: { youtube: { playlist: '我的列表' } }, lists: { douyinCollections: ['A', 'A', 'B'] } })
  assert.equal(updated.defaults.youtube.playlist, '我的列表')
  assert.deepEqual(updated.lists.douyinCollections, ['A', 'B'])
  assert.equal(updated.defaults.youtube.visibility, 'private', 'an untouched field keeps its default')
  await store.saveDefaults('bilibili', { season: 'AI 合集' })
  assert.equal(store.getAccounts().defaults.bilibili.season, 'AI 合集')
})

test('optionsFor exposes only the lists that platform picks from', async (t) => {
  const store = await freshStore(t)
  await store.saveAccounts({ lists: { douyinCollections: ['抖音合集'], playlists: ['YT 列表'] } })
  const dy = store.optionsFor('douyin')
  assert.deepEqual(dy.lists.collection, ['抖音合集'])
  assert.equal(dy.lists.playlist, undefined)
  assert.deepEqual(store.optionsFor('youtube').lists.playlist, ['YT 列表'])
})

test('the work file is written under the pack workspace, one file per work', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'ap-store-path-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const store = await new AutoPublishStore(dir).init()
  const created = await store.createWork(work)
  const { readFile } = await import('node:fs/promises')
  const stored = JSON.parse(await readFile(join(dir, 'data', 'works', `${created.id}.json`), 'utf8'))
  assert.equal(stored.id, created.id)
})
