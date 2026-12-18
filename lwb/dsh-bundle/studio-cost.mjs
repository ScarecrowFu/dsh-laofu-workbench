// Cost confirmation for the one studio entry that calls a scene model.
//
// This module never talks to a payment provider and never reads an account
// balance for charging. The "balance" is a local simulated budget: it exists to
// make the boundary of one authorized model call visible (scope, route,
// estimated upper bound, cap) and to make route changes / over-budget requests
// require a fresh confirmation. Every record says `charged: false`.
import { randomUUID } from 'node:crypto'
import { digestOf } from './studio-canonical.mjs'

export const COST_UNIT = '模拟点'
export const COST_MODE = 'simulated'
export const DEFAULT_SIMULATED_BALANCE = 120
export const MAX_COST_CAP = 40
export const QUOTE_TTL_MS = 10 * 60 * 1000
export const AUTHORIZATION_TTL_MS = 10 * 60 * 1000
export const MAX_COST_PLANS = 12
export const MAX_COST_LEDGER = 40
export const MAX_SUGGEST_IDEAS = 7
export const MAX_TITLED_CHOICES = 12

/** What this gate does and does not cover. Shown with the quote, not only in docs. */
export const COST_COVERAGE = Object.freeze({
  covered: Object.freeze([
    '工作室「AI 策划」的一次场景模型调用：确认范围、路由与模拟上限后才调用',
  ]),
  uncovered: Object.freeze([
    '口播写稿/配音/媒体生成、测评制片、发布适配等能力包内的模型调用（由各包自己的入口与模型配置决定）',
    'LWB 账号积分、会员购买与任何真实支付（本功能不发起支付、不调用扣费，也不会真实扣费）',
    '平台上传、排期、发布与回执操作（不在本计划内，仍需在对应页面另行确认）',
    '后台计划的 check / remind / handoff 只是本地检查与本地准备，不调用模型、不产生费用',
  ]),
})

export const ROUTE_STATE_LABELS = Object.freeze({
  ready: '凭据已就绪',
  'missing-credential': '未配置凭据',
  unverifiable: '凭据状态无法确认',
  'not-applicable': '由账号或设备认证',
  unselected: '尚未选择场景模型',
})

function text(value, max = 300) {
  return typeof value === 'string' ? value.trim().slice(0, max) : ''
}

function iso(ms) {
  return new Date(ms).toISOString()
}

export function normalizeCostState(raw) {
  const source = raw && typeof raw === 'object' ? raw : {}
  const balance = Number.isFinite(source.balance) && source.balance >= 0
    ? Math.min(100000, Math.floor(source.balance))
    : DEFAULT_SIMULATED_BALANCE
  return {
    schema: 1,
    mode: COST_MODE,
    unit: COST_UNIT,
    balance,
    plans: Array.isArray(source.plans) ? source.plans.filter(plan => plan && typeof plan === 'object' && typeof plan.id === 'string').slice(0, MAX_COST_PLANS) : [],
    ledger: Array.isArray(source.ledger) ? source.ledger.filter(row => row && typeof row === 'object').slice(0, MAX_COST_LEDGER) : [],
  }
}

/**
 * Snapshot the route a scene call would actually use. `provider/model/ref` is
 * what an authorization binds to: switching provider or model (or the declared
 * credential reference) invalidates it and asks for a new confirmation.
 */
export function normalizeRoute(route) {
  const raw = route && typeof route === 'object' ? route : {}
  const provider = text(raw.provider, 160)
  const model = text(raw.model, 160)
  const ref = text(raw.ref, 160)
  const state = text(raw.state, 40) || (provider ? 'unverifiable' : 'unselected')
  const reason = text(raw.reason, 300) || ''
  const usable = Boolean(provider && model) && state !== 'missing-credential' && state !== 'unselected'
  return {
    provider,
    model,
    ref: ref || null,
    state,
    stateLabel: ROUTE_STATE_LABELS[state] || state,
    reason: reason || null,
    usable,
    label: provider === 'lwb' ? 'LWB 场景模型' : provider || '未选择',
    billingParty: !provider
      ? '未选择计费路由'
      : provider === 'lwb'
        ? 'LWB 账号（按 LWB 场景服务积分规则计费）'
        : `模型服务商 ${provider}${ref ? `（凭据 ${ref}）` : ''}`,
    digest: digestOf({ provider, model, ref }),
  }
}

