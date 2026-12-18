import assert from 'node:assert/strict'
import { mkdtemp, mkdir, readdir, readFile, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { SpokenVideoProjectStore, SpokenVideoStoreError } from '../spoken-video-store.mjs'

async function workspace(t) {
  const root = await mkdtemp(join(tmpdir(), 'lwb-spoken-video-test-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const dir = join(root, 'workspace')
  await mkdir(dir)
  return dir
}

function agent(cwd) { return { session: { header: { cwd } } } }
function request(project, stage, payload, suffix = stage) {
  return { projectId: project.id, expectedRevision: project.revision, stage, payload, idempotencyKey: `request-${suffix}-1234` }
}
/** Minimal host-produced packaging artifact accepted by publishPackaging(). */
function packagingPayload(overrides = {}) {
  return {
    mode: 'agent',
    taskId: '11111111-1111-4111-8111-111111111111',
    content: { title: 'AI 工作流的三个误区', copy: '先说结论：不要把工作流当作黑盒。', description: '三个常见误区与对策。', tags: ['AI', '工作流'] },
    prompts: { landscape: '横屏封面提示词', portrait: '竖屏封面提示词', negative: '水印' },
    covers: { landscape: null, portrait: null },
    imageProvider: null,
    coverErrors: {},
    generatedAt: '2026-09-10T00:00:00.000Z',
    ...overrides,
  }
}

test('persists an immutable automated video workflow ending at packaging', async (t) => {
  const cwd = await workspace(t)
  const store = new SpokenVideoProjectStore()
  const currentAgent = agent(cwd)
  let project = await store.create(currentAgent, { title: 'AI 工作流的三个误区' })
  assert.equal((await store.list(currentAgent))[0].id, project.id)

  for (const [stage, payload] of [
    ['signals', { source: 'manual', text: '用户提到 AI 工作流预算失控。' }],
    ['topic', { title: 'AI 工作流的三个误区', angle: '预算与质量' }],
    ['script', { body: '先说结论：不要把工作流当作黑盒。' }],
    ['voiceover', { notes: '人工录制，语速 220 字/分钟。' }],
    ['subtitles', { srt: '1\n00:00:00,000 --> 00:00:02,000\n先说结论。' }],
  ]) {
    const result = await store.commit(currentAgent, request(project, stage, payload))
    project = result.project
    if (stage === 'script') project = await store.approveScript(currentAgent, { projectId: project.id })
  }
  project = (await store.commitProduced(currentAgent, {
    projectId: project.id, expectedRevision: project.revision, stage: 'video', idempotencyKey: 'automated-video-0001', source: 'spoken-video/local-ffmpeg',
    payload: { mode: 'local-ffmpeg', renderer: 'local-ffmpeg', visualBrief: '竖屏，标题卡加关键句字幕。', sourceAudioFile: 'media/voiceovers/voice.wav', sourceSubtitleFile: 'media/subtitles/current.srt', video: { file: 'media/videos/video.mp4', mediaType: 'video/mp4', bytes: 4096, durationSeconds: 2, width: 1080, height: 1920, fps: 30, hasAudio: true } },
  })).project
  project = (await store.commitProduced(currentAgent, {
    projectId: project.id, expectedRevision: project.revision, stage: 'qc', idempotencyKey: 'automated-qc-0001', source: 'spoken-video/ffprobe',
    payload: { mode: 'automatic', reportFile: 'media/qc/video.json', passed: true, technical: { passed: true, issues: [], warnings: [], video: {}, audio: {}, subtitles: { cueCount: 1 } } },
  })).project
  project = (await store.commitProduced(currentAgent, {
    projectId: project.id, expectedRevision: project.revision, stage: 'packaging', idempotencyKey: 'automated-packaging-0001', source: 'spoken-video/publish-agent',
    payload: packagingPayload(),
  })).project
  // packaging is the terminal stage: ready-to-publish means the packaging
  // artifact exists; there is no approval/queue gate anymore.
  assert.equal(project.stage, 'packaging')
  assert.deepEqual(project.completedStages, ['signals', 'topic', 'script', 'voiceover', 'subtitles', 'video', 'qc', 'packaging'])
  const detail = await store.get(currentAgent, { projectId: project.id })
  assert.equal(detail.artifacts.script.data.body, '先说结论：不要把工作流当作黑盒。')
  assert.equal(detail.artifacts.qc.passed, true)
  assert.equal(detail.artifacts.packaging.data.content.title, 'AI 工作流的三个误区')
  assert.match(await readFile(join(cwd, 'data', 'projects', project.id, 'project.json'), 'utf8'), /"packaging"/u)
})

test('invalidates downstream artifacts when an upstream script changes and rejects stale writes', async (t) => {
  const cwd = await workspace(t)
  const store = new SpokenVideoProjectStore()
  const currentAgent = agent(cwd)
  let project = await store.create(currentAgent, { title: '选题' })
  for (const [stage, payload] of [
    ['topic', { title: '选题' }],
    ['script', { body: '第一版' }],
    ['voiceover', { notes: '第一版配音' }],
  ]) {
    project = (await store.commit(currentAgent, request(project, stage, payload))).project
    if (stage === 'script') project = await store.approveScript(currentAgent, { projectId: project.id })
  }
  await assert.rejects(
    store.commit(currentAgent, { ...request(project, 'subtitles', { srt: '字幕' }), expectedRevision: project.revision - 1 }),
    (error) => error instanceof SpokenVideoStoreError && error.code === 'SPOKEN_VIDEO_REVISION_CONFLICT',
  )
  project = (await store.commit(currentAgent, request(project, 'script', { body: '第二版' }, 'script-revision-two'))).project
  const detail = await store.get(currentAgent, { projectId: project.id })
  assert.equal(detail.artifacts.voiceover, undefined)
  assert.equal(detail.artifacts.script.data.body, '第二版')
})

test('requires a workspace-bound DSH agent and blocks unknown stages', async (t) => {
  const cwd = await workspace(t)
  const store = new SpokenVideoProjectStore()
  await assert.rejects(store.create({ session: { header: {} } }, { title: '无工作区' }), /WORKSPACE_REQUIRED/u)
  const currentAgent = agent(cwd)
  const project = await store.create(currentAgent, { title: '选题' })
  // approval/queue no longer exist: they are rejected as invalid stage names.
  await assert.rejects(
    store.commit(currentAgent, request(project, 'queue', { destination: 'test' })),
    (error) => error instanceof SpokenVideoStoreError && error.code === 'SPOKEN_VIDEO_INVALID_INPUT',
  )
  await assert.rejects(
    store.commit(currentAgent, request(project, 'approval', { confirm: true })),
    (error) => error instanceof SpokenVideoStoreError && error.code === 'SPOKEN_VIDEO_INVALID_INPUT',
  )
})

async function projectWithScript(t, store, currentAgent) {
  let project = await store.create(currentAgent, { title: '稿件闸门' })
  project = (await store.commit(currentAgent, request(project, 'topic', { title: '稿件闸门' }))).project
  project = (await store.commit(currentAgent, request(project, 'script', { body: '这是一篇需要人工确认的口播稿。' }))).project
  return project
}

test('saved scripts can enter voiceover without a separate approval', async (t) => {
  const cwd = await workspace(t)
  const store = new SpokenVideoProjectStore()
  const currentAgent = agent(cwd)
  const project = await projectWithScript(t, store, currentAgent)
  assert.equal(project.scriptApproval, null)
  const resumed = (await store.commit(currentAgent, request(project, 'voiceover', { notes: '配音说明' }, 'voiceover-ok'))).project
  assert.ok(resumed.completedStages.includes('voiceover'))
})

test('editing a saved script invalidates old media but allows new voiceover', async (t) => {
  const cwd = await workspace(t)
  const store = new SpokenVideoProjectStore()
  const currentAgent = agent(cwd)
  let project = await projectWithScript(t, store, currentAgent)
  project = (await store.commit(currentAgent, request(project, 'voiceover', { notes: '第一版配音' }, 'voiceover-old'))).project
  project = (await store.commit(currentAgent, request(project, 'script', { body: '第二版已保存稿件。' }, 'script-v2'))).project
  assert.ok(!project.completedStages.includes('voiceover'))
  project = (await store.commit(currentAgent, request(project, 'voiceover', { notes: '第二版配音' }, 'voiceover-new'))).project
  assert.ok(project.completedStages.includes('voiceover'))
})

test('approveScript requires an existing script and listScriptCorpus excludes one project', async (t) => {
  const cwd = await workspace(t)
  const store = new SpokenVideoProjectStore()
  const currentAgent = agent(cwd)
  const empty = await store.create(currentAgent, { title: '无稿件' })
  await assert.rejects(store.approveScript(currentAgent, { projectId: empty.id }), /还没有口播稿/u)
  const withScript = await projectWithScript(t, store, currentAgent)
  const corpus = await store.listScriptCorpus(currentAgent, {})
  assert.equal(corpus.length, 1)
  assert.equal(corpus[0].projectId, withScript.id)
  assert.equal((await store.listScriptCorpus(currentAgent, { excludeProjectId: withScript.id })).length, 0)
})

test('lists saved scripts with text search and pagination for audio selection', async (t) => {
  const cwd = await workspace(t)
  const store = new SpokenVideoProjectStore()
  const currentAgent = agent(cwd)
  const approved = await store.approveScript(currentAgent, { projectId: (await projectWithScript(t, store, currentAgent)).id })
  await projectWithScript(t, store, currentAgent)

  const selected = await store.listScripts(currentAgent, { query: '人工确认', offset: 0, limit: 8 })
  assert.equal(selected.total, 2)
  const approvedItem = selected.items.find((item) => item.id === approved.id)
  assert.equal(approvedItem?.title, '稿件闸门')
  assert.equal(selected.items.every((item) => item.scriptChars > 0), true)
  assert.ok(approvedItem?.approvedAt)
  assert.deepEqual((await store.listScripts(currentAgent, { query: '未确认独有搜索词', offset: 0, limit: 8 })).items, [])
  assert.equal((await store.listScripts(currentAgent, { offset: 1, limit: 8 })).items.length, 1)

  const revised = (await store.commit(currentAgent, request(approved, 'script', { body: '改稿后旧确认必须失效。' }, 'approved-script-v2'))).project
  assert.equal(revised.scriptApproval.current, false)
  assert.equal((await store.listApprovedScripts(currentAgent)).total, 0)
})

test('listWritableTopics feeds the script picker: topic-only projects, three script states, frozen account snapshot, newest first', async (t) => {
  const cwd = await workspace(t)
  const store = new SpokenVideoProjectStore()
  const currentAgent = agent(cwd)
  // An empty workspace yields no topics.
  assert.deepEqual(await store.listWritableTopics(currentAgent), [])

  const account = {
    id: '19141371-91a0-4043-a3df-bc3add45676b', name: 'AI明白局', revision: 3,
    positioning: 'AI 工具垂类', audience: '开发者', pillars: ['工具判断'], boundary: '不荐股',
  }
  // A project that stopped before topic is never a writable topic.
  let preTopic = await store.create(currentAgent, { title: '仅信号' })
  preTopic = (await store.commit(currentAgent, request(preTopic, 'signals', { source: 'manual', text: '一条线索。' }, 'signals-only'))).project

  // (a) topic confirmed, no script yet.
  let noneProject = await store.create(currentAgent, { title: '待写稿' })
  noneProject = (await store.commit(currentAgent, request(noneProject, 'signals', { source: '百度热榜', text: '第一条信号。' }, 'n-signals'))).project
  noneProject = (await store.commit(currentAgent, request(noneProject, 'signals', { source: '百度热榜', text: '第二条信号。' }, 'n-signals-2'))).project
  noneProject = (await store.commit(currentAgent, request(noneProject, 'topic', { title: '待写稿', angle: '家长视角', account }, 'n-topic'))).project

  // (b) script saved but not approved.
  let draftProject = await store.create(currentAgent, { title: '有稿待确认' })
  draftProject = (await store.commit(currentAgent, request(draftProject, 'topic', { title: '有稿待确认' }, 'd-topic'))).project
  draftProject = (await store.commit(currentAgent, request(draftProject, 'script', { body: '这是 一段 需要 确认 的 稿件 正文。' }, 'd-script'))).project

  // (c) script saved and approved.
  let approvedProject = await store.create(currentAgent, { title: '已确认稿件' })
  approvedProject = (await store.commit(currentAgent, request(approvedProject, 'topic', { title: '已确认稿件' }, 'a-topic'))).project
  approvedProject = (await store.commit(currentAgent, request(approvedProject, 'script', { body: '已确认的稿件正文。' }, 'a-script'))).project
  await store.approveScript(currentAgent, { projectId: approvedProject.id })

  const topics = await store.listWritableTopics(currentAgent)
  assert.deepEqual(topics.map((item) => item.title), ['已确认稿件', '有稿待确认', '待写稿'], 'sorted by updatedAt desc, pre-topic project excluded')

  const byTitle = Object.fromEntries(topics.map((item) => [item.title, item]))
  const none = byTitle['待写稿']
  assert.equal(none.scriptState, 'none')
  assert.equal(none.scriptChars, 0)
  assert.equal(none.signalCount, 2)
  assert.equal(none.angle, '家长视角')
  assert.deepEqual(none.account, { id: account.id, name: 'AI明白局', revision: 3 }, 'carries the frozen snapshot, not the live account')
  assert.equal(none.approvalRevision, null)
  assert.equal(byTitle['有稿待确认'].scriptState, 'draft')
  assert.equal(byTitle['有稿待确认'].scriptChars, 14, 'whitespace-free character count')
  assert.equal(byTitle['有稿待确认'].account, null)
  const approved = byTitle['已确认稿件']
  assert.equal(approved.scriptState, 'approved')
  assert.equal(approved.approvalRevision, approved.revision)
  assert.ok(approved.approvedAt)

  // A later script revision demotes approved -> draft (approval is revision-bound).
  const revised = (await store.commit(currentAgent, request(approvedProject, 'script', { body: '改版后的稿件正文，需要重新确认。' }, 'a-script-v2'))).project
  const afterRevision = await store.listWritableTopics(currentAgent)
  const revisedCard = afterRevision.find((item) => item.title === '已确认稿件')
  assert.equal(revisedCard.scriptState, 'draft')
  assert.equal(revisedCard.approvalRevision, null)
  assert.equal(revisedCard.revision, revised.revision)
})

test('a topic can leave and re-enter the writing queue before writing begins', async (t) => {
  const cwd = await workspace(t)
  const store = new SpokenVideoProjectStore()
  const currentAgent = agent(cwd)
  let project = await store.create(currentAgent, { title: '可撤回选题' })
  project = (await store.commit(currentAgent, request(project, 'topic', { title: '可撤回选题' }, 'queue-topic'))).project

  const withdrawn = await store.setTopicSelected(currentAgent, { projectId: project.id, selected: false })
  assert.equal(withdrawn.topicSelected, false)
  assert.deepEqual(await store.listWritableTopics(currentAgent), [])

  const restored = await store.setTopicSelected(currentAgent, { projectId: project.id, selected: true })
  assert.equal(restored.topicSelected, true)
  assert.deepEqual((await store.listWritableTopics(currentAgent)).map((item) => item.title), ['可撤回选题'])

  project = (await store.commit(currentAgent, request(restored, 'script', { body: '已经保存的口播稿不能被静默撤回。' }, 'queue-script'))).project
  await assert.rejects(
    store.setTopicSelected(currentAgent, { projectId: project.id, selected: false }),
    /已有稿件/u,
  )
})

test('serializes two writers on one project so the second sees the first', async (t) => {
  const cwd = await workspace(t)
  const store = new SpokenVideoProjectStore()
  const currentAgent = agent(cwd)
  const project = await store.create(currentAgent, { title: '并发提交' })
  // Both requests were formed against the same revision. A person editing in the
  // drawer and a scheduled stage committing at the same moment is the case this
  // guard exists for: without the queue both would read that revision, both would
  // write, and the later write would silently drop the earlier receipt.
  const settled = await Promise.allSettled([
    store.commit(currentAgent, request(project, 'signals', { source: 'manual', text: '第一条素材。' }, 'one')),
    store.commit(currentAgent, request(project, 'signals', { source: 'manual', text: '第二条素材。' }, 'two')),
  ])
  // Which one wins is not ours to decide: `commit` resolves the workspace before
  // it enters the queue, so on a loaded machine either can get there first. The
  // invariant is that the queue lets exactly one through — without it both would
  // read the same revision and the later write would silently replace the first.
  const outcome = JSON.stringify(settled.map(item => item.status === 'fulfilled' ? 'ok' : item.reason?.code))
  assert.equal(settled.filter(item => item.status === 'fulfilled').length, 1, outcome)
  const rejected = settled.find(item => item.status === 'rejected')
  assert.equal(rejected.reason.code, 'SPOKEN_VIDEO_REVISION_CONFLICT', outcome)
  assert.equal(store.writes.size, 0, `the queue entry is removed after the last writer: ${outcome}`)
})

async function scriptArtifactFiles(cwd, projectId) {
  return (await readdir(join(cwd, 'data', 'projects', projectId, 'artifacts'))).filter((name) => /-script-/u.test(name)).sort()
}

async function projectFile(cwd, projectId) {
  return JSON.parse(await readFile(join(cwd, 'data', 'projects', projectId, 'project.json'), 'utf8'))
}

test('saving the identical script is a no-op and keeps downstream artifacts and approval', async (t) => {
  const cwd = await workspace(t)
  const store = new SpokenVideoProjectStore()
  const currentAgent = agent(cwd)
  let project = await projectWithScript(t, store, currentAgent)
  project = await store.approveScript(currentAgent, { projectId: project.id })
  project = (await store.commit(currentAgent, request(project, 'voiceover', { notes: '第一版配音' }, 'same-voiceover'))).project
  const before = await store.get(currentAgent, { projectId: project.id })
  const beforeFiles = await scriptArtifactFiles(cwd, project.id)
  const beforeHistoryLength = (await projectFile(cwd, project.id)).history.length
  const body = before.artifacts.script.data.body

  const result = await store.commit(currentAgent, {
    projectId: project.id, expectedRevision: project.revision, stage: 'script',
    payload: { body }, idempotencyKey: 'identical-script-0001',
  })

  assert.equal(result.unchanged, true)
  assert.equal(result.project.revision, before.revision, 'no project revision is spent on identical words')
  assert.equal(result.artifact.revision, before.artifacts.script.revision)
  const after = await store.get(currentAgent, { projectId: project.id })
  assert.equal(after.artifacts.script.data.body, body)
  assert.equal(after.artifacts.voiceover.data.notes, '第一版配音', 'existing voiceover survives an identical save')
  assert.equal(after.scriptApproval.current, true, 'approval still points at the same revision')
  assert.equal((await projectFile(cwd, project.id)).history.length, beforeHistoryLength)
  assert.deepEqual(await scriptArtifactFiles(cwd, project.id), beforeFiles, 'no new frozen script file was written')

  const replay = await store.commit(currentAgent, {
    projectId: project.id, expectedRevision: result.project.revision, stage: 'script',
    payload: { body: '同一次请求不应在重放时写入别的正文。' }, idempotencyKey: 'identical-script-0001',
  })
  assert.equal(replay.unchanged, true)
  assert.equal((await store.get(currentAgent, { projectId: project.id })).artifacts.script.data.body, body)
})

test('a legacy script artifact without a source field still loads and saves', async (t) => {
  const cwd = await workspace(t)
  const store = new SpokenVideoProjectStore()
  const currentAgent = agent(cwd)
  const project = await projectWithScript(t, store, currentAgent)
  const detail = await store.get(currentAgent, { projectId: project.id })
  const artifactPath = join(cwd, 'data', 'projects', project.id, detail.artifacts.script.file)
  const legacy = JSON.parse(await readFile(artifactPath, 'utf8'))
  delete legacy.source
  await writeFile(artifactPath, JSON.stringify(legacy))

  const loaded = await store.get(currentAgent, { projectId: project.id })
  assert.equal(loaded.artifacts.script.source, undefined)
  assert.equal(loaded.artifacts.script.data.body, '这是一篇需要人工确认的口播稿。')
  assert.equal(loaded.scriptPrevious, null)
  assert.equal((await store.readScriptVersion(currentAgent, { projectId: project.id, revision: loaded.artifacts.script.revision })).source, null)

  // Reading a pre-source artifact and saving the same words stays a no-op.
  const same = await store.commit(currentAgent, {
    projectId: project.id, expectedRevision: loaded.revision, stage: 'script',
    payload: { body: '这是一篇需要人工确认的口播稿。' }, idempotencyKey: 'legacy-identical-0001',
  })
  assert.equal(same.unchanged, true)
  assert.equal((await store.get(currentAgent, { projectId: project.id })).artifacts.script.data.body, '这是一篇需要人工确认的口播稿。')
})

test('script detail exposes a previous frozen snapshot that survives a store restart', async (t) => {
  const cwd = await workspace(t)
  const store = new SpokenVideoProjectStore()
  const currentAgent = agent(cwd)
  let project = await projectWithScript(t, store, currentAgent)
  const first = await store.get(currentAgent, { projectId: project.id })
  project = (await store.commit(currentAgent, request(project, 'script', { body: '第二版稿件正文。' }, 'version-two'))).project

  const detail = await store.get(currentAgent, { projectId: project.id })
  assert.equal(detail.artifacts.script.data.body, '第二版稿件正文。')
  assert.equal(detail.artifacts.script.source, 'manual')
  assert.equal(detail.scriptPrevious.revision, first.artifacts.script.revision)
  const version = await store.readScriptVersion(currentAgent, { projectId: project.id, revision: detail.scriptPrevious.revision })
  assert.equal(version.body, '这是一篇需要人工确认的口播稿。')
  assert.equal(version.source, 'manual')
  assert.ok(version.chars > 0)

  // A fresh store instance models a process restart: no in-memory state is used.
  const restarted = new SpokenVideoProjectStore()
  const again = await restarted.get(currentAgent, { projectId: project.id })
  assert.equal(again.scriptPrevious.revision, detail.scriptPrevious.revision)
  assert.equal((await restarted.readScriptVersion(currentAgent, { projectId: project.id, revision: detail.scriptPrevious.revision })).body, version.body)
  await assert.rejects(
    restarted.readScriptVersion(currentAgent, { projectId: project.id, revision: 999 }),
    (error) => error instanceof SpokenVideoStoreError && error.code === 'SPOKEN_VIDEO_NOT_FOUND',
  )
})

test('undoScript restores the previous body as a new revision and invalidates downstream', async (t) => {
  const cwd = await workspace(t)
  const store = new SpokenVideoProjectStore()
  const currentAgent = agent(cwd)
  let project = await projectWithScript(t, store, currentAgent)
  project = await store.approveScript(currentAgent, { projectId: project.id })
  project = (await store.commit(currentAgent, request(project, 'voiceover', { notes: '将被撤回的配音' }, 'undo-voiceover'))).project
  project = (await store.commit(currentAgent, request(project, 'script', { body: '手工改过的第二版。' }, 'undo-manual-v2'))).project
  const before = await store.get(currentAgent, { projectId: project.id })
  const filesBefore = await scriptArtifactFiles(cwd, project.id)
  const undoRequest = {
    projectId: project.id,
    expectedRevision: before.revision,
    expectedScriptRevision: before.artifacts.script.revision,
    previousRevision: before.scriptPrevious.revision,
    idempotencyKey: 'undo-manual-0001',
  }

  const result = await store.undoScript(currentAgent, undoRequest)
  assert.equal(result.project.revision, before.revision + 1)
  assert.equal(result.restored.revision, before.scriptPrevious.revision)
  assert.equal(result.revertedFrom.revision, before.artifacts.script.revision)
  const after = await store.get(currentAgent, { projectId: project.id })
  assert.equal(after.artifacts.script.data.body, '这是一篇需要人工确认的口播稿。')
  assert.equal(after.artifacts.script.source, 'manual-undo')
  assert.equal(after.artifacts.voiceover, undefined, 'the voiceover made from the edited version is invalidated')
  assert.equal(after.scriptApproval.current, false, 'approval is still revision-bound after an undo')
  assert.equal(after.scriptPrevious.revision, before.artifacts.script.revision, 'the manual edit remains frozen as the previous version')
  assert.equal((await projectFile(cwd, project.id)).history.at(-1).stage, 'script')
  assert.equal((await scriptArtifactFiles(cwd, project.id)).length, filesBefore.length + 1)

  // Replaying the same operation is idempotent: it returns the same revision and
  // does not write another snapshot.
  const replay = await store.undoScript(currentAgent, undoRequest)
  assert.equal(replay.artifact.revision, result.artifact.revision)
  assert.equal((await store.get(currentAgent, { projectId: project.id })).revision, result.project.revision)
  assert.equal((await scriptArtifactFiles(cwd, project.id)).length, filesBefore.length + 1)
})

test('undoScript rejects stale revisions, non-manual saves and a missing previous version', async (t) => {
  const cwd = await workspace(t)
  const store = new SpokenVideoProjectStore()
  const currentAgent = agent(cwd)
  let project = await projectWithScript(t, store, currentAgent)
  project = (await store.commit(currentAgent, request(project, 'script', { body: '第二版。' }, 'guard-v2'))).project
  const stale = await store.get(currentAgent, { projectId: project.id })
  project = (await store.commit(currentAgent, request(project, 'voiceover', { notes: '后续配音' }, 'guard-voiceover'))).project

  await assert.rejects(
    store.undoScript(currentAgent, {
      projectId: project.id, expectedRevision: stale.revision,
      expectedScriptRevision: stale.artifacts.script.revision, previousRevision: stale.scriptPrevious.revision,
      idempotencyKey: 'guard-stale-0001',
    }),
    (error) => error instanceof SpokenVideoStoreError && error.code === 'SPOKEN_VIDEO_REVISION_CONFLICT',
  )
  assert.equal((await store.get(currentAgent, { projectId: project.id })).artifacts.voiceover.data.notes, '后续配音', 'a stale undo cannot remove a later operation')

  await assert.rejects(
    store.undoScript(currentAgent, {
      projectId: project.id, expectedRevision: project.revision,
      expectedScriptRevision: stale.scriptPrevious.revision, previousRevision: stale.scriptPrevious.revision,
      idempotencyKey: 'guard-script-0001',
    }),
    (error) => error instanceof SpokenVideoStoreError && error.code === 'SPOKEN_VIDEO_REVISION_CONFLICT',
  )

  // An automation-sourced commit is not a manual edit, even with a previous body.
  project = (await store.commit(currentAgent, {
    projectId: project.id, expectedRevision: project.revision, stage: 'script',
    payload: { body: '自动生成，不是手改。' }, source: 'automation', idempotencyKey: 'guard-automation-0002',
  })).project
  const automation = await store.get(currentAgent, { projectId: project.id })
  await assert.rejects(
    store.undoScript(currentAgent, {
      projectId: project.id, expectedRevision: project.revision,
      expectedScriptRevision: automation.artifacts.script.revision, previousRevision: automation.scriptPrevious.revision,
      idempotencyKey: 'guard-automation-undo-0002',
    }),
    (error) => error instanceof SpokenVideoStoreError && error.code === 'SPOKEN_VIDEO_SCRIPT_UNDO_UNAVAILABLE',
  )

  const firstOnly = await projectWithScript(t, store, currentAgent)
  const firstOnlyDetail = await store.get(currentAgent, { projectId: firstOnly.id })
  await assert.rejects(
    store.undoScript(currentAgent, {
      projectId: firstOnly.id, expectedRevision: firstOnlyDetail.revision,
      expectedScriptRevision: firstOnlyDetail.artifacts.script.revision, previousRevision: 1,
      idempotencyKey: 'guard-first-only-0001',
    }),
    (error) => error instanceof SpokenVideoStoreError && error.code === 'SPOKEN_VIDEO_SCRIPT_UNDO_UNAVAILABLE',
  )
})

test('script versions stay on the current topic line and never read uncommitted files', async (t) => {
  const cwd = await workspace(t)
  const store = new SpokenVideoProjectStore()
  const currentAgent = agent(cwd)
  let project = await store.create(currentAgent, { title: '换题前旧稿' })
  project = (await store.commit(currentAgent, request(project, 'topic', { title: '第一题' }, 'line-topic-1'))).project
  project = (await store.commit(currentAgent, request(project, 'script', { body: '第一题的第一版。' }, 'line-script-1'))).project
  const first = await store.get(currentAgent, { projectId: project.id })
  project = (await store.commit(currentAgent, request(project, 'script', { body: '第一题的第二版。' }, 'line-script-2'))).project
  const second = await store.get(currentAgent, { projectId: project.id })
  assert.equal(second.scriptPrevious.revision, first.artifacts.script.revision)

  // A file written to artifacts/ without a matching committed history entry
  // (for example a crash between write and project.json) must not surface.
  const orphanId = '22222222-2222-4222-8222-222222222222'
  const orphanRevision = 2
  await writeFile(join(cwd, 'data', 'projects', project.id, 'artifacts', `${orphanRevision}-script-${orphanId}.json`), JSON.stringify({
    schemaVersion: 1, id: orphanId, projectId: project.id, stage: 'script', revision: orphanRevision,
    createdAt: new Date().toISOString(), source: 'manual', data: { body: '孤立稿件，不属于任何已提交版本。' },
  }))
  const stillCommitted = await store.get(currentAgent, { projectId: project.id })
  assert.equal(stillCommitted.scriptPrevious.revision, first.artifacts.script.revision)
  await assert.rejects(
    store.readScriptVersion(currentAgent, { projectId: project.id, revision: orphanRevision }),
    (error) => error instanceof SpokenVideoStoreError && error.code === 'SPOKEN_VIDEO_NOT_FOUND',
    'an uncommitted artifact is not a readable script version',
  )

  // Replacing the topic starts a new script line. Drafts from the previous
  // topic stay frozen on disk but are no longer compare/undo candidates.
  const firstRevision = first.artifacts.script.revision
  project = (await store.commit(currentAgent, request(project, 'topic', { title: '第二题' }, 'line-topic-2'))).project
  const afterTopic = await store.get(currentAgent, { projectId: project.id })
  assert.equal(afterTopic.artifacts.script, undefined)
  assert.equal(afterTopic.scriptPrevious, null)
  await assert.rejects(
    store.readScriptVersion(currentAgent, { projectId: project.id, revision: firstRevision }),
    (error) => error instanceof SpokenVideoStoreError && error.code === 'SPOKEN_VIDEO_NOT_FOUND',
    'a draft from the replaced topic is not readable as the current line',
  )

  project = (await store.commit(currentAgent, request(project, 'script', { body: '第二题的新稿。' }, 'line-script-3'))).project
  const newLine = await store.get(currentAgent, { projectId: project.id })
  assert.equal(newLine.scriptPrevious, null, 'the first draft of the new topic has no predecessor')
  await assert.rejects(
    store.undoScript(currentAgent, {
      projectId: project.id, expectedRevision: newLine.revision,
      expectedScriptRevision: newLine.artifacts.script.revision, previousRevision: firstRevision,
      idempotencyKey: 'line-undo-old-topic',
    }),
    (error) => error instanceof SpokenVideoStoreError && error.code === 'SPOKEN_VIDEO_SCRIPT_UNDO_UNAVAILABLE',
    'undo cannot reach across a topic replacement',
  )
})

test('a previous script is rejected when its project, path or file type cannot be verified', async (t) => {
  const cwd = await workspace(t)
  const store = new SpokenVideoProjectStore()
  const currentAgent = agent(cwd)
  let project = await projectWithScript(t, store, currentAgent)
  project = (await store.commit(currentAgent, request(project, 'script', { body: '第二版，可比较。' }, 'verified-v2'))).project
  const detail = await store.get(currentAgent, { projectId: project.id })
  const previousRevision = detail.scriptPrevious.revision
  const record = await projectFile(cwd, project.id)
  const previousEntry = record.history.find((item) => item.stage === 'script' && item.revision === previousRevision)
  const artifactPath = join(cwd, 'data', 'projects', project.id, previousEntry.file)
  const original = await readFile(artifactPath, 'utf8')

  const copied = JSON.parse(original)
  copied.projectId = '33333333-3333-4333-8333-333333333333'
  await writeFile(artifactPath, JSON.stringify(copied))
  assert.equal((await store.get(currentAgent, { projectId: project.id })).scriptPrevious, null, 'another project cannot supply the previous body')
  await assert.rejects(
    store.readScriptVersion(currentAgent, { projectId: project.id, revision: previousRevision }),
    (error) => error instanceof SpokenVideoStoreError && error.code === 'SPOKEN_VIDEO_FILE_INVALID',
  )

  // Restore, then replace the file with a symlink that has valid contents.
  await writeFile(artifactPath, original)
  const target = join(cwd, 'data', 'projects', project.id, 'symlink-target.json')
  await writeFile(target, original)
  await rm(artifactPath)
  await symlink(target, artifactPath)
  assert.equal((await store.get(currentAgent, { projectId: project.id })).scriptPrevious, null, 'a symlinked artifact is not trusted')
  await assert.rejects(
    store.readScriptVersion(currentAgent, { projectId: project.id, revision: previousRevision }),
    (error) => error instanceof SpokenVideoStoreError && error.code === 'SPOKEN_VIDEO_FILE_INVALID',
  )

  // A history entry that points outside artifacts/ is skipped entirely.
  await rm(artifactPath)
  await writeFile(artifactPath, original)
  record.history = record.history.map((item) => item === previousEntry ? { ...item, file: 'artifacts/../../outside.json' } : item)
  await writeFile(join(cwd, 'data', 'projects', project.id, 'project.json'), JSON.stringify(record))
  assert.equal((await store.get(currentAgent, { projectId: project.id })).scriptPrevious, null)
  await assert.rejects(
    store.readScriptVersion(currentAgent, { projectId: project.id, revision: previousRevision }),
    (error) => error instanceof SpokenVideoStoreError && error.code === 'SPOKEN_VIDEO_NOT_FOUND',
  )
})

test('approveScript binds the exact script revision and refuses a stale confirmation', async (t) => {
  const cwd = await workspace(t)
  const store = new SpokenVideoProjectStore()
  const currentAgent = agent(cwd)
  let project = await projectWithScript(t, store, currentAgent)
  const firstRevision = (await store.get(currentAgent, { projectId: project.id })).artifacts.script.revision

  await assert.rejects(
    store.approveScript(currentAgent, { projectId: project.id, expectedScriptRevision: firstRevision + 1 }),
    (error) => error instanceof SpokenVideoStoreError && error.code === 'SPOKEN_VIDEO_REVISION_CONFLICT',
  )
  const approved = await store.approveScript(currentAgent, { projectId: project.id, expectedScriptRevision: firstRevision })
  assert.equal(approved.scriptApproval.revision, firstRevision)
  assert.equal(approved.scriptApproval.current, true)

  project = (await store.commit(currentAgent, request(project, 'script', { body: '确认之后又改了一版。' }, 'approve-v2'))).project
  await assert.rejects(
    store.approveScript(currentAgent, { projectId: project.id, expectedScriptRevision: firstRevision }),
    (error) => error instanceof SpokenVideoStoreError && error.code === 'SPOKEN_VIDEO_REVISION_CONFLICT',
    'confirming an old version must not silently approve the new text',
  )
  assert.equal((await store.get(currentAgent, { projectId: project.id })).scriptApproval.current, false)
  const currentRevision = (await store.get(currentAgent, { projectId: project.id })).artifacts.script.revision
  const reapproved = await store.approveScript(currentAgent, { projectId: project.id, expectedScriptRevision: currentRevision })
  assert.equal(reapproved.scriptApproval.revision, currentRevision)
  assert.equal(reapproved.scriptApproval.current, true)
})

test('an unknown legacy source stays unknown through compare and undo', async (t) => {
  const cwd = await workspace(t)
  const store = new SpokenVideoProjectStore()
  const currentAgent = agent(cwd)
  let project = await projectWithScript(t, store, currentAgent)
  project = (await store.commit(currentAgent, request(project, 'script', { body: '手动保存的第二版。' }, 'legacy-source-v2'))).project
  const detail = await store.get(currentAgent, { projectId: project.id })
  const previousRevision = detail.scriptPrevious.revision
  const record = await projectFile(cwd, project.id)
  const previousEntry = record.history.find((item) => item.stage === 'script' && item.revision === previousRevision)
  const artifactPath = join(cwd, 'data', 'projects', project.id, previousEntry.file)
  const legacy = JSON.parse(await readFile(artifactPath, 'utf8'))
  delete legacy.source
  await writeFile(artifactPath, JSON.stringify(legacy))

  const compared = await store.get(currentAgent, { projectId: project.id })
  assert.equal(compared.scriptPrevious.source, null, 'an unrecorded source is not presented as a manual save')
  assert.equal((await store.readScriptVersion(currentAgent, { projectId: project.id, revision: previousRevision })).source, null)

  const undo = await store.undoScript(currentAgent, {
    projectId: project.id, expectedRevision: compared.revision,
    expectedScriptRevision: compared.artifacts.script.revision, previousRevision,
    idempotencyKey: 'legacy-source-undo',
  })
  assert.equal(undo.restored.source, null)
  const restored = JSON.parse(await readFile(join(cwd, 'data', 'projects', project.id, undo.artifact.file), 'utf8'))
  assert.equal('source' in restored.data, false, 'the undo does not invent a manual origin for the legacy body')
})

test('a version outside the bounded history window is unavailable instead of guessed', async (t) => {
  const cwd = await workspace(t)
  const store = new SpokenVideoProjectStore()
  const currentAgent = agent(cwd)
  let project = await projectWithScript(t, store, currentAgent)
  const firstRevision = (await store.get(currentAgent, { projectId: project.id })).artifacts.script.revision
  project = (await store.commit(currentAgent, request(project, 'script', { body: '第二版。' }, 'window-v2'))).project
  const record = await projectFile(cwd, project.id)
  const currentEntry = record.history.find((item) => item.stage === 'script' && item.revision === project.artifacts?.script?.revision)
    || record.history.filter((item) => item.stage === 'script').at(-1)
  record.history = [...Array.from({ length: 99 }, (_, index) => ({ stage: 'signals', revision: index + 10 })), currentEntry]
  await writeFile(join(cwd, 'data', 'projects', project.id, 'project.json'), JSON.stringify(record))

  const detail = await store.get(currentAgent, { projectId: project.id })
  assert.equal(detail.scriptPrevious, null)
  assert.equal(detail.scriptPreviousUnavailable, 'history-window')
  await assert.rejects(
    store.readScriptVersion(currentAgent, { projectId: project.id, revision: firstRevision }),
    (error) => error instanceof SpokenVideoStoreError && error.code === 'SPOKEN_VIDEO_NOT_FOUND',
    'a version rotated out of project.history is not recoverable by scanning the directory',
  )
})
