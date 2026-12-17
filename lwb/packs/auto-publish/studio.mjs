import { basename } from 'node:path'
import { stat } from 'node:fs/promises'
import { blankTask } from './auto-publish-task.mjs'
import { PLATFORM_ORDER, PLATFORMS } from './auto-publish-constraints.mjs'
import { adaptByRules, mergeAdaptation } from './auto-publish-adapt.mjs'

export function distributionPlan(text, now = Date.now()) {
  const aliases = { bilibili: /[Bb]\s*站|哔哩哔哩/u, youtube: /youtube/iu }
  const plan = {}
  const date = new Date(now + 8 * 3600000)
  const day = text.match(/今天|今晚|明天|明晚|后天/u)?.[0]
  const clock = text.match(/(\d{1,2})[:：](\d{2})/u)
  if (day) date.setUTCDate(date.getUTCDate() + (day === '后天' ? 2 : day.startsWith('明') ? 1 : 0))
  const exclusions = /不要|别发|除了|不发|暂不|先不|取消|其余|其他|不含/u.test(text)
  const mixed = (text.match(/今天|今晚|明天|明晚|后天|立即|现在|\d{4}-\d{2}-\d{2}/gu) ?? []).length > 1 ||
    (text.match(/[:：]\d\d/gu) ?? []).length > 1
  const manual = exclusions || mixed || /周|星期|点|定时|排期|天后|\d月|\d{4}-/u.test(text) || Boolean(day) !== Boolean(clock)
  for (const id of PLATFORM_ORDER) {
    const enabled = !manual && (/所有平台|全部平台|六个平台|全平台/u.test(text)
      || (aliases[id]?.test(text) ?? text.includes(PLATFORMS[id].name)))
    let schedule = null
    if (enabled && day && clock && +clock[1] < 24 && +clock[2] < 60) {
      let hour = Number(clock[1])
      if (hour < 12 && /晚|下午/u.test(text)) hour += 12
      schedule = { date: date.toISOString().slice(0, 10), time: String(hour).padStart(2, '0') + ':' + clock[2] }
    }
    plan[id] = { enabled: enabled && (!day || Boolean(schedule)), schedule }
  }
  return plan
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
        const labels = { submitted: '已提交', unverified: '请核实，勿重发', failed: '需处理', rehearsed: '已预演', scheduled: '已排定', succeeded: '已完成', cancelled: '已取消' }
        const results = group.map(record => PLATFORMS[record.platform].name + ' · ' + (labels[record.status] || '执行中') + (record.scheduledFor ? ' · 目标 ' + record.scheduledFor : ''))
        return { id: item.id, title: item.copy.title || item.video.name || '发布草稿', version: item.revision,
          updatedAt: run?.updatedAt || item.updatedAt, type: running ? 'running' : 'distribution', menu: 'publish',
          attention, status: running ? '执行中' : attention ? '需核对' : run ? '查看回执' : '待检查', note: [item.instruction, ...results].filter(Boolean).join('\n') }
      })
    },
    actions: {
      prepare: {
        accepts: ['video'], label: '准备发布',
        async receive(ctx, video, instruction) {
          const info = await stat(video.path)
          if (!info.isFile() || !info.size) throw new Error('成片已丢失，请回到来源检查。')
          let draft = blankTask()
          draft.video = { path: video.path, name: basename(video.path), bytes: info.size }
          draft.copy = { ...draft.copy, title: video.title, description: video.description ?? '', tags: video.tags ?? [] }
          Object.assign(draft.covers, video.covers)
          draft.instruction = instruction
          for (const [id, plan] of Object.entries(distributionPlan(instruction))) Object.assign(draft.platforms[id], plan)
          const patch = adaptByRules(draft, store.getAccounts())
          draft = mergeAdaptation(draft, patch)
          draft.adapt = { source: 'rules', at: new Date().toISOString(), notes: patch.notes }
          const task = await store.createTask(draft)
          return { id: task.id, title: task.copy.title, menu: 'publish' }
        },
      },
    },
  }
}
