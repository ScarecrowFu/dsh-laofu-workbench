/**
 * The models this operator actually uses, newest first.
 *
 * A catalog with thirty-odd models is not a browsing problem, it is a sorting
 * problem: the three or four models someone tests weekly should be at the top
 * without a search. History is the only honest signal; an explicit favourite is
 * still useful, but it starts empty and would not help the first time.
 * @param {Array} tasks - saved model-review tasks, with `runs[].model`.
 * @param {number} limit - how many pinned models to return.
 * @returns {Array<{provider:string, model:string, displayName:string, count:number, lastAt:string}>}
 */
export function recentModelsFromTasks(tasks, limit = 6) {
  const byKey = new Map()
  for (const task of Array.isArray(tasks) ? tasks : []) {
    const at = typeof task?.createdAt === 'string' ? task.createdAt : ''
    for (const run of Array.isArray(task?.runs) ? task.runs : []) {
      const provider = run?.model?.provider
      const model = run?.model?.model
      if (typeof provider !== 'string' || !provider || typeof model !== 'string' || !model) continue
      const key = `${provider}:${model}`
      const entry = byKey.get(key) || {
        provider,
        model,
        displayName: run.model.displayName || model,
        count: 0,
        lastAt: '',
      }
      entry.count += 1
      if (at > entry.lastAt) entry.lastAt = at
      if (run.model.displayName) entry.displayName = run.model.displayName
      byKey.set(key, entry)
    }
  }
  return [...byKey.values()]
    .sort((left, right) => String(right.lastAt).localeCompare(String(left.lastAt)) || right.count - left.count)
    .slice(0, Math.max(0, limit))
}
