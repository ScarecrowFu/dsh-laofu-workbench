import { test } from 'node:test'
import assert from 'node:assert/strict'
import { join } from 'node:path'
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { createHash } from 'node:crypto'
import { Studio } from '../studio.mjs'
import { spokenStudio } from '../../packs/spoken-video/studio.mjs'
import { SpokenVideoProjectStore } from '../../packs/spoken-video/spoken-video-store.mjs'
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
  const { studio, root } = await setup(t)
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
  const { ideas } = await studio.suggest(ctx, { prompt: '准备一期' })
  assert.equal(stopped, true)
  assert.equal((await studio.read()).briefs.length, 0)
  await studio.change({ op: 'plan', ideas, revision: 0 })
  assert.equal((await studio.read()).briefs[0].title, '第一条')
})
