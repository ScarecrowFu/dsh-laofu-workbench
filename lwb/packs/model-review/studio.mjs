export function experiment(task) {
  const finished = task.runs.every(run => !['running', 'queued'].includes(run.status))
  return {
    id: task.id, type: finished ? 'experiment' : 'running', version: task.updatedAt,
    title: task.question.title, updatedAt: task.updatedAt, menu: 'history',
    status: finished ? '测评结束' : '测评中',
    note: task.runs.map(run => {
      const count = run.firstStats?.tokens
      const values = count && [count.cacheRead, count.cacheWrite, count.uncachedInput, count.output]
      const tokens = values?.every(Number.isSafeInteger) ? values.reduce((a, b) => a + b, 0) : null
      const model = run.model.displayName || run.model.model
      return model + ' · ' + (run.status === 'succeeded' ? '已完成' : run.status) + ' · ' +
        (tokens == null ? '首轮用量不可得' : '首轮 ' + tokens.toLocaleString('zh-CN') + ' token')
    }).join('\n'),
  }
}

export function modelStudio(store) {
  return {
    async list() { return (await store.listTasks()).map(experiment) },
    async export(ctx, id) {
      const task = await store.task(id)
      return { ...experiment(task), runs: task.runs.map(run => ({
        model: run.model, id: run.id, status: run.status, first: run.firstStats ?? null,
        cumulative: run.stats ?? null, artifacts: run.artifacts.map(item => item.path),
      })) }
    },
  }
}
