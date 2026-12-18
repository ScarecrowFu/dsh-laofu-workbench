// M3 cross-stage background plans: persisted steps (due time, preconditions,
// status), a tick with an injectable fake clock, fail-stop, restart safety and
// cancellation. The only executable step is local preparation; nothing here can
// publish, upload, call a model or spend money.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Studio } from '../studio.mjs'
import { spokenStudio } from '../../packs/spoken-video/studio.mjs'
import { SpokenVideoProjectStore } from '../../packs/spoken-video/spoken-video-store.mjs'

const T0 = Date.parse('2026-12-18T09:00:00+08:00')
const at = ms => new Date(ms).toISOString()

async function setup(t, { bootId = 'boot-1', now = T0 } = {}) {
  const root = await mkdtemp(join(tmpdir(), 'studio-m3-plans-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const clock = { ms: now }
  const login = { state: 'ok', detail: 'signer@example.com' }
  const route = { provider: 'lwb', model: 'deepseek-v4.1-flash', state: 'ready' }
  const studio = new Studio(root, {
    now: () => clock.ms, bootId,
    route: async () => route,
    login: async () => ({ ...login }),
  })
  return { root, studio, clock, login, route }
}

function mountSpoken(studio, root) {
  const calls = []
  const records = new Map()
  const entry = {
    id: 'spoken-video', name: '口播',
    provider: {
      actions: {
        write: {
          accepts: ['idea'], label: '加入待写稿', handoffIdempotent: true,
          async receive(_ctx, artifact, instruction, handoff) {
            calls.push({ artifact, instruction, handoff })
            if (records.has(handoff.handoffId)) return records.get(handoff.handoffId)
            const result = { id: 'spk-' + (records.size + 1), title: artifact.title, menu: 'scripts' }
            records.set(handoff.handoffId, result)
            return result
          },
        },
      },
      async list() { return [] },
    },
  }
  const dispose = studio.register({ id: 'spoken-video', name: '口播' }, {
    signal: new AbortController().signal, request: fn => fn({ workspacePath: root }),
  }, entry.provider)
  return { calls, records, dispose, reRegister: () => studio.register({ id: 'spoken-video', name: '口播' }, {
    signal: new AbortController().signal, request: fn => fn({ workspacePath: root }),
  }, entry.provider) }
}

async function createBrief(studio, title = '咖啡的风味') {
  const state = await studio.read()
  await studio.change({ op: 'brief', revision: state.revision, title, note: '用一杯咖啡解释萃取' })
  return (await studio.read()).briefs.find(row => row.title === title)
}

async function createPlan(studio, input) {
  const state = await studio.read()
  const result = await studio.change({ op: 'plan-create', revision: state.revision, ...input })
  return result.plan
}

async function act(studio, input) {
  const state = await studio.read()
  return studio.change({ revision: state.revision, ...input })
}

test('a week plan persists steps, runs only when due, one step per tick, then completes', async t => {
  const { root, studio, clock } = await setup(t)
  const spoken = mountSpoken(studio, root)
  const brief = await createBrief(studio)
  const plan = await createPlan(studio, {
    kind: 'week', title: '本周咖啡计划',
    steps: [
      { title: '提醒：确认选题', action: 'remind', dueAt: at(T0 + 3_600_000), requires: [], input: { text: '看看本周灵感' } },
      { title: '检查：服务、登录与预算', action: 'check', dueAt: at(T0 + 7_200_000), requires: ['service:spoken-video', 'login:lwb', 'budget:1'] },
      { title: '把灵感交给口播', action: 'handoff', dueAt: at(T0 + 10_800_000), requires: ['login:lwb'], input: { from: 'studio', id: brief.id, version: 1, to: 'spoken-video', action: 'write', instruction: '' } },
    ],
  })
  assert.equal(plan.status, 'active')
  assert.equal(plan.steps.length, 3)
  assert.match(plan.steps[2].requires.join(','), /service:spoken-video/, 'handoff steps always require their target service')
  let state = await studio.read()
  assert.equal(state.plans[0].steps[0].status, 'pending')
  assert.equal(state.plans[0].steps[0].dueAt, at(T0 + 3_600_000))

  // Before any due time: nothing runs and no state is rewritten.
  let tick = await studio.tick()
  assert.equal(tick.results.length, 0)
  assert.equal((await studio.read()).revision, state.revision)

  clock.ms = T0 + 3_600_000
  tick = await studio.tick()
  assert.deepEqual(tick.results.map(row => row.outcome), ['done'])
  assert.match(tick.results[0].detail, /看看本周灵感/)
  state = await studio.read()
  assert.equal(state.plans[0].steps[0].status, 'done')
  assert.equal(state.plans[0].steps[0].result.kind, 'remind')
  assert.equal(state.plans[0].steps[1].status, 'pending')

  // Both remaining steps are now due; one tick runs exactly one of them.
  clock.ms = T0 + 10_800_000
  tick = await studio.tick()
  assert.deepEqual(tick.results.map(row => row.stepTitle), ['检查：服务、登录与预算'])
  state = await studio.read()
  assert.equal(state.plans[0].steps[1].status, 'done')
  assert.equal(state.plans[0].steps[2].status, 'pending')
  assert.equal(spoken.calls.length, 0)
  assert.equal(state.links.length, 0)

  tick = await studio.tick()
  assert.deepEqual(tick.results.map(row => row.stepTitle), ['把灵感交给口播'])
  state = await studio.read()
  assert.equal(state.plans[0].status, 'completed')
  assert.equal(state.plans[0].steps[2].status, 'done')
  assert.equal(spoken.calls.length, 1)
  assert.equal(state.links.length, 1)
  assert.equal(state.links[0].result.id, 'spk-1')

  // Re-ticking a completed plan is a no-op: no duplicate handoff.
  tick = await studio.tick()
  assert.equal(tick.results.length, 0)
  assert.equal(spoken.calls.length, 1)
  assert.equal((await studio.read()).links.length, 1)
})

test('a failed handoff stops the plan; later steps stay pending and an explicit retry reuses the same handoffId', async t => {
  const { root, studio, clock } = await setup(t)
  let failOnce = true
  const calls = []
  studio.register({ id: 'auto-publish', name: '发布' }, {
    signal: new AbortController().signal, request: fn => fn({ workspacePath: root }),
  }, {
    actions: {
      prepare: {
        accepts: ['video'], label: '准备发布', handoffIdempotent: true,
        async receive(_ctx, artifact, instruction, handoff) {
          calls.push({ artifact, instruction, handoff })
          if (failOnce) { failOnce = false; throw new Error('模拟目标暂时不可用') }
          return { id: 'pub-1', title: artifact.title, menu: 'publish' }
        },
      },
    },
    list: async () => [],
  })
  studio.register({ id: 'source', name: '来源' }, {
    signal: new AbortController().signal, request: fn => fn({ workspacePath: root }),
  }, {
    export: async (_ctx, id, version) => ({ id, type: 'video', version, title: '一条成片', path: '/tmp/does-not-need-to-exist.mp4' }),
    list: async () => [],
  })
  await createPlan(studio, {
    kind: 'cross-stage', title: '跨阶段计划',
    steps: [
      { title: '准备发布草稿', action: 'handoff', dueAt: at(T0), requires: [], input: { from: 'source', id: 'video-1', version: 1, to: 'auto-publish', action: 'prepare', instruction: '发到抖音' } },
      { title: '失败后不应执行的提醒', action: 'remind', dueAt: at(T0), requires: [], input: { text: '不应运行' } },
    ],
  })
  let tick = await studio.tick()
  assert.deepEqual(tick.results.map(row => row.outcome), ['failed'])
  assert.match(tick.results[0].detail, /模拟目标暂时不可用/)
  let state = await studio.read()
  assert.equal(state.plans[0].status, 'failed')
  assert.match(state.plans[0].stopReason, /模拟目标暂时不可用/)
  assert.equal(state.plans[0].steps[0].status, 'failed')
  assert.equal(state.plans[0].steps[1].status, 'pending', 'the following step is not run after a failure')
  assert.equal(calls.length, 1)
  assert.equal(state.pendingHandoffs.length, 1)
  const pending = state.pendingHandoffs[0]
  assert.equal(state.links.length, 0)

  // A plain tick never retries a failed step automatically.
  tick = await studio.tick()
  assert.equal(tick.results.length, 0)
  assert.equal(calls.length, 1)
  assert.equal((await studio.read()).plans[0].steps[1].status, 'pending')

  const retried = await act(studio, { op: 'plan-retry-step', id: state.plans[0].id })
  assert.equal(retried.retried, true)
  assert.equal(retried.plan.status, 'active')
  tick = await studio.tick()
  assert.deepEqual(tick.results.map(row => row.outcome), ['done'])
  assert.equal(calls.length, 2)
  assert.equal(calls[1].handoff.handoffId, pending.handoffId, 'the retry replays the same pending handoffId, never a second task id')
  state = await studio.read()
  assert.equal(state.plans[0].steps[0].status, 'done')
  assert.equal(state.links.length, 1)
  assert.equal(state.pendingHandoffs.length, 0)

  tick = await studio.tick()
  assert.deepEqual(tick.results.map(row => row.stepTitle), ['失败后不应执行的提醒'])
  state = await studio.read()
  assert.equal(state.plans[0].status, 'completed')
  assert.equal(calls.length, 2)
})

test('after a restart an armed plan is paused and not-started steps do not auto-run; resume runs them', async t => {
  const { root, studio, clock } = await setup(t)
  const brief = await createBrief(studio)
  await createPlan(studio, {
    kind: 'week', title: '重启测试',
    steps: [
      { title: '第一提醒', action: 'remind', dueAt: at(T0), requires: [], input: { text: '一' } },
      { title: '第二提醒', action: 'remind', dueAt: at(T0), requires: [], input: { text: '二' } },
    ],
  })
  let tick = await studio.tick()
  assert.equal(tick.results[0].stepTitle, '第一提醒')
  assert.equal((await studio.read()).plans[0].steps[1].status, 'pending')

  // Simulate a host restart: a new Studio instance (new bootId) over the same file.
  const restarted = new Studio(root, { now: () => clock.ms, bootId: 'boot-2', route: async () => ({ provider: 'lwb', model: 'm', state: 'ready' }) })
  const overview = await restarted.overview()
  assert.equal(overview.plans[0].status, 'paused')
  assert.match(overview.plans[0].stopReason, /主机重启后已暂停/)
  assert.equal(overview.plans[0].steps[1].status, 'pending')
  assert.equal(overview.plans[0].steps[0].status, 'done')
  const revisionAfterRecovery = overview.revision

  tick = await restarted.tick()
  assert.equal(tick.results.length, 0, 'the not-started step does not run after a restart')
  assert.equal((await restarted.read()).plans[0].steps[1].status, 'pending')

  const resumed = await restarted.change({ op: 'plan-resume', revision: revisionAfterRecovery, id: overview.plans[0].id })
  assert.equal(resumed.resumed, true)
  assert.equal(resumed.plan.armedForBoot, 'boot-2')
  tick = await restarted.tick()
  assert.deepEqual(tick.results.map(row => row.stepTitle), ['第二提醒'])
  assert.equal((await restarted.read()).plans[0].status, 'completed')
  assert.ok(brief.id)
})

test('a step that was running when the host died becomes interrupted, is never auto-rerun, and needs an explicit retry', async t => {
  const { root, studio, clock } = await setup(t)
  const brief = await createBrief(studio)
  const spoken = mountSpoken(studio, root)
  const plan = await createPlan(studio, {
    kind: 'cross-stage', title: '中断恢复',
    steps: [
      { title: '交给口播', action: 'handoff', dueAt: at(T0), requires: [], input: { from: 'studio', id: brief.id, version: 1, to: 'spoken-video', action: 'write' } },
      { title: '后续提醒', action: 'remind', dueAt: at(T0), requires: [], input: { text: '核对后再说' } },
    ],
  })
  // Write the durable "running" claim a crash would have left behind.
  const crashed = await studio.read()
  crashed.plans[0].steps[0].status = 'running'
  crashed.plans[0].steps[0].startedAt = at(T0)
  crashed.plans[0].status = 'active'
  await studio.writeState(crashed)

  const restarted = new Studio(root, { now: () => clock.ms, bootId: 'boot-2', route: async () => ({ provider: 'lwb', model: 'm', state: 'ready' }) })
  const restartedSpoken = mountSpoken(restarted, root)
  const overview = await restarted.overview()
  assert.equal(overview.plans[0].status, 'paused')
  assert.equal(overview.plans[0].steps[0].status, 'interrupted')
  assert.match(overview.plans[0].stopReason, /中断|核对/)
  assert.equal(overview.plans[0].steps[1].status, 'pending')
  let tick = await restarted.tick()
  assert.equal(tick.results.length, 0, 'an interrupted step is never retried by the scheduler')
  assert.equal(restartedSpoken.calls.length, 0, 'the target was not called after the restart')
  assert.equal(spoken.calls.length, 0)

  const state = await restarted.read()
  await assert.rejects(restarted.change({ op: 'plan-resume', revision: state.revision, id: plan.id }), /重试此步/)
  const retried = await restarted.change({ op: 'plan-retry-step', revision: state.revision, id: plan.id })
  assert.equal(retried.retried, true)
  tick = await restarted.tick()
  assert.deepEqual(tick.results.map(row => row.outcome), ['done'])
  assert.equal(restartedSpoken.calls.length, 1)
  tick = await restarted.tick()
  assert.equal(tick.results[0].stepTitle, '后续提醒')
  assert.equal((await restarted.read()).plans[0].status, 'completed')
})

test('a tampered unsafe step is never executed, and plan creation only accepts the local-preparation allowlist', async t => {
  const { root, studio } = await setup(t)
  const called = []
  studio.register({ id: 'auto-publish', name: '发布' }, {
    signal: new AbortController().signal, request: fn => fn({ workspacePath: root }),
  }, {
    actions: {
      prepare: { accepts: ['video'], label: '准备发布', handoffIdempotent: true, async receive() { called.push('prepare'); return { id: 'p1', title: 'x', menu: 'publish' } } },
      submit: { accepts: ['video'], label: '提交发布', handoffIdempotent: true, async receive() { called.push('submit'); return { id: 's1', title: 'x', menu: 'publish' } } },
    },
    list: async () => [],
  })
  studio.register({ id: 'source', name: '来源' }, {
    signal: new AbortController().signal, request: fn => fn({ workspacePath: root }),
  }, {
    export: async (_ctx, id, version) => ({ id, type: 'video', version, title: '一条成片', path: '/tmp/x.mp4' }),
    list: async () => [],
  })

  // Creation rejects anything outside the allowlist before a plan exists.
  const state = await studio.read()
  await assert.rejects(studio.change({ op: 'plan-create', revision: state.revision, kind: 'week', title: '危险计划', steps: [
    { title: '提交发布', action: 'handoff', dueAt: at(T0), requires: [], input: { from: 'source', id: 'v1', version: 1, to: 'auto-publish', action: 'submit' } },
  ] }), /本地准备清单/)
  await assert.rejects(studio.change({ op: 'plan-create', revision: state.revision, kind: 'week', title: '空计划', steps: [] }), /至少需要一步/)
  await assert.rejects(studio.change({ op: 'plan-create', revision: state.revision, kind: 'week', title: '坏时间', steps: [
    { title: '提醒', action: 'remind', dueAt: 'not-a-date', requires: [] },
  ] }), /到期时间/)
  await assert.rejects(studio.change({ op: 'plan-create', revision: state.revision, kind: 'week', title: '坏条件', steps: [
    { title: '提醒', action: 'remind', dueAt: at(T0), requires: ['deploy:now'] },
  ] }), /未知的前置条件/)

  // A plan is created valid, then the stored step is tampered with to name a
  // dangerous action. The tick must re-check the allowlist and stop.
  await createPlan(studio, {
    kind: 'cross-stage', title: '只用本地准备',
    steps: [
      { title: '准备发布草稿', action: 'handoff', dueAt: at(T0), requires: [], input: { from: 'source', id: 'v1', version: 1, to: 'auto-publish', action: 'prepare' } },
      { title: '后续提醒', action: 'remind', dueAt: at(T0), requires: [], input: { text: '不应执行' } },
    ],
  })
  const tampered = await studio.read()
  tampered.plans[0].steps[0].input.action = 'submit'
  await studio.writeState(tampered)
  const tick = await studio.tick()
  assert.deepEqual(tick.results.map(row => row.outcome), ['failed'])
  assert.match(tick.results[0].detail, /本地准备清单/)
  assert.deepEqual(called, [], 'neither prepare nor submit was called')
  const after = await studio.read()
  assert.equal(after.plans[0].status, 'failed')
  assert.equal(after.plans[0].steps[1].status, 'pending')
})

test('preconditions: login, platform login, simulated budget and loaded service block then pass when satisfied', async t => {
  const { root, studio, clock, login } = await setup(t)
  const spoken = mountSpoken(studio, root)
  const brief = await createBrief(studio)

  login.state = 'missing'
  login.detail = '尚未登录 LWB 账号'
  const plan = await createPlan(studio, {
    kind: 'week', title: '前置条件',
    steps: [
      { title: '等登录', action: 'check', dueAt: at(T0), requires: ['login:lwb'] },
      { title: '等平台登录（不可自动读取）', action: 'check', dueAt: at(T0), requires: ['login:platform'] },
      { title: '等预算', action: 'check', dueAt: at(T0), requires: ['budget:50'] },
      { title: '交给口播', action: 'handoff', dueAt: at(T0), requires: [], input: { from: 'studio', id: brief.id, version: 1, to: 'spoken-video', action: 'write' } },
    ],
  })

  let tick = await studio.tick()
  assert.deepEqual(tick.results.map(row => row.outcome), ['blocked'])
  assert.match(tick.results[0].detail, /尚未登录 LWB 账号/)
  let state = await studio.read()
  assert.equal(state.plans[0].status, 'blocked')
  assert.equal(state.plans[0].steps[0].status, 'blocked')
  assert.equal(state.plans[0].steps[0].blockCode, 'PRECONDITION')
  assert.equal(state.plans[0].steps[0].blockedBy[0].requirement, 'login:lwb')
  assert.equal(state.plans[0].steps[0].blockedBy[0].ok, false)

  login.state = 'ok'
  login.detail = 'signer@example.com'
  tick = await studio.tick()
  assert.deepEqual(tick.results.map(row => row.outcome), ['done'])
  state = await studio.read()
  assert.equal(state.plans[0].steps[0].status, 'done')
  assert.equal(state.plans[0].steps[1].status, 'pending')

  // Without a platform-login seam the check is honestly unknown and blocks.
  tick = await studio.tick()
  assert.deepEqual(tick.results.map(row => row.outcome), ['blocked'])
  assert.match(tick.results[0].detail, /无法自动读取平台登录状态/)
  state = await studio.read()
  assert.equal(state.plans[0].steps[1].status, 'blocked')
  // Injecting a verified read-only platform check lets it pass.
  studio.platformLoginCheck = async () => ({ state: 'ok', detail: '已只读核对平台账号' })
  tick = await studio.tick()
  assert.deepEqual(tick.results.map(row => row.outcome), ['done'])
  state = await studio.read()
  assert.equal(state.plans[0].steps[1].status, 'done')

  // Simulated budget too low blocks; raising it lets the same step continue.
  state.cost.balance = 10
  await studio.writeState(state)
  tick = await studio.tick()
  assert.deepEqual(tick.results.map(row => row.outcome), ['blocked'])
  assert.match(tick.results[0].detail, /模拟预算/)
  state = await studio.read()
  assert.equal(state.plans[0].steps[2].status, 'blocked')
  state.cost.balance = 120
  await studio.writeState(state)
  tick = await studio.tick()
  assert.deepEqual(tick.results.map(row => row.outcome), ['done'])

  // Unloading the target service blocks the handoff step instead of failing it.
  spoken.dispose()
  tick = await studio.tick()
  assert.deepEqual(tick.results.map(row => row.outcome), ['blocked'])
  assert.match(tick.results[0].detail, /需要先在能力包中加载 spoken-video/)
  assert.equal(spoken.calls.length, 0)
  spoken.reRegister()
  tick = await studio.tick()
  assert.deepEqual(tick.results.map(row => row.outcome), ['done'])
  assert.equal(spoken.calls.length, 1)
  assert.equal((await studio.read()).plans[0].status, 'completed')
  assert.ok(clock.ms === T0)
  assert.equal(plan.id, (await studio.read()).plans[0].id)
})

test('plans can be paused, resumed, cancelled and removed without any further step running', async t => {
  const { studio } = await setup(t)
  await createPlan(studio, { kind: 'week', title: '暂停再继续', steps: [
    { title: '一', action: 'remind', dueAt: at(T0), requires: [], input: { text: '1' } },
    { title: '二', action: 'remind', dueAt: at(T0), requires: [], input: { text: '2' } },
  ] })
  let tick = await studio.tick()
  assert.equal(tick.results[0].stepTitle, '一')
  let state = await studio.read()
  const paused = await studio.change({ op: 'plan-pause', revision: state.revision, id: state.plans[0].id })
  assert.equal(paused.paused, true)
  tick = await studio.tick()
  assert.equal(tick.results.length, 0)
  assert.equal((await studio.read()).plans[0].steps[1].status, 'pending')
  const resumed = await act(studio, { op: 'plan-resume', id: state.plans[0].id })
  assert.equal(resumed.resumed, true)
  tick = await studio.tick()
  assert.equal(tick.results[0].stepTitle, '二')
  assert.equal((await studio.read()).plans[0].status, 'completed')
  const removed = await act(studio, { op: 'plan-remove', id: state.plans[0].id })
  assert.equal(removed.removed, true)
  assert.equal((await studio.read()).plans.length, 0)

  // Cancel a plan before its due time: its pending steps become cancelled and never run.
  await createPlan(studio, { kind: 'cross-stage', title: '取消计划', steps: [
    { title: '不该执行', action: 'remind', dueAt: at(T0), requires: [], input: { text: 'x' } },
    { title: '也不该执行', action: 'remind', dueAt: at(T0 + 1000), requires: [], input: { text: 'y' } },
  ] })
  await assert.rejects(act(studio, { op: 'plan-remove', id: (await studio.read()).plans[0].id }), /已完成或已取消/)
  const cancelled = await act(studio, { op: 'plan-cancel', id: (await studio.read()).plans[0].id })
  assert.equal(cancelled.cancelled, true)
  state = await studio.read()
  assert.equal(state.plans[0].status, 'cancelled')
  assert.deepEqual(state.plans[0].steps.map(step => step.status), ['cancelled', 'cancelled'])
  tick = await studio.tick()
  assert.equal(tick.results.length, 0)
  await assert.rejects(act(studio, { op: 'plan-cancel', id: state.plans[0].id }), /已经结束/)
  const removedCancelled = await act(studio, { op: 'plan-remove', id: state.plans[0].id })
  assert.equal(removedCancelled.removed, true)
})

test('a real spoken-video handoff from a plan creates exactly one project and links it; safe actions come from loaded providers', async t => {
  const { root, studio } = await setup(t)
  const projects = new SpokenVideoProjectStore()
  studio.register({ id: 'spoken-video', name: '口播' }, {
    signal: new AbortController().signal, request: fn => fn({ workspacePath: root }),
  }, spokenStudio(projects))
  const overview = await studio.overview()
  assert.ok(overview.automation.safeHandoffActions.some(action => action.to === 'spoken-video' && action.action === 'write' && action.accepts.includes('idea')))
  assert.match(overview.automation.note, /不发布、不上传、不调用模型、不扣费/)

  const brief = await createBrief(studio, '真实的待写稿')
  await createPlan(studio, { kind: 'cross-stage', title: '真实口播准备', steps: [
    { title: '加入待写稿', action: 'handoff', dueAt: at(T0), requires: [], input: { from: 'studio', id: brief.id, version: 1, to: 'spoken-video', action: 'write' } },
  ] })
  let tick = await studio.tick()
  assert.equal(tick.results[0].outcome, 'done')
  let rows = await projects.list({ workspacePath: root })
  assert.equal(rows.length, 1)
  assert.equal(rows[0].title, '真实的待写稿')
  const after = await studio.read()
  assert.equal(after.links.length, 1)
  assert.equal(after.links[0].result.id, rows[0].id)
  assert.equal(after.pendingHandoffs.length, 0)
  tick = await studio.tick()
  rows = await projects.list({ workspacePath: root })
  assert.equal(rows.length, 1, 're-ticking does not create a second project')
  assert.equal((await studio.read()).links.length, 1)
})

test('startScheduler exposes its runner state and stop clears it', async t => {
  const { studio } = await setup(t)
  const stop = studio.startScheduler({ intervalMs: 60_000 })
  try {
    const overview = await studio.overview()
    assert.equal(overview.planRunner.running, true)
    assert.equal(overview.planRunner.intervalMs, 60_000)
    assert.ok(overview.planRunner.lastTickAt)
  } finally { stop() }
  const after = await studio.overview()
  assert.equal(after.planRunner.running, false)
})