/**
 * A deliberately coarse upper bound, in "模拟点". It is computed from what is
 * sent and the maximum number of ideas the planner may return — not from a
 * provider price list and not from real usage.
 */
export function estimateSuggestionCost({ prompt = '', includeTitles = false, choiceCount = 0, preferenceChars = 0 } = {}) {
  const sentChars = String(prompt).length + Number(preferenceChars || 0) + (includeTitles ? Math.min(MAX_TITLED_CHOICES, Math.max(0, Number(choiceCount) || 0)) * 90 : 0)
  const inputTokensMax = Math.ceil(sentChars / 2) + 900
  const outputTokensMax = 1200 + 420 * MAX_SUGGEST_IDEAS + (includeTitles ? 400 : 0)
  const creditsMin = 1
  const creditsMax = Math.max(1, Math.ceil((inputTokensMax + outputTokensMax) / 1000))
  return {
    unit: COST_UNIT,
    creditsMin,
    creditsMax,
    inputTokensMax,
    outputTokensMax,
    basis: '按本次发送文字量与最多 7 条建议的粗略上限估算（1 模拟点 ≈ 1000 tokens）；不是供应商账单，也不是实际用量。',
  }
}

export function reservedCost(cost, nowMs = Date.now()) {
  let reserved = 0
  for (const plan of cost?.plans || []) {
    if (plan.status !== 'authorized' && plan.status !== 'in-flight') continue
    const expiresAt = Date.parse(plan.authorization?.expiresAt || '')
    if (plan.status === 'authorized' && Number.isFinite(expiresAt) && expiresAt <= nowMs) continue
    reserved += Math.max(0, Number(plan.authorization?.cap) || 0)
  }
  return reserved
}

export function costSummary(cost, nowMs = Date.now()) {
  const normalized = normalizeCostState(cost)
  const reserved = reservedCost(normalized, nowMs)
  return {
    mode: COST_MODE,
    simulated: true,
    charged: false,
    unit: COST_UNIT,
    balance: normalized.balance,
    reserved,
    available: normalized.balance - reserved,
    note: '模拟预算只用于演示费用边界：不对应真实余额，不发起支付，不扣费。实际模型费用由模型路由/账号服务按其规则结算。',
  }
}

/** Expire stale quotes and authorizations. Mutates `cost`; returns whether it changed. */
export function expireCostPlans(cost, nowMs = Date.now()) {
  let changed = false
  for (const plan of cost?.plans || []) {
    if (plan.status === 'quoted' && Number.isFinite(Date.parse(plan.expiresAt || '')) && Date.parse(plan.expiresAt) <= nowMs) {
      plan.status = 'expired'
      plan.stopReason = '费用确认已过期，请重新确认本次范围与上限。'
      changed = true
    } else if (plan.status === 'authorized' && Number.isFinite(Date.parse(plan.authorization?.expiresAt || '')) && Date.parse(plan.authorization.expiresAt) <= nowMs) {
      plan.status = 'expired'
      if (plan.authorization) plan.authorization.status = 'expired'
      plan.stopReason = '授权已过期，请重新确认费用。'
      changed = true
    }
  }
  return changed
}

