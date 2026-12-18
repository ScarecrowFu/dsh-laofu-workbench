// Cross-stage studio plans: persisted steps with a due time, preconditions and
// a conservative background tick.
//
// A plan may only run actions that are local preparation. Publishing, uploads,
// billing and model calls are deliberately absent from this vocabulary: the
// only executable handoff targets are the three idempotent "prepare a local
// draft/project" actions listed below. Everything else is a check or a reminder.
import { randomUUID } from 'node:crypto'

export const PLAN_KINDS = Object.freeze({ week: '一周计划', 'cross-stage': '跨阶段计划' })

export const PLAN_STATUS_LABELS = Object.freeze({
  active: '等待执行',
  paused: '已暂停',
  blocked: '等待前置条件',
  failed: '已停止',
  completed: '已完成',
  cancelled: '已取消',
})

export const STEP_STATUS_LABELS = Object.freeze({
  pending: '未开始',
  running: '执行中',
  done: '已完成',
  blocked: '已阻塞',
  failed: '失败',
  interrupted: '中断待核对',
  cancelled: '已取消',
  skipped: '已跳过',
})

export const STEP_ACTION_LABELS = Object.freeze({
  check: '检查条件',
  remind: '提醒',
  handoff: '本地准备交接',
})

/**
 * The only actions the background tick may call on its own.
 *
 * Each one only creates a local project/draft in the target pack and is
 * handoff-idempotent; none of them uploads, publishes, calls a model or spends
 * money. The list is an allowlist, not a convention: a new action never becomes
 * automatable by being registered.
 */
export const SAFE_HANDOFF_ACTIONS = Object.freeze({
  'spoken-video': Object.freeze(['write']),
  'review-film': Object.freeze(['produce']),
  'auto-publish': Object.freeze(['prepare']),
})

export const MAX_PLAN_STEPS = 12
export const MAX_PLAN_EVENTS = 24
export const TERMINAL_STEP_STATUSES = Object.freeze(['done', 'cancelled', 'skipped'])
export const MAX_BUDGET_REQUIREMENT = 1000

function text(value, max = 200) {
  return typeof value === 'string' ? value.trim().slice(0, max) : ''
}

function iso(ms) {
  return new Date(ms).toISOString()
}

export function isSafeHandoffAction(to, action) {
  return Boolean(to && action && Array.isArray(SAFE_HANDOFF_ACTIONS[to]) && SAFE_HANDOFF_ACTIONS[to].includes(action))
}

/** List what the currently loaded providers expose as safe background handoffs. */
export function safeHandoffActions(providers) {
  const out = []
  for (const entry of providers || []) {
    const allowed = SAFE_HANDOFF_ACTIONS[entry?.id]
    if (!allowed) continue
    for (const action of allowed) {
      const definition = entry.provider?.actions?.[action]
      if (!definition || definition.handoffIdempotent !== true) continue
      // Manuscript bodies are never handed to the background runner: the
      // creator must confirm the final text before it can leave the studio.
      if (Array.isArray(definition.accepts) && definition.accepts.includes('script')) continue
      out.push({
        to: entry.id,
        packName: entry.name || entry.id,
        action,
        label: definition.label || action,
        accepts: Array.isArray(definition.accepts) ? [...definition.accepts] : [],
      })
    }
  }
  return out
}

export function requirementLabel(requirement) {
  if (requirement === 'model') return '场景模型可用'
  if (requirement === 'login:lwb') return 'LWB 账号已登录'
  if (requirement === 'login:platform') return '平台登录（工作室无法自动读取）'
  if (requirement?.startsWith('budget:')) return `模拟预算 ≥ ${Number(requirement.slice(7)) || 0} 点`
  if (requirement?.startsWith('service:')) return `服务 ${requirement.slice(8)} 已加载`
  return String(requirement)
}

export function normalizePlanRequirements(list, { handoffTo = '' } = {}) {
  const out = []
  for (const raw of Array.isArray(list) ? list : []) {
    const requirement = typeof raw === 'string' ? raw.trim() : ''
    if (!requirement) continue
    if (requirement === 'model' || requirement === 'login:lwb' || requirement === 'login:platform') {
      out.push(requirement)
      continue
    }
    if (/^budget:\d+$/u.test(requirement)) {
      const amount = Number(requirement.slice(7))
      if (!Number.isSafeInteger(amount) || amount < 1 || amount > MAX_BUDGET_REQUIREMENT) throw new Error('模拟预算前置条件必须是 1 至 1000 之间的整数。')
      out.push(`budget:${amount}`)
      continue
    }
    if (/^service:[a-z0-9][a-z0-9-]{0,40}$/u.test(requirement)) {
      out.push(requirement)
      continue
    }
    throw new Error(`未知的前置条件：${requirement}`)
  }
  if (handoffTo) out.push(`service:${handoffTo}`)
  return [...new Set(out)]
}

export function addPlanEvent(plan, at, kind, message, stepId = null) {
  if (!Array.isArray(plan.events)) plan.events = []
  plan.events.unshift({ at, kind, message, ...(stepId ? { stepId } : {}) })
  plan.events = plan.events.slice(0, MAX_PLAN_EVENTS)
}

/**
 * Validate and normalise a new plan. `safeHandoffActions` is what the host
 * currently offers; a handoff may only name one of those (loaded, idempotent,
 * allowlisted) actions.
 */
