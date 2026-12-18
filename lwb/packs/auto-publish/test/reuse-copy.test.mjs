import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { AutoPublishStore } from '../auto-publish-store.mjs'
import { AutoPublishRunStore } from '../auto-publish-runs.mjs'
import { AutoPublishBatchStore } from '../auto-publish-batches.mjs'
import { blankTask, lockedConflicts, normalizeTask } from '../auto-publish-task.mjs'
import { applyReuseCopy, describeReuseCandidate, reuseCandidates } from '../auto-publish-reuse.mjs'
import { publishingStudio } from '../studio.mjs'
import Gateway from '../gateway.mjs'

async function workspace(t) {
  const root = await mkdtemp(join(tmpdir(), 'lwb-auto-publish-reuse-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const store = await new AutoPublishStore(join(root, 'pack')).init()
  return { root, store }
}

function targetFor({ sourceVersion, sourceId = 'film-1', creator = 'creator-a', originId = 'work-1' }) {
  return {
    schema: 1,
    creator: { id: creator, name: creator === 'creator-a' ? '甲账号' : '乙账号' },
    channels: [
      { platform: 'douyin', expected: '甲抖音一号' },
      { platform: 'wechat', expected: '甲视频号' },
    ],
    origin: { from: 'studio', id: originId, version: 1 },
    source: { from: 'film', id: sourceId, version: sourceVersion },
  }
}

function draftFor({ sourceVersion, title = '第一版标题', description = '第一版正文', tags = ['第一版标签'], videoName = 'v1.mp4', ...overrides }) {
  const task = blankTask()
  task.video = { path: `/synthetic/${videoName}`, bytes: 100, name: videoName }
  task.copy = { title, description, tags, hashtags: ['#第一版话题'] }
  task.target = targetFor({ sourceVersion, ...overrides })
  task.adapt = { at: '2026-12-18T00:00:00.000Z', source: 'rules', notes: {} }
  task.platforms.douyin = { ...task.platforms.douyin, enabled: true, title: '基础抖音标题', description: '基础抖音正文', tags: ['基础标签'], hashtags: ['#基础'] }
  task.platforms.wechat = { ...task.platforms.wechat, enabled: true, title: '', description: '基础视频号正文', shortTitle: '' }
  return task
}

async function lockOldDraft(store, draft) {
  const created = await store.createTask(draft)
  return store.saveTask(created.id, {
    ...created,
    platforms: {
      ...created.platforms,
      douyin: { ...created.platforms.douyin, locked: true, title: '旧抖音专稿', description: '旧抖音正文', tags: ['旧专稿标签'], hashtags: ['#旧专稿'] },
      wechat: { ...created.platforms.wechat, locked: true, title: '', description: '旧视频号正文', shortTitle: '旧短标题六字' },
    },
  }, created.revision)
}

test('only the same source item, creator and a different cut version is offered', async t => {
  const { store } = await workspace(t)
  const old = await lockOldDraft(store, draftFor({ sourceVersion: 1 }))
  const fresh = await store.createTask(draftFor({
    sourceVersion: 2, title: '第二版标题', description: '第二版正文', tags: ['第二版标签'], videoName: 'v2.mp4',
  }))

  const candidates = reuseCandidates(fresh, await store.listTasks())
  assert.equal(candidates.length, 1)
  const [candidate] = candidates
  assert.equal(candidate.sourceTaskId, old.id)
  assert.equal(candidate.sourceRevision, old.revision)
  assert.deepEqual(candidate.source, { from: 'film', id: 'film-1', version: 1 })
  assert.equal(candidate.creator.id, 'creator-a')
  assert.deepEqual(candidate.platforms.map(item => item.platform), ['douyin', 'wechat'])

  const douyin = candidate.platforms.find(item => item.platform === 'douyin')
  assert.deepEqual(douyin.locked, {
    title: '旧抖音专稿', description: '旧抖音正文', tags: ['旧专稿标签'], hashtags: ['#旧专稿'],
  })
  assert.equal(douyin.changes.find(item => item.field === 'title').after, '旧抖音专稿')
  assert.equal(douyin.changes.find(item => item.field === 'title').before, '基础抖音标题')
  assert.equal(douyin.changes.find(item => item.field === 'description').before, '基础抖音正文')

  const wechat = candidate.platforms.find(item => item.platform === 'wechat')
  assert.equal(wechat.locked.shortTitle, '旧短标题六字')
  assert.equal('title' in wechat.locked, false, 'an empty locked title must not overwrite the new draft')
  assert.ok(wechat.changes.some(item => item.field === 'shortTitle'))

  // The read-only view never exposes a lock baseline or a target choice.
  const serialized = JSON.stringify(candidate)
  assert.equal(serialized.includes('lockBase'), false)
  assert.equal(serialized.includes('targetSelection'), false)
})

test('same title across another work, another creator, missing source or the same version is refused', async t => {
  const { store } = await workspace(t)
  const fresh = await store.createTask(draftFor({ sourceVersion: 2, title: '同名作品', videoName: 'v2.mp4' }))

  const otherWork = await lockOldDraft(store, draftFor({ sourceVersion: 1, title: '同名作品', sourceId: 'film-2' }))
  const otherCreator = await lockOldDraft(store, draftFor({ sourceVersion: 1, title: '同名作品', creator: 'creator-b' }))
  const sameVersion = await lockOldDraft(store, draftFor({ sourceVersion: 2, title: '同名作品' }))
  const newer = await lockOldDraft(store, draftFor({ sourceVersion: 3, title: '同名作品' }))
  const differentOrigin = await lockOldDraft(store, draftFor({ sourceVersion: 1, title: '同名作品', originId: 'work-2' }))
  const noSource = await store.createTask({
    ...draftFor({ sourceVersion: 1 }),
    target: null,
  })
  const noSourceSaved = await store.saveTask(noSource.id, {
    ...noSource,
    platforms: { ...noSource.platforms, douyin: { ...noSource.platforms.douyin, locked: true, title: '无来源专稿' } },
  }, noSource.revision)

  const candidates = reuseCandidates(fresh, await store.listTasks())
  assert.deepEqual(candidates, [])
  for (const refused of [otherWork, otherCreator, sameVersion, newer, differentOrigin, noSourceSaved]) {
    assert.equal(describeReuseCandidate(fresh, refused), null)
  }
  await assert.rejects(
    store.reuseLockedCopy(fresh.id, [{ platform: 'douyin', sourceTaskId: otherCreator.id, expectedSourceRevision: otherCreator.revision }], fresh.revision),
    /找不到同一来源/u,
  )
  await assert.rejects(
    store.reuseLockedCopy(fresh.id, [{ platform: 'douyin', sourceTaskId: noSourceSaved.id, expectedSourceRevision: noSourceSaved.revision }], fresh.revision),
    /找不到同一来源/u,
  )
})

test('only a reliably older version is offered, never a guessed direction', () => {
  // review-film and spoken-video both expose their accepted cut as an integer
  // `item.revision`; numeric strings are accepted as the same order.
  const plain = (version, createdAt = '2026-12-18T00:00:00.000Z', sourceId = 'film-order') => ({
    id: `synthetic-${String(version)}-${createdAt}-${sourceId}`,
    revision: 1,
    createdAt,
    updatedAt: createdAt,
    target: {
      creator: { id: 'creator-a', name: '甲账号' },
      channels: [],
      origin: { from: 'studio', id: 'work-order', version: 1 },
      source: { from: 'film', id: sourceId, version },
    },
    copy: { title: '当前底稿', description: '当前正文', tags: [], hashtags: [] },
    video: { name: 'v.mp4' },
    platforms: { douyin: { locked: true, title: '旧稿标题', description: '旧稿正文' } },
  })

  // Numeric order, not lexical: v2 is older than v10 in both directions.
  assert.ok(describeReuseCandidate(plain(10), plain(2)), '2 is an older cut than 10')
  assert.equal(describeReuseCandidate(plain(2), plain(10)), null, '10 is not older than 2')
  assert.ok(describeReuseCandidate(plain('10'), plain('2')), 'numeric strings compare by value')
  assert.equal(describeReuseCandidate(plain('2'), plain('10')), null)
  assert.equal(describeReuseCandidate(plain(2), plain(2)), null, 'the same cut is never an old draft')
  assert.equal(describeReuseCandidate(plain(2), plain(3)), null, 'a newer cut is never an old draft')

  // Missing, blank or unorderable identities are refused, not labelled old.
  const noVersion = plain(2)
  delete noVersion.target.source.version
  assert.equal(describeReuseCandidate(plain(3), noVersion), null)
  assert.equal(describeReuseCandidate(plain(3), plain('   ')), null)
  assert.equal(describeReuseCandidate(plain(3), plain('  ')), null)
  assert.equal(describeReuseCandidate(plain('v2'), plain('v1')), null,
    'version names are not ordered by value and equal creation times cannot break the tie')

  // A non-numeric version may only use a strictly earlier, parseable creation
  // time. Equal, later, missing or malformed times all refuse instead of
  // pretending the other draft is the old one.
  assert.ok(describeReuseCandidate(plain('cut-b', '2026-12-18T01:00:00.000Z'), plain('cut-a', '2026-12-18T00:00:00.000Z')))
  assert.equal(describeReuseCandidate(plain('cut-a', '2026-12-18T00:00:00.000Z'), plain('cut-b', '2026-12-18T01:00:00.000Z')), null)
  assert.equal(describeReuseCandidate(plain('cut-a', '2026-12-18T00:00:00.000Z'), plain('cut-b', '2026-12-18T00:00:00.000Z')), null)
  assert.equal(describeReuseCandidate(plain('cut-a', 'not-a-date'), plain('cut-b', '2026-12-18T00:00:00.000Z')), null)
  const noCreatedAt = plain('cut-a')
  delete noCreatedAt.createdAt
  assert.equal(describeReuseCandidate(plain('cut-b', '2026-12-18T01:00:00.000Z'), noCreatedAt), null)
})

test('blank source versions are not offered from a stored task either', async t => {
  const { store } = await workspace(t)
  const fresh = await store.createTask(draftFor({ sourceVersion: 2, title: '第二版', videoName: 'v2.mp4' }))
  const blankOld = await lockOldDraft(store, draftFor({ sourceVersion: '', title: '空白版本' }))
  const candidates = reuseCandidates(fresh, await store.listTasks())
  assert.equal(candidates.some(candidate => candidate.sourceTaskId === blankOld.id), false)

  const blankCurrent = await store.createTask(draftFor({ sourceVersion: '', title: '空白当前版本', videoName: 'v3.mp4' }))
  assert.deepEqual(reuseCandidates(blankCurrent, await store.listTasks()), [])
})

test('reuse carries only locked words, tags and short title and keeps the old baseline', async t => {
  const { store } = await workspace(t)
  const old = await lockOldDraft(store, draftFor({ sourceVersion: 1 }))
  const oldBefore = await store.getTask(old.id, { refresh: true })
  const fresh = await store.createTask(draftFor({
    sourceVersion: 2, title: '第二版标题', description: '第二版正文', tags: ['第二版标签'], videoName: 'v2.mp4',
  }))
  const freshBefore = await store.getTask(fresh.id, { refresh: true })

  const reused = await store.reuseLockedCopy(fresh.id, [{
    platform: 'douyin', sourceTaskId: old.id, expectedSourceRevision: old.revision,
  }], fresh.revision)

  assert.equal(reused.platforms.douyin.title, '旧抖音专稿')
  assert.equal(reused.platforms.douyin.description, '旧抖音正文')
  assert.deepEqual(reused.platforms.douyin.tags, ['旧专稿标签'])
  assert.deepEqual(reused.platforms.douyin.hashtags, ['#旧专稿'])
  assert.equal(reused.platforms.douyin.locked, true)
  assert.equal(reused.platforms.douyin.lockBase.copy.title, '第一版标题')
  assert.equal(reused.platforms.douyin.lockBase.video.name, 'v1.mp4')
  assert.equal(reused.revision, fresh.revision + 1)

  // No account choice, toggle, schedule, visibility, media, cover or
  // supplement is carried; the current draft keeps every one of its own.
  assert.deepEqual(reused.target, freshBefore.target)
  assert.deepEqual(reused.targetSelection, freshBefore.targetSelection)
  assert.deepEqual(reused.targetSupplements, freshBefore.targetSupplements)
  assert.equal(reused.platforms.douyin.enabled, freshBefore.platforms.douyin.enabled)
  assert.deepEqual(reused.platforms.douyin.schedule, freshBefore.platforms.douyin.schedule)
  assert.equal(reused.platforms.douyin.visibility, freshBefore.platforms.douyin.visibility)
  assert.deepEqual(reused.video, freshBefore.video)
  assert.deepEqual(reused.copy, freshBefore.copy)
  assert.deepEqual(reused.covers, freshBefore.covers)
  assert.deepEqual(reused.platforms.wechat, freshBefore.platforms.wechat)

  // The difference against the *old* baseline stays visible.
  const conflicts = lockedConflicts(reused)
  assert.equal(conflicts.length, 1)
  assert.equal(conflicts[0].platform, 'douyin')
  assert.deepEqual(conflicts[0].changed.map(item => item.field), ['title', 'description', 'tags', 'video'])

  // The old draft is read-only throughout.
  assert.deepEqual(await store.getTask(old.id, { refresh: true }), oldBefore)
})

test('reuse is per platform and refuses stale drafts, deleted sources, disabled platforms and existing hand edits', async t => {
  const { store } = await workspace(t)
  const old = await lockOldDraft(store, draftFor({ sourceVersion: 1 }))
  const fresh = await store.createTask(draftFor({ sourceVersion: 2, title: '第二版标题', videoName: 'v2.mp4' }))

  // Applying the same platform twice would overwrite the first explicit choice.
  const once = await store.reuseLockedCopy(fresh.id, [{
    platform: 'douyin', sourceTaskId: old.id, expectedSourceRevision: old.revision,
  }], fresh.revision)
  await assert.rejects(store.reuseLockedCopy(once.id, [{
    platform: 'douyin', sourceTaskId: old.id, expectedSourceRevision: old.revision,
  }], once.revision), /已经手动改过并锁定/u)
  await assert.rejects(store.reuseLockedCopy(once.id, [{
    platform: 'douyin', sourceTaskId: old.id, expectedSourceRevision: old.revision,
  }, { platform: 'douyin', sourceTaskId: old.id, expectedSourceRevision: old.revision }], once.revision), /同一个平台/u)

  // The page's revision and the old draft it read are both enforced.
  const page = await store.createTask(draftFor({ sourceVersion: 2, title: '第三版标题', videoName: 'v3.mp4' }))
  await assert.rejects(store.reuseLockedCopy(page.id, [{
    platform: 'douyin', sourceTaskId: old.id, expectedSourceRevision: old.revision,
  }], page.revision - 1), /刷新后再沿用/u)
  await assert.rejects(store.reuseLockedCopy(page.id, [{
    platform: 'douyin', sourceTaskId: old.id, expectedSourceRevision: old.revision - 1,
  }], page.revision), /旧稿已经改过/u)

  // Deleting the old draft invalidates a comparison the page may still show.
  const gone = await lockOldDraft(store, draftFor({ sourceVersion: 1, sourceId: 'film-gone' }))
  const wantsGone = await store.createTask(draftFor({ sourceVersion: 2, sourceId: 'film-gone', title: '后续版本', videoName: 'v2b.mp4' }))
  await store.deleteTask(gone.id)
  await assert.rejects(store.reuseLockedCopy(wantsGone.id, [{
    platform: 'douyin', sourceTaskId: gone.id, expectedSourceRevision: gone.revision,
  }], wantsGone.revision), /旧稿已经不存在/u)

  // A disabled platform cannot receive a locked copy.
  const disabled = await store.createTask(draftFor({ sourceVersion: 2, title: '另一版', videoName: 'v2c.mp4' }))
  const disabledSaved = await store.saveTask(disabled.id, {
    ...disabled,
    platforms: { ...disabled.platforms, douyin: { ...disabled.platforms.douyin, enabled: false } },
  }, disabled.revision)
  await assert.rejects(store.reuseLockedCopy(disabledSaved.id, [{
    platform: 'douyin', sourceTaskId: old.id, expectedSourceRevision: old.revision,
  }], disabledSaved.revision), /还没有勾选发布/u)

  // A source from another creator can never be named from the API either.
  const foreign = await lockOldDraft(store, draftFor({ sourceVersion: 1, creator: 'creator-b', sourceId: 'film-1' }))
  const own = await store.createTask(draftFor({ sourceVersion: 2, title: '自己版本', videoName: 'v2d.mp4' }))
  await assert.rejects(store.reuseLockedCopy(own.id, [{
    platform: 'douyin', sourceTaskId: foreign.id, expectedSourceRevision: foreign.revision,
  }], own.revision), /找不到同一来源/u)
})

test('ordinary saves cannot inject a lock baseline or clear an old difference', async t => {
  const { store } = await workspace(t)
  const old = await lockOldDraft(store, draftFor({ sourceVersion: 1 }))
  const fresh = await store.createTask(draftFor({ sourceVersion: 2, title: '第二版标题', videoName: 'v2.mp4' }))
  const reused = await store.reuseLockedCopy(fresh.id, [{
    platform: 'douyin', sourceTaskId: old.id, expectedSourceRevision: old.revision,
  }], fresh.revision)
  const baseline = structuredClone(reused.platforms.douyin.lockBase)

  const edited = await store.saveTask(reused.id, {
    ...reused,
    platforms: {
      ...reused.platforms,
      douyin: { ...reused.platforms.douyin, title: '手工再改的标题', lockBase: { copy: { title: '伪造基准', description: '', tags: [], hashtags: [] }, video: {} } },
    },
  }, reused.revision)
  assert.equal(edited.platforms.douyin.title, '手工再改的标题')
  assert.deepEqual(edited.platforms.douyin.lockBase, baseline)
  assert.equal(lockedConflicts(edited).length, 1)
  assert.ok(lockedConflicts(edited)[0].changed.some(item => item.field === 'title'))

  // Changing only the base copy has the same effect: the conflict stays until
  // an explicit confirmation or an unlock + re-adapt.
  const baseChanged = await store.saveTask(edited.id, {
    ...edited, copy: { ...edited.copy, title: '第三版标题' },
  }, edited.revision)
  assert.deepEqual(baseChanged.platforms.douyin.lockBase, baseline)
  assert.equal(lockedConflicts(baseChanged).length, 1)

  // An explicit unlock is the other way out; the next adaptation rebuilds the
  // platform copy from the current base.
  const unlocked = normalizeTask({
    ...baseChanged,
    platforms: { ...baseChanged.platforms, douyin: { ...baseChanged.platforms.douyin, locked: false } },
  }, baseChanged)
  assert.equal(lockedConflicts(unlocked).length, 0)
  assert.equal(unlocked.platforms.douyin.lockBase, null)
})

test('a real studio handoff keeps its handoff record and reuses the older cut', async t => {
  const { root, store } = await workspace(t)
  const studio = publishingStudio(store, { list: async () => [] })
  const v1 = join(root, 'v1.mp4')
  const v2 = join(root, 'v2.mp4')
  await writeFile(v1, 'synthetic film v1')
  await writeFile(v2, 'synthetic film v2')
  const first = await studio.actions.prepare.receive({}, {
    type: 'video', version: 1, title: '第一版标题', description: '第一版正文',
    path: v1, covers: {}, tags: ['第一版标签'], target: targetFor({ sourceVersion: 1 }),
  }, '发到抖音', { handoffId: 'handoff-film-v1', key: '["film",1]' })
  const task1 = await store.getTask(first.id)
  const locked = await store.saveTask(task1.id, {
    ...task1,
    platforms: { ...task1.platforms, douyin: { ...task1.platforms.douyin, locked: true, title: '真交接旧专稿' } },
  }, task1.revision)
  const second = await studio.actions.prepare.receive({}, {
    type: 'video', version: 2, title: '第二版标题', description: '第二版正文',
    path: v2, covers: {}, tags: ['第二版标签'], target: targetFor({ sourceVersion: 2 }),
  }, '发到抖音', { handoffId: 'handoff-film-v2', key: '["film",2]' })
  const task2 = await store.getTask(second.id)
  assert.equal(task1.sourceHandoff.handoffId, 'handoff-film-v1')
  assert.deepEqual(task1.target.source, { from: 'film', id: 'film-1', version: 1 })

  const [candidate] = reuseCandidates(task2, await store.listTasks())
  assert.equal(candidate.sourceTaskId, locked.id)
  const reused = await store.reuseLockedCopy(task2.id, [{
    platform: 'douyin', sourceTaskId: locked.id, expectedSourceRevision: locked.revision,
  }], task2.revision)
  assert.equal(reused.sourceHandoff.handoffId, 'handoff-film-v2')
  assert.equal(reused.platforms.douyin.title, '真交接旧专稿')
  assert.equal(reused.platforms.douyin.locked, true)
  assert.equal(lockedConflicts(reused).length, 1)
})

test('the draft page exposes read-only reuse comparisons and the explicit operation', async t => {
  const { store } = await workspace(t)
  const old = await lockOldDraft(store, draftFor({ sourceVersion: 1 }))
  const fresh = await store.createTask(draftFor({ sourceVersion: 2, title: '第二版标题', videoName: 'v2.mp4' }))
  const browser = { ego: { available: false, profiles: [], error: 'test' } }
  const ctx = {
    autoPublishScope: { request: op => op(), browser: { status: async () => browser } },
    autoPublishStore: store,
    autoPublishRuns: { list: async () => [] },
    autoPublishBatches: { list: async () => [] },
    autoPublishEngine: {},
  }
  const gateway = { ctx }
  const view = await Gateway.prototype.task.call(gateway, { id: fresh.id })
  assert.equal(view.reuse.length, 1)
  assert.equal(view.reuse[0].sourceTaskId, old.id)
  assert.deepEqual(view.lockedConflicts, [])

  const result = await Gateway.prototype.reuseCopy.call(gateway, {
    id: fresh.id, expectedRevision: fresh.revision,
    reuse: [{ platform: 'douyin', sourceTaskId: old.id, expectedSourceRevision: old.revision }],
  })
  assert.equal(result.task.platforms.douyin.title, '旧抖音专稿')
  assert.equal(result.lockedConflicts.length, 1)
  assert.equal(result.reuse[0].platforms.find(item => item.platform === 'douyin').available, false)
})

test('the draft page never matches by title, invents a source or fails on a missing old draft', async t => {
  const { root, store } = await workspace(t)
  const old = await lockOldDraft(store, draftFor({ sourceVersion: 1, title: '同名作品', videoName: 'old.mp4' }))
  const fresh = await store.createTask(draftFor({ sourceVersion: 2, title: '同名作品', videoName: 'new.mp4' }))
  // Same title, different frozen source: never a reusable old draft.
  await lockOldDraft(store, draftFor({ sourceVersion: 1, title: '同名作品', sourceId: 'film-other', videoName: 'other.mp4' }))
  // A locked task without a source must be ignored, from either side.
  const legacy = await store.createTask({ ...draftFor({ sourceVersion: 1, title: '同名作品' }), target: null })
  await store.saveTask(legacy.id, {
    ...legacy,
    platforms: { ...legacy.platforms, douyin: { ...legacy.platforms.douyin, locked: true, title: '无来源旧稿' } },
  }, legacy.revision)
  const sourceLess = await store.createTask({ ...draftFor({ sourceVersion: 2, title: '同名作品' }), target: null })
  const browser = { ego: { available: false, profiles: [], error: 'test' } }
  const gateway = {
    ctx: {
      autoPublishScope: { request: op => op(), browser: { status: async () => browser } },
      autoPublishStore: store,
      autoPublishRuns: { list: async () => [] },
      autoPublishBatches: { list: async () => [] },
      autoPublishEngine: {},
    },
  }

  const view = await Gateway.prototype.task.call(gateway, { id: fresh.id })
  assert.deepEqual(view.reuse.map(candidate => candidate.sourceTaskId), [old.id],
    'only the same frozen source id is offered, never a title match')
  const noSourceView = await Gateway.prototype.task.call(gateway, { id: sourceLess.id })
  assert.deepEqual(noSourceView.reuse, [], 'a draft without a source cannot reuse anything')

  // A deleted old draft is simply absent; the page still loads.
  await store.deleteTask(old.id)
  const afterDelete = await Gateway.prototype.task.call(gateway, { id: fresh.id })
  assert.deepEqual(afterDelete.reuse, [])

  // A corrupted task file is skipped by listTasks instead of failing the page.
  await writeFile(join(root, 'pack', 'data', 'tasks', '11111111-1111-4111-8111-111111111111.json'), '{ not json')
  const afterCorrupt = await Gateway.prototype.task.call(gateway, { id: fresh.id })
  assert.deepEqual(afterCorrupt.reuse, [])
})

test('reuse is refused once the target draft has a live batch or delivery, and the old draft stays read-only', async t => {
  const { root, store } = await workspace(t)
  const runs = await new AutoPublishRunStore(root).init()
  const batches = await new AutoPublishBatchStore(root).init()
  const old = await lockOldDraft(store, draftFor({ sourceVersion: 1 }))
  const oldBefore = await store.getTask(old.id, { refresh: true })
  const gateway = {
    ctx: {
      autoPublishScope: { request: op => op() },
      autoPublishStore: store,
      autoPublishRuns: runs,
      autoPublishBatches: batches,
      autoPublishEngine: {},
    },
  }
  const pick = () => [{ platform: 'douyin', sourceTaskId: old.id, expectedSourceRevision: old.revision }]
  const make = (title) => store.createTask(draftFor({ sourceVersion: 2, title, videoName: title + '.mp4' }))
  const call = (draft) => Gateway.prototype.reuseCopy.call(gateway, {
    id: draft.id, expectedRevision: draft.revision, reuse: pick(),
  })

  const running = await make('运行中')
  await runs.create({ taskId: running.id, taskRevision: running.revision, platform: 'douyin', mode: 'now', status: 'running' })
  await assert.rejects(call(running), /正在发布/u)

  const delivered = await make('已投递')
  await runs.create({
    taskId: delivered.id, taskRevision: delivered.revision, platform: 'douyin', mode: 'now',
    status: 'unverified', possibleSubmission: true, receipt: { state: 'unverified' },
  })
  await assert.rejects(call(delivered), /投递或预演记录/u)

  const rehearsal = await make('已预演')
  await runs.create({
    taskId: rehearsal.id, taskRevision: rehearsal.revision, platform: 'douyin', mode: 'rehearsal',
    status: 'rehearsed', possibleSubmission: false,
  })
  await assert.rejects(call(rehearsal), /投递或预演记录/u)

  const batched = await make('批次中')
  await batches.create({ taskId: batched.id, taskRevision: batched.revision, mode: 'now', digest: 'd', platforms: ['douyin'] })
  await assert.rejects(call(batched), /活动的发布批次/u)

  // A pre-submit failure never uploaded, so reuse remains available there.
  const preflight = await make('预检失败')
  await runs.create({
    taskId: preflight.id, taskRevision: preflight.revision, platform: 'douyin', mode: 'now',
    status: 'failed', possibleSubmission: false, stage: 'identity_check',
    failure: { at: 'identity_check', code: 'IDENTITY_UNVERIFIED', message: '还没有核实', resumable: false },
  })
  const reused = await call(preflight)
  assert.equal(reused.task.platforms.douyin.title, '旧抖音专稿')

  assert.deepEqual(await store.getTask(old.id, { refresh: true }), oldBefore, 'the old draft is never modified')
})

test('the client only offers reuse inside the platform final-copy editor and never auto-applies', async () => {
  const source = await readFile(new URL('../client.js', import.meta.url), 'utf8')
  for (const needle of [
    "api('reuseCopy'",
    '沿用同一作品的旧版平台文字',
    '只读对照：同一作品、同一创作账号的旧版成片',
    '沿用这个平台的旧版文字',
    '确认沿用所选平台',
    "'publish-reuse-copy'",
    "'publish-reuse-copy-' + entry.platform",
    '旧基准有差异',
    '普通保存和只改一个字段都不会清除这个差异',
    'expectedSourceRevision',
    "setReusePick({})",
  ]) {
    assert.ok(source.includes(needle), `client should contain ${needle}`)
  }
  const reuseSelected = source.match(/const reuseSelected = async \(\) => \{[\s\S]*?\n      \};/u)
  assert.ok(reuseSelected, 'client should define the reuse handler')
  assert.match(reuseSelected[0], /api\('reuseCopy'/u)
  assert.doesNotMatch(reuseSelected[0], /saveTask/u, 'the dedicated operation must not save unsaved form edits first')
  assert.match(reuseSelected[0], /setConfirm\(false\)/u, 'an old publish confirmation is closed after reuse')
  assert.doesNotMatch(source, /useEffect\([\s\S]{0,200}reuseCopy/u, 'reuse must never run from a mount effect')
})

test('a reused copy must still pass the existing locked-difference confirmation before start', async t => {
  const { store } = await workspace(t)
  const old = await lockOldDraft(store, draftFor({ sourceVersion: 1 }))
  const fresh = await store.createTask(draftFor({ sourceVersion: 2, title: '第二版标题', videoName: 'v2.mp4' }))
  const reused = await store.reuseLockedCopy(fresh.id, [{
    platform: 'douyin', sourceTaskId: old.id, expectedSourceRevision: old.revision,
  }], fresh.revision)
  const conflict = lockedConflicts(reused)[0]
  assert.equal(typeof conflict.digest, 'string')
  assert.equal(conflict.digest.length, 64)
  assert.match(conflict.summary, /锁定专稿仍按旧基础生成/u)
})