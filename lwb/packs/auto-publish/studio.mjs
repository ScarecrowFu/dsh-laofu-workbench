import { basename } from 'node:path'
import { randomUUID } from 'node:crypto'
import { blankTask } from './auto-publish-task.mjs'
import { PLATFORM_ORDER, PLATFORMS } from './auto-publish-constraints.mjs'
import { adaptByRules, mergeAdaptation } from './auto-publish-adapt.mjs'
import { parseDistributionIntent, distributionPlan } from './auto-publish-intent.mjs'
import { freezeTaskAssets, removeTaskAssets } from './auto-publish-assets.mjs'

export { distributionPlan }

function handoffOf(value) {
  if (!value || typeof value !== 'object') return null
  const handoffId = typeof value.handoffId === 'string' ? value.handoffId.trim().slice(0, 128) : ''
  if (!handoffId) return null
  const key = typeof value.key === 'string' ? value.key.slice(0, 4000) : ''
  return { handoffId, ...(key ? { key } : {}) }
}

export function publishingStudio(store, runs) {
  return {
    async list() {
      const latest = new Map()
      for (const run of await runs.list({ limit: Infinity })) {
        const group = latest.get(run.taskId) || new Map()
        if (!group.has(run.platform)) group.set(run.platform, run)
        latest.set(run.taskId, group)
      }
      return (await store.listTasks()).map(item => {
        const group = [...(latest.get(item.id)?.values() || [])]
        const run = group[0]
        const running = group.some(record => ['queued','running','checkpoint'].includes(record.status))
        const attention = group.some(record => ['unverified','failed'].includes(record.status))
        const labels = { submitted: '已提交未公开', unverified: '请核实，勿重发', failed: '需处理', rehearsed: '已预演', scheduled: '平台已确认排期', succeeded: '已公开', reviewing: '平台审核中', cancelled: '已取消' }
        const results = group.map(record => PLATFORMS[record.platform].name + ' · ' + (labels[record.status] || '执行中') + (record.scheduledFor ? ' · 目标 ' + record.scheduledFor : ''))
        return { id: item.id, title: item.copy.title || item.video.name || '发布草稿', version: item.revision,
          updatedAt: run?.updatedAt || item.updatedAt, type: running ? 'running' : 'distribution', menu: 'publish',
          attention, status: running ? '执行中' : attention ? '需核对' : run ? '查看回执' : '待检查', note: [item.instruction, ...results].filter(Boolean).join('\n') }
      })
    },
    actions: {
      prepare: {
        accepts: ['video'], label: '准备发布', handoffIdempotent: true,
        async receive(ctx, video, instruction, handoff) {
          const sourceHandoff = handoffOf(handoff)
          if (sourceHandoff) {
            const prior = (await store.listTasks()).find(task => task.sourceHandoff?.handoffId === sourceHandoff.handoffId)
            if (prior) return { id: prior.id, title: prior.copy.title, menu: 'publish' }
          }
          // Reserve the id first: the accepted video and covers are frozen
          // under data/assets/<taskId>/ before the task record exists, and
          // task.video.path / task.covers then point at those copies. Editing
          // or deleting the studio's source afterwards cannot change what
          // confirmation hashes or a driver uploads.
          const taskId = randomUUID()
          const frozen = await freezeTaskAssets({ dataRoot: store.root, taskId, video, covers: video?.covers })
          let task = null
          try {
            let draft = blankTask()
            draft.video = { path: frozen.video.path, name: basename(video.path), bytes: frozen.video.bytes }
            draft.copy = { ...draft.copy, title: video.title, description: video.description ?? '', tags: video.tags ?? [] }
            Object.assign(draft.covers, frozen.covers)
            draft.sourceAssets = frozen.sourceAssets
            draft.coversDerived = frozen.coversDerived
            draft.instruction = instruction
            if (sourceHandoff) draft.sourceHandoff = sourceHandoff
            // The studio resolved this creator from the work's own source
            // relation. Freeze it with the draft; this request path is the only
            // one that may set a target, and ordinary saves preserve it.
            if (video?.target) draft.target = video.target
            // Writing preferences are advice the publish page displays beside
            // each platform draft. They never set an account, schedule,
            // visibility, media, locked copy or confirmation.
            if (video?.preferences) draft.preferences = video.preferences
            const accounts = store.getAccounts()
            const intent = parseDistributionIntent(instruction, {
              now: new Date(), timezone: accounts.prefs?.timezone || undefined,
            })
            for (const [id, plan] of Object.entries(intent.platforms || {})) {
              if (!draft.platforms[id]) continue
              Object.assign(draft.platforms[id], {
                enabled: plan.enabled === true,
                schedule: plan.schedule || null,
                scheduleUnresolved: Boolean(plan.scheduleUnresolved),
              })
            }
            draft.intake = {
              unresolved: intent.unresolved || [],
              notes: intent.notes || [],
              negations: intent.negations || {},
            }
            let patch = adaptByRules(draft, accounts)
            draft = mergeAdaptation(draft, patch)
            const notes = JSON.parse(JSON.stringify(patch.notes || {}))
            // “这次不带货/不挂课” applies to this task only. Clear after the
            // account defaults were applied, never by rewriting the account.
            if (intent.negations?.goods === true) {
              draft.platforms.bilibili.goods = ''
              notes.bilibili = [...(notes.bilibili || []), '按本次指令不带货，未沿用账号默认商品']
            }
            if (intent.negations?.course === true) {
              draft.platforms.wechat.linkCourse = ''
              notes.wechat = [...(notes.wechat || []), '按本次指令不挂课程，未沿用账号默认课程']
            }
            if (intent.negations?.original === true) {
              for (const platform of ['wechat', 'xiaohongshu']) {
                draft.platforms[platform].declareOriginal = false
                notes[platform] = [...(notes[platform] || []), '按本次指令不声明原创']
              }
            }
            draft.adapt = { source: 'rules', at: new Date().toISOString(), notes }
            task = await store.createTask(draft, { id: taskId })
            // createTask fills empty fields from account defaults. Apply this
            // request's one-off refusals after that fill and only to this task.
            const cleared = intent.negations?.goods === true || intent.negations?.course === true || intent.negations?.original === true
            if (cleared) {
              const platforms = JSON.parse(JSON.stringify(task.platforms))
              if (intent.negations.goods === true) platforms.bilibili.goods = ''
              if (intent.negations.course === true) platforms.wechat.linkCourse = ''
              if (intent.negations.original === true) {
                platforms.wechat.declareOriginal = false
                platforms.xiaohongshu.declareOriginal = false
              }
              task = await store.saveTask(task.id, { ...task, platforms }, task.revision)
            }
          } catch (error) {
            // The task was never written: do not leave its frozen copies behind.
            if (!task) await removeTaskAssets(store.root, taskId).catch(() => {})
            throw error
          }
          return { id: task.id, title: task.copy.title, menu: 'publish' }
        },
      },
    },
  }
}
