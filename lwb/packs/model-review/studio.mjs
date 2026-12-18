import { createHash } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { lstat, realpath } from 'node:fs/promises'
import { join, resolve, sep } from 'node:path'

/**
 * One studio handoff may carry at most this many evaluations. The recording is
 * one episode, not a whole archive; a longer list is a report, not a cut.
 */
export const EXPERIMENT_SET_LIMIT = 20
/** A bounded selection keeps a local handoff from becoming a bulk file copy. */
export const EXPERIMENT_SET_MEDIA_LIMIT = 100
/** The same bound in bytes, so a few huge recordings cannot stall the handoff. */
export const EXPERIMENT_SET_BYTES_LIMIT = 4 * 1024 * 1024 * 1024

const ID = /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,127}$/u
const MEDIA_PATH_LIMIT = 500
/**
 * Only moving pictures count as footage. The run directory can also hold HTML,
 * screenshots and scratch files; putting one of those on the timeline because
 * it happened to be produced would turn any artifact into a false recording.
 */
const VIDEO_EXTENSIONS = new Set(['mp4', 'm4v', 'mov', 'webm', 'mkv'])

function fail(message) { throw new Error(message) }
function validId(value, label) {
  if (typeof value !== 'string' || !ID.test(value)) fail(`${label}无效。`)
  return value
}
function settled(task) {
  return Array.isArray(task?.runs) && task.runs.length > 0 &&
    !['queued', 'running'].includes(task.status) &&
    task.runs.every(run => ['succeeded', 'failed', 'cancelled'].includes(run.status))
}

export function isVideoArtifact(path) {
  if (typeof path !== 'string' || !path || path.length > MEDIA_PATH_LIMIT) return false
  const name = path.toLowerCase()
  const dot = name.lastIndexOf('.')
  return dot > 0 && VIDEO_EXTENSIONS.has(name.slice(dot + 1))
}

/**
 * The visible answer text, from the snapshot field the store keeps.
 *
 * This mirrors the page's reader: only text blocks are answer, so a failed
 * turn's reasoning or tool call is not reported as a reply. Nothing is
 * reconstructed and no snapshot object is handed across the handoff, because
 * the model output is the only part the target is allowed to see.
 * @param answer - the stored assistant message data.
 * @returns the plain answer text, or '' when the run produced none.
 */
export function plainAnswer(answer) {
  const content = answer?.message?.content ?? answer?.content ?? answer?.text
  if (typeof content === 'string') return content.trim()
  if (!Array.isArray(content)) return ''
  return content
    .filter(item => typeof item === 'string' || item?.type === 'text')
    .map(item => typeof item === 'string' ? item : typeof item.text === 'string' ? item.text : '')
    .join('')
    .trim()
}

/** A `/`-separated, relative artifact path; absolute and traversing paths are refused. */
function relativeArtifactPath(value) {
  if (typeof value !== 'string') fail('视频产物路径无效。')
  const path = value.trim()
  if (!path || path.length > MEDIA_PATH_LIMIT) fail('视频产物路径无效。')
  if (path.includes('\0') || path.includes('\\')) fail('视频产物路径越界。')
  if (path.startsWith('/') || /^[a-zA-Z]:/u.test(path)) fail('视频产物路径越界。')
  if (path.split('/').some(part => !part || part === '.' || part === '..')) fail('视频产物路径越界。')
  return path
}

/**
 * The real directory a run is allowed to read from.
 *
 * `store.runsRoot` is the store's own recorded root, not a path the selection
 * supplied. Every level below it is checked with `lstat` so a task or run
 * directory swapped for a symlink cannot redirect the read; `realpath` is used
 * only to compare, because macOS resolves `/var` to `/private/var` and an
 * unresolved string comparison would reject every temporary workspace.
 */
