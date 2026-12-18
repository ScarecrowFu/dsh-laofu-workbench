// The host holds briefs, links, layered preferences, cost confirmations and
// cross-stage plans. Media, measurements and execution remain with their owner.
// A handoff resolves the selected record again on the host.
import { suggest } from './studio-assistant.mjs'
import { randomUUID } from 'node:crypto'
import { mkdir } from 'node:fs/promises'
import { join } from 'node:path'
import { readJson, writeJsonAtomic, SerialQueue } from '../pack-sdk/store.mjs'
import { normalizePreferences, preferenceOverview, resolveStudioPreferences, normalizePreferenceContext, sanitizePreferenceValues, studioPreferenceSnapshot } from './studio-preferences.mjs'
import {
  normalizeCostState, costSummary, expireCostPlans, reservedCost, makeCostPlan, costBindings,
  costMismatch, recordSimulatedSpend, publicCostPlan, normalizeRoute, COST_COVERAGE,
  AUTHORIZATION_TTL_MS, MAX_COST_PLANS,
} from './studio-cost.mjs'
import {
  validateNewPlan, safeHandoffActions, recoverPlanState, currentStep, addPlanEvent,
  requirementLabel, isSafeHandoffAction, TERMINAL_STEP_STATUSES,
} from './studio-plans.mjs'
import {
  CREATOR_MAX, LIBRARY_IMPORT_MAX, normalizeCreators, normalizeActiveCreatorId,
  makeCreator, updateCreator, normalizeLibrary, prepareHistorySources, analyzeHistory,
  composeCreatorStyle, mergeCreatorSuggestions, LIBRARY_SUGGESTION_MAX,
} from './studio-library.mjs'

function clean(value, size = 160) {
  return typeof value === 'string' ? value.trim().slice(0, size) : ''
}

/**
 * A studio record with a non-empty manuscript body is a script, not an idea.
 * Keeping this in one place stops planning, plan validation and handoff from
 * disagreeing about the same stored row.
 */
function workType(row) {
  return typeof row?.scriptText === 'string' && row.scriptText.trim() ? 'script' : 'idea'
}

function iso(ms) {
  return new Date(ms).toISOString()
}

/** A target that accepts {handoffId, key} must never create the same thing twice. */
const HANDOFF_UNCERTAIN = '上次交接可能已完成，请在目标核对。这条待确认记录已保留，不会自动重复交接；核对后可在工作室清除它。'

/**
 * One merged handoff carries 1..20 finished evaluations. The limit is the same
 * one the source packs enforce, so the host refuses an oversized selection
 * before it asks any pack to read files.
 */
const EXPERIMENT_SET_LIMIT = 20
/** A selection may reference at most this many recordings in total. */
const EXPERIMENT_SET_MEDIA_LIMIT = 100
const MEDIA_PATH_LIMIT = 500

/**
 * A conversation excerpt is a draft work: the creator selected it by hand, and
 * the full text is kept byte-for-byte. These limits refuse an oversized save
 * instead of truncating the creator's own words.
 */
const CONVERSATION_MATERIAL_TITLE_LIMIT = 120
const CONVERSATION_MATERIAL_ITEM_LIMIT = 8
const CONVERSATION_MATERIAL_ITEM_CHARS = 12000
const CONVERSATION_MATERIAL_TOTAL_CHARS = 24000

/**
 * The smallest immutable destination a work may carry: which local creator
 * wrote it and which platform accounts that creator expects. Cookies, browser
 * profiles and verification records never enter this snapshot; a platform's
 * real logged-in identity is still read back by the publishing pack.
 *
 * A channel without an expected name is not a usable target. Dropping it here
 * keeps "no credential" and "no expectation" out of the handoff instead of
 * letting an empty string later stand in for an account.
 */
const TARGET_CHANNEL_MAX = 8
const TARGET_CHANNEL_PLATFORM_MAX = 40
const TARGET_CHANNEL_EXPECTED_MAX = 120

function creatorTarget(creator) {
  if (!creator?.id) return null
  const seen = new Set()
  const channels = []
  for (const channel of Array.isArray(creator.channels) ? creator.channels : []) {
    const platform = clean(channel?.platform, TARGET_CHANNEL_PLATFORM_MAX).toLowerCase()
    const expected = clean(channel?.expected, TARGET_CHANNEL_EXPECTED_MAX)
    if (!platform || !expected) continue
    const key = `${platform}\u0000${expected}`
    if (seen.has(key)) continue
    seen.add(key)
    channels.push({ platform, expected })
    if (channels.length >= TARGET_CHANNEL_MAX) break
  }
  return {
    schema: 1,
    creator: { id: clean(creator.id, 60), name: clean(creator.name, 60) },
    channels,
  }
}

/** Identity of a snapshot; origin/source versions are not part of who the target is. */
function targetSignature(target) {
  if (!target) return null
  return JSON.stringify([target.creator?.id || '', target.creator?.name || '', target.channels || []])
}

/** The same snapshot, bound to the handoff that is being sent right now. */
function targetForHandoff(target, from, id, version) {
  if (!target) return null
  const source = { from, id, version }
  // `origin` is where the creator was first captured; `source` is the item this
  // particular handoff starts from. Both are versions, never account secrets.
  return { ...target, origin: target.origin || source, source }
}

function uniqueTarget(list, message) {
  const unique = new Map()
  for (const target of list) {
    const snapshot = target?.schema === 1 ? target : null
    const signature = snapshot ? targetSignature(snapshot) : 'none'
    if (!unique.has(signature)) unique.set(signature, snapshot)
  }
  if (unique.size > 1) throw new Error(message)
  return [...unique.values()][0]
}

/**
 * Follow the recorded source relation backwards. A project or episode the
 * studio handed off keeps one link; that link is the only trustworthy place to
 * learn which creator it belongs to. Several inbound targets are a conflict,
 * not something to resolve by title or by whichever account is active now.
 */
