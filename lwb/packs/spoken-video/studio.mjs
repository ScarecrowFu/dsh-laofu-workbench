import { deliveryForStudio } from './spoken-video-publish-host.mjs'

export function spokenStudio(projects) {
  return {
    planner: true,
    async list(ctx) {
      return (await projects.list(ctx)).map(item => ({
        id: item.id, title: item.title, version: item.revision, updatedAt: item.updatedAt,
        ...(item.completedStages.includes('qc')
          ? { type: 'video', menu: 'publish', status: '成片已质检' }
          : { type: 'project', menu: 'scripts', status: item.completedStages.includes('script') ? '已有稿件' : '待写稿' }),
      }))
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