async function verifiedRunRoot(store, task, run) {
  const runsRoot = store.runsRoot
  if (typeof runsRoot !== 'string' || !runsRoot) fail('测评运行根目录不可用，已停止导出。')
  const taskRoot = join(runsRoot, task.id)
  const root = join(taskRoot, run.id)
  const rootInfo = await lstat(runsRoot).catch(() => null)
  if (!rootInfo?.isDirectory() || rootInfo.isSymbolicLink()) fail('测评运行根目录被替换，已停止导出。')
  const taskInfo = await lstat(taskRoot).catch(() => null)
  if (!taskInfo?.isDirectory() || taskInfo.isSymbolicLink()) fail('测评任务目录被替换，已停止导出。')
  const runInfo = await lstat(root).catch(() => null)
  if (!runInfo?.isDirectory() || runInfo.isSymbolicLink()) fail('测评运行目录被替换，已停止导出。')
  const realRunsRoot = await realpath(runsRoot).catch(() => null)
  const realRoot = await realpath(root).catch(() => null)
  if (!realRunsRoot || !realRoot) fail('测评运行目录不可读，已停止导出。')
  // No symlink remains below runsRoot, so the resolved run directory must be
  // exactly the root plus the two ids. This also catches a symlinked ancestor
  // that `lstat` cannot see from the final path alone.
  if (realRoot !== resolve(realRunsRoot, task.id, run.id)) fail('测评运行目录被替换，已停止导出。')
  return { root, realRoot }
}

/** Resolve one run's selected media to the files the host may stream. */
async function inspectMedia(store, task, run, path, context) {
  const { root, realRoot } = await verifiedRunRoot(store, task, run)
  const absolute = resolve(root, path)
  if (absolute !== root && !absolute.startsWith(`${root}${sep}`)) fail('视频产物路径越界。')
  const info = await lstat(absolute).catch(() => null)
  if (!info) fail('视频产物不存在。')
  // `lstat` is deliberate: following a symlink would let a recorded name point
  // anywhere on the disk. The run walker never records one, but a hand-edited
  // task record must not turn into a read of an arbitrary file.
  if (info.isSymbolicLink() || !info.isFile()) fail('视频产物不是可读的普通文件。')
  if (!Number.isSafeInteger(info.size) || info.size <= 0) fail('视频产物为空。')
  if (info.size > EXPERIMENT_SET_BYTES_LIMIT) fail('视频产物超过单次交接的体积上限。')
  const real = await realpath(absolute).catch(() => null)
  if (!real || (real !== realRoot && !real.startsWith(`${realRoot}${sep}`))) fail('视频产物路径越界。')

  const hash = createHash('sha256')
  let bytes = 0
  try {
    for await (const chunk of createReadStream(real, { flags: 'r' })) {
      context?.signal?.throwIfAborted?.()
      bytes += chunk.length
      if (bytes > info.size) fail('视频产物在读取时发生变化，请刷新后重试。')
      hash.update(chunk)
    }
  } catch (error) {
    if (error?.code) fail('视频产物不可读。')
    throw error
  }
  if (bytes !== info.size) fail('视频产物在读取时发生变化，请刷新后重试。')
  // A file swapped between the size check and the hash must not be registered
  // under figures that describe the old one.
  const after = await lstat(absolute).catch(() => null)
  if (!after?.isFile() || after.size !== info.size || after.mtimeMs !== info.mtimeMs) {
    fail('视频产物在读取时发生变化，请刷新后重试。')
  }

  return {
    taskId: task.id, runId: run.id, path,
    bytes: info.size, sha256: hash.digest('hex'),
    // The target receives a stream factory, never a path. Read-only is enforced
    // by the open mode as well as by not exposing the absolute name.
    open: () => createReadStream(real, { flags: 'r' }),
  }
}

function selectionMedia(task, media, seenPairs) {
  if (media === undefined) return []
  if (!Array.isArray(media)) fail('视频选择无效。')
  const selected = []
  for (const entry of media) {
    if (!entry || typeof entry !== 'object') fail('视频选择无效。')
    const runId = validId(entry.runId, '测评运行标识')
    const path = relativeArtifactPath(entry.path)
    const run = task.runs.find(item => item.id === runId)
    if (!run) fail('视频选择不属于这道测评。')
    const artifact = (run.artifacts || []).find(item => item?.path === path)
    if (!artifact) fail('只能选择这次测评已经登记的视频产物。')
    if (!isVideoArtifact(path)) fail('所选产物不是视频。')
    const pair = `${task.id}\u0000${runId}\u0000${path}`
    if (seenPairs.has(pair)) fail('同一段视频不能重复选择。')
    seenPairs.add(pair)
    selected.push({ run, path, recordedBytes: artifact.bytes })
  }
  return selected
}

