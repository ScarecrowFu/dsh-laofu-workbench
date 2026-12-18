// The host holds briefs, links, layered preferences, cost confirmations and
// cross-stage plans. Media, measurements and execution remain with their owner.
// A handoff resolves the selected record again on the host.
import { suggest } from './studio-assistant.mjs'
import { randomUUID } from 'node:crypto'
import { mkdir } from 'node:fs/promises'
import { join } from 'node:path'
import { readJson, writeJsonAtomic, SerialQueue } from '../pack-sdk/store.mjs'
import { normalizePreferences, preferenceOverview, resolveStudioPreferences, normalizePreferenceContext, sanitizePreferenceValues } from './studio-preferences.mjs'
import {
  normalizeCostState, costSummary, expireCostPlans, reservedCost, makeCostPlan, costBindings,
  costMismatch, recordSimulatedSpend, publicCostPlan, normalizeRoute, COST_COVERAGE,
  AUTHORIZATION_TTL_MS, MAX_COST_PLANS,
} from './studio-cost.mjs'
import {
  validateNewPlan, safeHandoffActions, recoverPlanState, currentStep, addPlanEvent,
  requirementLabel, isSafeHandoffAction, TERMINAL_STEP_STATUSES,
} from './studio-plans.mjs'

function clean(value, size = 160) {
  return typeof value === 'string' ? value.trim().slice(0, size) : ''
}

function iso(ms) {
  return new Date(ms).toISOString()
}

/** A target that accepts {handoffId, key} must never create the same thing twice. */
const HANDOFF_UNCERTAIN = '上次交接可能已完成，请在目标核对。这条待确认记录已保留，不会自动重复交接；核对后可在工作室清除它。'

export class Studio {
  /**
   * @param root product data root (studio/index.json lives under it).
   * @param options seam injection for tests and the host:
   *   `now` (fake clock), `bootId` (restart detection), `route` (scene model
   *   route snapshot), `login` (LWB account check), `platformLogin` (optional
   *   read-only platform check; absent = honestly unknown).
   */
  constructor(root, options = {}) {
    this.root = join(root, 'studio')
    this.file = join(this.root, 'index.json')
    this.providers = new Map()
    this.queue = new SerialQueue()
    this.bootId = typeof options.bootId === 'string' && options.bootId ? options.bootId : randomUUID()
    this.now = typeof options.now === 'function' ? options.now : () => Date.now()
    this.routeProvider = typeof options.route === 'function'
      ? options.route
      : async () => ({ provider: null, model: null, state: 'unselected', reason: '尚未接入模型路由信息。' })
    this.loginCheck = typeof options.login === 'function'
      ? options.login
      : async () => ({ state: 'unknown', detail: '尚未接入 LWB 登录检查。' })
    this.platformLoginCheck = typeof options.platformLogin === 'function' ? options.platformLogin : null
    this.recoveredBoot = null
    this.lastTickAt = null
    this.schedulerTimer = null
    this.schedulerIntervalMs = null
  }

  register(manifest, scope, provider) {
    const { id, name } = manifest
    if (this.providers.has(id)) throw new Error('重复的工作室入口')
    const entry = { id, name, scope, provider, request: operation => scope.request(context => {
      scope.signal.throwIfAborted()
      return operation(context)
    }) }
    this.providers.set(id, entry)
    return () => { if (this.providers.get(id) === entry) this.providers.delete(id) }
  }

  async read() {
    let state
    try { state = await readJson(this.file) }
    catch (e) {
      if (e.code !== 'ENOENT') throw e
      state = { schema: 1, revision: 0, briefs: [], profile: {}, links: [] }
    }
    // Older studio files have no pending log / preferences / cost / plans; keep
    // the shape stable without rewriting until the next real change.
    return {
      ...state,
      pendingHandoffs: Array.isArray(state.pendingHandoffs) ? state.pendingHandoffs : [],
      preferences: normalizePreferences(state.preferences),
      cost: normalizeCostState(state.cost),
      plans: Array.isArray(state.plans) ? state.plans : [],
    }
  }

  /** The file is shared by every studio operation; tests may replace this seam to simulate a failed write. */
  async writeState(state) {
    await mkdir(this.root, { recursive: true, mode: 0o700 })
    await writeJsonAtomic(this.file, state)
  }

  /** The handoffs that were started but have neither a link nor a dismissal yet. */
  async pendingHandoffs() {
    return (await this.read()).pendingHandoffs ?? []
  }

  /**
   * First boot-touch recovery. A `running` step becomes `interrupted`; a plan
   * that was armed for another boot is paused. Neither is retried on its own.
   */
  async ensureRecovered() {
    // Recovery is idempotent; time-based cost expiries must also be applied when
    // the same process looks again after the fake clock (or a real wait) moved.
    await this.queue.run('studio', async () => {
      const state = await this.read()
      const nowMs = this.now()
      let changed = recoverPlanState(state, this.bootId, nowMs).changed
      if (expireCostPlans(state.cost, nowMs)) changed = true
      if (changed) { state.revision++; await this.writeState(state) }
      this.recoveredBoot = this.bootId
    })
  }

