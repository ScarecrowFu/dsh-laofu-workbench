// The source side of the multi-evaluation handoff resolves media only from the
// store's own run root. These tests cover the formats the receiving engine can
// actually cut, and refuse a task/run/root that a symlink has replaced.
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdir, mkdtemp, rename, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { ModelReviewStore } from '../model-review-store.mjs'
import { isVideoArtifact, modelStudio } from '../studio.mjs'

async function setup(t) {
  const root = await mkdtemp(join(tmpdir(), 'lwb-model-review-media-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const store = await new ModelReviewStore(root).init()
  return { root, store, studio: modelStudio(store) }
}

async function makeTask(store, { title, files }) {
  const task = await store.createTask({
    question: { id: randomUUID(), title, prompt: '原样提示词', version: 1 },
    models: [{ provider: 'deepseek-account', model: 'deepseek-flash', displayName: 'Flash' }],
  })
  const run = task.runs[0]
  const dir = store.runPath(task.id, run.id)
  await mkdir(dir, { recursive: true })
  for (const [name, content] of Object.entries(files)) {
    await writeFile(join(dir, name), content)
  }
  await store.refreshArtifacts({ taskId: task.id, runId: run.id })
  await store.updateRun(task.id, run.id, { status: 'succeeded', answer: { text: '完成' } })
  return store.task(task.id)
}

const selection = (task, path = 'clip.mp4') => [{
  id: task.id, version: task.updatedAt, media: [{ runId: task.runs[0].id, path }],
}]

test('only formats the film engine can cut are offered as footage', () => {
  for (const extension of ['mp4', 'm4v', 'mov', 'webm', 'mkv', 'MP4']) {
    assert.equal(isVideoArtifact(`recordings/clip.${extension}`), true, extension)
  }
  for (const extension of ['avi', 'ogv', 'mpeg', 'mpg', 'html', 'png', 'txt']) {
    assert.equal(isVideoArtifact(`recordings/clip.${extension}`), false, extension)
  }
})

test('a normal run under the store runsRoot still exports', async (t) => {
  const { store, studio } = await setup(t)
  const task = await makeTask(store, { title: '正常路径', files: { 'clip.mp4': 'recorded-video' } })
  const result = await studio.exportMany({}, selection(task))
  assert.equal(result.media.length, 1)
  assert.equal(result.media[0].path, 'clip.mp4')
})

test('refuses a run directory, task directory or runs root replaced by a symlink', async (t) => {
  const { root, store, studio } = await setup(t)
  const task = await makeTask(store, { title: '软链替换', files: { 'clip.mp4': 'recorded-video' } })
  const run = task.runs[0]

  const taskRoot = join(store.runsRoot, task.id)
  const movedTask = join(root, 'moved-task')
  await rename(taskRoot, movedTask)
  await symlink(movedTask, taskRoot)
  await assert.rejects(
    () => studio.exportMany({}, selection(task)),
    /测评任务目录被替换|运行目录.*替换/u,
  )

  // Put the task directory back as a real directory, then replace only the run.
  await rm(taskRoot, { force: true })
  await rename(movedTask, taskRoot)
  const runRoot = store.runPath(task.id, run.id)
  const movedRun = join(root, 'moved-run')
  await rename(runRoot, movedRun)
  await symlink(movedRun, runRoot)
  await assert.rejects(
    () => studio.exportMany({}, selection(task)),
    /测评运行目录被替换|运行目录.*替换/u,
  )

  // Finally replace the root itself; the store's recorded root is what is checked.
  await rm(runRoot, { force: true })
  await rename(movedRun, runRoot)
  const movedRunsRoot = join(root, 'moved-runs')
  await rename(store.runsRoot, movedRunsRoot)
  await symlink(movedRunsRoot, store.runsRoot)
  await assert.rejects(
    () => studio.exportMany({}, selection(task)),
    /测评运行根目录被替换|根目录.*替换/u,
  )
})