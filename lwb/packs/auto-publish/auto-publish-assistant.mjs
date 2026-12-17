/**
 * Read/prepare helpers shared by ordinary DSH conversation tools.
 *
 * A conversation may inspect receipts and turn a sentence plus an already
 * produced video into a draft. It may not submit, upload, confirm an account or
 * retry a submission: those remain explicit actions in the confirmation page.
 */
import { contractOf } from './auto-publish-task.mjs'
import { blockingIssues, checkWork, PLATFORM_ORDER, PLATFORMS } from './auto-publish-constraints.mjs'
import { describeReceipt } from './auto-publish-receipts.mjs'
import { identityGate } from './auto-publish-identity.mjs'

function text(value, max = 300) {
  return String(value == null ? '' : value).replace(/\s+/gu, ' ').trim().slice(0, max)
}

function normalized(value) {
  return text(value, 500).toLowerCase().replace(/\s+/gu, '')
}

function profileOf(platform, accounts, browser) {
  const wanted = accounts?.profiles?.[platform]
  return (browser?.ego?.profiles || []).find(profile => wanted ? profile.id === wanted : profile.isDefault) || null
}

function platformGate(task, platform, accounts, browser, now) {
  const profile = profileOf(platform, accounts, browser)
  return identityGate({ accounts, platform, profileId: profile?.id || null, now })
}

/** Every video the studio can currently hand to publishing. */
export function videoCandidates(overview) {
  const out = []
  for (const source of overview?.sources || []) {
    for (const row of source.rows || []) {
      if (row?.type !== 'video' || !row.id || row.version === undefined || row.version === null) continue
      out.push({
        from: source.id, sourceName: source.name || source.id, id: row.id, version: row.version,
        title: text(row.title || row.name || '未命名成片', 160), status: text(row.status, 80),
        updatedAt: text(row.updatedAt, 80),
      })
    }
  }
  return out.sort((left, right) => String(right.updatedAt).localeCompare(String(left.updatedAt)))
}

/**
 * Pick exactly one video. A title/alias works only on a unique match; “刚才那条”
 * picks the latest only when it is a strict winner. Ties and several possible
 * videos come back as choices for the creator rather than a guess.
 */
export function chooseVideo(candidates, { instruction = '', title = '', source = '', id = '', version = '' } = {}) {
  const all = Array.isArray(candidates) ? candidates : []
  const byKey = (candidate) => candidate.from === source && candidate.id === id &&
    (!version || String(candidate.version) === String(version))
  if (source || id) {
    if (!source || !id) return { status: 'no_match', message: '需要同时提供成片来源和它的标识；也可以只给标题让我找。', candidates: all.slice(0, 8) }
    const hit = all.find(byKey)
    return hit ? { status: 'ok', candidate: hit, candidates: [hit] } : { status: 'no_match', message: '没有找到这条成片，它可能已被移动、重新制作或来源尚未加载。', candidates: all.slice(0, 8) }
  }
  if (title) {
    const want = normalized(title)
    const hits = all.filter(candidate => normalized(candidate.title).includes(want) || want.includes(normalized(candidate.title)))
    if (hits.length === 1) return { status: 'ok', candidate: hits[0], candidates: hits }
    return hits.length
      ? { status: 'needs_choice', message: `有 ${hits.length} 条成片符合「${title}」，请选择一条。`, candidates: hits.slice(0, 8) }
      : { status: 'no_match', message: `没有找到标题包含「${title}」的成片。`, candidates: all.slice(0, 8) }
  }
  const phrase = normalized(instruction)
  const byTitle = all.filter(candidate => normalized(candidate.title).length >= 3 && phrase.includes(normalized(candidate.title)))
  if (byTitle.length === 1) return { status: 'ok', candidate: byTitle[0], candidates: byTitle }
  if (byTitle.length > 1) return { status: 'needs_choice', message: '这句话里对应了多条成片（可能有同名版本），请选择要发布的成片。', candidates: byTitle.slice(0, 8) }
  if (/刚才|刚刚|最新|上一条|这条|那个|它/u.test(instruction)) {
    const [latest, second] = all
    if (latest && (!second || String(second.updatedAt) < String(latest.updatedAt))) {
      return { status: 'ok', candidate: latest, candidates: [latest] }
    }
    if (all.length) return { status: 'needs_choice', message: '有多条成片的更新时间相同，无法确定“刚才那条”，请选择。', candidates: all.slice(0, 8) }
  }
  if (all.length === 1) return { status: 'ok', candidate: all[0], candidates: all }
  if (!all.length) return { status: 'no_video', message: '工作室里还没有可发布的成片。先完成并验收一条成片，或直接到「多平台自动发布」导入已有视频。', candidates: [] }
  return { status: 'needs_choice', message: `工作室里有 ${all.length} 条成片，请说明标题（或先打开工作室选定一条）。`, candidates: all.slice(0, 8) }
}

function scheduleInfo(schedule) {
  if (!schedule) return { mode: 'immediate', label: '立即提交（确认页会明确显示）' }
  return { mode: 'scheduled', label: `${schedule.date} ${schedule.time}`, timezone: schedule.timezone || 'Asia/Shanghai' }
}