  async overview() {
    await this.ensureRecovered()
    const state = await this.read()
    const sources = await Promise.all([...this.providers.values()].map(async ({ id, name, provider, request }) => {
      const info = { id, name, actions: Object.entries(provider.actions ?? {}).map(([key, action]) =>
        ({ key, label: action.label, accepts: action.accepts })) }
      try {
        const rows = await request(context => provider.list(context))
        return { ...info, rows }
      } catch (e) {
        return { id, name, rows: [], actions: [], error: e.message }
      }
    }))
    return {
      ...state,
      sources,
      preferenceView: preferenceOverview(state),
      costSummary: costSummary(state.cost, this.now()),
      automation: {
        safeHandoffActions: safeHandoffActions([...this.providers.values()]),
        note: '后台计划只执行检查、提醒和本地准备交接（加入待写稿 / 创建制片项目 / 准备发布草稿）；不发布、不上传、不调用模型、不扣费。',
      },
      planRunner: {
        running: Boolean(this.schedulerTimer),
        lastTickAt: this.lastTickAt,
        intervalMs: this.schedulerIntervalMs,
        note: '后台每约 60 秒检查一次到期步骤；重启后计划会暂停，未开始步骤不会自动执行。',
      },
    }
  }

  /** Read-only merge preview for the preference panel / tests. */
  async resolvePreferences(input = {}) {
    const state = await this.read()
    const resolved = resolveStudioPreferences(state, input)
    return { ...resolved, preferenceView: preferenceOverview(state) }
  }

  async suggest(ctx, input = {}) {
    const provider = [...this.providers.values()].find(item => item.provider.planner)
    if (!provider) throw new Error('请先加载口播创作或测评制片以使用 AI 策划。')
    await this.ensureRecovered()

    // Claim the single-use authorization before reading the prompt payload or
    // calling the model. A second concurrent call sees `in-flight` and refuses.
    const claim = await this.queue.run('studio', async () => {
      const state = await this.read()
      return this.#claimCost(state, input, this.now())
    })

    let result
    try {
      const state = await this.overview()
      const records = [
        ...state.briefs.filter(row => !row.archived).map(row => ({ ...row, type: 'idea', from: 'studio' })),
        ...state.sources.flatMap(source => source.rows.map(row => ({ ...row, from: source.id }))),
      ].sort((a, b) => String(b.updatedAt).localeCompare(String(a.updatedAt)))
      const choices = claim.includeTitles ? records.slice(0, 12).flatMap(row =>
        state.sources.flatMap(target => target.actions.filter(action => action.accepts.includes(row.type)).map(action =>
          ({ title: row.title, status: row.status, id: row.id, version: row.version, from: row.from,
            to: target.id, action: action.key, label: action.label })))) : []
      result = await provider.request(() => suggest(ctx, provider.scope, {
        prompt: claim.prompt, includeTitles: claim.includeTitles, series: claim.context.series,
        platform: claim.context.platform, once: claim.context.once,
      }, choices, state.profile, claim.resolved))
    } catch (error) {
      // A failed model call does not consume the single-use authorization and
      // records no spend. The same confirmation may be retried until it expires.
      await this.queue.run('studio', async () => {
        const state = await this.read()
        const plan = state.cost.plans.find(row => row.id === claim.planId)
        if (plan && plan.status === 'in-flight') {
          plan.status = 'authorized'
          if (plan.authorization) plan.authorization.status = 'active'
          plan.lastError = clean(error?.message, 300)
          plan.updatedAt = iso(this.now())
          state.revision++
          await this.writeState(state)
        }
      }).catch(() => {})
      throw error
    }

    const settlement = await this.queue.run('studio', async () => {
      const state = await this.read()
      const nowMs = this.now()
      const plan = state.cost.plans.find(row => row.id === claim.planId)
      if (!plan || plan.status !== 'in-flight' || plan.authorization?.id !== claim.authorizationId) {
        return { settled: false, charged: false, simulatedSpend: 0, unit: state.cost.unit, note: '费用授权状态在生成期间发生变化，未记录模拟消耗，也未真实扣费。' }
      }
      const spent = recordSimulatedSpend(state.cost, plan, nowMs)
      plan.status = 'consumed'
      plan.authorization.status = 'consumed'
      plan.consumedAt = iso(nowMs)
      plan.updatedAt = iso(nowMs)
      plan.spent = spent.spend
      plan.stopReason = '本次授权已使用；再次生成需重新确认费用。'
      state.revision++
      await this.writeState(state)
      return {
        settled: true,
        charged: false,
        simulatedSpend: spent.spend,
        cap: spent.cap,
        balanceBefore: spent.balanceBefore,
        balanceAfter: spent.balanceAfter,
        unit: state.cost.unit,
        summary: costSummary(state.cost, nowMs),
        note: '已按估算上限记录模拟消耗，未真实扣费；未读取供应商账单。',
      }
    })

    return {
      ...result,
      cost: {
        planId: claim.planId,
        authorizationId: claim.authorizationId,
        route: { provider: claim.route.provider, model: claim.route.model, label: claim.route.label },
        mode: 'simulated',
        charged: false,
        coverage: COST_COVERAGE,
        ...settlement,
      },
    }
  }

