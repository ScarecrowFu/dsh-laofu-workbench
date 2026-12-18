import { deliveryForStudio } from './spoken-video-publish-host.mjs'

function handoffOf(value) {
  if (!value || typeof value !== 'object') return null
  const handoffId = typeof value.handoffId === 'string' ? value.handoffId.trim().slice(0, 128) : ''
  if (!handoffId) return null
  const key = typeof value.key === 'string' ? value.key.slice(0, 4000) : ''
  return { handoffId, ...(key ? { key } : {}) }
}

export function spokenStudio(projects, schedule, media) {
  // A retry continues from whatever stages the first attempt persisted. The
  // store's commit receipts make the two fixed-key commits safe to repeat.
  async function ensureDraft(ctx, projectId, title, brief) {
    let detail = await projects.get(ctx, { projectId })
    if (!detail.artifacts.signals) {
      await projects.commit(ctx, {
        projectId, expectedRevision: detail.revision, stage: 'signals',
        idempotencyKey: 'studio-material', payload: { source: '工作室', text: brief || title },
      })
      detail = await projects.get(ctx, { projectId })
    }
    if (!detail.artifacts.topic) {
      await projects.commit(ctx, {
        projectId, expectedRevision: detail.revision, stage: 'topic',
        idempotencyKey: 'studio-topic', payload: { title, contentCore: (brief || title).slice(0, 500) },
      })
    }
    return { id: projectId, menu: 'scripts', title: detail.title }
  }

  // A manuscript imported from the studio is already final. Store it through
  // the same project/artifact path as a written script, then cross the normal
  // revision-bound approval gate before sending the creator to dubbing.
  async function ensureImportedScript(ctx, projectId, title, body) {
    let detail = await projects.get(ctx, { projectId })
    if (!detail.artifacts.topic) {
      await projects.commit(ctx, {
        projectId, expectedRevision: detail.revision, stage: 'topic',
        idempotencyKey: 'studio-script-topic', payload: { title, contentCore: title },
      })
      detail = await projects.get(ctx, { projectId })
    }
    if (!detail.artifacts.script) {
      await projects.commit(ctx, {
        projectId, expectedRevision: detail.revision, stage: 'script',
        idempotencyKey: 'studio-script-body', payload: { body },
      })
      detail = await projects.get(ctx, { projectId })
    } else if (detail.artifacts.script.data?.body !== body) {
      // The same idempotency key must not overwrite a script that someone has
      // since changed. A changed studio source gets a new handoff id.
      throw new Error('口播项目已有不同稿件，请核对后再交接。')
    }
    if (detail.scriptApproval?.current !== true) {
      await projects.approveScript(ctx, { projectId })
      detail = await projects.get(ctx, { projectId })
    }
    return { id: projectId, menu: 'audio-captions', title: detail.title }
  }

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
        accepts: ['idea'], label: '加入待写稿', handoffIdempotent: true,
        async receive(ctx, idea, _instruction, handoff) {
          const title = idea.title.slice(0, 160)
          const brief = [idea.note, idea.profile?.audience, idea.profile?.style].filter(Boolean).join('\n')
          const sourceHandoff = handoffOf(handoff)
          if (sourceHandoff) {
            const existing = (await projects.list(ctx)).find(row => row.sourceHandoff?.handoffId === sourceHandoff.handoffId)
            if (existing) return ensureDraft(ctx, existing.id, existing.title, brief)
          }
          const project = await projects.create(ctx, { title, ...(sourceHandoff ? { sourceHandoff } : {}) })
          return ensureDraft(ctx, project.id, title, brief)
        },
      },
      voiceover: {
        accepts: ['script'], label: '进入口播配音', handoffIdempotent: true,
        async receive(ctx, script, _instruction, handoff) {
          const title = typeof script?.title === 'string' ? script.title.trim().slice(0, 160) : ''
          const body = typeof script?.scriptText === 'string' ? script.scriptText : ''
          if (!title) throw new Error('口播稿缺少作品标题。')
          if (!body.trim()) throw new Error('口播稿正文为空，不能进入配音。')
          if (body.length > 30000) throw new Error(`口播稿 ${body.length} 字，超过 30000 字上限；未写入项目，也不会截断。`)
          const sourceHandoff = handoffOf(handoff)
          if (sourceHandoff) {
            const existing = (await projects.list(ctx)).find(row => row.sourceHandoff?.handoffId === sourceHandoff.handoffId)
            if (existing) return ensureImportedScript(ctx, existing.id, existing.title, body)
          }
          const project = await projects.create(ctx, { title, ...(sourceHandoff ? { sourceHandoff } : {}) })
          return ensureImportedScript(ctx, project.id, title, body)
        },
      },
    },
  }
}
