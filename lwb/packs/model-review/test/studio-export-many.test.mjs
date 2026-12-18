// The multi-evaluation handoff is a file-bearing export, so its tests cover the
// facts the target receives (order, answers, first-round unknowns) and every
// refusal that keeps a forged or changed selection out of the episode.
import assert from 'node:assert/strict'
import { createHash, randomUUID } from 'node:crypto'
import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { ModelReviewStore } from '../model-review-store.mjs'
import {
  EXPERIMENT_SET_LIMIT, isVideoArtifact, modelStudio, plainAnswer,
} from '../studio.mjs'

async function setup(t) {
  const root = await mkdtemp(join(tmpdir(), 'lwb-model-review-export-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const store = await new ModelReviewStore(root).init()
  return { root, store, studio: modelStudio(store) }
}

async function makeTask(store, {
  title, prompt = '原样提示词', models = [{ provider: 'deepseek-account', model: 'deepseek-flash', displayName: 'Flash' }],
  files = [], statuses = [], answers = [], firstStats = [],
}) {
  const task = await store.createTask({
    question: { id: randomUUID(), title, prompt, version: 1 },
    models,
  })
  for (const [index, run] of task.runs.entries()) {
    const dir = store.runPath(task.id, run.id)
    await mkdir(dir, { recursive: true })
    for (const [name, content] of Object.entries(files[index] || {})) {
      const absolute = join(dir, name)
      await mkdir(join(absolute, '..'), { recursive: true })
      await writeFile(absolute, content)
    }
    await store.refreshArtifacts({ taskId: task.id, runId: run.id })
    await store.updateRun(task.id, run.id, {
      status: statuses[index] || 'succeeded',
      sessionId: `session-secret-${run.id}`,
      answer: index < answers.length ? answers[index] : { message: { content: [{ type: 'text', text: `${title} 的回答` }] } },
      firstStats: firstStats[index] ?? null,
    })
  }
  return store.task(task.id)
}

test('exports selected evaluations in the requested order with only explicit video', async t => {
  const { root, store, studio } = await setup(t)
  const first = await makeTask(store, {
    title: '题目甲', files: [{ 'clips/a.mp4': Buffer.from('AAAA-video') }],
    answers: [{ message: { content: [{ type: 'text', text: '甲的真实回答' }] } }],
    firstStats: [{ tokens: { uncachedInput: 10, cacheRead: 2, cacheWrite: 3, output: 4 } }],
  })
  const second = await makeTask(store, {
    title: '题目乙', files: [{ 'clips/b.mp4': Buffer.from('BBBB-video') }],
  })

  const result = await studio.exportMany({}, [
    { id: second.id, version: second.updatedAt, media: [] },
    { id: first.id, version: first.updatedAt, media: [{ runId: first.runs[0].id, path: 'clips/a.mp4' }] },
  ])

  assert.equal(result.type, 'experiment-set')
  assert.match(result.title, /题目乙/u)
  assert.deepEqual(result.experiments.map(item => item.id), [second.id, first.id], 'selection order is question order')
  assert.deepEqual(result.experiments[1].question, { title: '题目甲', prompt: '原样提示词' })
  assert.equal(result.experiments[1].runs[0].answer, '甲的真实回答')
  assert.deepEqual(result.experiments[1].runs[0].first, first.runs[0].firstStats)
  assert.equal(result.experiments[1].runs[0].cumulative, null)
  assert.deepEqual(result.experiments[1].runs[0].artifacts, ['clips/a.mp4'])
  assert.equal(result.experiments[0].runs[0].answer, `${'题目乙'} 的回答`)

  assert.equal(result.media.length, 1, 'an unselected video is not attached')
  const [media] = result.media
  assert.equal(media.taskId, first.id)
  assert.equal(media.runId, first.runs[0].id)
  assert.equal(media.path, 'clips/a.mp4')
  assert.equal(media.bytes, 10)
  assert.equal(media.sha256, createHash('sha256').update('AAAA-video').digest('hex'))
  const chunks = []
  for await (const chunk of media.open()) chunks.push(chunk)
  assert.equal(Buffer.concat(chunks).toString(), 'AAAA-video', 'open is a working read-only stream factory')

  const serialized = JSON.stringify(result)
  assert.ok(!serialized.includes(root), 'no workspace or absolute path crosses the handoff')
  assert.ok(!serialized.includes(first.runs[0].sessionId), 'no session id crosses the handoff')
})

test('failed models stay marked and an unknown first round stays unknown', async t => {
  const { store, studio } = await setup(t)
  const task = await makeTask(store, {
    title: '失败样例', statuses: ['failed'],
    answers: [null],
  })
  const result = await studio.exportMany({}, [{ id: task.id, version: task.updatedAt, media: [] }])
  const [run] = result.experiments[0].runs
  assert.equal(run.status, 'failed')
  assert.equal(run.answer, '')
  assert.equal(run.first, null)
  assert.equal(run.cumulative, null)
})

test('refuses stale versions, duplicates and an unsettled task', async t => {
  const { store, studio } = await setup(t)
  const settled = await makeTask(store, { title: '已结束' })
  await assert.rejects(
    () => studio.exportMany({}, [{ id: settled.id, version: `${settled.updatedAt}-old`, media: [] }]),
    /已有更新/u,
  )
  await assert.rejects(
    () => studio.exportMany({}, [
      { id: settled.id, version: settled.updatedAt, media: [] },
      { id: settled.id, version: settled.updatedAt, media: [] },
    ]),
    /不能重复/u,
  )
  const live = await makeTask(store, { title: '进行中', statuses: ['running'] })
  await assert.rejects(
    () => studio.exportMany({}, [{ id: live.id, version: live.updatedAt, media: [] }]),
    /已经结束/u,
  )
})

test('refuses paths and runs that are not recorded video for that task', async t => {
  const { store, studio } = await setup(t)
  const task = await makeTask(store, {
    title: '路径校验',
    files: [{ 'notes.txt': 'not video' }],
  })
  const other = await makeTask(store, { title: '另一题' })
  const run = task.runs[0]
  const attempt = media => studio.exportMany({}, [{ id: task.id, version: task.updatedAt, media }])

  await assert.rejects(() => attempt([{ runId: run.id, path: '../outside.mp4' }]), /越界/u)
  await assert.rejects(() => attempt([{ runId: run.id, path: '/tmp/outside.mp4' }]), /越界/u)
  await assert.rejects(() => attempt([{ runId: run.id, path: 'missing.mp4' }]), /登记/u)
  await assert.rejects(() => attempt([{ runId: run.id, path: 'notes.txt' }]), /登记|不是视频/u)
  await assert.rejects(() => attempt([{ runId: other.runs[0].id, path: 'notes.txt' }]), /不属于/u)
})

test('refuses a symlink and a file that changed after it was recorded', async t => {
  const { root, store, studio } = await setup(t)
  const outside = join(root, 'outside.mp4')
  await writeFile(outside, 'outside')
  const task = await makeTask(store, {
    title: '符号链接',
    files: [{ 'real.mp4': 'recorded-video' }],
  })
  const run = task.runs[0]
  await symlink(outside, join(store.runPath(task.id, run.id), 'linked.mp4'))
  const tampered = await store.updateRun(task.id, run.id, {
    artifacts: [...run.artifacts, { path: 'linked.mp4', bytes: 7 }],
  })
  await assert.rejects(
    () => studio.exportMany({}, [{ id: tampered.id, version: tampered.updatedAt, media: [{ runId: run.id, path: 'linked.mp4' }] }]),
    /普通文件/u,
  )

  const changed = await store.task(task.id)
  await writeFile(join(store.runPath(task.id, run.id), 'real.mp4'), 'a much longer replacement')
  await assert.rejects(
    () => studio.exportMany({}, [{ id: changed.id, version: changed.updatedAt, media: [{ runId: run.id, path: 'real.mp4' }] }]),
    /大小|不一致|变化/u,
  )
})

test('bounds the set and names the selected question set', async t => {
  const { store, studio } = await setup(t)
  await assert.rejects(
    () => studio.exportMany({}, Array.from({ length: EXPERIMENT_SET_LIMIT + 1 }, () => ({ id: 'missing', version: 'v', media: [] }))),
    new RegExp(`最多合并 ${EXPERIMENT_SET_LIMIT}`, 'u'),
  )
  const task = await makeTask(store, { title: '单题合集' })
  const result = await studio.exportMany({}, [{ id: task.id, version: task.updatedAt, media: [] }])
  assert.equal(result.title, '单题合集')
})

test('plain answers come from the stored text field, not reasoning or a snapshot dump', () => {
  assert.equal(plainAnswer({ message: { content: [{ type: 'text', text: '回答' }, { type: 'tool_call' }] } }), '回答')
  assert.equal(plainAnswer({ content: '文本' }), '文本')
  assert.equal(plainAnswer({ message: { content: [{ type: 'reasoning', text: '思考' }] } }), '')
  assert.equal(plainAnswer(null), '')
  assert.ok(isVideoArtifact('out/成片.MP4'))
  assert.ok(!isVideoArtifact('out/index.html'))
  assert.ok(!isVideoArtifact('out/no-extension'))
})