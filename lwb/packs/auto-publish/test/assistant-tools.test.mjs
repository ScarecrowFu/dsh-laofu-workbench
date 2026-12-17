import assert from 'node:assert/strict'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { Studio } from '../../../dsh-bundle/studio.mjs'
import { AutoPublishStore, defaultAccounts } from '../auto-publish-store.mjs'
import { blankTask, normalizeTask } from '../auto-publish-task.mjs'
import { publishingStudio } from '../studio.mjs'
import { chooseVideo, prepareDraftFromStudio, summarizeTask, videoCandidates } from '../auto-publish-assistant.mjs'
import { registerAutoPublishTools } from '../auto-publish-tools.mjs'

function candidate(overrides = {}) {
  return {
    from: 'film', sourceName: '测评制片', id: 'v1', version: 2, title: '咖啡为什么苦',
    status: '成片已验收', updatedAt: '2026-12-17T10:00:00.000Z', ...overrides,
  }
}

function verifiedAccounts(checkedAt = new Date().toISOString()) {
  const accounts = defaultAccounts()
  accounts.identities.douyin.expected = '老傅'
  accounts.lastCheck.douyin = {
    platform: 'douyin', profileId: 'one', expected: '老傅', actual: '老傅', accountKey: null,
    status: 'verified', checkedAt,
    evidence: { source: 'platform-page', url: '', title: '', matchedText: '老傅', candidates: ['老傅'] },
  }
  return accounts
}

test('video resolution is unique-or-ask, including “刚才那条” ties and same-title versions', () => {
  const videos = videoCandidates({ sources: [{ id: 'film', name: '测评制片', rows: [
    { id: 'new', version: 2, type: 'video', title: '咖啡为什么苦', updatedAt: '2026-12-17T12:00:00.000Z' },
    { id: 'old', version: 1, type: 'video', title: '咖啡为什么苦', updatedAt: '2026-12-16T12:00:00.000Z' },
  ] }, { id: 'arena', name: 'AI竞技台', rows: [{ id: 'game', version: 3, type: 'video', title: '模型对决', updatedAt: '2026-12-17T13:00:00.000Z' }] }] })
  assert.equal(videos.length, 3)
  assert.equal(chooseVideo(videos, { instruction: '把刚才那条发到抖音' }).candidate.id, 'game')
  assert.equal(chooseVideo(videos, { instruction: '把《模型对决》发到抖音' }).candidate.id, 'game')
  assert.equal(chooseVideo(videos, { title: '模型对决' }).candidate.id, 'game')
  assert.equal(chooseVideo(videos, { instruction: '发到抖音', title: '咖啡为什么苦' }).status, 'needs_choice')
  assert.equal(chooseVideo(videos, { source: 'film', id: 'new', version: 2 }).candidate.id, 'new')
  assert.equal(chooseVideo(videos, { source: 'film', id: 'new', version: 1 }).status, 'no_match')
  assert.equal(chooseVideo([candidate({ updatedAt: '2026-12-17T10:00:00.000Z' })], { instruction: '把刚才那条发到抖音' }).status, 'ok')
  const tie = [candidate({ id: 'a' }), candidate({ id: 'b' })]
  assert.equal(chooseVideo(tie, { instruction: '把刚才那条发到抖音' }).status, 'needs_choice')
})

test('task summaries include the real receipt, identity state and missing additions', () => {
  const task = normalizeTask({
    ...blankTask(),
    video: { path: '/tmp/a.mp4', bytes: 10, name: 'a.mp4' },
    copy: { title: '咖啡为什么苦', description: '一段正文', tags: ['咖啡'], hashtags: ['#咖啡'] },
    covers: { '16:9': '/tmp/a.jpg', '4:3': '/tmp/a.jpg', '3:4': '/tmp/a.jpg' },
    platforms: { douyin: { enabled: true, collection: '咖啡' }, youtube: { enabled: false }, bilibili: { enabled: false }, wechat: { enabled: false }, xiaohongshu: { enabled: false }, kuaishou: { enabled: false } },
  })
  const now = Date.parse('2026-12-17T12:00:00.000Z')
  const run = {
    id: 'run-1', taskId: task.id, platform: 'douyin', mode: 'now', status: 'succeeded',
    createdAt: '2026-12-17T11:00:00.000Z', result: { card: '已发布 咖啡为什么苦', title: '咖啡为什么苦' },
    receipt: { state: 'published', label: '已发布', evidence: 'platform', source: 'driver', observedAt: '2026-12-17T11:00:00.000Z', workId: null, url: null, visibility: 'public', scheduledFor: null, targetScheduledFor: null, statusText: null, note: null },
    extras: [{ key: 'collection', label: '抖音合集', requested: true, state: 'unknown', detail: '未核实', canSupplement: true }],
  }
  const summary = summarizeTask({
    task, runs: [run], accounts: verifiedAccounts(new Date(now).toISOString()),
    browser: { ego: { profiles: [{ id: 'one', isDefault: true }] } },
    batches: [{ state: 'completed', items: [{ platform: 'douyin', status: 'succeeded' }] }], now,
  })
  assert.equal(summary.platforms.length, 1)
  assert.equal(summary.platforms[0].identity.ok, true)
  assert.equal(summary.platforms[0].latest.label, '已发布')
  assert.equal(summary.platforms[0].latest.extras[0].state, 'unknown')
  assert.equal(summary.batch.state, 'completed')
  assert.equal(summary.nextStep.includes('不会直接提交'), true)
})

