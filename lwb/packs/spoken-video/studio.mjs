import { deliveryForStudio } from './spoken-video-publish-host.mjs'

export function spokenStudio(projects, schedule, media) {
  return {
    planner: true,
    async list(ctx) {
      const planning = schedule ? (await schedule.listSchedules(ctx)).schedules : []
      const live = media ? (await media.listVideoTasks(ctx, { status: 'active', limit: 50 })).items : []
      const rows = (await projects.list(ctx)).map(item => ({
        id: item.id, title: item.title, version: item.revision, updatedAt: item.updatedAt,
        ...(item.completedStages.includes('qc')
          ? { type: 'video', menu: 'publish', status: '成片已质检' }
          : { type: 'project', menu: 'scripts', status: item.completedStages.includes('script') ? '已有稿件' : '待写稿' }),
      }))
      for (const job of live) rows.push({ type: 'running', menu: 'video-preview', id: job.id, title: job.projectTitle, status: '视频制作中', updatedAt: job.createdAt })
      for (const plan of planning.filter(row => row.enabled)) rows.push({
        type: 'schedule', menu: 'content-schedule', id: plan.id, title: plan.name, updatedAt: plan.updatedAt || plan.createdAt,
        status: plan.daysLabel + ' ' + plan.time, note: '本机创作计划 · ' + plan.depthLabel, next: plan.nextRunAt,
      })
      return rows
    },
    async export(ctx, id) {
      const detail = await projects.get(ctx, { projectId: id })
      return deliveryForStudio(ctx, detail)
    },
    actions: {
      write: {
        accepts: ['idea'], label: '加入待写稿',
        async receive(ctx, idea) {
          const title = idea.title.slice(0, 160)
          const brief = [idea.note, idea.profile?.audience, idea.profile?.style].filter(Boolean).join('\n')
          const project = await projects.create(ctx, { title })
          const signal = await projects.commit(ctx, {
            projectId: project.id, expectedRevision: project.revision, stage: 'signals',
            idempotencyKey: 'studio-material', payload: { source: '工作室', text: brief || title },
          })
          await projects.commit(ctx, {
            projectId: project.id, expectedRevision: signal.project.revision, stage: 'topic',
            idempotencyKey: 'studio-topic', payload: { title, contentCore: (brief || title).slice(0, 500) },
          })
          return { id: project.id, menu: 'scripts', title }
        },
      },
    },
  }
}