function resolveInheritedTarget(state, from, id) {
  return uniqueTarget(
    state.links.filter(link => link.to === from && link.result?.id === id).map(link => link.target),
    '这个作品关联了多个不同的创作账号，无法确定发布目标；请从原作品重新交接，不会自行猜测。',
  )
}

/**
 * A work may be handed to more than one pack. The first handoff froze its
 * destination; later handoffs of the same work must keep that snapshot even if
 * someone edited the creator account in between.
 */
function resolveCarriedTarget(state, from, id) {
  const inherited = resolveInheritedTarget(state, from, id)
  const previous = uniqueTarget(
    state.links.filter(link => link.from === from && link.id === id && link.target).map(link => link.target),
    '这个作品此前已交给不同的创作账号，无法确定目标；请从原作品重新交接，不会自行猜测。',
  )
  if (inherited && previous && targetSignature(inherited) !== targetSignature(previous)) {
    throw new Error('这个作品关联了多个不同的创作账号，无法确定发布目标；请从原作品重新交接，不会自行猜测。')
  }
  return inherited || previous || null
}

function resolveInheritedTargets(state, from, ids) {
  const found = []
  for (const id of ids) {
    const target = resolveCarriedTarget(state, from, id)
    if (target) found.push(target)
  }
  if (!found.length) return null
  const unique = new Map(found.map(target => [targetSignature(target), target]))
  if (unique.size > 1) {
    throw new Error('所选作品来自多个不同的创作账号，无法确定发布目标；请只选择同一账号的作品，不会自行猜测。')
  }
  return [...unique.values()][0]
}

/**
 * The per-platform writing preferences a publish handoff should carry.
 *
 * Provenance is the work's frozen target origin, not the current page: the
 * studio work id points back to the row that supplied the creator and series.
 * Series is read only when the work explicitly saved one; a missing series is
 * left empty rather than guessed from the title. Values are the settings at
 * this handoff, resolved per platform by `resolveStudioPreferences`.
 */
function publishPreferenceSnapshot(state, destination, now) {
  const origin = destination?.origin
  if (origin?.from !== 'studio' || !origin.id) return null
  const platforms = []
  for (const channel of Array.isArray(destination.channels) ? destination.channels : []) {
    const platform = clean(channel?.platform, 40).toLowerCase()
    if (platform && !platforms.includes(platform)) platforms.push(platform)
  }
  if (!platforms.length) return null
  // An archived work still owns its series: archiving is not a reason to
  // resolve the publish snapshot from another layer. A missing record stays
  // empty rather than guessing a series from the title.
  const row = state.briefs.find(item => item.id === origin.id) || null
  const creatorId = clean(destination.creator?.id, 60)
  const creator = creatorId ? state.creators.find(item => item.id === creatorId) || null : null
  return studioPreferenceSnapshot(state, {
    platforms,
    series: clean(row?.series, 80),
    account: creatorId ? {
      id: creatorId,
      name: clean(creator?.name || destination.creator?.name, 60),
      audience: creator?.audience || '',
      style: creator?.style || '',
    } : null,
    capturedAt: now,
    work: { id: origin.id, version: origin.version },
  })
}

/**
 * A recorded artifact is addressed by a `/`-separated path relative to its
 * run. Absolute paths, drive letters, backslashes and traversal never cross
 * the host: the target must not be able to name a file elsewhere on disk.
 */
function relativeMediaPath(value) {
  if (typeof value !== 'string') return false
  const path = value.trim()
  if (!path || path.length > MEDIA_PATH_LIMIT) return false
  if (path.includes('\0') || path.includes('\\')) return false
  if (path.startsWith('/') || /^[A-Za-z]:/u.test(path)) return false
  return path.split('/').every(part => part && part !== '.' && part !== '..')
}

function absolutePath(value) {
  return typeof value !== 'string' || value.startsWith('/') || value.startsWith('\\') || /^[A-Za-z]:[\\/]/u.test(value)
}

/** The page's selection is a request; the ids, versions and media are bounded here. */
function normalizeExperimentSelection(items) {
  if (!Array.isArray(items) || !items.length || items.length > EXPERIMENT_SET_LIMIT) {
    throw new Error(`合并制片需选择 1 至 ${EXPERIMENT_SET_LIMIT} 道已结束的测评。`)
  }
  const seen = new Set()
  let mediaCount = 0
  const selection = items.map((row, index) => {
    if (!row || typeof row !== 'object') throw new Error(`第 ${index + 1} 道测评缺少任务信息。`)
    const id = typeof row.id === 'string' ? row.id.trim() : ''
    if (!id || id.length > 200) throw new Error(`第 ${index + 1} 道测评缺少任务编号。`)
    if (seen.has(id)) throw new Error('同一道测评不能重复加入同一期制片。')
    seen.add(id)
    if (row.version === undefined || row.version === null || row.version === '') {
      throw new Error(`第 ${index + 1} 道测评缺少版本，请刷新后重新选择。`)
    }
    if (!['string', 'number'].includes(typeof row.version) || String(row.version).length > 200) {
      throw new Error(`第 ${index + 1} 道测评的版本无效。`)
    }
    const media = normalizeExperimentMedia(row.media, index)
    mediaCount += media.length
    if (mediaCount > EXPERIMENT_SET_MEDIA_LIMIT) {
      throw new Error(`一次最多附加 ${EXPERIMENT_SET_MEDIA_LIMIT} 段已登记的视频。`)
    }
    return { id, version: row.version, media }
  })
  return selection
}

