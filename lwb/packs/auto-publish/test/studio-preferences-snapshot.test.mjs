// The publishing pack receives the studio's frozen writing-preference
// snapshot. It is a bounded, read-only sibling of the platform draft: ordinary
// saves, target selection, supplements and reuse carry it verbatim, the adapt
// model and the driver contract never see it, and old tasks simply lack it.
import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { AutoPublishStore } from '../auto-publish-store.mjs'
import {
  blankTask, contractOf, normalizePreferencesSnapshot, normalizeTask,
} from '../auto-publish-task.mjs'
import { reuseCandidates } from '../auto-publish-reuse.mjs'
import { buildAdaptPrompt } from '../auto-publish-adapt.mjs'
import { publishingStudio } from '../studio.mjs'

function snapshot(overrides = {}) {
  return {
    schema: 1,
    capturedAt: '2026-12-18T12:00:00.000Z',
    work: { from: 'studio', id: 'work-1', version: 1 },
    account: { id: 'creator-a', name: '甲账号' },
    series: '咖啡',
    platforms: {
      douyin: [
        { key: 'audience', value: '抖音观众', source: 'platform' },
        { key: 'style', value: '系列风格', source: 'series' },
      ],
      bilibili: [{ key: 'tone', value: 'B站语气', source: 'platform' }],
    },
    ...overrides,
  }
}