async function draftFixture(t) {
  const root = await mkdtemp(join(tmpdir(), 'ap-assistant-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const video = join(root, 'film.mp4')
  const cover = join(root, 'cover.png')
  await writeFile(video, 'video')
  await writeFile(cover, 'cover')
  const studio = new Studio(root)
  const store = await new AutoPublishStore(root).init()
  const scope = { signal: new AbortController().signal, request: operation => operation({ workspacePath: root }) }
  let rows = [{ id: 'v1', type: 'video', version: 2, title: '咖啡为什么苦', updatedAt: '2026-12-17T12:00:00.000Z', status: '成片已验收' }]
  const source = {
    actions: {},
    list: () => rows,
    export: async (_ctx, id, version) => ({
      type: 'video', version, title: '咖啡为什么苦', path: video,
      covers: { '4:3': cover, '3:4': cover }, description: '一段正文', tags: ['咖啡'],
    }),
  }
  studio.register({ id: 'film', name: '测评制片' }, scope, source)
  studio.register({ id: 'auto-publish', name: '多平台自动发布' }, scope, publishingStudio(store, { list: async () => [] }))
  return { root, studio, store, scope, rows, video, cover, setRows: next => { rows = next } }
}

test('one sentence over a studio video becomes a draft with separate times and one-off refusal, never a submission', async t => {
  const env = await draftFixture(t)
  const browser = { ego: { available: true, profiles: [{ id: 'one', isDefault: true }] } }
  const result = await prepareDraftFromStudio({
    studio: env.studio, store: env.store, runs: { list: async () => [] }, instruction: '把刚才那条发到抖音和B站，抖音立即，B站明晚19:45，这次不带货',
    accounts: env.store.getAccounts(), browser,
  })
  assert.equal(result.status, 'draft_ready')
  assert.equal(result.message.includes('还没有提交'), true)
  const task = await env.store.getTask(result.taskId)
  assert.equal(task.platforms.douyin.enabled, true)
  assert.equal(task.platforms.douyin.schedule, null)
  assert.equal(task.platforms.bilibili.enabled, true)
  assert.equal(task.platforms.bilibili.schedule.time, '19:45')
  assert.equal(task.platforms.bilibili.goods, '')
  assert.equal(task.platforms.xiaohongshu.enabled, false)
  assert.equal(task.intake.negations.goods, true)
  assert.equal(result.platforms.find(platform => platform.platform === 'douyin').identity.ok, false)

  const again = await prepareDraftFromStudio({
    studio: env.studio, store: env.store, runs: { list: async () => [] }, instruction: '把刚才那条发到抖音和B站，抖音立即，B站明晚19:45，这次不带货',
  })
  assert.equal(again.taskId, result.taskId, 'the same handoff is idempotent')
})

test('ambiguous studio videos return candidates and do not create a draft', async t => {
  const env = await draftFixture(t)
  env.setRows([
    { id: 'a', type: 'video', version: 1, title: '同名成片', updatedAt: '2026-12-17T12:00:00.000Z', status: '成片已验收' },
    { id: 'b', type: 'video', version: 1, title: '同名成片', updatedAt: '2026-12-17T12:00:00.000Z', status: '成片已验收' },
  ])
  const result = await prepareDraftFromStudio({ studio: env.studio, store: env.store, runs: { list: async () => [] }, instruction: '发到抖音' })
  assert.equal(result.status, 'needs_choice')
  assert.equal(result.candidates.length, 2)
  assert.equal((await env.store.listTasks()).length, 0)
})

test('conversation tools are read/prepare only and expose the shared draft flow', async t => {
  const env = await draftFixture(t)
  const registrations = []
  const toolCtx = { tools: { register: definition => { registrations.push(definition); return () => {} } } }
  const runs = { list: async () => [], get: async () => { throw new Error('not used') } }
  const batches = { list: async () => [] }
  const browserScope = { browser: { status: async () => ({ ego: { available: true, profiles: [{ id: 'one', isDefault: true }] } }) } }
  registerAutoPublishTools(toolCtx, { store: env.store, runs, batches, studio: env.studio, scope: browserScope })
  assert.deepEqual(registrations.map(item => item.name), ['auto_publish_list', 'auto_publish_inspect', 'auto_publish_prepare_draft'])
  assert.equal(registrations.some(item => /submit|publish_now|start_task/i.test(item.name)), false)

  const empty = await registrations[0].execute({}, { agent: {} })
  assert.equal(empty.count, 0)
  assert.ok(Array.isArray(empty.tasks))

  const prepared = await registrations[2].execute({ instruction: '把刚才那条发到抖音和B站，这次不带货' }, { agent: {} })
  assert.equal(prepared.status, 'draft_ready')
  const listed = await registrations[0].execute({ query: '咖啡' }, { agent: {} })
  assert.equal(listed.count, 1)
  assert.equal(listed.tasks[0].taskId, prepared.taskId)
  assert.equal(listed.tasks[0].platforms.find(platform => platform.platform === 'douyin').latest.label, '还没有执行记录')
})
