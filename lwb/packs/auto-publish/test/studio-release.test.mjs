import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { blankTask, normalizeTask, contractOf, lockedConflicts } from '../auto-publish-task.mjs'
import { adaptByRules, mergeAdaptation } from '../auto-publish-adapt.mjs'
import { checkWork, blockingIssues } from '../auto-publish-constraints.mjs'
import { defaultAccounts, AutoPublishStore } from '../auto-publish-store.mjs'
import { AutoPublishRunStore } from '../auto-publish-runs.mjs'
import { AutoPublishBatchStore } from '../auto-publish-batches.mjs'
import { resultStatus } from '../auto-publish-runs.mjs'
import { preparePlan } from '../auto-publish-plan.mjs'
import { publishingStudio } from '../studio.mjs'
import Gateway from '../gateway.mjs'

function adapt(task) {
  const patch = adaptByRules(task)
  return normalizeTask({ ...mergeAdaptation(task, patch), adapt: { at: 't', source: 'rules', notes: patch.notes } }, task)
}
function task() {
  return normalizeTask({ ...blankTask(), copy: { title: '新品99元', description: '文'.repeat(650), tags: ['好物'] } })
}
async function dir(t) {
  const root = await mkdtemp(join(tmpdir(), 'studio-plan-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  return root
}

test('editing a price invalidates previous suggestions and preserves manual copies', () => {
  const a = adapt(task())
  a.platforms.xiaohongshu.locked = true
  a.platforms.xiaohongshu.title = '已确认的专稿'
  const b = normalizeTask({ ...a, copy: { ...a.copy, title: '新品199元' } }, a)
  assert.equal(b.adapt.at, null)
  const c = adapt(b)
  assert.equal(c.platforms.douyin.title, '新品199元。')
  assert.equal(c.platforms.xiaohongshu.title, '已确认的专稿')
  assert.equal(adapt(c).platforms.wechat.description, c.platforms.wechat.description)
  assert.ok(c.adapt.notes.wechat.length)
  assert.equal(blockingIssues(checkWork(contractOf(c))).some(i => i.code === 'DESCRIPTION_TOO_LONG'), false)
})
test('selecting immediate clears saved schedule', () => {
  const a = task()
  a.platforms.douyin.schedule = { date: '2027-01-01', time: '12:00' }
  assert.equal(normalizeTask({ platforms: { douyin: { schedule: null } } }, a).platforms.douyin.schedule, null)
})
test('a locked platform copy remembers its base and shows a diff after a price or video change', () => {
  const first = adapt(task())
  const locked = normalizeTask({
    ...first,
    platforms: { ...first.platforms, xiaohongshu: { ...first.platforms.xiaohongshu, locked: true, title: '已确认的专稿' } },
  }, first)
  assert.equal(locked.platforms.xiaohongshu.lockBase.copy.title, '新品99元')
  const changed = normalizeTask({ ...locked, copy: { ...locked.copy, title: '新品199元' } }, locked)
  const conflicts = lockedConflicts(changed)
  assert.equal(conflicts.length, 1)
  assert.equal(conflicts[0].platform, 'xiaohongshu')
  assert.equal(conflicts[0].changed.some(item => item.field === 'title' && item.before === '新品99元' && item.after === '新品199元'), true)
  assert.equal(changed.platforms.xiaohongshu.title, '已确认的专稿')
  assert.equal(adapt(changed).platforms.douyin.title, '新品199元。')

  // Editing one locked field is not a blanket acknowledgement. The old base
  // and every unseen difference stay visible until confirmation or an explicit
  // unlock + re-adapt; a normal save must not clear the whole conflict list.
  const edited = normalizeTask({
    ...changed,
    platforms: { ...changed.platforms, xiaohongshu: { ...changed.platforms.xiaohongshu, title: '新品199元｜手工版' } },
  }, changed)
  const stillConflicted = lockedConflicts(edited)
  assert.equal(stillConflicted.length, 1)
  assert.equal(edited.platforms.xiaohongshu.lockBase.copy.title, '新品99元')
  assert.equal(edited.platforms.xiaohongshu.title, '新品199元｜手工版')

  const switchedVideo = normalizeTask({ ...locked, video: { path: '/tmp/another.mp4', bytes: 20, name: 'another.mp4' } }, locked)
  assert.equal(lockedConflicts(switchedVideo)[0].changed.some(item => item.field === 'video'), true)
})
test('a time hint without a clear slot becomes a blocker instead of immediate publish', () => {
  const a = normalizeTask({ ...blankTask(), copy: { title: '新品99元' }, platforms: { douyin: { enabled: true, scheduleUnresolved: true } } })
  assert.equal(blockingIssues(checkWork(contractOf(a))).some(issue => issue.code === 'SCHEDULE_UNRESOLVED' && issue.platform === 'douyin'), true)
  const day = new Date(Date.now() + 3 * 86_400_000).toISOString().slice(0, 10)
  const resolved = normalizeTask({ platforms: { douyin: { schedule: { date: day, time: '19:45' } } } }, a)
  assert.equal(resolved.platforms.douyin.scheduleUnresolved, false)
  assert.equal(blockingIssues(checkWork(contractOf(resolved))).some(issue => issue.code === 'SCHEDULE_UNRESOLVED'), false)
})
test('dry runs, unverified submissions, schedules and private uploads stay distinct', () => {
  assert.equal(resultStatus('rehearsal', { published: false }), 'rehearsed')
  assert.equal(resultStatus('now', { card: null, unverified: true }), 'unverified')
  assert.equal(resultStatus('now', { scheduled: true, scheduledLabel: '平台显示已排期' }), 'scheduled')
  assert.equal(resultStatus('now', { scheduledFor: '2027-01-01' }), 'submitted')
  assert.equal(resultStatus('now', { videoId: 'abc', visibility: 'private' }), 'submitted')
  assert.equal(resultStatus('now', { goodsAttached: false, card: {} }), 'submitted')
})
test('plan binds real files, enabled destinations, account identity, time and mode', async t => {
  const root = await dir(t)
  const a = adapt(task())
  a.video.path = join(root, 'test.mp4')
  a.covers['3:4'] = join(root, 'cover.png')
  for (const [key, item] of Object.entries(a.platforms)) item.enabled = key === 'xiaohongshu'
  const accounts = defaultAccounts()
  const ego = { available: true, profiles: [{ id: 'work', isDefault: true }, { id: 'test' }] }
  const plan = () => preparePlan(a, accounts, { ego }, 'now')
  await assert.rejects(plan(), /素材/)
  for (const path of [a.video.path, a.covers['3:4']]) await writeFile(path, 'local fixture')
  const original = await plan()
  assert.equal(original.items.length, 1)
  assert.equal(original.items[0].config.declareOriginal, false)
  assert.notEqual(original.digest, (await preparePlan(a, accounts, { ego }, 'rehearsal')).digest)
  accounts.profiles.xiaohongshu = 'test'
  assert.notEqual(original.digest, (await plan()).digest)
  accounts.profiles.xiaohongshu = 'unknown'
  await assert.rejects(plan(), /身份/)
})
test('folder preserves old platform copy and course, does not import consent', async t => {
  const root = await dir(t)
  await writeFile(join(root, 'publish.json'), JSON.stringify({
    video: join(root, 'test.mp4'), title: '基础', platforms: { wechat: { link: { course: '课程' }, declareOriginal: true }, douyin: { title: '抖音专稿' } },
  }))
  const { draft } = await Gateway.prototype.fillFromFolder.call({ ctx: { autoPublishScope: { request: fn => fn() } } }, { path: root })
  assert.equal(draft.platforms.wechat.linkCourse, '课程')
  assert.equal(draft.platforms.wechat.declareOriginal, undefined)
  assert.equal(draft.platforms.douyin.title, '抖音专稿')
  assert.equal(draft.platforms.douyin.locked, true)
})
test('one sentence prepares two platforms with separate times and drops a one-off goods requirement', async t => {
  const root = await dir(t)
  const store = await new AutoPublishStore(root).init()
  await store.saveDefaults('bilibili', { goods: '账号默认商品' })
  const videoPath = join(root, 'film.mp4')
  const cover = join(root, 'cover.png')
  await writeFile(videoPath, 'fixture')
  await writeFile(cover, 'cover')
  const studio = publishingStudio(store, { list: async () => [] })
  const { id } = await studio.actions.prepare.receive({}, {
    type: 'video', version: 1, title: '如何用一杯咖啡解释萃取', description: '正文内容',
    path: videoPath, covers: { '4:3': cover, '3:4': cover }, tags: ['咖啡'],
  }, '抖音立即，B站明晚19:45，这次不带货')
  const task = await store.getTask(id)
  assert.equal(task.platforms.douyin.enabled, true)
  assert.equal(task.platforms.douyin.schedule, null)
  assert.equal(task.platforms.bilibili.enabled, true)
  assert.equal(task.platforms.bilibili.schedule.time, '19:45')
  assert.equal(task.platforms.bilibili.goods, '')
  assert.equal(task.platforms.xiaohongshu.enabled, false)
  assert.equal(task.intake.negations.goods, true)
  assert.equal(task.intake.unresolved.length, 0)
  assert.equal(store.getAccounts().defaults.bilibili.goods, '账号默认商品', 'this request must not rewrite the account default')
})
test('a sentence with no time keeps the original immediate default instead of adding a form checkpoint', async t => {
  const root = await dir(t)
  const store = await new AutoPublishStore(root).init()
  const videoPath = join(root, 'film.mp4')
  const cover = join(root, 'cover.png')
  await writeFile(videoPath, 'fixture')
  await writeFile(cover, 'cover')
  const studio = publishingStudio(store, { list: async () => [] })
  const { id } = await studio.actions.prepare.receive({}, {
    type: 'video', version: 1, title: '如何用一杯咖啡解释萃取', description: '正文内容',
    path: videoPath, covers: { '4:3': cover, '3:4': cover }, tags: ['咖啡'],
  }, '发到抖音和B站')
  const task = await store.getTask(id)
  assert.equal(task.platforms.douyin.enabled, true)
  assert.equal(task.platforms.bilibili.enabled, true)
  assert.equal(task.platforms.douyin.scheduleUnresolved, false)
  assert.equal(task.platforms.bilibili.scheduleUnresolved, false)
  assert.equal(task.intake.unresolved.length, 0)
  assert.ok(task.intake.notes.some(note => note.includes('立即发布')))
})
test('an incomplete time phrase stays unresolved on the prepared task instead of becoming immediate', async t => {
  const root = await dir(t)
  const store = await new AutoPublishStore(root).init()
  const videoPath = join(root, 'film.mp4')
  const cover = join(root, 'cover.png')
  await writeFile(videoPath, 'fixture')
  await writeFile(cover, 'cover')
  const studio = publishingStudio(store, { list: async () => [] })
  const { id } = await studio.actions.prepare.receive({}, {
    type: 'video', version: 1, title: '如何用一杯咖啡解释萃取', description: '正文内容',
    path: videoPath, covers: { '4:3': cover, '3:4': cover }, tags: ['咖啡'],
  }, '只发抖音，明晚')
  const task = await store.getTask(id)
  assert.equal(task.platforms.douyin.enabled, true)
  assert.equal(task.platforms.douyin.schedule, null)
  assert.equal(task.platforms.douyin.scheduleUnresolved, true)
  assert.ok(task.intake.unresolved.some(item => item.code === 'TIME_MISSING'))
  assert.equal(blockingIssues(checkWork(contractOf(task))).some(item => item.code === 'SCHEDULE_UNRESOLVED'), true)
})
test('account defaults are copied to new drafts before user confirmation', async t => {
  const store = await new AutoPublishStore(await dir(t)).init()
  await store.saveDefaults('bilibili', { zone: '美食', goods: '测试商品' })
  const draft = await store.createTask()
  assert.equal(draft.platforms.bilibili.zone, '美食')
  assert.equal(draft.platforms.bilibili.goods, '测试商品')
})

test('only the latest matching upload or login may reuse its space', async () => {
  const { recoverSpace } = await import('../gateway.mjs')
  const item = { id: 'douyin', fingerprint: 'A' }
  const failed = { platform: 'douyin', status: 'failed', stage: 'wait_upload', fingerprint: 'A', round: { spaceId: 2 } }
  assert.equal(recoverSpace([failed], item), 2)
  assert.equal(recoverSpace([{ ...failed, stage: 'title', failure: { code: 'INTERRUPTED_SAFE' } }], item), 2)
  assert.equal(recoverSpace([{ ...failed, receipt: { state: 'not_found' } }], item), null)
  for (const change of [{ status: 'succeeded' }, { stage: 'submit' }, { fingerprint: 'B' }, { possibleSubmission: true }]) {
    assert.equal(recoverSpace([{ ...failed, ...change }, failed], item), null)
  }
})

test('a cancelled batch does not start a later destination, and an unverified receipt blocks duplicate submission', async t => {
  const root = await dir(t)
  const store = await new AutoPublishStore(root).init()
  const runs = await new AutoPublishRunStore(root).init()
  const batches = await new AutoPublishBatchStore(root).init()
  const a = adapt(task())
  for (const [id, item] of Object.entries(a.platforms)) item.enabled = ['kuaishou','xiaohongshu'].includes(id)
  a.video.path = join(root, 'fixture.mp4')
  a.covers['3:4'] = join(root, 'cover.png')
  for (const file of [a.video.path, a.covers['3:4']]) await writeFile(file, 'test content')
  const { id, revision } = await store.createTask(a)
  const accounts = store.getAccounts()
  for (const platform of ['kuaishou', 'xiaohongshu']) {
    accounts.identities[platform].expected = '老傅'
    accounts.lastCheck[platform] = {
      platform, profileId: 'one', expected: '老傅', actual: '老傅', accountKey: null,
      status: 'verified', checkedAt: new Date().toISOString(), reason: '测试',
      evidence: { source: 'platform-page', url: '', title: '', matchedText: '老傅', candidates: ['老傅'] },
    }
  }
  await store.saveAccounts(accounts)
  const calls = []
  let job
  const ctx = { autoPublishStore: store, autoPublishRuns: runs, autoPublishBatches: batches,
    autoPublishScope: { signal: new AbortController().signal, request: op => op(), background: promise => { job = promise },
      browser: { status: async () => ({ ego: { available: true, profiles: [{ id: 'one', isDefault: true }] } }) } },
    autoPublishEngine: { start: async input => {
      calls.push(input.platform)
      return { run: { id: 'fake-run' }, driving: Promise.resolve({ status: 'cancelled' }) }
    } },
  }
  const plan = await Gateway.prototype.previewTask.call({ ctx }, { id, revision })
  const request = { id, digest: plan.digest, approved: true }
  await assert.rejects(Gateway.prototype.startTask.call({ ctx }, { ...request, approved: false }), /核对/)
  await Gateway.prototype.startTask.call({ ctx }, request)
  await job
  assert.deepEqual(calls, ['xiaohongshu'])
  const item = plan.items[0]
  const identity = item.identity
  await runs.create({
    taskId: id, taskRevision: revision, platform: 'xiaohongshu', mode: 'now', status: 'unverified',
    possibleSubmission: true, contentSha256: plan.contentSha256,
    authorization: { contentSha256: plan.contentSha256, identity: {
      ok: true, status: 'verified', expected: identity.expected, actual: identity.actual,
      accountKey: identity.accountKey, key: 'expected:' + identity.expected, profileId: identity.profileId,
    } },
  })
  await assert.rejects(Gateway.prototype.startTask.call({ ctx }, request), /核实/)
})

test('file picker copies chunks in order and discards cancelled uploads', async t => {
  const { MediaInbox } = await import('../auto-publish-media.mjs')
  const { readFile } = await import('node:fs/promises')
  const inbox = new MediaInbox(await dir(t))
  const { id } = await inbox.begin({ name: '视频.mp4', size: 6 })
  const part = { id, data: Buffer.from('abc').toString('base64'), offset: 0 }
  assert.equal((await inbox.part(part)).offset, 3)
  await assert.rejects(inbox.part(part), /分片/)
  const result = await inbox.part({ ...part, offset: 3 })
  assert.equal(await readFile(result.path, 'utf8'), 'abcabc')
  const second = await inbox.begin({ name: '封面.jpg', size: 4 })
  await inbox.close()
  await assert.rejects(inbox.part({ ...part, id: second.id }), /结束/)
})