function normalizeExperimentMedia(value, index) {
  if (value === undefined || value === null) return []
  if (!Array.isArray(value)) throw new Error(`第 ${index + 1} 道测评的视频选择无效。`)
  if (value.length > EXPERIMENT_SET_MEDIA_LIMIT) {
    throw new Error(`一次最多附加 ${EXPERIMENT_SET_MEDIA_LIMIT} 段已登记的视频。`)
  }
  const seen = new Set()
  return value.map(entry => {
    const runId = typeof entry?.runId === 'string' ? entry.runId.trim() : ''
    if (!runId || runId.length > 200) throw new Error(`第 ${index + 1} 道测评的视频缺少运行编号。`)
    if (!relativeMediaPath(entry?.path)) throw new Error('视频只能使用已登记产物的相对路径。')
    const key = `${runId}\0${entry.path}`
    if (seen.has(key)) throw new Error('同一段视频不能重复附加到一期制片。')
    seen.add(key)
    return { runId, path: entry.path }
  })
}

/**
 * The browser sends exactly what the creator selected: answer excerpts and
 * text they picked from disk. The host bounds that payload, keeps its order and
 * source, and refuses anything oversized rather than changing the words.
 */
function normalizeConversationMaterial(value) {
  if (!Array.isArray(value) || !value.length) {
    throw new Error('先选择至少一段回答或一个文本附件，再保存作品。')
  }
  if (value.length > CONVERSATION_MATERIAL_ITEM_LIMIT) {
    throw new Error(`一次最多保存 ${CONVERSATION_MATERIAL_ITEM_LIMIT} 项材料；未保存。`)
  }
  const seen = new Set()
  let totalChars = 0
  let sessionIdOfMaterial = ''
  const items = value.map((row, index) => {
    const kind = row?.kind
    if (kind !== 'answer' && kind !== 'file') {
      throw new Error(`第 ${index + 1} 项材料类型无效；未保存。`)
    }
    if (typeof row.text !== 'string' || !row.text.trim()) {
      throw new Error(`第 ${index + 1} 项没有可保存的文字；未保存。`)
    }
    if (row.text.length > CONVERSATION_MATERIAL_ITEM_CHARS) {
      throw new Error(`第 ${index + 1} 项内容 ${row.text.length} 字，超过 ${CONVERSATION_MATERIAL_ITEM_CHARS} 字上限；未保存，也不会截断。`)
    }
    totalChars += row.text.length
    if (totalChars > CONVERSATION_MATERIAL_TOTAL_CHARS) {
      throw new Error(`全部材料共 ${totalChars} 字，超过 ${CONVERSATION_MATERIAL_TOTAL_CHARS} 字上限；未保存，也不会截断。`)
    }
    let source
    let key
    if (kind === 'answer') {
      const sessionId = clean(row.source?.sessionId, 200)
      if (!sessionId) throw new Error(`第 ${index + 1} 段回答缺少来源对话；未保存。`)
      if (!sessionIdOfMaterial) sessionIdOfMaterial = sessionId
      else if (sessionId !== sessionIdOfMaterial) {
        throw new Error('同一件作品只能来自同一个对话；未保存，也不会自动合并其他会话。')
      }
      const sessionTitle = clean(row.source?.sessionTitle, 200)
      const messageId = clean(row.source?.messageId, 200)
      source = { sessionId, ...(sessionTitle ? { sessionTitle } : {}), ...(messageId ? { messageId } : {}) }
      key = `answer\0${sessionId}\0${row.text}`
    } else {
      const name = clean(row.source?.name, 240)
      if (!/\.(?:txt|md)$/iu.test(name)) {
        throw new Error(`第 ${index + 1} 个附件不是 .txt 或 .md 文本文件；未保存。`)
      }
      source = { name }
      key = `file\0${name}\0${row.text}`
    }
    if (seen.has(key)) throw new Error(`第 ${index + 1} 项与前面的材料重复；请只保留一项。`)
    seen.add(key)
    return { kind, text: row.text, source }
  })
  return { items, totalChars }
}

/** A short, honest provenance line for the work row; the full text stays in `material`. */
function conversationMaterialNote(items, totalChars) {
  const answers = items.filter(item => item.kind === 'answer').length
  const files = items.length - answers
  const titles = [...new Set(items
    .filter(item => item.kind === 'answer' && item.source.sessionTitle)
    .map(item => item.source.sessionTitle))]
  const origin = titles.length ? `来自对话「${titles.join('」「')}」` : '来自对话'
  return `${origin}：${answers} 段回答${files ? `、${files} 个文本附件` : ''}，共 ${items.length} 项、${totalChars} 字；尚未定稿。`
}

function mediaKey(row) {
  return `${row?.taskId}\0${row?.runId}\0${row?.path}`
}

/**
 * Independently check what the source actually exported against the page's
 * selection. The returned experiments must be the selected tasks in the
 * selected order, each at the selected version, and a recording may only be a
 * run artifact that the creator explicitly checked.
 */
