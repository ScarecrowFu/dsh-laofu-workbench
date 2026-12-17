/**
 * Model-facing routes for ordinary DSH conversation.
 *
 * These are deliberately read/prepare only: list tasks and receipts, inspect a
 * task, or turn one sentence into a draft. Confirming an account, choosing a
 * retry after an uncertain submission and clicking submit stay in the
 * confirmation page where the creator can see the evidence and consequences.
 */
import { defineTool } from '@deepseek-ai/dsh-tools'
import { PLATFORM_ORDER, PLATFORMS } from './auto-publish-constraints.mjs'
import {
  prepareDraftFromStudio, summarizeRun, summarizeTask, videoCandidates,
} from './auto-publish-assistant.mjs'

function result(value) {
  return [{ type: 'text', text: JSON.stringify(value) }]
}

const OPERATION_OUTPUT = { type: 'object', additionalProperties: true }

function clean(value, max = 200) {
  return typeof value === 'string' ? value.trim().slice(0, max) : ''
}

async function browserOf(scope) {
  try { return (await scope?.browser?.status?.()) || null } catch { return null }
}

async function allTaskData(store, runs, batches) {
  const tasks = await store.listTasks()
  const allRuns = await runs.list({ limit: Infinity })
  const allBatches = batches?.list ? await batches.list({ limit: 60 }) : []
  return { tasks, allRuns, allBatches }
}

function matchesQuery(task, query) {
  if (!query) return true
  const q = query.toLowerCase()
  return [task.copy?.title, task.video?.name, task.instruction, task.id]
    .some(value => String(value || '').toLowerCase().includes(q))
}

export function registerAutoPublishTools(ctx, { store, runs, batches, studio, scope }) {
  if (!ctx?.tools || typeof ctx.tools.register !== 'function') return []

  const definitions = [
    {
      name: 'auto_publish_list',
      description: '查看发布任务和各平台最新回执，用来回答“昨天安排的怎么样了”“哪条还待核实”。只读，不会上传、提交或改变任何任务。',
      parameters: { query: { type: 'string' }, limit: { type: 'integer' } },
      execute: async (args = {}) => {
        const query = clean(args.query, 120)
        const limit = Math.max(1, Math.min(20, Number.isSafeInteger(args.limit) ? args.limit : 6))
        const { tasks, allRuns, allBatches } = await allTaskData(store, runs, batches)
        const accounts = store.getAccounts()
        const browser = await browserOf(scope)
        const picked = tasks.filter(task => matchesQuery(task, query)).slice(0, limit)
        const now = Date.now()
        return {
          count: picked.length,
          total: tasks.length,
          tasks: picked.map(task => summarizeTask({
            task, runs: allRuns.filter(run => run.taskId === task.id), batches: allBatches.filter(batch => batch.taskId === task.id),
            accounts, browser, now,
          })),
          hint: '回执里的 label/detail 是当前可确认的状态；需要更新人工回执或提交时，请让用户打开「多平台自动发布」。',
        }
      },
    },
    {
      name: 'auto_publish_inspect',
      description: '查看一条发布任务或一次平台执行的详细回执（包括附加项、来源、目标时间和下一步）。只读；不提交，不修改回执。',
      parameters: { taskId: { type: 'string' }, runId: { type: 'string' }, query: { type: 'string' } },
      execute: async (args = {}) => {
        const runId = clean(args.runId, 80)
        if (runId) {
          const run = await runs.get(runId, { refresh: true })
          return { status: 'ok', run: {
            runId: run.id, taskId: run.taskId, platform: run.platform, platformName: PLATFORMS[run.platform]?.name || run.platform,
            ...summarizeRun(run, Date.now()),
          } }
        }
        const taskId = clean(args.taskId, 80)
        const query = clean(args.query, 120)
        const { tasks, allRuns, allBatches } = await allTaskData(store, runs, batches)
        const accounts = store.getAccounts()
        const browser = await browserOf(scope)
        const task = taskId
          ? tasks.find(row => row.id === taskId)
          : tasks.find(row => matchesQuery(row, query))
        if (!task) {
          return { status: 'not_found', message: taskId ? '没有找到这个发布任务。' : '没有找到匹配的发布任务；先用 auto_publish_list 查看任务。' }
        }
        const taskRuns = allRuns.filter(run => run.taskId === task.id).sort((left, right) => String(right.createdAt).localeCompare(String(left.createdAt))).slice(0, 12)
        const now = Date.now()
        return {
          status: 'ok',
          task: summarizeTask({ task, runs: allRuns.filter(run => run.taskId === task.id), batches: allBatches.filter(batch => batch.taskId === task.id), accounts, browser, now }),
          runs: taskRuns.map(run => ({ runId: run.id, platform: run.platform, ...summarizeRun(run, now) })),
        }
      },
    },
    {
      name: 'auto_publish_prepare_draft',
      description: '根据用户一句发布要求和工作室里一条已完成的成片，准备一个可编辑的发布草稿（按平台解析时间、排除和一次性否定）。只创建草稿，不核对账号、不上传、不提交、不发布。多条成片无法唯一确定时返回候选项让用户选择。',
      parameters: {
        instruction: { type: 'string', required: true },
        title: { type: 'string' },
        source: { type: 'string' },
        id: { type: 'string' },
        version: { type: 'string' },
      },
      execute: async (args = {}) => {
        const instruction = clean(args.instruction, 500)
        if (!instruction) return { status: 'error', message: '需要一句发布要求，例如“发到抖音和B站，抖音立即，B站明晚19:45，这次不带货”。' }
        const accounts = store.getAccounts()
        const browser = await browserOf(scope)
        return prepareDraftFromStudio({
          studio, store, runs, batches, instruction,
          title: clean(args.title, 160), source: clean(args.source, 80), id: clean(args.id, 160),
          version: args.version === undefined || args.version === null ? '' : String(args.version).slice(0, 80),
          accounts, browser, now: Date.now(),
        })
      },
    },
  ]

  return definitions.map(definition => ctx.tools.register(defineTool({
    name: definition.name,
    description: definition.description,
    parameters: definition.parameters,
    output: { schema: OPERATION_OUTPUT, render: (_args, value) => result(value) },
    execute: (args, _exec) => definition.execute(args || {}),
    presentCall: () => ({
      card: 'generic',
      title: definition.name === 'auto_publish_prepare_draft' ? '准备发布草稿（不提交）' : '查看发布回执',
      kind: 'execute',
    }),
  })))
}

/** Exposed for tests and callers that need the same candidate list without registering tools. */
export { videoCandidates, PLATFORM_ORDER }