export function validateNewPlan(input, { nowMs = Date.now(), bootId = '', safeHandoffActions: available = [] } = {}) {
  const title = text(input?.title, 120)
  if (!title) throw new Error('先写下计划名称。')
  const kind = input?.kind === 'cross-stage' ? 'cross-stage' : 'week'
  const rawSteps = Array.isArray(input?.steps) ? input.steps : []
  if (!rawSteps.length) throw new Error('计划至少需要一步。')
  if (rawSteps.length > MAX_PLAN_STEPS) throw new Error(`计划最多 ${MAX_PLAN_STEPS} 步。`)
  const at = iso(nowMs)
  const steps = rawSteps.map((item, index) => {
    const label = `第 ${index + 1} 步`
    const stepTitle = text(item?.title, 120)
    if (!stepTitle) throw new Error(`${label}需要标题。`)
    const action = item?.action
    if (!Object.hasOwn(STEP_ACTION_LABELS, action)) throw new Error(`${label}的动作无效。`)
    const dueMs = Date.parse(typeof item?.dueAt === 'string' ? item.dueAt : '')
    if (!Number.isFinite(dueMs)) throw new Error(`${label}需要有效的到期时间。`)
    let inputValues = {}
    let handoffTo = ''
    if (action === 'handoff') {
      const raw = item.input && typeof item.input === 'object' ? item.input : {}
      const from = text(raw.from, 80)
      const id = text(raw.id, 160)
      const to = text(raw.to, 80)
      const actionKey = text(raw.action, 40)
      const version = raw.version
      if (!from || !id) throw new Error(`${label}需要选择要交接的来源内容。`)
      if (typeof version !== 'number' && typeof version !== 'string') throw new Error(`${label}缺少来源版本。`)
      if (!isSafeHandoffAction(to, actionKey)) {
        throw new Error(`${label}的动作不在可后台自动执行的本地准备清单中（仅限加入待写稿、创建制片项目、准备发布草稿）。`)
      }
      if (!available.some(entry => entry.to === to && entry.action === actionKey)) {
        throw new Error(`${label}的目标能力尚未加载或动作不可用，请先加载能力包。`)
      }
      handoffTo = to
      inputValues = { from, id, version, to, action: actionKey, instruction: text(raw.instruction, 500) }
    } else if (action === 'remind') {
      inputValues = { text: text(item?.input?.text, 500) }
    }
    const requires = normalizePlanRequirements(item?.requires, { handoffTo })
    return {
      id: randomUUID(),
      title: stepTitle,
      action,
      dueAt: iso(dueMs),
      requires,
      input: inputValues,
      status: 'pending',
      attempts: 0,
      createdAt: at,
      startedAt: null,
      finishedAt: null,
      error: null,
      blockCode: null,
      blockedBy: null,
      result: null,
    }
  })
  return {
    id: randomUUID(),
    kind,
    title,
    revision: 1,
    status: 'active',
    armedForBoot: bootId,
    createdAt: at,
    updatedAt: at,
    lastTickAt: null,
    stopReason: '',
    steps,
    events: [{ at, kind: 'created', message: `已创建${PLAN_KINDS[kind]}「${title}」，共 ${steps.length} 步。` }],
  }
}

export function currentStep(plan) {
  return (plan?.steps || []).find(step => !TERMINAL_STEP_STATUSES.includes(step.status)) || null
}

/**
 * Called once per host boot before a tick / read. Nothing that was in flight
 * may resume on its own:
 *   - a `running` step becomes `interrupted` and its plan is paused;
 *   - an armed plan from another boot is paused, so not-started steps wait for
 *     an explicit resume after the user has looked at the state.
 */
export function recoverPlanState(state, bootId, nowMs = Date.now()) {
  const at = iso(nowMs)
  const paused = []
  const interrupted = []
  let changed = false
  for (const plan of Array.isArray(state?.plans) ? state.plans : []) {
    if (!plan || typeof plan !== 'object' || !Array.isArray(plan.steps)) continue
    for (const step of plan.steps) {
      if (step.status !== 'running') continue
      step.status = 'interrupted'
      step.error = '主机在这步执行中中断，结果未确认；不会自动重跑。请先核对目标是否已创建，再手动「重试此步」。'
      step.finishedAt = at
      if (['active', 'blocked', 'paused'].includes(plan.status)) {
        plan.status = 'paused'
        plan.stopReason = '上一步在主机重启时中断，结果未确认；请核对后手动「重试此步」。'
      }
      plan.updatedAt = at
      addPlanEvent(plan, at, 'interrupted-on-restart', `步骤「${step.title}」在主机重启时中断，未自动重跑。`, step.id)
      interrupted.push({ planId: plan.id, stepId: step.id })
      changed = true
    }
    if (['active', 'blocked'].includes(plan.status) && plan.armedForBoot !== bootId) {
      plan.status = 'paused'
      plan.stopReason = '主机重启后已暂停：未开始的步骤不会自动执行，请核对后点击「继续计划」。'
      plan.updatedAt = at
      addPlanEvent(plan, at, 'paused-on-restart', '主机重启，计划已暂停。')
      paused.push(plan.id)
      changed = true
    }
  }
  return { changed, paused, interrupted }
}