function verifyExperimentSet(value, selection) {
  if (!value || typeof value !== 'object') throw new Error('来源没有返回合并测评内容。')
  if (value.type !== 'experiment-set') throw new Error('来源返回的内容不是合并测评。')
  const title = typeof value.title === 'string' ? value.title.trim().slice(0, 120) : ''
  if (!title) throw new Error('来源没有给出这期制片的标题。')
  if (!Array.isArray(value.experiments) || value.experiments.length !== selection.length) {
    throw new Error('来源返回的测评数量与已选择的不一致，已停止交接。')
  }
  const byId = new Map()
  const experiments = value.experiments.map((experiment, index) => {
    const chosen = selection[index]
    if (!experiment || typeof experiment !== 'object') throw new Error(`来源返回的第 ${index + 1} 道测评无效。`)
    if (experiment.id !== chosen.id) throw new Error('来源返回的测评与已选择的顺序不一致，已停止交接。')
    if (String(experiment.version) !== String(chosen.version)) {
      throw new Error(`第 ${index + 1} 道测评已有更新，请刷新后重新选择。`)
    }
    if (!Array.isArray(experiment.runs) || !experiment.runs.length) {
      throw new Error(`第 ${index + 1} 道测评没有运行记录。`)
    }
    const runIds = new Set()
    for (const run of experiment.runs) {
      if (!run || typeof run !== 'object') throw new Error(`第 ${index + 1} 道测评的运行记录无效。`)
      if (typeof run.id !== 'string' || !run.id) throw new Error(`第 ${index + 1} 道测评缺少运行编号。`)
      if (runIds.has(run.id)) throw new Error('来源返回了重复的运行记录，已停止交接。')
      runIds.add(run.id)
      if (run.status === 'running' || run.status === 'queued') {
        throw new Error(`第 ${index + 1} 道测评还没有结束，请等运行完成后再合并制片。`)
      }
      if (!Array.isArray(run.artifacts) || run.artifacts.some(path => absolutePath(path))) {
        throw new Error('来源返回了绝对路径产物；交接已停止，未导入任何素材。')
      }
    }
    byId.set(chosen.id, experiment)
    return experiment
  })

  const requested = selection.flatMap(item => item.media.map(media => ({
    taskId: item.id, runId: media.runId, path: media.path,
  })))
  if (!Array.isArray(value.media)) throw new Error('来源没有返回视频清单。')
  if (value.media.length !== requested.length) throw new Error('来源返回的视频与已勾选的不一致，已停止交接。')
  const remaining = new Map(requested.map(entry => [mediaKey(entry), entry]))
  const media = value.media.map(entry => {
    if (!entry || typeof entry !== 'object') throw new Error('来源返回的视频条目无效。')
    const taskId = typeof entry.taskId === 'string' ? entry.taskId : ''
    const runId = typeof entry.runId === 'string' ? entry.runId : ''
    const wanted = remaining.get(mediaKey({ taskId, runId, path: entry.path }))
    if (!wanted) throw new Error('来源返回了未勾选或无关的视频，已停止交接。')
    remaining.delete(mediaKey(wanted))
    const experiment = byId.get(taskId)
    const run = experiment?.runs.find(item => item.id === runId)
    if (!run) throw new Error('来源返回的视频不属于所选测评的运行。')
    if (!run.artifacts.includes(entry.path)) {
      throw new Error('视频不是这次运行登记过的产物，不能当作录屏。')
    }
    if (!Number.isSafeInteger(entry.bytes) || entry.bytes < 0) throw new Error('视频大小无效，已停止交接。')
    if (typeof entry.sha256 !== 'string' || !/^[a-f0-9]{64}$/iu.test(entry.sha256)) {
      throw new Error('视频内容摘要无效，已停止交接。')
    }
    if (typeof entry.open !== 'function') throw new Error('来源没有提供只读视频流，已停止交接。')
    return { taskId, runId, path: entry.path, bytes: entry.bytes, sha256: entry.sha256, open: entry.open }
  })
  if (remaining.size) throw new Error('来源没有返回全部已勾选的视频，已停止交接。')
  return { title, experiments, media }
}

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
    /*
     * AI planning used to require at least one loaded capability pack. The
     * studio has its own scene model and a restricted, tool-less Session, so a
     * host can supply that route here and the entry works before any pack is
     * loaded. The callback owns the Session lifecycle; the studio still owns
     * the cost confirmation that runs before it.
     */
    this.hostPlanner = typeof options.planner === 'function' ? options.planner : null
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
    // Older studio files have no pending log / preferences / cost / plans /
    // creator accounts / history learning; keep the shape stable without
    // rewriting until the next real change.
    const creators = normalizeCreators(state.creators)
    return {
      ...state,
      pendingHandoffs: Array.isArray(state.pendingHandoffs) ? state.pendingHandoffs : [],
      preferences: normalizePreferences(state.preferences),
      cost: normalizeCostState(state.cost),
      plans: Array.isArray(state.plans) ? state.plans : [],
      creators,
      activeCreatorId: normalizeActiveCreatorId(state.activeCreatorId, creators),
      library: normalizeLibrary(state.library, creators),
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
    // A loaded planner keeps its own workspace, tools and model route. With no
    // pack loaded, the host's tool-less scene Session is the whole composition
    // - so a configured scene model can still plan locally.
    if (!provider && !this.hostPlanner) {
      throw new Error('请先加载口播创作或测评制片，或在“设置 → 场景任务默认模型”中完成配置后使用 AI 策划。')
    }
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
        ...state.briefs.filter(row => !row.archived).map(row => ({ ...row, type: workType(row), from: 'studio' })),
        ...state.sources.flatMap(source => source.rows.map(row => ({ ...row, from: source.id }))),
      ].sort((a, b) => String(b.updatedAt).localeCompare(String(a.updatedAt)))
      const choices = claim.includeTitles ? records.slice(0, 12).flatMap(row =>
        state.sources.flatMap(target => target.actions.filter(action => action.accepts.includes(row.type)).map(action =>
          ({ title: row.title, status: row.status, id: row.id, version: row.version, from: row.from,
            // An imported manuscript must pass the editor's explicit “已定稿”
            // step. The client turns this candidate into that editor instead
            // of a direct handoff.
            requiresFinalization: row.from === 'studio' && row.type === 'script',
            to: target.id, action: action.key, label: action.label })))) : []
      const request = {
        prompt: claim.prompt, includeTitles: claim.includeTitles, series: claim.context.series,
        platform: claim.context.platform, once: claim.context.once,
      }
      result = provider
        ? await provider.request(() => suggest(ctx, provider.scope, request, choices, state.profile, claim.resolved))
        : await this.hostPlanner(ctx, request, choices, state.profile, claim.resolved)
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
        const type = workType(row)
        if (!action.accepts.includes(type)) {
          throw new Error(`步骤「${step.title}」的目标动作不接受${type === 'script' ? '稿件' : '灵感'}型内容。`)
        }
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
      // A manuscript body is never sent out by the background runner. Even if
      // a state file was edited by hand, the body needs an explicit manual
      // confirmation before it can leave the studio.
      if (Array.isArray(action.accepts) && action.accepts.includes('script')) {
        throw new Error('稿件正文不能由后台计划自动外发；请手动确认后进入配音。')
      }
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
    // A multi-experiment handoff is a distinct, manual-only operation. Plans
    // never build `items`, so this branch cannot be reached by the background
    // runner; a hand-edited plan has its step input rebuilt without them.
    if (Array.isArray(input?.items)) return this.#handoffMany(state, input, now)
    const targetProvider = this.providers.get(input.to)
    const actions = targetProvider?.provider.actions
    if (!actions || !Object.hasOwn(actions, input.action)) throw new Error('请先加载目标能力。')
    const action = actions[input.action]
    const from = this.providers.get(input.from)
    const instruction = clean(input.instruction, 500)
    // The base key names the source and request only. A destination snapshot is
    // added to the stored key, but replay/dedupe always looks the base up: once
    // a target has been frozen for a work, editing its creator later must not
    // create a second project or silently re-attribute the first one.
    const baseKey = JSON.stringify([input.from, input.id, input.version, input.to, input.action, instruction])
    const sameBase = row => row.baseKey ? row.baseKey === baseKey : row.key === baseKey
    const existing = state.links.find(sameBase)
    let pending = state.pendingHandoffs.find(sameBase)
    // A finished handoff still validates the source bytes on replay, but it
    // never re-resolves who owns the work: the recorded snapshot is the target.
    let destination = existing ? existing.target ?? null : (pending ? pending.target ?? null : null)
    if (!existing && !pending) {
      // The work may already carry a frozen target from an earlier handoff.
      // Reuse it before looking at the creator again, so editing the account
      // cannot retroactively move an old work to another set of platforms.
      destination = resolveCarriedTarget(state, input.from, input.id)
      if (!destination && input.from === 'studio') {
        const row = state.briefs.find(item => item.id === input.id && !item.archived)
        const creator = row?.creatorId ? state.creators.find(item => item.id === row.creatorId) : null
        destination = creatorTarget(creator)
      }
      destination = targetForHandoff(destination, input.from, input.id, input.version)
    }
    const key = JSON.stringify([
      input.from, input.id, input.version, input.to, input.action, instruction,
      ...(destination ? [targetSignature(destination)] : []),
    ])
    // Fail closed before even asking the source again: a target that cannot
    // deduplicate a handoff must not be called twice for this base key.
    if (pending && action.handoffIdempotent !== true) throw new Error(HANDOFF_UNCERTAIN)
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
      // The account a work was created under supplies the writing identity.
      // Older works without a creatorId are never silently attributed to
      // whichever account happens to be active now.
      const creator = row.creatorId ? state.creators.find(item => item.id === row.creatorId) : null
      // Account-level values are the general layer for this work. An explicit
      // series/platform/one-off preference is more specific, so it must win;
      // the account only fills fields that layer does not set.
      const profile = { ...state.profile }
      if (creator) {
        if (creator.name) profile.name = creator.name
        if (creator.audience) profile.audience = creator.audience
        if (creator.style) profile.style = creator.style
      }
      for (const key of ['audience', 'style']) {
        const layer = merged.sources[key]?.layer
        if (merged.values[key] && layer && layer !== 'general') profile[key] = merged.values[key]
      }
      const type = workType(row)
      return {
        ...row, type, profile,
        ...(creator ? {
          creator: {
            id: creator.id, name: creator.name, audience: creator.audience, style: creator.style,
            channels: creator.channels.map(channel => ({ platform: channel.platform, expected: channel.expected })),
          },
        } : {}),
      }
    }
    const artifact = await read()
    if (!artifact || artifact.version !== input.version || !action.accepts.includes(artifact.type)) {
      throw new Error('来源已变更或不适用，请刷新后重新选择。')
    }
    if (existing) return { result: existing.result, replayed: true }
    // Only a handoff that carries a finished video can be a publish handoff.
    // Its preference snapshot is frozen with the pending record, so a retry
    // after settings changed still sends what the creator saw the first time.
    const publishLike = Array.isArray(action.accepts) && action.accepts.includes('video')
    let preferenceSnapshot = null
    if (publishLike && destination) {
      preferenceSnapshot = pending && Object.hasOwn(pending, 'preferences')
        ? pending.preferences
        : publishPreferenceSnapshot(state, destination, now)
      if (pending && !Object.hasOwn(pending, 'preferences')) pending.preferences = preferenceSnapshot
    }
    // The host is the authority on which creator produced the source; a pack's
    // export cannot substitute another destination or its own preference copy.
    const material = {
      ...artifact,
      ...(destination ? { target: destination } : {}),
      ...(publishLike ? { preferences: preferenceSnapshot || null } : {}),
    }

    // Persist the intent before calling the target. The handoffId is the
    // idempotency key the receiver keeps on its own record, so a crash
    // between receive and the link write can be retried without creating a
    // second task/project. The pending write deliberately leaves revision
    // alone: the success path still bumps it exactly once, as before.
    if (!pending) {
      pending = {
        baseKey, key, handoffId: randomUUID(), from: input.from, id: input.id, version: artifact.version,
        to: input.to, action: input.action, label: action.label, instruction,
        ...(destination ? { target: destination } : {}),
        ...(publishLike ? { preferences: preferenceSnapshot } : {}),
        createdAt: now, updatedAt: now, attempts: 0,
      }
      state.pendingHandoffs.unshift(pending)
      await this.writeState(state)
    }
    const handoffId = pending.handoffId
    let result
    try {
      result = await targetProvider.request(context => action.receive(context, material, instruction, { handoffId, key }))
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
    state.links.unshift({
      baseKey, key, from: input.from, id: input.id, to: input.to, at: now, label: action.label, result,
      ...(destination ? { target: destination } : {}),
    })
    return { result, replayed: false }
  }

  /**
   * One handoff carrying several finished evaluations into one target project.
   *
   * The source's `exportMany` runs inside the source scope; the target's
   * `receive` is consumed inside that same scope, so the recordings exist only
   * for the duration of the call. Nothing here stores a stream, an answer or an
   * absolute path: the durable pending link keeps only the selection, and the
   * idempotency key also carries every selected video's content fingerprint.
   */
  async #handoffMany(state, input, now) {
    const targetProvider = this.providers.get(input.to)
    const actions = targetProvider?.provider.actions
    if (!actions || !Object.hasOwn(actions, input.action)) throw new Error('请先加载目标能力。')
    const action = actions[input.action]
    const from = this.providers.get(input.from)
    if (!from?.provider?.exportMany) throw new Error('来源能力未加载，或来源能力不支持合并测评。')
    if (!Array.isArray(action.accepts) || !action.accepts.includes('experiment-set')) {
      throw new Error('目标动作不接受合并测评，请加载测评制片能力后再试。')
    }
    const selection = normalizeExperimentSelection(input.items)
    if (input.id !== selection[0].id || String(input.version) !== String(selection[0].version)) {
      throw new Error('交接的主任务与所选第一道测评不一致，请刷新后重新选择。')
    }
    const instruction = clean(input.instruction, 500)
    const items = selection.map(item => ({
      id: item.id,
      version: item.version,
      media: item.media.map(media => ({ runId: media.runId, path: media.path })),
    }))
    const inheritedTarget = () => resolveInheritedTargets(state, input.from, selection.map(item => item.id))
    let outcome = null

    await from.request(async context => {
      // The visible list is re-read here: a selection is only a request, and
      // the target's action must still match the current source versions.
      if (typeof from.provider.list === 'function') {
        const rows = await from.provider.list(context)
        const byId = new Map((Array.isArray(rows) ? rows : []).map(row => [row?.id, row]))
        for (const item of selection) {
          const row = byId.get(item.id)
          if (!row) throw new Error('所选测评不在来源能力中，请刷新后重新选择。')
          if (String(row.version) !== String(item.version)) throw new Error('所选测评已有更新，请刷新后重新选择。')
          if (row.type === 'running') throw new Error('所选测评还没有结束，请等运行完成后再合并制片。')
        }
      }

      const artifact = await from.provider.exportMany(context, items)
      const prepared = verifyExperimentSet(artifact, selection)

      // The base key binds the source, action, ordered selection and versions,
      // and the content fingerprint of every recording. A re-encoded or
      // replaced file is therefore a new handoff, while an unchanged retry
      // reuses the durable pending record and the target's handoffId. The
      // destination snapshot is appended only to the stored key; a work that
      // already has a pending/link keeps that snapshot even if its creator was
      // edited afterwards.
      const fingerprints = new Map(prepared.media.map(entry => [mediaKey(entry), entry.sha256]))
      const baseKey = JSON.stringify([
        input.from, 'handoff', input.to, input.action,
        selection.map(item => [item.id, item.version]),
        selection.flatMap(item => item.media.map(media => [
          item.id, media.runId, media.path, fingerprints.get(mediaKey({ taskId: item.id, runId: media.runId, path: media.path })),
        ])),
      ])
      const sameBase = row => row.baseKey ? row.baseKey === baseKey : row.key === baseKey

      const existing = state.links.find(sameBase)
      if (existing) { outcome = { result: existing.result, replayed: true }; return }
      let pending = state.pendingHandoffs.find(sameBase)
      if (pending && action.handoffIdempotent !== true) throw new Error(HANDOFF_UNCERTAIN)
      const destination = pending
        ? pending.target ?? null
        : targetForHandoff(inheritedTarget(), input.from, selection[0].id, selection[0].version)
      const key = JSON.stringify([
        input.from, 'handoff', input.to, input.action,
        selection.map(item => [item.id, item.version]),
        selection.flatMap(item => item.media.map(media => [
          item.id, media.runId, media.path, fingerprints.get(mediaKey({ taskId: item.id, runId: media.runId, path: media.path })),
        ])),
        ...(destination ? [targetSignature(destination)] : []),
      ])

      if (!pending) {
        pending = {
          baseKey, key, handoffId: randomUUID(), from: input.from, id: selection[0].id, version: selection[0].version,
          to: input.to, action: input.action, label: action.label, instruction, items,
          ...(destination ? { target: destination } : {}),
          createdAt: now, updatedAt: now, attempts: 0,
        }
        state.pendingHandoffs.unshift(pending)
        await this.writeState(state)
      }
      const handoffId = pending.handoffId
      let result
      try {
        // `items` is included because the target re-checks every recording
        // against the selection it was shown. Streams and answers live only in
        // this call. The target request stays nested inside the source request.
        const material = {
          type: 'experiment-set', title: prepared.title, items, experiments: prepared.experiments, media: prepared.media,
          ...(destination ? { target: destination } : {}),
        }
        result = await targetProvider.request(targetContext => action.receive(targetContext, material, instruction, { handoffId, key }))
      } catch (error) {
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
      // All source ids and versions stay on the single link record. The studio
      // home groups by the first source, so one project is shown once; every
      // other source can still find its destination through `sources`.
      state.links.unshift({
        baseKey, key, from: input.from, id: selection[0].id, version: selection[0].version,
        to: input.to, at: now, label: action.label, result,
        sources: selection.map(item => ({ from: input.from, id: item.id, version: item.version })),
        media: prepared.media.map(entry => ({
          taskId: entry.taskId, runId: entry.runId, path: entry.path, bytes: entry.bytes, sha256: entry.sha256,
        })),
        ...(destination ? { target: destination } : {}),
      })
      outcome = { result, replayed: false }
    })

    if (!outcome) throw new Error('来源在交接过程中被中断，请重试。')
    return outcome
  }

  /**
   * Creator accounts and history learning are local-only. The browser sends
   * text from files the user explicitly picked; this method never reads a
   * path and never persists the original text.
   */
  #applyCreatorLibrary(state, op, input, now) {
    const creatorIndex = id => state.creators.findIndex(item => item.id === clean(id, 60))
    const suggestionOf = id => state.library.suggestions.find(item => item.id === clean(id, 60))
    if (op === 'creator-create') {
      if (state.creators.length >= CREATOR_MAX) throw new Error(`最多保留 ${CREATOR_MAX} 个创作账号，请先删除不用的账号。`)
      const creator = makeCreator(input, now)
      state.creators.push(creator)
      state.activeCreatorId = creator.id
      return { creator, activeCreatorId: creator.id }
    }
    if (op === 'creator-update') {
      const index = creatorIndex(input.id)
      if (index === -1) throw new Error('找不到这个创作账号。')
      const creator = updateCreator(state.creators[index], input, now)
      state.creators[index] = creator
      return { creator }
    }
    if (op === 'creator-switch') {
      const id = clean(input.id, 60)
      if (id && creatorIndex(id) === -1) throw new Error('找不到这个创作账号。')
      state.activeCreatorId = id
      return { activeCreatorId: id }
    }
    if (op === 'creator-remove') {
      const index = creatorIndex(input.id)
      if (index === -1) throw new Error('找不到这个创作账号。')
      const [creator] = state.creators.splice(index, 1)
      if (state.activeCreatorId === creator.id) state.activeCreatorId = ''
      state.library.suggestions = state.library.suggestions.filter(item => item.creatorId !== creator.id)
      state.library.imports = state.library.imports.filter(item => item.creatorId !== creator.id)
      state.library.updatedAt = now
      return { removed: true, id: creator.id, activeCreatorId: state.activeCreatorId }
    }
    if (op === 'library-ingest') {
      const requested = clean(input.creatorId, 60)
      if (requested && requested !== state.activeCreatorId) throw new Error('请先切换到该创作账号，再学习历史稿。')
      const creatorId = requested || state.activeCreatorId
      if (!creatorId) throw new Error('请先创建或选择一个创作账号，再学习历史稿。')
      const creator = state.creators.find(item => item.id === creatorId)
      if (!creator) throw new Error('找不到这个创作账号。')
      const prepared = prepareHistorySources(input.sources)
      const analysis = analyzeHistory(prepared.sources, { now })
      const generated = analysis.suggestions.slice(0, LIBRARY_SUGGESTION_MAX)
      state.library.suggestions = mergeCreatorSuggestions(state.library.suggestions, creatorId, generated, now)
      const record = {
        id: randomUUID(), creatorId, at: now,
        accepted: prepared.sources.length, skipped: prepared.skipped.length,
        chars: prepared.chars, suggestions: generated.length,
      }
      state.library.imports.unshift(record)
      state.library.imports = state.library.imports.slice(0, LIBRARY_IMPORT_MAX)
      state.library.updatedAt = now
      return {
        ingested: true, creatorId, accepted: record.accepted, skipped: record.skipped,
        skippedReasons: prepared.skipped, chars: record.chars,
        suggestions: generated.length, metrics: analysis.metrics, import: record,
        note: '只在本机归纳；原文没有保存，也没有上传或执行 Skill。建议需要你逐条采纳后才会成为账号风格。',
      }
    }
    if (op === 'library-adopt') {
      const item = suggestionOf(input.id)
      if (!item) throw new Error('找不到这条历史习惯建议。')
      if (item.status === 'adopted') throw new Error('这条建议已经采纳。')
      if (item.status === 'ignored') throw new Error('这条建议已被忽略；如需采纳，请先删除后重新提取。')
      const creator = state.creators.find(row => row.id === item.creatorId)
      if (!creator) throw new Error('该建议所属的创作账号已被删除。')
      if (state.activeCreatorId !== creator.id) throw new Error('请先切换到这条建议所属的创作账号，再采纳。')
      const appliedStyle = composeCreatorStyle(creator.style, item)
      if (appliedStyle === creator.style) throw new Error('账号风格已达 500 字上限，请先精简现有风格后再采纳。')
      item.previousStyle = creator.style
      item.appliedStyle = appliedStyle
      creator.style = item.appliedStyle
      creator.updatedAt = now
      item.status = 'adopted'
      item.adoptedAt = now
      item.updatedAt = now
      return { adopted: true, suggestion: item, creator }
    }
    if (op === 'library-undo') {
      const item = suggestionOf(input.id)
      if (!item) throw new Error('找不到这条历史习惯建议。')
      if (item.status !== 'adopted') throw new Error('这条建议尚未采纳，无需撤销。')
      const creator = state.creators.find(row => row.id === item.creatorId)
      if (!creator) throw new Error('该建议所属的创作账号已被删除。')
      if (creator.style !== item.appliedStyle) {
        throw new Error('当前账号风格已在采纳后手动修改；为避免覆盖你的编辑，请直接编辑账号风格。')
      }
      creator.style = item.previousStyle || ''
      creator.updatedAt = now
      item.status = 'suggested'
      item.updatedAt = now
      delete item.previousStyle
      delete item.appliedStyle
      delete item.adoptedAt
      return { undone: true, suggestion: item, creator }
    }
    if (op === 'library-ignore') {
      const item = suggestionOf(input.id)
      if (!item) throw new Error('找不到这条历史习惯建议。')
      if (item.status === 'adopted') throw new Error('已采纳的建议请先撤销，再忽略。')
      item.status = 'ignored'
      item.updatedAt = now
      return { ignored: true, suggestion: item }
    }
    if (op === 'library-delete') {
      const index = state.library.suggestions.findIndex(item => item.id === clean(input.id, 60))
      if (index === -1) throw new Error('找不到这条历史习惯建议。')
      if (state.library.suggestions[index].status === 'adopted') throw new Error('已采纳的建议请先撤销，再删除；否则账号风格会保留无法撤销的文字。')
      const [removed] = state.library.suggestions.splice(index, 1)
      state.library.updatedAt = now
      return { deleted: true, id: removed.id }
    }
    throw new Error('未知的创作账号或历史稿操作。')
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
      if (typeof op === 'string' && (op.startsWith('creator-') || op.startsWith('library-'))) {
        result = this.#applyCreatorLibrary(state, op, input, now)
      } else if (op === 'profile') {
        state.profile = { name: clean(input.name, 60), audience: clean(input.audience, 300), style: clean(input.style, 500) }
      } else if (op === 'brief') {
        const title = clean(input.title)
        if (!title) throw new Error('先写下内容标题或想法。')
        const current = input.id && state.briefs.find(row => row.id === input.id)
        if (input.id && !current) throw new Error('找不到这条内容。')
        const row = { title, day: clean(input.day, 10), series: clean(input.series, 80), note: clean(input.note, 4000), updatedAt: now }
        let brief
        if (current) {
          // Editing keeps the original creator binding; it must not rewrite
          // who an old work belongs to.
          Object.assign(current, row, { version: current.version + 1 })
          brief = current
        } else {
          const requested = clean(input.creatorId, 60)
          // An explicit account must exist. Falling back to whichever account
          // happens to be active would silently move the work across accounts.
          if (requested && !state.creators.some(creator => creator.id === requested)) {
            throw new Error('找不到这个创作账号。')
          }
          const creatorId = requested || state.activeCreatorId
          brief = { ...row, id: randomUUID(), version: 1, ...(creatorId ? { creatorId } : {}) }
          state.briefs.unshift(brief)
        }
        // Return the stable id/version even for a fresh brief. The browser must
        // bind its guidance card to this record, not to a same-titled work.
        result = { saved: true, brief, revision: state.revision + 1 }
      } else if (op === 'conversation-material') {
        // The creator explicitly selected every excerpt; this stays an
        // unfinished work. It never calls a model, hands off, or reads a path.
        const rawTitle = typeof input.title === 'string' ? input.title : ''
        const title = rawTitle.trim()
        if (!title) throw new Error('先写下作品标题。')
        if (title.length > CONVERSATION_MATERIAL_TITLE_LIMIT) {
          throw new Error(`标题 ${title.length} 字，超过 ${CONVERSATION_MATERIAL_TITLE_LIMIT} 字上限；未保存，也不会截断。`)
        }
        const { items, totalChars } = normalizeConversationMaterial(input.items)
        const requested = clean(input.creatorId, 60)
        if (requested && !state.creators.some(creator => creator.id === requested)) {
          throw new Error('找不到这个创作账号。')
        }
        // A preview that opened before any creator existed must stay
        // unassigned; falling back to a creator created later would silently
        // change the account the creator saw.
        const creatorId = input.assignCreator === false ? '' : requested || state.activeCreatorId
        const brief = {
          title,
          note: conversationMaterialNote(items, totalChars),
          material: { version: 1, items },
          id: randomUUID(), version: 1, updatedAt: now,
          ...(creatorId ? { creatorId } : {}),
        }
        state.briefs.unshift(brief)
        result = { saved: true, brief, revision: state.revision + 1 }
      } else if (op === 'script-import') {
        // An imported manuscript is authored elsewhere. Keep it as one local
        // work record so it can be reopened and edited without a pack, and do
        // not run it through the 160/4000-character idea fields: truncating a
        // manuscript would silently change what the creator wrote.
        const title = clean(input.title)
        if (!title) throw new Error('先写作品标题。')
        if (typeof input.scriptText !== 'string' || !input.scriptText.trim()) throw new Error('先粘贴或导入稿件全文。')
        if (input.scriptText.length > 30000) throw new Error(`稿件全文 ${input.scriptText.length} 字，超过 30000 字上限；未保存，也不会截断。`)
        const current = input.id && state.briefs.find(row => row.id === input.id)
        if (input.id && !current) throw new Error('找不到这篇作品稿。')
        // Editing keeps the creator this work was imported under; only a new
        // manuscript uses an explicitly chosen account, or the active one.
        const requested = clean(input.creatorId, 60)
        if (!current && requested && !state.creators.some(creator => creator.id === requested)) {
          throw new Error('找不到这个创作账号。')
        }
        const creatorId = current ? current.creatorId : requested || state.activeCreatorId
        const row = {
          title, scriptText: input.scriptText, updatedAt: now,
          creatorId,
        }
        if (current) {
          // Re-saving an unchanged manuscript must not bump its version: the
          // handoff key contains the version, and a retry after a failed link
          // write has to reuse the pending handoff instead of creating a
          // second project.
          if (current.title !== row.title || current.scriptText !== row.scriptText) {
            Object.assign(current, row, { version: current.version + 1 })
          }
        } else state.briefs.unshift({ ...row, id: randomUUID(), version: 1 })
        result = { brief: current ?? state.briefs[0], revision: state.revision + 1 }
      } else if (op === 'plan') {
        if (!Array.isArray(input.ideas) || !input.ideas.length || input.ideas.length > 7) throw new Error('请选择 1 至 7 条内容。')
        const ideas = input.ideas.map(item => {
          const title = clean(item.title)
          if (!title) throw new Error('内容标题不能为空。')
          return { id: randomUUID(), version: 1, title, series: clean(item.series, 80), note: clean(item.note, 4000),
            day: clean(item.day, 10), updatedAt: now, ...(state.activeCreatorId ? { creatorId: state.activeCreatorId } : {}) }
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