export function makeCostPlan({ prompt, includeTitles, context, resolved, route, choiceCount = 0, nowMs = Date.now() }) {
  const routeSnapshot = normalizeRoute(route)
  const preferenceDigest = resolved.digest
  const requestDigest = digestOf({
    prompt,
    includeTitles: Boolean(includeTitles),
    context,
    preferenceDigest,
    routeDigest: routeSnapshot.digest,
  })
  const estimate = estimateSuggestionCost({
    prompt,
    includeTitles,
    choiceCount,
    preferenceChars: JSON.stringify(resolved.values || {}).length + JSON.stringify(resolved.sources || {}).length,
  })
  const blockedReason = routeSnapshot.usable ? '' : (routeSnapshot.reason || routeSnapshot.stateLabel || '当前模型路由不可用，请先在设置中选择场景任务模型。')
  return {
    id: randomUUID(),
    kind: 'studio-suggest',
    revision: 1,
    status: 'quoted',
    createdAt: iso(nowMs),
    updatedAt: iso(nowMs),
    expiresAt: iso(nowMs + QUOTE_TTL_MS),
    request: { prompt, includeTitles: Boolean(includeTitles) },
    context,
    preferenceDigest,
    requestDigest,
    route: routeSnapshot,
    scope: {
      prompt,
      promptChars: String(prompt).length,
      includeTitles: Boolean(includeTitles),
      choicesSent: includeTitles ? Math.min(MAX_TITLED_CHOICES, Math.max(0, Number(choiceCount) || 0)) : 0,
      preferenceValues: resolved.values || {},
      preferenceSources: resolved.sources || {},
      context: { series: context.series, platform: context.platform, once: context.once },
    },
    estimate,
    cap: { min: estimate.creditsMax, max: MAX_COST_CAP, default: estimate.creditsMax, unit: COST_UNIT },
    authorization: null,
    blocked: !routeSnapshot.usable,
    blockReason: blockedReason,
    stopReason: '',
  }
}

/** Recompute the three bindings an authorization is checked against. */
export function costBindings({ prompt, includeTitles, context, resolved, route }) {
  const routeSnapshot = normalizeRoute(route)
  return {
    prompt,
    includeTitles: Boolean(includeTitles),
    context,
    preferenceDigest: resolved.digest,
    routeDigest: routeSnapshot.digest,
    requestDigest: digestOf({
      prompt,
      includeTitles: Boolean(includeTitles),
      context,
      preferenceDigest: resolved.digest,
      routeDigest: routeSnapshot.digest,
    }),
    route: routeSnapshot,
  }
}

/**
 * Explain, in the user's terms, why a confirmation no longer matches what is
 * about to be sent. Returns null when all bindings still hold.
 */
export function costMismatch(plan, current) {
  if (!plan) return '找不到这次费用确认，请重新生成费用确认。'
  if (plan.requestDigest === current.requestDigest) return null
  if (plan.route && current.route && plan.route.digest !== current.route.digest) {
    const before = `${plan.route.provider || '未选择'}/${plan.route.model || '未选择'}`
    const after = `${current.route.provider || '未选择'}/${current.route.model || '未选择'}`
    return `场景模型路由已变化（${before} → ${after}），原确认不再适用，请重新确认本次范围与上限。`
  }
  if (plan.preferenceDigest !== current.preferenceDigest) {
    return '长期偏好或本次范围已变化，与原费用确认不一致，请重新确认后再生成。'
  }
  if (plan.request.prompt !== current.prompt || plan.request.includeTitles !== current.includeTitles || JSON.stringify(plan.context) !== JSON.stringify(current.context)) {
    return '本次指令或范围与确认费用时不同，请重新确认费用后再生成。'
  }
  return '本次费用确认与当前请求不一致，请重新确认后再生成。'
}

/** Add one simulated-spend row. Never calls a payment or account API. */
export function recordSimulatedSpend(cost, plan, nowMs = Date.now()) {
  const spend = Math.max(0, Number(plan.estimate?.creditsMax) || 0)
  const cap = Math.max(0, Number(plan.authorization?.cap) || 0)
  if (spend > cap) throw new Error('本次估算上限超过已授权上限，不能自动结算；请重新确认费用。')
  if (spend > cost.balance) throw new Error('模拟预算不足，不能完成本次模拟结算；请重新确认费用。')
  const before = cost.balance
  cost.balance = before - spend
  const at = iso(nowMs)
  cost.ledger.unshift({
    id: randomUUID(),
    at,
    kind: 'simulated-spend',
    amount: spend,
    unit: COST_UNIT,
    planId: plan.id,
    authorizationId: plan.authorization?.id || null,
    provider: plan.route?.provider || '',
    model: plan.route?.model || '',
    cap,
    charged: false,
    note: '按估算上限记录的模拟消耗，未连接支付、未真实扣费。',
  })
  cost.ledger = cost.ledger.slice(0, MAX_COST_LEDGER)
  return { spend, cap, balanceBefore: before, balanceAfter: cost.balance, charged: false }
}

export function publicCostPlan(plan) {
  if (!plan || typeof plan !== 'object') return null
  return JSON.parse(JSON.stringify(plan))
}