async function workspace(t) {
  const root = await mkdtemp(join(tmpdir(), 'lwb-publish-preferences-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const store = await new AutoPublishStore(join(root, 'pack')).init()
  return { root, store }
}

function targetFor(version) {
  return {
    schema: 1, creator: { id: 'creator-a', name: '甲账号' },
    channels: [{ platform: 'douyin', expected: '甲抖音' }],
    origin: { from: 'studio', id: 'work-1', version: 1 },
    source: { from: 'film', id: 'film-1', version },
  }
}

test('the receiver keeps only bounded, labelled text and drops unknown input', () => {
  const normalized = normalizePreferencesSnapshot({
    schema: 1,
    capturedAt: '2026-12-18T12:00:00.000Z',
    work: { from: 'studio', id: '  work-1  ', version: 2, path: '/private/should/not/cross' },
    account: { id: ' creator-a ', name: '甲账号', cookie: 'secret' },
    series: '  咖啡  ',
    extra: { secret: true },
    platforms: {
      douyin: [
        { key: 'style', value: '  系列风格  ', source: 'series', label: '伪造标签' },
        { key: 'style', value: '重复字段应丢弃', source: 'general' },
        { key: 'unknown', value: '不收', source: 'general' },
        { key: 'tone', value: 'x'.repeat(260), source: 'made-up-source' },
        { key: 'audience', value: 42, source: 'general' },
      ],
      xiaohongshu: [],
      twitter: [{ key: 'style', value: '不在六平台内', source: 'general' }],
    },
  })
  assert.deepEqual(normalized.work, { from: 'studio', id: 'work-1', version: 2 })
  assert.deepEqual(normalized.account, { id: 'creator-a', name: '甲账号' })
  assert.equal(normalized.series, '咖啡')
  assert.equal('cookie' in normalized.account, false)
  assert.equal('path' in normalized.work, false)
  assert.equal('extra' in normalized, false)
  assert.deepEqual(normalized.platforms, {
    douyin: [
      { key: 'style', value: '系列风格', source: 'series' },
      { key: 'tone', value: 'x'.repeat(200) },
    ],
  })
  assert.equal('label' in normalized.platforms.douyin[0], false, 'labels are chosen by the page, not stored')

  assert.equal(normalizePreferencesSnapshot(null), null)
  assert.equal(normalizePreferencesSnapshot({ schema: 2, platforms: { douyin: [{ key: 'style', value: 'x' }] } }), null)
  assert.equal(normalizePreferencesSnapshot({ schema: 1, platforms: { douyin: [] } }), null)
  assert.equal(normalizePreferencesSnapshot({ schema: 1, platforms: { twitter: [{ key: 'style', value: 'x' }] } }), null)
  assert.equal(normalizePreferencesSnapshot({ schema: 1, platforms: { douyin: [{ key: 'style', value: '   ' }] } }), null)
})

test('a task freezes the snapshot on the handoff and carries the stored copy across edits', () => {
  const frozen = normalizePreferencesSnapshot(snapshot())
  const created = normalizeTask({
    ...blankTask(), copy: { title: '标题' }, sourceHandoff: { handoffId: 'handoff-create' }, preferences: snapshot(),
  })
  assert.deepEqual(created.preferences, frozen)

  const tampered = normalizeTask({
    ...created,
    copy: { ...created.copy, title: '新标题' },
    preferences: snapshot({ platforms: { douyin: [{ key: 'style', value: '普通保存伪造', source: 'general' }] } }),
  }, created)
  assert.deepEqual(tampered.preferences, frozen, 'an ordinary edit cannot replace the snapshot')

  const cleared = normalizeTask({ ...tampered, preferences: null }, tampered)
  assert.deepEqual(cleared.preferences, frozen)

  // A creation that is not a studio handoff cannot introduce a snapshot.
  assert.equal(normalizeTask({ ...blankTask(), copy: { title: '普通新建' }, preferences: snapshot() }).preferences, null)

  // Old records and handoffs without the field stay valid and show nothing.
  const legacy = normalizeTask({ ...blankTask(), copy: { title: '旧任务' } })
  assert.equal(legacy.preferences, null)
  assert.equal(normalizeTask({ copy: { title: '更旧' } }).preferences, null)
})

test('publishing handoff stores the snapshot and replays the same task', async t => {
  const { root, store } = await workspace(t)
  const video = join(root, 'film.mp4')
  await writeFile(video, 'fixture')
  const studio = publishingStudio(store, { list: async () => [] })
  const delivery = {
    id: 'film-1', type: 'video', version: 4, title: '一条成片', description: '正文', tags: [],
    path: video, covers: {}, preferences: snapshot(),
  }
  const first = await studio.actions.prepare.receive({}, delivery, '', { handoffId: 'handoff-pref-1' })
  const task = await store.getTask(first.id)
  assert.deepEqual(task.preferences, normalizePreferencesSnapshot(snapshot()))

  // A replay returns the stored task without freezing the source again.
  await rm(video)
  assert.deepEqual(await studio.actions.prepare.receive({}, delivery, '', { handoffId: 'handoff-pref-1' }), first)
  assert.deepEqual((await store.getTask(first.id)).preferences, task.preferences)
})

test('reusing an older platform copy never changes the frozen preferences', async t => {
  const { store } = await workspace(t)
  const old = await store.createTask({
    ...blankTask(),
    copy: { title: '第一版', description: '第一版正文', tags: [], hashtags: [] },
    video: { path: '/synthetic/v1.mp4', bytes: 100, name: 'v1.mp4' },
    target: targetFor(1),
    sourceHandoff: { handoffId: 'handoff-old' },
    preferences: snapshot(),
  })
  const locked = await store.saveTask(old.id, {
    ...old,
    platforms: { ...old.platforms, douyin: { ...old.platforms.douyin, locked: true, title: '旧抖音专稿' } },
  }, old.revision)
  const fresh = await store.createTask({
    ...blankTask(),
    copy: { title: '第二版', description: '第二版正文', tags: [], hashtags: [] },
    video: { path: '/synthetic/v2.mp4', bytes: 100, name: 'v2.mp4' },
    target: targetFor(2),
    sourceHandoff: { handoffId: 'handoff-fresh' },
    preferences: snapshot({ platforms: { douyin: [{ key: 'style', value: '第二版偏好', source: 'general' }] } }),
  })
  const candidates = reuseCandidates(fresh, await store.listTasks())
  assert.equal(candidates.length, 1)
  const reused = await store.reuseLockedCopy(
    fresh.id,
    [{ platform: 'douyin', sourceTaskId: locked.id, expectedSourceRevision: locked.revision }],
    fresh.revision,
  )
  assert.equal(reused.platforms.douyin.locked, true)
  assert.deepEqual(reused.preferences, fresh.preferences, 'reuse only moves platform wording')
  assert.equal(reused.preferences.platforms.douyin[0].value, '第二版偏好')
})

test('preferences are not part of the driver contract or the adaptation prompt', () => {
  const task = normalizeTask({
    ...blankTask(), copy: { title: '标题', description: '正文' },
    sourceHandoff: { handoffId: 'handoff-contract' }, preferences: snapshot(),
  })
  const contract = contractOf(task)
  assert.equal('preferences' in contract, false)
  assert.equal(JSON.stringify(contract).includes('系列风格'), false)
  const prompt = buildAdaptPrompt(task)
  assert.equal(prompt.includes('系列风格'), false)
  assert.equal(prompt.includes('甲账号'), false)
  assert.equal(prompt.includes('preferences'), false)
})