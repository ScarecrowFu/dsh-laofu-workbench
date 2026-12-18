import { test } from 'node:test'
import assert from 'node:assert/strict'
import { join } from 'node:path'
import { mkdtemp, mkdir, readFile, readdir, rm, unlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { createHash } from 'node:crypto'
import { Studio } from '../studio.mjs'
import { spokenStudio } from '../../packs/spoken-video/studio.mjs'
import { SpokenVideoProjectStore } from '../../packs/spoken-video/spoken-video-store.mjs'
import { spokenVideoDataPath } from '../../packs/spoken-video/spoken-video-paths.mjs'
import { filmStudio } from '../../packs/review-film/studio.mjs'
import ReviewFilmStore from '../../packs/review-film/store.mjs'
import { modelStudio } from '../../packs/model-review/studio.mjs'
import { publishingStudio, distributionPlan } from '../../packs/auto-publish/studio.mjs'
import { parseDistributionIntent } from '../../packs/auto-publish/auto-publish-intent.mjs'
import { AutoPublishStore } from '../../packs/auto-publish/auto-publish-store.mjs'

async function setup(t) {
  const root = await mkdtemp(join(tmpdir(), 'studio-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const studio = new Studio(root)
  const mount = (id, provider) => studio.register({ id, name: id }, {
    signal: new AbortController().signal, request: op => op({ workspacePath: root }),
  }, provider)
  return { root, studio, mount }
}

test('brief to real spoken queue persists across host restart and deduplicates transfers', async t => {
  const { root, studio, mount } = await setup(t)
  const dispose = mount('write', spokenStudio(new SpokenVideoProjectStore()))
  await studio.change({ op: 'brief', revision: 0, title: '咖啡的风味', note: '用可见的实验开场' })
  const { briefs: [brief] } = await new Studio(root).read()
  const request = { op: 'handoff', revision: 1, from: 'studio', to: 'write', id: brief.id, version: 1, action: 'write' }
  const result = await studio.change(request)
  await assert.rejects(studio.change(request), /刷新/)
  assert.deepEqual(await studio.change({ ...request, revision: 2 }), result)
  const [topic] = await new SpokenVideoProjectStore().listWritableTopics({ workspacePath: root })
  assert.equal(topic.title, brief.title)
  dispose()
  assert.equal((await studio.overview()).sources.length, 0)
  await assert.rejects(studio.change({ ...request, revision: 2 }), /加载/)
})

test('measurement snapshot crosses into film without mixing followups, only verified media can enter distribution', async t => {
  const { root, studio, mount } = await setup(t)
  const film = await new ReviewFilmStore(root).init()
  const publishing = await new AutoPublishStore(root).init()
  const sample = { id: 'task', question: { title: '一次测评' }, updatedAt: 'v1', runs: [{
    id: 'run', model: { model: 'test' }, status: 'succeeded', artifacts: [],
    firstStats: { tokens: { uncachedInput: 10, output: 2, cacheRead: 6, cacheWrite: 1 } },
    stats: { tokens: { output: 600 } },
  }] }
  mount('model', modelStudio({ task: () => sample, listTasks: () => [sample] }))
  mount('film', filmStudio(film))
  mount('publish', publishingStudio(publishing, { list: () => [] }))
  const { id } = await studio.change({ op: 'handoff', from: 'model', id: 'task', version: 'v1', to: 'film', action: 'produce', revision: 0 })
  const { facts, dir, episode } = await film.readProject(id)
  assert.equal(facts.values['实验1首轮用量'], 19)
  assert.equal(facts.evidence.runs[0].cumulative.tokens.output, 600)
  const request = { op: 'handoff', id, from: 'film', version: episode.revision, to: 'publish', action: 'prepare', revision: 1, instruction: '发到抖音和B站，明晚19:45' }
  await assert.rejects(studio.change(request), /验收/)
  await mkdir(join(dir, 'out'))
  const file = join(dir, 'out', '成片.mp4')
  await writeFile(file, 'fixture')
  await film.updateDelivery(id, { revision: episode.revision, pass: true, sha256: createHash('sha256').update('fixture').digest('hex') })
  const result = await studio.change(request)
  const task = await publishing.getTask(result.id)
  assert.equal(task.sourceAssets.video.sourcePath, file)
  assert.notEqual(task.video.path, file, 'handoff freezes the accepted video into the task workspace')
  assert.equal(task.sourceAssets.video.frozenPath, task.video.path)
  assert.equal(await readFile(task.video.path, 'utf8'), 'fixture')
  assert.equal(task.platforms.douyin.schedule.time, '19:45')
  assert.equal(task.platforms.bilibili.enabled, true)
  assert.equal(task.platforms.youtube.enabled, false)
  await writeFile(file, 'replacement')
  assert.equal(await readFile(task.video.path, 'utf8'), 'fixture', 'editing the source cannot change the frozen task copy')
  await assert.rejects(studio.change({ ...request, revision: 2 }), /变化/)
})

test('one sentence fills recognized platforms and times while surfacing uncertainty', () => {
  const now = new Date('2026-12-17T20:31:00+08:00')
  const mixed = parseDistributionIntent('抖音立即，其他平台明晚19:45', { now })
  assert.equal(mixed.platforms.douyin.enabled, true)
  assert.equal(mixed.platforms.douyin.schedule, null)
  for (const id of ['youtube', 'bilibili', 'wechat', 'xiaohongshu', 'kuaishou']) {
    assert.equal(mixed.platforms[id].enabled, true)
    assert.equal(mixed.platforms[id].schedule.date, '2026-12-18')
    assert.equal(mixed.platforms[id].schedule.time, '19:45')
  }
  assert.equal(mixed.unresolved.length, 0)

  const excludedOnly = parseDistributionIntent('不要发抖音', { now })
  assert.equal(excludedOnly.platforms.douyin.enabled, false)
  assert.equal(Object.values(excludedOnly.platforms).some(platform => platform.enabled === true), false)
  assert.ok(excludedOnly.unresolved.some(issue => issue.code === 'PLATFORM_AMBIGUOUS'))
  assert.equal(Object.values(distributionPlan('不要发抖音')).some(platform => platform.enabled), false)

  const missingTime = parseDistributionIntent('只发抖音，明晚', { now })
  assert.equal(missingTime.platforms.douyin.enabled, true)
  assert.equal(missingTime.platforms.douyin.schedule, null)
  assert.equal(missingTime.platforms.douyin.scheduleUnresolved, true)
  assert.ok(missingTime.unresolved.some(issue => issue.code === 'TIME_MISSING'))
})

test('AI can only suggest a host-provided transfer and cannot submit to a platform', async () => {
  const { parseSuggestion } = await import('../studio-assistant.mjs')
  const actions = [{ action: 'write', id: 'owned' }]
  assert.equal(parseSuggestion('{"summary":"跳过","choice":5,"id":"untrusted"}', actions).choice, null)
  assert.equal(parseSuggestion('{"choice":0,"action":"submit"}', actions).choice, actions[0])
  assert.throws(() => parseSuggestion('not-json', actions), /方案/)
})
test('planning remains read only until acceptance, limits titles and stops the listener', async t => {
  const root = await mkdtemp(join(tmpdir(), 'studio-planning-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const studio = new Studio(root, { route: async () => ({ provider: 'lwb', model: 'planner-model', state: 'ready' }) })
  let handler, stopped = false
  const ctx = { on(_, fn) { handler = fn; return () => { stopped = true } } }
  const scope = { request: fn => fn({workspacePath:root}), signal: new AbortController().signal,
    withAgent: async (fn, signal, options) => {
      assert.equal(options.policy.tools, 'none')
      return fn({ id: 'planner', followup() {}, whenIdle() {
        handler({ id: 'planner' }, { type: 'assistant/message', data: { message: { content: '{"ideas":[{"title":"第一条"}]}' } } })
        handler({ id: 'planner' }, { type: 'turn/end', data: { reason: { kind: 'completed' } } })
      } })
    } }
  studio.register({ id: 'test', name: 'test' }, scope, { planner: true, list: () => [] })
  // An AI planning call is now preceded by a quote bound to its route and cap.
  const quoted = await studio.change({ op: 'cost-quote', revision: 0, prompt: '准备一期', includeTitles: false })
  assert.equal(quoted.quote.status, 'quoted')
  assert.equal(quoted.quote.blocked, false)
  const authorized = await studio.change({ op: 'cost-authorize', revision: 1, planId: quoted.quote.id, cap: quoted.quote.estimate.creditsMax })
  const { ideas, cost } = await studio.suggest(ctx, {
    prompt: '准备一期', planId: quoted.quote.id, authorizationId: authorized.authorization.id,
  })
  assert.equal(stopped, true)
  assert.equal(cost.charged, false, 'the gate is a simulated budget, never a real charge')
  assert.equal(cost.settled, true)
  assert.equal((await studio.read()).briefs.length, 0)
  const revision = (await studio.read()).revision
  await studio.change({ op: 'plan', ideas, revision })
  assert.equal((await studio.read()).briefs[0].title, '第一条')
})

test('auto-publish handoff keeps a durable pending log and replays the same handoffId after a failed link write', async t => {
  const { root, studio, mount } = await setup(t)
  const store = await new AutoPublishStore(root).init()
  mount('publish', publishingStudio(store, { list: async () => [] }))
  const video = join(root, 'film.mp4')
  await writeFile(video, 'fixture')
  mount('source', {
    export: async (ctx, id, version) => ({
      id, type: 'video', version, title: '一条成片', description: '', tags: [], path: video, covers: {},
    }),
  })
  const request = { op: 'handoff', revision: 0, from: 'source', id: 'film-1', version: 1, to: 'publish', action: 'prepare', instruction: '发到抖音' }
  const writeState = studio.writeState.bind(studio)
  let failLinkWrite = true
  studio.writeState = async state => {
    if (failLinkWrite && state.links.length) {
      failLinkWrite = false
      throw new Error('模拟 index.json 写入失败')
    }
    return writeState(state)
  }

  await assert.rejects(studio.change(request), /写入失败/)
  const afterFailure = await new Studio(root).read()
  assert.equal(afterFailure.links.length, 0)
  assert.equal(afterFailure.revision, 0, 'the pending write does not consume the revision')
  assert.equal(afterFailure.pendingHandoffs.length, 1)
  const [pending] = afterFailure.pendingHandoffs
  assert.equal(pending.from, 'source')
  assert.equal(pending.id, 'film-1')
  assert.equal(pending.version, 1)
  assert.equal(pending.to, 'publish')
  assert.equal(pending.action, 'prepare')
  assert.equal(pending.label, '准备发布')
  assert.equal(pending.instruction, '发到抖音')
  assert.match(pending.handoffId, /^[a-f0-9-]{36}$/u)
  assert.ok(pending.key)
  assert.ok(pending.createdAt)

  const tasks = await store.listTasks()
  assert.equal(tasks.length, 1)
  assert.deepEqual(tasks[0].sourceHandoff, { handoffId: pending.handoffId, key: pending.key })
  const taskId = tasks[0].id
  const assets = await readdir(join(root, 'data', 'assets'))
  assert.deepEqual(assets, [taskId])

  // The task already exists, so the retry must return it before freezeTaskAssets
  // runs: deleting the source proves that no second freeze is attempted.
  await unlink(video)
  const result = await studio.change(request)
  assert.deepEqual(result, { id: taskId, title: '一条成片', menu: 'publish' })
  const after = await new Studio(root).read()
  assert.equal(after.revision, 1)
  assert.equal(after.pendingHandoffs.length, 0)
  assert.equal(after.links.length, 1)
  assert.equal(after.links[0].key, pending.key)
  assert.deepEqual(after.links[0].result, result)
  assert.deepEqual((await store.listTasks()).map(task => task.id), [taskId])
  assert.deepEqual(await readdir(join(root, 'data', 'assets')), assets)

  // A recorded link still answers the replay without calling the target again.
  assert.deepEqual(await studio.change({ ...request, revision: 1 }), result)
  assert.equal((await studio.read()).revision, 1)
})

test('spoken-video handoff replays one project and one pair of stage commits after a failed link write', async t => {
  const { root, studio, mount } = await setup(t)
  const projects = new SpokenVideoProjectStore()
  mount('write', spokenStudio(projects))
  await studio.change({ op: 'brief', revision: 0, title: '咖啡的风味', note: '用可见的实验开场' })
  const { briefs: [brief] } = await studio.read()
  const request = { op: 'handoff', revision: 1, from: 'studio', to: 'write', id: brief.id, version: 1, action: 'write' }

  const writeState = studio.writeState.bind(studio)
  let failLinkWrite = true
  studio.writeState = async state => {
    if (failLinkWrite && state.links.length) {
      failLinkWrite = false
      throw new Error('模拟 index.json 写入失败')
    }
    return writeState(state)
  }
  await assert.rejects(studio.change(request), /写入失败/)

  const afterFailure = await studio.read()
  const [pending] = afterFailure.pendingHandoffs
  assert.equal(afterFailure.pendingHandoffs.length, 1)
  assert.equal(afterFailure.links.length, 0)
  let rows = await projects.list({ workspacePath: root })
  assert.equal(rows.length, 1)
  assert.deepEqual(rows[0].sourceHandoff, { handoffId: pending.handoffId, key: pending.key })
  const projectId = rows[0].id
  let detail = await projects.get({ workspacePath: root }, { projectId })
  assert.deepEqual(detail.completedStages, ['signals', 'topic'])
  assert.equal(detail.revision, 3)
  const readReceipts = async () => JSON.parse(await readFile(
    join(spokenVideoDataPath(root), 'projects', projectId, 'project.json'), 'utf8',
  )).receipts
  assert.deepEqual((await readReceipts()).map(receipt => receipt.operation), ['signals:studio-material', 'topic:studio-topic'])

  const result = await studio.change(request)
  assert.deepEqual(result, { id: projectId, menu: 'scripts', title: '咖啡的风味' })
  rows = await projects.list({ workspacePath: root })
  assert.equal(rows.length, 1)
  detail = await projects.get({ workspacePath: root }, { projectId })
  assert.deepEqual(detail.completedStages, ['signals', 'topic'])
  assert.equal(detail.revision, 3, 'the replay reuses the recorded stage receipts')
  assert.deepEqual((await readReceipts()).map(receipt => receipt.operation), ['signals:studio-material', 'topic:studio-topic'])
  const after = await studio.read()
  assert.equal(after.revision, 2)
  assert.equal(after.pendingHandoffs.length, 0)
  assert.equal(after.links.length, 1)
  assert.deepEqual(await studio.change({ ...request, revision: 2 }), result)
  assert.equal((await projects.list({ workspacePath: root })).length, 1)
})

test('review-film handoff replays one episode after a failed link write', async t => {
  const { root, studio, mount } = await setup(t)
  const film = await new ReviewFilmStore(root).init()
  mount('film', filmStudio(film))
  await studio.change({ op: 'brief', revision: 0, title: '咖啡的风味', note: '用可见的实验开场' })
  const { briefs: [brief] } = await studio.read()
  const request = { op: 'handoff', revision: 1, from: 'studio', to: 'film', id: brief.id, version: 1, action: 'produce' }

  const writeState = studio.writeState.bind(studio)
  let failLinkWrite = true
  studio.writeState = async state => {
    if (failLinkWrite && state.links.length) {
      failLinkWrite = false
      throw new Error('模拟 index.json 写入失败')
    }
    return writeState(state)
  }
  await assert.rejects(studio.change(request), /写入失败/)

  const afterFailure = await studio.read()
  const [pending] = afterFailure.pendingHandoffs
  assert.equal(afterFailure.pendingHandoffs.length, 1)
  assert.equal(afterFailure.links.length, 0)
  let entries = film.entries()
  assert.equal(entries.length, 1)
  assert.deepEqual(entries[0].sourceHandoff, { handoffId: pending.handoffId, key: pending.key })
  const episodeId = entries[0].id
  let project = await film.readProject(episodeId)
  assert.deepEqual(project.episode.sourceHandoff, { handoffId: pending.handoffId, key: pending.key })
  assert.equal(project.facts.brief.title, '咖啡的风味')
  assert.equal(project.episode.revision, 1)

  const result = await studio.change(request)
  assert.deepEqual(result, { id: episodeId, title: '咖啡的风味', menu: 'studio' })
  entries = film.entries()
  assert.equal(entries.length, 1)
  project = await film.readProject(episodeId)
  assert.equal(project.episode.revision, 1, 'the replay does not write the facts a second time')
  const after = await studio.read()
  assert.equal(after.revision, 2)
  assert.equal(after.pendingHandoffs.length, 0)
  assert.equal(after.links.length, 1)
  assert.deepEqual(await studio.change({ ...request, revision: 2 }), result)
  assert.equal(film.entries().length, 1)
})

test('a failed receive keeps one pending record and retries it with the same handoffId', async t => {
  const { root, studio, mount } = await setup(t)
  await studio.change({ op: 'brief', revision: 0, title: '一个想法' })
  const { briefs: [brief] } = await studio.read()
  const seen = []
  mount('safe', {
    actions: {
      take: {
        accepts: ['idea'], label: '接收', handoffIdempotent: true,
        async receive(ctx, artifact, instruction, handoff) {
          seen.push({ handoff, instruction })
          if (seen.length < 3) throw new Error('目标暂时不可用')
          return { id: 'safe-1', title: artifact.title, menu: 'test' }
        },
      },
    },
    async list() { return [] },
  })
  const request = { op: 'handoff', revision: 1, from: 'studio', id: brief.id, version: 1, to: 'safe', action: 'take' }

  await assert.rejects(studio.change(request), /目标暂时不可用/)
  let state = await studio.read()
  assert.equal(state.revision, 1)
  assert.equal(state.pendingHandoffs.length, 1)
  const pending = state.pendingHandoffs[0]
  assert.equal(pending.attempts, 1)
  assert.equal(pending.lastError, '目标暂时不可用')
  assert.equal(seen.length, 1)
  assert.equal(seen[0].handoff.handoffId, pending.handoffId)
  assert.equal(seen[0].handoff.key, pending.key)
  assert.equal((await studio.pendingHandoffs()).length, 1)
  assert.equal((await studio.overview()).pendingHandoffs[0].handoffId, pending.handoffId)

  await assert.rejects(studio.change(request), /目标暂时不可用/)
  state = await studio.read()
  assert.equal(state.pendingHandoffs.length, 1, 'the same key never creates a second pending record')
  assert.equal(state.pendingHandoffs[0].handoffId, pending.handoffId)
  assert.equal(state.pendingHandoffs[0].attempts, 2)
  assert.equal(seen.length, 2)
  assert.equal(seen[1].handoff.handoffId, pending.handoffId)

  const result = await studio.change(request)
  assert.deepEqual(result, { id: 'safe-1', title: '一个想法', menu: 'test' })
  state = await studio.read()
  assert.equal(state.revision, 2)
  assert.equal(state.pendingHandoffs.length, 0)
  assert.equal(state.links.length, 1)
  assert.equal(seen.length, 3)
  assert.deepEqual(await studio.change({ ...request, revision: 2 }), result)
  assert.equal(seen.length, 3, 'the link answer does not call the target again')
})

test('a pending handoff for a target without idempotent receive is never retried silently and can be dismissed', async t => {
  const { root, studio, mount } = await setup(t)
  await studio.change({ op: 'brief', revision: 0, title: '先核对再重试' })
  const { briefs: [brief] } = await studio.read()
  const calls = []
  mount('plain', {
    actions: {
      take: {
        accepts: ['idea'], label: '接收',
        async receive(ctx, artifact, instruction, handoff) {
          calls.push(handoff)
          if (calls.length === 1) throw new Error('目标暂时不可用')
          return { id: 'plain-1', title: artifact.title, menu: 'plain' }
        },
      },
    },
    async list() { return [] },
  })
  const request = { op: 'handoff', revision: 1, from: 'studio', id: brief.id, version: 1, to: 'plain', action: 'take' }
  await assert.rejects(studio.change(request), /目标暂时不可用/)
  const pending = (await studio.read()).pendingHandoffs[0]
  assert.equal(calls.length, 1)

  await assert.rejects(studio.change(request), /上次交接可能已完成，请在目标核对/)
  assert.equal(calls.length, 1, 'a target that cannot deduplicate is not called again')
  let state = await studio.read()
  assert.equal(state.revision, 1)
  assert.equal(state.pendingHandoffs.length, 1)
  assert.equal(state.pendingHandoffs[0].handoffId, pending.handoffId)
  assert.equal(state.links.length, 0)
  assert.equal((await studio.overview()).pendingHandoffs.length, 1)

  const dismissed = await studio.change({ op: 'handoff-dismiss', revision: 1, key: pending.key })
  assert.deepEqual(dismissed, { dismissed: true, key: pending.key, handoffId: pending.handoffId })
  state = await studio.read()
  assert.equal(state.revision, 2)
  assert.equal(state.pendingHandoffs.length, 0)
  assert.equal(state.links.length, 0)

  const result = await studio.change({ ...request, revision: 2 })
  assert.deepEqual(result, { id: 'plain-1', title: '先核对再重试', menu: 'plain' })
  assert.equal(calls.length, 2)
  assert.equal(calls[1].handoffId !== pending.handoffId, true, 'a deliberate restart after dismissal gets a new handoffId')
  state = await studio.read()
  assert.equal(state.revision, 3)
  assert.equal(state.pendingHandoffs.length, 0)
  assert.equal(state.links.length, 1)
})

test('a legacy studio index without a pending log still opens and changes normally', async t => {
  const root = await mkdtemp(join(tmpdir(), 'studio-legacy-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  await mkdir(join(root, 'studio'), { recursive: true })
  await writeFile(join(root, 'studio', 'index.json'), JSON.stringify({
    schema: 1, revision: 0, briefs: [], profile: {}, links: [],
  }))
  const studio = new Studio(root)
  assert.deepEqual((await studio.read()).pendingHandoffs, [])
  assert.deepEqual((await studio.overview()).pendingHandoffs, [])
  await studio.change({ op: 'brief', revision: 0, title: '旧文件也继续用' })
  const state = await studio.read()
  assert.equal(state.revision, 1)
  assert.equal(state.briefs.length, 1)
  assert.deepEqual(state.pendingHandoffs, [])
})
