// M3 cost authorization: the studio's AI planning entry must show scope, route
// and an upper bound, bind the single-use authorization to that exact plan
// revision + route, and ask again when any binding changes. No real charge.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Studio } from '../studio.mjs'

const T0 = Date.parse('2026-12-18T09:00:00+08:00')
const ROUTE = { provider: 'lwb', model: 'deepseek-v4.1-flash', state: 'ready' }

async function setup(t, { route = ROUTE, now = T0 } = {}) {
  const root = await mkdtemp(join(tmpdir(), 'studio-m3-cost-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const clock = { ms: now, route, calls: 0, payloads: [] }
  let handler = null
  const studio = new Studio(root, { now: () => clock.ms, bootId: 'boot-cost', route: async () => clock.route })
  const ctx = { on(_, fn) { handler = fn; return () => {} } }
  const scope = {
    request: fn => fn({ workspacePath: root }), signal: new AbortController().signal,
    withAgent: async fn => fn({
      id: 'planner',
      followup(message) { clock.calls++; clock.payloads.push(JSON.parse(message.content[0].text)) },
      whenIdle() {
        handler({ id: 'planner' }, { type: 'assistant/message', data: { message: { content: '{"summary":"可以","ideas":[{"title":"一条选题"}]}' } } })
        handler({ id: 'planner' }, { type: 'turn/end', data: { reason: { kind: 'completed' } } })
      },
    }),
  }
  studio.register({ id: 'test', name: 'test' }, scope, { planner: true, list: () => [] })
  return { root, studio, clock, ctx }
}

test('AI planning shows scope, route and bound estimate, then settles a simulated single-use authorization', async t => {
  const { root, studio, clock, ctx } = await setup(t)
  const quoted = await studio.change({ op: 'cost-quote', revision: 0, prompt: '准备一期咖啡', includeTitles: true })
  const quote = quoted.quote
  assert.equal(quote.status, 'quoted')
  assert.equal(quote.revision, 1)
  assert.equal(quote.request.prompt, '准备一期咖啡')
  assert.equal(quote.scope.includeTitles, true)
  assert.equal(quote.scope.choicesSent, 12)
  assert.equal(quote.route.provider, 'lwb')
  assert.equal(quote.route.model, 'deepseek-v4.1-flash')
  assert.equal(quote.route.label, 'LWB 场景模型')
  assert.match(quote.route.billingParty, /LWB 账号/)
  assert.equal(quote.route.usable, true)
  assert.ok(quote.estimate.creditsMax >= 1)
  assert.equal(quote.cap.default, quote.estimate.creditsMax)
  assert.equal(quote.cap.unit, '模拟点')
  assert.equal(quote.blocked, false)
  assert.equal(quote.authorization, null)
  assert.equal(quote.requestDigest.length, 64)
  // The simulated budget is labelled as such — never a real account balance.
  assert.equal(quoted.costSummary.simulated, true)
  assert.equal(quoted.costSummary.charged, false)
  assert.equal(quoted.costSummary.balance, 120)
  assert.equal(quoted.costSummary.reserved, 0)

  const revision = (await studio.read()).revision
  const authorized = await studio.change({ op: 'cost-authorize', revision, planId: quote.id, cap: quote.estimate.creditsMax })
  assert.equal(authorized.authorization.singleUse, true)
  assert.equal(authorized.authorization.cap, quote.estimate.creditsMax)
  assert.equal(authorized.authorization.planRevision, 1)
  assert.equal(authorized.authorization.planId, quote.id)
  assert.equal(authorized.costSummary.reserved, quote.estimate.creditsMax)

  const suggestion = await studio.suggest(ctx, {
    prompt: '准备一期咖啡', includeTitles: true, planId: quote.id, authorizationId: authorized.authorization.id,
  })
  assert.equal(suggestion.ideas[0].title, '一条选题')
  assert.equal(clock.calls, 1)
  assert.equal(suggestion.cost.charged, false)
  assert.equal(suggestion.cost.settled, true)
  assert.equal(suggestion.cost.simulatedSpend, quote.estimate.creditsMax)
  assert.equal(suggestion.cost.balanceAfter, 120 - quote.estimate.creditsMax)
  assert.equal(suggestion.cost.mode, 'simulated')
  assert.match(suggestion.cost.note, /未真实扣费/)
  assert.ok(suggestion.cost.coverage.uncovered.some(line => line.includes('真实支付')))
  assert.ok(suggestion.cost.coverage.uncovered.some(line => line.includes('平台上传')))
  // The planner receives the layered merge (even when empty) and keeps profile.
  assert.equal(clock.payloads.length, 1)
  assert.ok(clock.payloads[0].preferences)
  assert.deepEqual(Object.keys(clock.payloads[0].preferences), ['values', 'sources', 'used', 'context'])
  assert.ok(clock.payloads[0].profile)

  const state = await studio.read()
  assert.equal(state.cost.balance, 120 - quote.estimate.creditsMax)
  assert.equal(state.cost.plans.find(plan => plan.id === quote.id).status, 'consumed')
  assert.equal(state.cost.plans.find(plan => plan.id === quote.id).authorization.status, 'consumed')
  assert.equal(state.cost.ledger.length, 1)
  assert.equal(state.cost.ledger[0].kind, 'simulated-spend')
  assert.equal(state.cost.ledger[0].charged, false)

  // Single use: the same authorization can never start a second model call.
  await assert.rejects(studio.suggest({}, {
    prompt: '准备一期咖啡', includeTitles: true, planId: quote.id, authorizationId: authorized.authorization.id,
  }), /已经使用过/)
  assert.equal(clock.calls, 1)
})

test('a changed prompt, route or long-lived preference rejects the old authorization and asks for a new one', async t => {
  const { studio, clock, ctx } = await setup(t)
  const quoted = await studio.change({ op: 'cost-quote', revision: 0, prompt: '准备一期', includeTitles: false })
  let revision = (await studio.read()).revision
  const authorized = await studio.change({ op: 'cost-authorize', revision, planId: quoted.quote.id, cap: quoted.quote.estimate.creditsMax })
  const base = { prompt: '准备一期', includeTitles: false, planId: quoted.quote.id, authorizationId: authorized.authorization.id }

  await assert.rejects(studio.suggest(ctx, { ...base, prompt: '换一个题目' }), /指令|范围/)
  assert.equal(clock.calls, 0, 'a mismatch is rejected before any model call')

  clock.route = { provider: 'deepseek-official', model: 'deepseek-chat', state: 'ready' }
  await assert.rejects(studio.suggest(ctx, base), /路由已变化/)
  assert.equal(clock.calls, 0)
  clock.route = ROUTE

  revision = (await studio.read()).revision
  await studio.change({ op: 'preference', revision, scope: 'series', key: '咖啡', values: { style: '新风格' } })
  await assert.rejects(studio.suggest(ctx, { ...base, series: '咖啡' }), /偏好|范围/)
  assert.equal(clock.calls, 0)
  // A call that does not use the edited series keeps its original binding and can still run.
  const untouched = await studio.suggest(ctx, base)
  assert.equal(untouched.cost.charged, false)
  assert.equal(clock.calls, 1)

  // A fresh quote after the preference edit is bound to the new merge and can run.
  const again = await studio.change({ op: 'cost-quote', revision: (await studio.read()).revision, prompt: '准备一期', includeTitles: false, series: '咖啡' })
  const fresh = await studio.change({ op: 'cost-authorize', revision: (await studio.read()).revision, planId: again.quote.id, cap: again.quote.estimate.creditsMax })
  const balanceBefore = (await studio.read()).cost.balance
  const result = await studio.suggest(ctx, { prompt: '准备一期', includeTitles: false, series: '咖啡', planId: again.quote.id, authorizationId: fresh.authorization.id })
  assert.equal(clock.calls, 2)
  assert.equal(result.cost.charged, false)
  assert.equal((await studio.read()).cost.balance, balanceBefore - again.quote.estimate.creditsMax)
})

test('under-estimate caps and an insufficient simulated budget require a new confirmation', async t => {
  const { studio, root, clock } = await setup(t)
  const quoted = await studio.change({ op: 'cost-quote', revision: 0, prompt: '准备一期', includeTitles: false })
  const estimate = quoted.quote.estimate
  let revision = (await studio.read()).revision
  await assert.rejects(studio.change({ op: 'cost-authorize', revision, planId: quoted.quote.id, cap: estimate.creditsMax - 1 }), /不得低于估算上限/)
  assert.equal((await studio.read()).cost.plans.find(plan => plan.id === quoted.quote.id).status, 'quoted')

  // Route change after the quote makes even a suitable cap refuse to authorize.
  clock.route = { provider: 'other-provider', model: 'other-model', state: 'ready' }
  await assert.rejects(studio.change({ op: 'cost-authorize', revision, planId: quoted.quote.id, cap: estimate.creditsMax }), /路由已变化/)
  clock.route = ROUTE
  revision = (await studio.read()).revision
  const authorized = await studio.change({ op: 'cost-authorize', revision, planId: quoted.quote.id, cap: estimate.creditsMax })
  assert.equal(authorized.authorization.cap, estimate.creditsMax)

  // A simulated budget below the minimum is a boundary, not a real payment flow.
  const state = await studio.read()
  state.cost.balance = Math.max(0, estimate.creditsMax - 1)
  await studio.writeState(state)
  const low = await studio.change({ op: 'cost-quote', revision: state.revision, prompt: '准备一期', includeTitles: false })
  assert.equal(low.quote.blocked, false)
  await assert.rejects(studio.change({ op: 'cost-authorize', revision: state.revision + 1, planId: low.quote.id, cap: low.quote.estimate.creditsMax }), /模拟预算不足/)
  assert.equal((await studio.read()).cost.plans.find(plan => plan.id === low.quote.id).status, 'quoted')
})

test('an unavailable route is shown as blocked and nothing is authorized or called', async t => {
  const { studio, clock } = await setup(t, { route: { provider: null, model: null, state: 'unselected', reason: '尚未选择场景任务模型，请在“设置 → 场景任务默认模型”中完成配置。' } })
  const quoted = await studio.change({ op: 'cost-quote', revision: 0, prompt: '准备一期', includeTitles: false })
  assert.equal(quoted.quote.blocked, true)
  assert.match(quoted.quote.blockReason, /尚未选择场景任务模型/)
  assert.equal(quoted.quote.route.usable, false)
  await assert.rejects(studio.change({ op: 'cost-authorize', revision: 1, planId: quoted.quote.id, cap: quoted.quote.estimate.creditsMax }), /尚未选择场景任务模型/)
  await assert.rejects(studio.suggest({}, { prompt: '准备一期', includeTitles: false }), /费用确认/)
  assert.equal(clock.calls, 0)

  const missing = await setup(t, { route: { provider: 'deepseek-official', model: 'deepseek-chat', state: 'missing-credential', reason: '未配置 API Key（DEEPSEEK_API_KEY）' } })
  const noKey = await missing.studio.change({ op: 'cost-quote', revision: 0, prompt: '准备一期', includeTitles: false })
  assert.equal(noKey.quote.blocked, true)
  assert.match(noKey.quote.blockReason, /DEEPSEEK_API_KEY/)
})

test('an authorization survives a studio restart, expires on the fake clock, and the simulated balance persists', async t => {
  const { root, studio, clock } = await setup(t)
  const quoted = await studio.change({ op: 'cost-quote', revision: 0, prompt: '准备一期', includeTitles: false })
  const authorized = await studio.change({ op: 'cost-authorize', revision: (await studio.read()).revision, planId: quoted.quote.id, cap: quoted.quote.estimate.creditsMax })

  // Restart: a new Studio instance with the same root and still inside the window.
  const restarted = new Studio(root, {
    now: () => clock.ms, bootId: 'boot-cost-restarted', route: async () => clock.route,
  })
  let handler
  const ctx = { on(_, fn) { handler = fn; return () => {} } }
  restarted.register({ id: 'test', name: 'test' }, {
    request: fn => fn({ workspacePath: root }), signal: new AbortController().signal,
    withAgent: async fn => fn({ id: 'planner', followup() {}, whenIdle() {
      handler({ id: 'planner' }, { type: 'assistant/message', data: { message: { content: '{"ideas":[{"title":"重启用"}]}' } } })
      handler({ id: 'planner' }, { type: 'turn/end', data: { reason: { kind: 'completed' } } })
    } }),
  }, { planner: true, list: () => [] })
  const afterRestart = await restarted.suggest(ctx, { prompt: '准备一期', includeTitles: false, planId: quoted.quote.id, authorizationId: authorized.authorization.id })
  assert.equal(afterRestart.ideas[0].title, '重启用')
  assert.equal(afterRestart.cost.charged, false)
  assert.equal((await restarted.read()).cost.balance, 120 - quoted.quote.estimate.creditsMax)

  // A separate authorization that is still unused expires after the fake clock moves.
  const second = await restarted.change({ op: 'cost-quote', revision: (await restarted.read()).revision, prompt: '第二期', includeTitles: false })
  const secondAuth = await restarted.change({ op: 'cost-authorize', revision: (await restarted.read()).revision, planId: second.quote.id, cap: second.quote.estimate.creditsMax })
  clock.ms += 11 * 60 * 1000
  await assert.rejects(restarted.suggest(ctx, {
    prompt: '第二期', includeTitles: false, planId: second.quote.id, authorizationId: secondAuth.authorization.id,
  }), /过期/)
  assert.equal((await restarted.read()).cost.plans.find(plan => plan.id === second.quote.id).status, 'expired')
})