  /**
   * Validate the plan/authorization against the request, preferences and route
   * it was bound to, then mark it in-flight. Throws a user-readable reason
   * before any model request happens.
   */
  async #claimCost(state, input, nowMs) {
    const plan = state.cost.plans.find(row => row.id === input?.planId)
    if (!plan) throw new Error('本次还没有费用确认；请先点「AI 策划」确认范围与上限。')
    const authorizationId = typeof input?.authorizationId === 'string' ? input.authorizationId : ''
    const prompt = clean(input?.prompt, 500)
    if (!prompt) throw new Error('先写下你想做的事。')
    const includeTitles = Boolean(input?.includeTitles)
    // Report the most specific reason first: a reused authorization, a route
    // change, a preference change or an edited prompt all need a new quote.
    if (plan.status === 'consumed') throw new Error('这次费用授权已经使用过；每次生成都需要重新确认费用。')
    if (plan.status === 'in-flight') throw new Error('这次费用授权正在使用中，请勿重复提交。')
    if (!authorizationId || plan.authorization?.id !== authorizationId || !['authorized', 'expired'].includes(plan.status)) {
      if (plan.status === 'quoted') throw new Error('请先确认本次费用并授权，再生成方案。')
      if (plan.status === 'expired') throw new Error('这次费用授权已过期，请重新确认费用。')
      throw new Error('本次缺少有效的费用授权；请重新确认本次范围与上限。')
    }
    if (Date.parse(plan.authorization.expiresAt) <= nowMs) throw new Error('这次费用授权已过期，请重新确认费用。')
    const context = normalizePreferenceContext(input)
    const resolved = resolveStudioPreferences(state, context)
    const route = normalizeRoute(await this.routeProvider())
    const current = costBindings({ prompt, includeTitles, context, resolved, route })
    const mismatch = costMismatch(plan, current)
    if (mismatch) throw new Error(mismatch)
    if (!current.route.usable) throw new Error(current.route.reason || current.route.stateLabel || '场景模型路由不可用，请先在设置中选择场景任务模型。')
    if (plan.estimate.creditsMax > plan.authorization.cap) {
      throw new Error(`本次估算上限 ${plan.estimate.creditsMax} 模拟点超过已授权上限 ${plan.authorization.cap}；请重新确认费用上限。`)
    }
    const at = iso(nowMs)
    plan.status = 'in-flight'
    plan.authorization.status = 'in-flight'
    plan.startedAt = at
    plan.updatedAt = at
    state.revision++
    await this.writeState(state)
    return {
      planId: plan.id, authorizationId, prompt, includeTitles, context, resolved,
      route: current.route, estimate: plan.estimate, cap: plan.authorization.cap,
    }
  }

  async #quoteCost(state, input, nowMs) {
    const prompt = clean(input?.prompt, 500)
    if (!prompt) throw new Error('先写下你想做的事，再确认本次费用。')
    const includeTitles = Boolean(input?.includeTitles)
    const context = normalizePreferenceContext(input)
    const resolved = resolveStudioPreferences(state, context)
    const route = await this.routeProvider()
    expireCostPlans(state.cost, nowMs)
    const plan = makeCostPlan({
      prompt, includeTitles, context, resolved, route,
      choiceCount: includeTitles ? 12 : 0, nowMs,
    })
    state.cost.plans.unshift(plan)
    state.cost.plans = state.cost.plans.slice(0, MAX_COST_PLANS)
    return {
      quote: publicCostPlan(plan),
      costSummary: costSummary(state.cost, nowMs),
      preferenceView: preferenceOverview(state),
      coverage: COST_COVERAGE,
    }
  }

  async #authorizeCost(state, input, nowMs) {
    const plan = state.cost.plans.find(row => row.id === input?.planId)
    if (!plan) throw new Error('找不到这次费用确认，请重新点击「AI 策划」。')
    expireCostPlans(state.cost, nowMs)
    const cap = Number(input?.cap)
    if (plan.status === 'authorized' && plan.authorization && plan.authorization.cap === cap && Date.parse(plan.authorization.expiresAt) > nowMs) {
      return { authorization: plan.authorization, quote: publicCostPlan(plan), costSummary: costSummary(state.cost, nowMs) }
    }
    if (plan.status === 'consumed') throw new Error('这次费用授权已经使用过；每次生成都需要重新确认费用。')
    if (plan.status === 'in-flight') throw new Error('这次费用授权正在使用中。')
    if (plan.status === 'expired') throw new Error('这次费用确认已过期，请重新点击「AI 策划」确认。')
    if (plan.status === 'authorized') throw new Error('这次费用确认已授权；如需更改上限，请重新生成费用确认。')
    if (plan.status !== 'quoted') throw new Error('这次费用确认当前不可授权。')
    if (plan.blocked) throw new Error(plan.blockReason || '当前模型路由不可用，无法授权。')
    if (!Number.isSafeInteger(cap)) throw new Error('授权上限必须是整数（模拟点）。')
    if (cap < plan.estimate.creditsMax) throw new Error(`本次估算上限为 ${plan.estimate.creditsMax} 模拟点；上限不得低于估算上限，请把上限设为至少 ${plan.estimate.creditsMax} 后重新确认。`)
    if (cap > plan.cap.max) throw new Error(`单次授权上限最多 ${plan.cap.max} 模拟点。`)

    // A quote is bound to the route and to the merged preferences it showed.
    const context = normalizePreferenceContext(plan.context)
    const resolved = resolveStudioPreferences(state, context)
    const route = normalizeRoute(await this.routeProvider())
    const current = costBindings({ prompt: plan.request.prompt, includeTitles: plan.request.includeTitles, context, resolved, route })
    const mismatch = costMismatch(plan, current)
    if (mismatch) throw new Error(mismatch)
    if (!current.route.usable) throw new Error(current.route.reason || current.route.stateLabel || '场景模型路由不可用，无法授权。')

    const available = state.cost.balance - reservedCost(state.cost, nowMs)
    if (cap > available) throw new Error(`模拟预算不足：可用 ${Math.max(0, available)} 模拟点，本次需预留 ${cap} 模拟点。这是模拟额度，不涉及真实支付；请调低上限或重新确认。`)

    const at = iso(nowMs)
    plan.authorization = {
      id: randomUUID(),
      planId: plan.id,
      planRevision: plan.revision,
      cap,
      grantedAt: at,
      expiresAt: iso(nowMs + AUTHORIZATION_TTL_MS),
      singleUse: true,
      status: 'active',
    }
    plan.status = 'authorized'
    plan.updatedAt = at
    return { authorization: plan.authorization, quote: publicCostPlan(plan), costSummary: costSummary(state.cost, nowMs) }
  }

  #applyPreference(state, input, now) {
    const scope = input?.scope
    if (!['general', 'platform', 'series'].includes(scope)) throw new Error('未知的偏好范围。')
    const remove = input?.remove === true
    if (scope === 'general') {
      if (remove) {
        state.profile = { ...state.profile, audience: '', style: '' }
        state.preferences = { ...state.preferences, general: {}, updatedAt: now }
        return { removed: true, scope }
      }
      const raw = input?.values && typeof input.values === 'object' ? input.values : {}
      const profile = { ...state.profile }
      if (typeof raw.audience === 'string') profile.audience = clean(raw.audience, 300)
      if (typeof raw.style === 'string') profile.style = clean(raw.style, 500)
      state.profile = profile
      const values = sanitizePreferenceValues(raw)
      const { audience: _audience, style: _style, ...rest } = values
      state.preferences = { ...state.preferences, general: rest, updatedAt: now }
      return { saved: true, scope }
    }
    const key = clean(input?.key, scope === 'platform' ? 40 : 80)
    if (!key) throw new Error(scope === 'platform' ? '请选择平台。' : '请填写系列名称。')
    const bucket = scope === 'platform' ? 'platforms' : 'series'
    const layers = { ...state.preferences[bucket] }
    if (remove) {
      delete layers[key]
      state.preferences = { ...state.preferences, [bucket]: layers, updatedAt: now }
      return { removed: true, scope, key }
    }
    const values = sanitizePreferenceValues(input?.values)
    if (!Object.keys(values).length) delete layers[key]
    else layers[key] = values
    state.preferences = { ...state.preferences, [bucket]: layers, updatedAt: now }
    return { saved: true, scope, key }
  }

  /** Validate a handoff step's source against the state it will be executed from. */
  #validatePlanSources(state, plan) {
    for (const step of plan.steps) {
      if (step.action !== 'handoff') continue
      const input = step.input || {}
      const action = this.providers.get(input.to)?.provider?.actions?.[input.action]
      if (!action) throw new Error(`步骤「${step.title}」的目标能力未加载。`)
      if (input.from === 'studio') {
        const row = state.briefs.find(item => item.id === input.id && !item.archived)
        if (!row) throw new Error(`步骤「${step.title}」的来源内容不存在或已归档。`)
        if (row.version !== input.version) throw new Error(`步骤「${step.title}」的来源版本已变更，请重新选择。`)
        if (!action.accepts.includes('idea')) throw new Error(`步骤「${step.title}」的目标动作不接受灵感型内容。`)
      } else {
        const source = this.providers.get(input.from)
        if (!source?.provider?.export) throw new Error(`步骤「${step.title}」的来源能力未加载，无法导出内容。`)
      }
    }
  }

  async #runPlanStep(state, plan, step, evaluation) {
    if (step.action === 'remind') {
      const reminder = clean(step.input?.text, 500) || step.title
      return { kind: 'remind', text: reminder, message: reminder.startsWith('提醒') ? reminder : `提醒：${reminder}` }
    }
    if (step.action === 'check') {
      return { kind: 'check', checks: evaluation.checks, message: '前置条件已满足。' }
    }
    if (step.action === 'handoff') {
      const input = step.input || {}
      // Re-check at execution time: the allowlist is a hard boundary, not only
      // a creation-time form rule. A state edited by hand cannot auto-submit.
      if (!isSafeHandoffAction(input.to, input.action)) throw new Error('该动作不在可后台自动执行的本地准备清单中，已停止。')
      const target = this.providers.get(input.to)
      const action = target?.provider?.actions?.[input.action]
      if (!action || action.handoffIdempotent !== true) throw new Error('目标能力未加载或交接动作不支持幂等重试，已停止。')
      const { result, replayed } = await this.#handoff(state, {
        from: input.from, id: input.id, version: input.version, to: input.to, action: input.action,
        instruction: input.instruction || '',
      }, iso(this.now()))
      return {
        kind: 'handoff', result, replayed,
        message: replayed
          ? `已核对：此前交接已存在（${result?.title || result?.id || '目标'}），未重复创建。`
          : `已在本地创建：${result?.title || result?.id || '目标'}。`,
      }
    }
    throw new Error('未知的计划步骤动作。')
  }

  async #evaluatePreconditions(state, plan, step) {
    const requirements = Array.isArray(step.requires) ? step.requires : []
    const checks = []
    let ok = true
    for (const requirement of requirements) {
      let passed = true
      let detail = ''
      if (requirement === 'login:lwb') {
        let outcome
        try { outcome = await this.loginCheck() } catch (error) { outcome = { state: 'unknown', detail: error?.message || '登录检查失败。' } }
        const loginState = outcome?.state || 'unknown'
        passed = loginState === 'ok'
        detail = loginState === 'ok'
          ? (outcome.detail || 'LWB 账号已登录。')
          : (outcome.detail || (loginState === 'missing' ? '尚未登录 LWB 账号，请到设置中登录。' : '无法确认 LWB 登录状态。'))
      } else if (requirement === 'login:platform') {
        if (this.platformLoginCheck) {
          try {
            const outcome = await this.platformLoginCheck()
            passed = outcome?.state === 'ok'
            detail = outcome?.detail || (passed ? '平台登录正常。' : '平台登录未确认。')
          } catch (error) {
            passed = false
            detail = `平台登录检查失败：${error?.message || '未知错误'}`
          }
        } else {
          passed = false
          detail = '工作室无法自动读取平台登录状态；请到发布页或平台后台手动核对账号后再处理这一步。'
        }
      } else if (requirement.startsWith('budget:')) {
        const need = Number(requirement.slice(7))
        const summary = costSummary(state.cost, this.now())
        passed = summary.available >= need
        detail = passed
          ? `可用模拟预算 ${summary.available} 点（模拟额度，不扣费）。`
          : `可用模拟预算 ${summary.available} 点，少于所需的 ${need} 点。请先处理模拟预算（本功能不发起真实支付）。`
      } else if (requirement.startsWith('service:')) {
        const id = requirement.slice(8)
        passed = this.providers.has(id)
        detail = passed ? `服务 ${id} 已加载。` : `需要先在能力包中加载 ${id}。`
      } else if (requirement === 'model') {
        let route
        try { route = normalizeRoute(await this.routeProvider()) } catch (error) { route = normalizeRoute({ state: 'unverifiable', reason: error?.message }) }
        passed = route.usable
        detail = passed
          ? `场景模型：${route.provider}/${route.model}（${route.stateLabel}）。`
          : (route.reason || `场景模型不可用：${route.stateLabel}。`)
      } else {
        passed = false
        detail = '未知的前置条件。'
      }
      checks.push({ requirement, label: requirementLabel(requirement), ok: passed, detail })
      if (!passed) ok = false
    }
    return { ok, checks }
  }

  /**
   * One scheduler tick. Runs at most one due step per plan, sequentially; a
   * failed step stops its plan and later steps stay pending. Nothing is run
   * after a reboot until the user resumes the paused plan.
   */
  async tick() {
    return this.queue.run('studio', async () => {
      const state = await this.read()
      const nowMs = this.now()
      const now = iso(nowMs)
      let dirty = false
      if (recoverPlanState(state, this.bootId, nowMs).changed) dirty = true
      if (expireCostPlans(state.cost, nowMs)) dirty = true
      this.recoveredBoot = this.bootId
      const results = []

      for (const plan of state.plans) {
        if (!['active', 'blocked'].includes(plan.status)) continue
        if (plan.armedForBoot !== this.bootId) continue
        const step = currentStep(plan)
        if (!step) {
          if (plan.status !== 'completed') {
            plan.status = 'completed'
            plan.stopReason = '全部步骤已完成。'
            plan.updatedAt = now
            addPlanEvent(plan, now, 'completed', '全部步骤已完成。')
            dirty = true
          }
          continue
        }
        if (step.status === 'interrupted' || step.status === 'failed') {
          if (plan.status !== 'blocked') {
            plan.status = 'blocked'
            plan.stopReason = step.error || '当前步骤需要先核对并重试。'
            plan.updatedAt = now
            addPlanEvent(plan, now, 'awaiting-retry', `步骤「${step.title}」需要核对后手动重试，不会自动重跑。`, step.id)
            dirty = true
          }
          continue
        }
        if (step.status === 'blocked' && step.blockCode !== 'PRECONDITION') continue
        const dueMs = Date.parse(step.dueAt || '')
        if (Number.isFinite(dueMs) && dueMs > nowMs) continue

        const evaluation = await this.#evaluatePreconditions(state, plan, step)
        if (!evaluation.ok) {
          const failedChecks = evaluation.checks.filter(check => !check.ok)
          const detail = failedChecks.map(check => `${check.label}：${check.detail}`).join('；')
          const signature = JSON.stringify(evaluation.checks)
          if (step.status !== 'blocked' || step.blockCode !== 'PRECONDITION' || step.blockedSignature !== signature || plan.status !== 'blocked') {
            step.status = 'blocked'
            step.blockCode = 'PRECONDITION'
            step.blockedBy = evaluation.checks
            step.blockedSignature = signature
            step.error = null
            plan.status = 'blocked'
            plan.stopReason = `等待前置条件：${detail}`
            plan.updatedAt = now
            plan.lastTickAt = now
            addPlanEvent(plan, now, 'blocked', `步骤「${step.title}」等待前置条件：${failedChecks.map(check => check.label).join('、')}`, step.id)
            dirty = true
          }
          results.push({ planId: plan.id, planTitle: plan.title, stepId: step.id, stepTitle: step.title, outcome: 'blocked', detail })
          continue
        }

        // Durable claim before the side effect. If the process dies here, the
        // next boot marks this step interrupted and never reruns it by itself.
        plan.status = 'active'
        step.status = 'running'
        step.startedAt = now
        step.attempts = (step.attempts || 0) + 1
        step.error = null
        step.blockCode = null
        step.blockedBy = null
        step.blockedSignature = null
        step.finishedAt = null
        plan.updatedAt = now
        plan.lastTickAt = now
        state.revision++
        await this.writeState(state)
        dirty = false

        let outcome = null
        let failure = null
        try {
          outcome = await this.#runPlanStep(state, plan, step, evaluation)
        } catch (error) {
          failure = error
        }
        const finishedAt = iso(this.now())
        if (failure) {
          step.status = 'failed'
          step.error = clean(failure?.message, 500) || '步骤执行失败。'
          step.finishedAt = finishedAt
          plan.status = 'failed'
          plan.stopReason = `步骤「${step.title}」失败：${step.error}。后续步骤已停止，不会自动重试。`
          plan.updatedAt = finishedAt
          plan.lastTickAt = finishedAt
          addPlanEvent(plan, finishedAt, 'step-failed', `步骤「${step.title}」失败：${step.error}`, step.id)
          results.push({ planId: plan.id, planTitle: plan.title, stepId: step.id, stepTitle: step.title, outcome: 'failed', detail: step.error })
        } else {
          step.status = 'done'
          step.result = outcome
          step.finishedAt = finishedAt
          step.error = null
          const next = currentStep(plan)
          if (!next) {
            plan.status = 'completed'
            plan.stopReason = '全部步骤已完成。'
            addPlanEvent(plan, finishedAt, 'completed', '全部步骤已完成。')
          } else {
            plan.status = 'active'
          }
          plan.updatedAt = finishedAt
          plan.lastTickAt = finishedAt
          addPlanEvent(plan, finishedAt, 'step-done', outcome?.message || `步骤「${step.title}」完成。`, step.id)
          results.push({ planId: plan.id, planTitle: plan.title, stepId: step.id, stepTitle: step.title, outcome: 'done', detail: outcome?.message || '' })
        }
        state.revision++
        await this.writeState(state)
        dirty = false
      }

      if (dirty) { state.revision++; await this.writeState(state) }
      this.lastTickAt = now
      const count = outcome => results.filter(item => item.outcome === outcome).length
      return {
        at: now,
        results,
        ran: count('done'),
        blocked: count('blocked'),
        failed: count('failed'),
        waiting: 0,
        message: results.length
          ? `已检查到期步骤：完成 ${count('done')}，等待条件 ${count('blocked')}，失败 ${count('failed')}。`
          : '已检查：没有到期的可执行步骤。',
      }
    })
  }

  startScheduler({ intervalMs = 60_000 } = {}) {
    if (this.schedulerTimer) return () => {}
    const interval = Number.isFinite(intervalMs) && intervalMs >= 1000 ? intervalMs : 60_000
    this.schedulerIntervalMs = interval
    const run = () => { void this.tick().catch(() => {}) }
    void this.tick().catch(() => {})
    const timer = setInterval(run, interval)
    timer.unref?.()
    this.schedulerTimer = timer
    return () => {
      clearInterval(timer)
      if (this.schedulerTimer === timer) { this.schedulerTimer = null; this.schedulerIntervalMs = null }
    }
  }

  async #handoff(state, input, now) {
    const target = this.providers.get(input.to)
    const actions = target?.provider.actions
    if (!actions || !Object.hasOwn(actions, input.action)) throw new Error('请先加载目标能力。')
    const action = actions[input.action]
    const from = this.providers.get(input.from)
    const instruction = clean(input.instruction, 500)
    const key = JSON.stringify([input.from, input.id, input.version, input.to, input.action, instruction])
    // Fail closed before even asking the source again: a target that cannot
    // deduplicate a handoff must not be called twice for this key.
    if (state.pendingHandoffs.some(row => row.key === key) && action.handoffIdempotent !== true) throw new Error(HANDOFF_UNCERTAIN)
    const read = async () => {
      if (input.from !== 'studio') {
        if (!from?.provider.export) throw new Error('来源已卸载，请重新加载。')
        return from.request(context => from.provider.export(context, input.id, input.version))
      }
      const row = state.briefs.find(item => item.id === input.id && !item.archived)
      if (!row) return null
      // Series preferences flow into the legacy profile fields the spoken
      // handoff already carries, so the target pack needs no knowledge of the
      // studio's preference store.
      const merged = resolveStudioPreferences(state, { series: row.series || '' })
      const profile = { ...state.profile }
      if (merged.values.audience) profile.audience = merged.values.audience
      if (merged.values.style) profile.style = merged.values.style
      return { ...row, type: 'idea', profile }
    }
    const artifact = await read()
    if (!artifact || artifact.version !== input.version || !action.accepts.includes(artifact.type)) {
      throw new Error('来源已变更或不适用，请刷新后重新选择。')
    }
    const existing = state.links.find(link => link.key === key)
    if (existing) return { result: existing.result, replayed: true }

    // Persist the intent before calling the target. The handoffId is the
    // idempotency key the receiver keeps on its own record, so a crash
    // between receive and the link write can be retried without creating a
    // second task/project. The pending write deliberately leaves revision
    // alone: the success path still bumps it exactly once, as before.
    let pending = state.pendingHandoffs.find(row => row.key === key)
    if (!pending) {
      pending = {
        key, handoffId: randomUUID(), from: input.from, id: input.id, version: artifact.version,
        to: input.to, action: input.action, label: action.label, instruction,
        createdAt: now, updatedAt: now, attempts: 0,
      }
      state.pendingHandoffs.unshift(pending)
      await this.writeState(state)
    }
    const handoffId = pending.handoffId
    let result
    try {
      result = await target.request(context => action.receive(context, artifact, instruction, { handoffId, key }))
    } catch (error) {
      // Keep the pending record; record the last failure only as best
      // effort, because the durable pending record is what matters.
      const current = state.pendingHandoffs.find(row => row.handoffId === handoffId)
      if (current) {
        current.attempts = (current.attempts ?? 0) + 1
        current.lastError = clean(error?.message, 300)
        current.updatedAt = iso(this.now())
        await this.writeState(state).catch(() => {})
      }
      throw error
    }
    state.pendingHandoffs = state.pendingHandoffs.filter(row => row.key !== key && row.handoffId !== handoffId)
    state.links.unshift({ key, from: input.from, id: input.id, to: input.to, at: now, label: action.label, result })
    return { result, replayed: false }
  }

  async change(input) {
    return this.queue.run('studio', async () => {
      const state = await this.read()
      const nowMs = this.now()
      const now = iso(nowMs)
      let recovered = false
      if (recoverPlanState(state, this.bootId, nowMs).changed) recovered = true
      if (expireCostPlans(state.cost, nowMs)) recovered = true
      this.recoveredBoot = this.bootId
      if (recovered) { state.revision++; await this.writeState(state) }
      if (input?.revision !== state.revision) throw new Error('工作室有新内容，请刷新后重试。')
      const { op } = input
      let result
      if (op === 'profile') {
        state.profile = { name: clean(input.name, 60), audience: clean(input.audience, 300), style: clean(input.style, 500) }
      } else if (op === 'brief') {
        const title = clean(input.title)
        if (!title) throw new Error('先写下内容标题或想法。')
        const current = input.id && state.briefs.find(row => row.id === input.id)
        if (input.id && !current) throw new Error('找不到这条内容。')
        const row = { title, day: clean(input.day, 10), series: clean(input.series, 80), note: clean(input.note, 4000), updatedAt: now }
        if (current) Object.assign(current, row, { version: current.version + 1 })
        else state.briefs.unshift({ ...row, id: randomUUID(), version: 1 })
      } else if (op === 'plan') {
        if (!Array.isArray(input.ideas) || !input.ideas.length || input.ideas.length > 7) throw new Error('请选择 1 至 7 条内容。')
        const ideas = input.ideas.map(item => {
          const title = clean(item.title)
          if (!title) throw new Error('内容标题不能为空。')
          return { id: randomUUID(), version: 1, title, series: clean(item.series, 80), note: clean(item.note, 4000),
            day: clean(item.day, 10), updatedAt: now }
        })
        state.briefs.unshift(...ideas)
      } else if (op === 'archive') {
        const row = state.briefs.find(item => item.id === input.id)
        if (!row) throw new Error('找不到这条内容。')
        row.archived = !row.archived
      } else if (op === 'preference') {
        result = this.#applyPreference(state, input, now)
      } else if (op === 'cost-quote') {
        result = await this.#quoteCost(state, input, nowMs)
      } else if (op === 'cost-authorize') {
        result = await this.#authorizeCost(state, input, nowMs)
      } else if (op === 'plan-create') {
        const plan = validateNewPlan(input, {
          nowMs, bootId: this.bootId,
          safeHandoffActions: safeHandoffActions([...this.providers.values()]),
        })
        this.#validatePlanSources(state, plan)
        if (state.plans.length >= 24) throw new Error('后台计划最多保留 24 条，请先移除已完成或已取消的计划。')
        state.plans.unshift(plan)
        result = { plan }
      } else if (op === 'plan-pause') {
        const plan = state.plans.find(item => item.id === input.id)
        if (!plan) throw new Error('找不到这条计划。')
        if (!['active', 'blocked'].includes(plan.status)) throw new Error('当前计划状态不能暂停。')
        plan.status = 'paused'
        plan.stopReason = '已手动暂停：不会执行任何步骤，点击「继续计划」后才恢复。'
        plan.updatedAt = now
        addPlanEvent(plan, now, 'paused', '已手动暂停。')
        result = { paused: true, plan }
      } else if (op === 'plan-resume') {
        const plan = state.plans.find(item => item.id === input.id)
        if (!plan) throw new Error('找不到这条计划。')
        if (!['paused', 'blocked'].includes(plan.status)) throw new Error('当前计划不需要继续。')
        const step = currentStep(plan)
        if (step && ['failed', 'interrupted'].includes(step.status)) throw new Error('当前步骤曾中断或失败，请先核对并「重试此步」，不会自动重跑。')
        plan.status = 'active'
        plan.armedForBoot = this.bootId
        plan.stopReason = ''
        plan.updatedAt = now
        addPlanEvent(plan, now, 'resumed', '已确认继续计划；到期且前置条件满足时才会执行下一步。')
        result = { resumed: true, plan }
      } else if (op === 'plan-retry-step') {
        const plan = state.plans.find(item => item.id === input.id)
        if (!plan) throw new Error('找不到这条计划。')
        const step = currentStep(plan)
        if (!step) throw new Error('这条计划没有待重试的步骤。')
        if (!['failed', 'interrupted'].includes(step.status)) throw new Error('只有失败或中断待核对的当前步骤才需要手动重试。')
        step.status = 'pending'
        step.error = null
        step.blockCode = null
        step.blockedBy = null
        step.blockedSignature = null
        step.startedAt = null
        step.finishedAt = null
        plan.status = 'active'
        plan.armedForBoot = this.bootId
        plan.stopReason = ''
        plan.updatedAt = now
        addPlanEvent(plan, now, 'retry-step', `已确认核对并重试步骤「${step.title}」。`, step.id)
        result = { retried: true, plan }
      } else if (op === 'plan-cancel') {
        const plan = state.plans.find(item => item.id === input.id)
        if (!plan) throw new Error('找不到这条计划。')
        if (['completed', 'cancelled'].includes(plan.status)) throw new Error('这条计划已经结束。')
        plan.status = 'cancelled'
        plan.stopReason = '已取消：未开始的步骤不会执行。'
        plan.updatedAt = now
        for (const step of plan.steps) {
          if (['pending', 'blocked', 'interrupted', 'running'].includes(step.status)) step.status = 'cancelled'
        }
        addPlanEvent(plan, now, 'cancelled', '计划已取消，未开始的步骤不会执行。')
        result = { cancelled: true, plan }
      } else if (op === 'plan-remove') {
        const index = state.plans.findIndex(item => item.id === input.id)
        if (index === -1) throw new Error('找不到这条计划。')
        const plan = state.plans[index]
        if (!['completed', 'cancelled'].includes(plan.status)) throw new Error('只有已完成或已取消的计划可以移除。')
        state.plans.splice(index, 1)
        result = { removed: true, id: plan.id }
      } else if (op === 'handoff') {
        const handed = await this.#handoff(state, input, now)
        if (handed.replayed) return handed.result
        result = handed.result
      } else if (op === 'handoff-dismiss') {
        const key = typeof input.key === 'string' ? input.key : ''
        const handoffId = typeof input.handoffId === 'string' ? input.handoffId : ''
        if (!key && !handoffId) throw new Error('请指定要清除的待确认交接。')
        const index = state.pendingHandoffs.findIndex(row => (key && row.key === key) || (handoffId && row.handoffId === handoffId))
        if (index === -1) throw new Error('没有找到这条待确认交接。')
        const [removed] = state.pendingHandoffs.splice(index, 1)
        result = { dismissed: true, key: removed.key, handoffId: removed.handoffId }
      } else throw new Error('未知的工作室操作。')
      state.revision++
      await this.writeState(state)
      return result ?? { saved: true }
    })
  }
}