function exportedRun(run) {
  return {
    id: run.id,
    model: {
      provider: String(run.model?.provider || ''),
      model: String(run.model?.model || ''),
      displayName: String(run.model?.displayName || run.model?.model || ''),
    },
    status: run.status,
    // `null` is the honest record of a first attempt whose figures the host
    // could not read; it must survive the handoff as unknown, not become 0.
    first: run.firstStats == null ? null : structuredClone(run.firstStats),
    cumulative: run.stats == null ? null : structuredClone(run.stats),
    artifacts: (run.artifacts || []).map(item => item?.path).filter(path => typeof path === 'string'),
    answer: plainAnswer(run.answer),
  }
}

function exportedExperiment(task) {
  const title = String(task.question?.title || '这次测评')
  return {
    ...experiment(task),
    id: task.id,
    version: task.updatedAt,
    title,
    question: { title, prompt: String(task.question?.prompt || '') },
    runs: task.runs.map(exportedRun),
  }
}

function setTitle(tasks) {
  const first = String(tasks[0]?.question?.title || '测评合集')
  return tasks.length === 1 ? first : `${first} 等 ${tasks.length} 道测评`
}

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
    /**
     * Export several settled evaluations as one episode's evidence.
     *
     * The caller chooses the order, which is the question order the target uses.
     * Every version, run, artifact and media file is resolved again here: the
     * page's selection is a request, not proof of what exists on disk. Answers
     * travel as text, media as read-only streams; no session id, cwd, absolute
     * path or stream is persisted or handed back.
     * @param ctx - the source scope's request context (abort signal only).
     * @param items - `[{ id, version, media: [{ runId, path }] }]`, 1..20.
     * @returns `{ type, title, experiments, media }` for the target's receive.
     */
    async exportMany(ctx, items) {
      ctx?.signal?.throwIfAborted?.()
      if (!Array.isArray(items) || !items.length) fail('请选择至少一道已结束的测评。')
      if (items.length > EXPERIMENT_SET_LIMIT) fail(`一次最多合并 ${EXPERIMENT_SET_LIMIT} 道测评。`)
      const chosen = []
      const ids = new Set()
      const pairs = new Set()
      for (const raw of items) {
        if (!raw || typeof raw !== 'object') fail('测评选择无效。')
        const id = validId(raw.id, '任务标识')
        if (ids.has(id)) fail('同一道测评不能重复合并。')
        ids.add(id)
        const task = await store.task(id)
        if (raw.version !== task.updatedAt) fail('这道测评已有更新，请刷新后重新选择。')
        if (!settled(task)) fail('只能合并已经结束的测评。')
        chosen.push({ task, media: selectionMedia(task, raw.media, pairs) })
      }
      if (pairs.size > EXPERIMENT_SET_MEDIA_LIMIT) fail(`一次最多附加 ${EXPERIMENT_SET_MEDIA_LIMIT} 段视频。`)

      const media = []
      let total = 0
      for (const { task, media: requests } of chosen) {
        for (const request of requests) {
          ctx?.signal?.throwIfAborted?.()
          const item = await inspectMedia(store, task, request.run, request.path, ctx)
          if (Number.isSafeInteger(request.recordedBytes) && request.recordedBytes !== item.bytes) {
            fail('视频产物大小与记录不一致，请刷新后重试。')
          }
          total += item.bytes
          if (total > EXPERIMENT_SET_BYTES_LIMIT) fail('所选视频超过单次交接的总体积上限。')
          media.push(item)
        }
      }

      return {
        type: 'experiment-set',
        title: setTitle(chosen.map(item => item.task)),
        experiments: chosen.map(item => exportedExperiment(item.task)),
        media,
      }
    },
  }
}