function compactRun(run, now) {
  if (!run) return { runId: null, label: '还没有执行记录', needsVerification: false, targetPassedUnverified: false }
  const view = describeReceipt(run, { now })
  return {
    runId: run.id, status: run.status, label: view.label, tone: view.tone, detail: view.detail,
    evidence: view.evidence, source: view.source, sourceLabel: view.sourceLabel,
    observedAt: view.observedAt, url: view.url || view.manageUrl || null,
    workId: view.workId || null,
    scheduledFor: view.scheduledFor || null, targetScheduledFor: view.targetScheduledFor || null,
    needsVerification: view.needsVerification, targetPassedUnverified: view.targetPassedUnverified,
    lastVerify: run.lastVerify ? {
      at: run.lastVerify.at || null, ok: run.lastVerify.ok === true,
      matchedBy: run.lastVerify.matchedBy || null, message: run.lastVerify.message || '',
    } : null,
    extras: (view.extras || []).filter(extra => extra.requested).map(extra => ({
      key: extra.key, label: extra.label, state: extra.state, detail: extra.detail, canSupplement: extra.canSupplement,
    })),
  }
}

export function summarizeRun(run, now = Date.now()) {
  return compactRun(run, now)
}

/** A compact, truthful snapshot of one task: no raw contract or file paths. */
export function summarizeTask({ task, runs = [], accounts = {}, browser = null, batches = [], now = Date.now() } = {}) {
  const enabled = PLATFORM_ORDER.filter(id => task.platforms?.[id]?.enabled)
  const latestByPlatform = new Map()
  for (const run of [...runs].sort((left, right) => String(right.createdAt).localeCompare(String(left.createdAt)))) {
    if (!latestByPlatform.has(run.platform)) latestByPlatform.set(run.platform, run)
  }
  const gates = {}
  const platforms = enabled.map(id => {
    const gate = platformGate(task, id, accounts, browser, now)
    gates[id] = gate
    return {
      platform: id, name: PLATFORMS[id].name,
      schedule: scheduleInfo(task.platforms[id].schedule),
      scheduleUnresolved: Boolean(task.platforms[id].scheduleUnresolved),
      identity: { ok: gate.ok, status: gate.status, label: gate.label, actual: gate.actual, expected: gate.expected, checkedAt: gate.checkedAt, evidence: gate.evidence },
      latest: compactRun(latestByPlatform.get(id), now),
    }
  })
  const allBlockers = blockingIssues(checkWork(contractOf(task), { now }))
    .filter(issue => !issue.platform || enabled.includes(issue.platform))
  const batch = batches?.length ? batches[0] : null
  return {
    taskId: task.id, title: task.copy?.title || task.video?.name || '未命名发布', revision: task.revision,
    updatedAt: task.updatedAt, instruction: text(task.instruction, 500),
    adapted: Boolean(task.adapt?.at), platforms,
    intake: {
      unresolved: (task.intake?.unresolved || []).map(item => item.message),
      notes: (task.intake?.notes || []).slice(0, 8),
    },
    blockers: allBlockers.map(issue => issue.message).slice(0, 8),
    identityReady: enabled.every(id => gates[id]?.ok === true),
    batch: batch ? { state: batch.state, items: (batch.items || []).map(item => ({ platform: item.platform, status: item.status })) } : null,
    nextStep: '草稿和回执都可读；提交与账号核对只能在「多平台自动发布」页面完成，普通对话不会直接提交。',
  }
}

/** Run `studio.change(prepare)` for a video the user already selected/resolved. */
export async function prepareDraftFromStudio({
  studio, store, runs, batches = [], instruction, title = '', source = '', id = '', version = '',
  accounts = null, browser = null, now = Date.now(),
} = {}) {
  const sentence = text(instruction, 500)
  if (!sentence) throw new Error('先写下要发到哪些平台、什么时间。')
  const overview = await studio.overview()
  const all = videoCandidates(overview)
  const choice = chooseVideo(all, { instruction: sentence, title, source, id, version })
  if (choice.status !== 'ok') {
    return {
      status: choice.status, message: choice.message,
      candidates: (choice.candidates || []).map(candidate => ({
        from: candidate.from, sourceName: candidate.sourceName, id: candidate.id, version: candidate.version,
        title: candidate.title, status: candidate.status, updatedAt: candidate.updatedAt,
      })),
    }
  }
  const candidate = choice.candidate
  const result = await studio.change({
    op: 'handoff', revision: overview.revision, from: candidate.from, id: candidate.id,
    version: candidate.version, to: 'auto-publish', action: 'prepare', instruction: sentence,
  })
  const task = await store.getTask(result.id, { refresh: true })
  const taskRuns = (await runs.list({ taskId: task.id })).sort((left, right) => String(right.createdAt).localeCompare(String(left.createdAt)))
  const taskBatches = batches?.list ? await batches.list({ taskId: task.id, limit: 3 }) : []
  const summary = summarizeTask({ task, runs: taskRuns, batches: taskBatches, accounts: accounts || {}, browser, now })
  return {
    status: 'draft_ready',
    message: '发布草稿已准备好，还没有提交。请到「多平台自动发布 → 发布」打开这条草稿，核对平台账号、最终稿和时间后再确认。',
    video: { title: candidate.title, from: candidate.from, id: candidate.id, version: candidate.version },
    ...summary,
  }
}
