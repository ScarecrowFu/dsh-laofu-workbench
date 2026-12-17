import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { blankTask, normalizeTask, contractOf } from '../auto-publish-task.mjs'
import { adaptByRules, mergeAdaptation } from '../auto-publish-adapt.mjs'
import { checkWork, blockingIssues } from '../auto-publish-constraints.mjs'
import { defaultAccounts, AutoPublishStore } from '../auto-publish-store.mjs'
import { resultStatus } from '../auto-publish-runs.mjs'
import { preparePlan } from '../auto-publish-plan.mjs'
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
test('dry runs, unverified submissions, schedules and private uploads stay distinct', () => {
  assert.equal(resultStatus('rehearsal', { published: false }), 'rehearsed')
  assert.equal(resultStatus('now', { card: null, unverified: true }), 'unverified')
  assert.equal(resultStatus('now', { scheduled: true, scheduledLabel: '平台显示已排期' }), 'scheduled')
  assert.equal(resultStatus('now', { scheduledFor: '2027-01-01' }), 'submitted')
  assert.equal(resultStatus('now', { videoId: 'abc', visibility: 'private' }), 'submitted')
  assert.equal(resultStatus('now', { goodsAttached: false, card: {} }), 'unverified')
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
  for (const change of [{ status: 'succeeded' }, { stage: 'submit' }, { fingerprint: 'B' }, { possibleSubmission: true }]) {
    assert.equal(recoverSpace([{ ...failed, ...change }, failed], item), null)
  }
})

test('a cancelled batch does not start a later destination, and an unverified receipt blocks duplicate submission', async t => {
  const root = await dir(t)
  const store = await new AutoPublishStore(root).init()
  const a = adapt(task())
  for (const [id, item] of Object.entries(a.platforms)) item.enabled = ['kuaishou','xiaohongshu'].includes(id)
  a.video.path = join(root, 'fixture.mp4')
  a.covers['3:4'] = join(root, 'cover.png')
  for (const file of [a.video.path, a.covers['3:4']]) await writeFile(file, 'test content')
  const { id, revision } = await store.createTask(a)
  const history = [], calls = []
  let job
  const ctx = { autoPublishStore: store, autoPublishRuns: { list: async () => history },
    autoPublishScope: { signal: new AbortController().signal, request: op => op(), background: promise => { job = promise },
      browser: { status: async () => ({ ego: { available: true, profiles: [{ id: 'one', isDefault: true }] } }) } },
    autoPublishEngine: { start: async input => {
      calls.push(input.platform)
      return { driving: Promise.resolve({ status: 'cancelled' }) }
    } },
  }
  const plan = await Gateway.prototype.previewTask.call({ ctx }, { id, revision })
  const request = { id, digest: plan.digest, approved: true }
  await assert.rejects(Gateway.prototype.startTask.call({ ctx }, { ...request, approved: false }), /核对/)
  await Gateway.prototype.startTask.call({ ctx }, request)
  await job
  assert.deepEqual(calls, ['xiaohongshu'])
  history.push({ platform: 'xiaohongshu', mode: 'now', status: 'unverified' })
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
