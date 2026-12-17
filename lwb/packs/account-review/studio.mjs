import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { projectRoot } from './account-review-paths.mjs'

async function opportunities({ workspacePath }) {
  const file = join(projectRoot(workspacePath), '数据', '契约', 'topics.json')
  const data = await readFile(file, 'utf8').then(JSON.parse).catch(error => {
    if (error.code === 'ENOENT') return null
    throw error
  })
  return Object.entries(data?.platforms ?? {}).flatMap(([platform, info]) =>
    (info.gaps || []).map((gap, index) => ({
      type: 'idea', menu: 'topics', title: gap.题材, id: platform + '-' + index,
      version: data.generatedAt, updatedAt: data.generatedAt, status: info.label + ' · ' + gap.类型,
      note: [info.label, data.generatedAt, gap.类型, ...(gap.证据 || []).map(item =>
        [item.作者, item.标题, item.指标, item.值, item.链接].join(' '))].join('\n'),
    })))
}

export function reviewStudio(runs, weekly, schedule) {
  return {
    async list(ctx) {
      const rows = await opportunities(ctx)
      const plan = schedule.view()
      if (plan.enabled) rows.push({ id: 'weekly', type: 'schedule', menu: 'settings', title: '账号周更', status: plan.label, next: plan.nextAt, updatedAt: plan.createdAt })
      for (const job of [weekly.list()[0], runs.active()].filter(Boolean)) {
        rows.push({ type: job.status === 'running' ? 'running' : 'review', id: job.id, menu: 'data', title: job.label || '账号周更',
          status: ({ running: '采集中', succeeded: '已采集', partial: '部分完成', failed: '采集失败' })[job.status] || job.status,
          attention: ['partial','failed'].includes(job.status), updatedAt: job.endedAt || job.startedAt })
      }
      return rows
    },
    async export(ctx, id) { return (await opportunities(ctx)).find(item => item.id === id) },
  }
}
