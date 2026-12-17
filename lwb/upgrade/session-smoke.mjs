/** Keyless session acceptance: a real DSH session reaches auto-publish tools through a scripted model endpoint. */
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { once } from 'node:events'
import { createServer } from 'node:net'
import { setTimeout as delay } from 'node:timers/promises'
import { startMockLlmServer } from '../../vendor/deepseek-harness/packages/test-support/llm-mock-server/lib/index.js'
import { SpokenVideoProjectStore } from '../../lwb/packs/spoken-video/spoken-video-store.mjs'

const home = await realpath(await mkdtemp(join(tmpdir(), 'lwb-session-acceptance-')))
let mock = await startMockLlmServer({
  port: 0,
  apiKey: 'session-smoke-key',
  sequence: ['tool_call_success', 'success'],
  repeatLast: true,
  toolName: 'auto_publish_list',
  toolArguments: '{}',
  successText: '已读取发布任务与回执（脚本化模型响应）。',
})
let child, output = '', exited = false

async function stop() {
  if (!child || exited) return
  const done = once(child, 'exit')
  child.kill('SIGTERM')
  const timer = setTimeout(() => child.kill('SIGKILL'), 10_000)
  try { await done } finally { clearTimeout(timer) }
}

/** Seed one synthetic QC-passed spoken-video project; it is a tiny placeholder, never a real video. */
async function seedCompletedVideo(cwd) {
  await mkdir(cwd, { recursive: true })
  const store = new SpokenVideoProjectStore()
  const agent = { session: { header: { cwd } } }
  let project = await store.create(agent, { title: '发布草稿会话样片（合成）' })
  const request = (item, stage, payload) => ({
    projectId: item.id, expectedRevision: item.revision, stage, payload,
    idempotencyKey: `session-smoke-${stage}-0001`,
  })
  for (const [stage, payload] of [
    ['signals', { source: 'manual', text: '本地发布草稿链路验证用样片。' }],
    ['topic', { title: '发布草稿会话样片（合成）', angle: '本机合成样片，不是真实内容。' }],
    ['script', { body: '这是一段仅用于本地发布草稿链路验证的合成稿件。' }],
    ['voiceover', { notes: '合成样片，无真实配音。' }],
    ['subtitles', { srt: '1\n00:00:00,000 --> 00:00:01,000\n合成样片。' }],
  ]) {
    project = (await store.commit(agent, request(project, stage, payload))).project
    if (stage === 'script') project = await store.approveScript(agent, { projectId: project.id })
  }
  project = (await store.commitProduced(agent, {
    projectId: project.id, expectedRevision: project.revision, stage: 'video',
    idempotencyKey: 'session-smoke-video-0001', source: 'spoken-video/local-ffmpeg',
    payload: {
      mode: 'local-ffmpeg', renderer: 'local-ffmpeg', visualBrief: '合成链路验证样片。',
      sourceAudioFile: 'media/voiceovers/voice.wav', sourceSubtitleFile: 'media/subtitles/current.srt',
      video: { file: 'media/videos/video.mp4', mediaType: 'video/mp4', bytes: 1024, durationSeconds: 1, width: 1080, height: 1920, fps: 30, hasAudio: true },
    },
  })).project
  project = (await store.commitProduced(agent, {
    projectId: project.id, expectedRevision: project.revision, stage: 'qc',
    idempotencyKey: 'session-smoke-qc-0001', source: 'spoken-video/ffprobe',
    payload: { mode: 'automatic', reportFile: 'media/qc/video.json', passed: true, technical: { passed: true, issues: [], warnings: [], video: {}, audio: {}, subtitles: { cueCount: 1 } } },
  })).project
  project = (await store.commitProduced(agent, {
    projectId: project.id, expectedRevision: project.revision, stage: 'packaging',
    idempotencyKey: 'session-smoke-packaging-0001', source: 'spoken-video/publish-agent',
    payload: {
      mode: 'agent', taskId: '11111111-1111-4111-8111-111111111111',
      content: { title: '发布草稿会话样片（合成）', copy: '本地发布草稿链路验证用样片。', description: '仅用于本机链路验证的合成样片。', tags: ['合成测试'] },
      prompts: { landscape: '合成测试', portrait: '合成测试', negative: '无' }, covers: {}, imageProvider: null,
      coverErrors: {}, generatedAt: '2026-12-17T00:00:00.000Z',
    },
  })).project
  const dir = join(cwd, 'data', 'projects', project.id)
  await mkdir(join(dir, 'media', 'videos'), { recursive: true })
  await writeFile(join(dir, 'media', 'videos', 'video.mp4'), Buffer.alloc(1024, 0))
  return { id: project.id, title: project.title, version: project.revision }
}

try {
  const reservation = createServer()
  reservation.listen(0, '127.0.0.1')
  await once(reservation, 'listening')
  const port = reservation.address().port
  await new Promise(resolve => reservation.close(resolve))

  const env = { ...process.env }
  for (const key of ['DSH_HOME', 'LWB_DSH_HOME', 'LWB_PROFILE_DIR', 'LWB_PACK_REGISTRY', 'LWB_PACK_STATE_DIR', 'LWB_PACK_RUNTIME_DIR']) delete env[key]
  // Point the real DeepSeek adapter at the loopback Messages-compatible script;
  // no provider credential or external network request is involved.
  env.LWB_PRODUCT_HOME = home
  env.LWB_PROFILE_ID = 'lwb'
  env.DEEPSEEK_BASE_URL = `${mock.baseURL}/v1`
  env.DEEPSEEK_API_KEY = 'session-smoke-key'
  child = spawn(process.execPath, ['lwb/dsh-launcher.mjs', '--port', String(port), '--no-open'], {
    env, stdio: ['ignore', 'pipe', 'pipe'],
  })
  child.on('error', error => { exited = true; output += error.message })
  child.on('exit', () => { exited = true })
  for (const stream of [child.stdout, child.stderr]) stream.on('data', data => { output = (output + data).slice(-100_000) })

  let address
  for (let attempt = 0; attempt < 300; attempt++) {
    address = output.match(/http:\/\/127\.0\.0\.1:\d+\/\?token=[^\s]+/)?.[0]
    if (address) break
    if (exited) throw new Error('Host exited before readiness')
    await delay(100)
  }
  if (!address) throw new Error('Host readiness timed out')
  const origin = new URL(address).origin
  const auth = await fetch(address, { redirect: 'manual', signal: AbortSignal.timeout(10_000) })
  const cookie = auth.headers.get('set-cookie')?.split(';')[0]
  assert.ok(cookie, 'native DSH authentication must issue a cookie')

  let rpcId = 0
  const rpc = async (method, args = {}) => {
    const response = await fetch(`${origin}/api/${method}`, {
      method: 'POST', signal: AbortSignal.timeout(60_000),
      headers: { 'content-type': 'application/json', cookie, origin },
      body: JSON.stringify({ type: 'client-request', rpcId: `session-acceptance-${++rpcId}`, method, payload: { args } }),
    })
    assert.equal(response.status, 200, method)
    const { result } = await response.json()
    assert.equal(result.ok, true, `${method}: ${result.error?.message}`)
    return result.value
  }

  const runSession = async ({ requestId, prompt, successText }) => {
    const created = await rpc('session/create', { request: { cwd: process.cwd() } })
    assert.ok(created.sessionId, 'session/create should return a session id')
    const selected = await rpc('session/selectModel', {
      request: { sessionId: created.sessionId, provider: 'deepseek-official', model: 'deepseek-flash', reasoningEffort: 'off' },
    })
    assert.equal(selected.selected.model, 'deepseek-flash')
    const accepted = await rpc('session/prompt', {
      request: {
        requestId, sessionId: created.sessionId, mode: 'queue',
        content: [{ type: 'text', text: prompt }], clientTimeZone: 'Asia/Shanghai',
      },
    })
    assert.equal(accepted.accepted, true)
    let events = []
    for (let attempt = 0; attempt < 150; attempt++) {
      await delay(250)
      const page = await rpc('session/page', { request: { address: { kind: 'session', sessionId: created.sessionId }, maxMessages: 60 } })
      events = (page.records || []).map(row => row.event).filter(Boolean)
      if (events.some(event => event.type === 'tool/result') && events.some(event => event.type === 'turn/end')) break
    }
    const call = events.find(event => event.type === 'tool/call')
    const result = events.find(event => event.type === 'tool/result')
    assert.ok(call, 'the session should record a tool call')
    assert.ok(result, 'the session should record a tool result')
    const body = JSON.parse(result.data.message.content.map(part => part.text || '').join(''))
    const final = events.filter(event => event.type === 'assistant/message')
      .map(event => event.data.message.content.filter(part => part.type === 'text').map(part => part.text).join(''))
      .filter(Boolean).pop()
    if (successText !== undefined) assert.equal(final, successText)
    return { call, body, events }
  }

  const loaded = await rpc('lwbPacks/load', { request: { id: 'auto-publish' } })
  assert.equal(loaded.status, 'loaded')
  const created = await rpc('session/create', { request: { cwd: process.cwd() } })
  assert.ok(created.sessionId, 'session/create should return a session id')
  const selected = await rpc('session/selectModel', {
    request: { sessionId: created.sessionId, provider: 'deepseek-official', model: 'deepseek-flash', reasoningEffort: 'off' },
  })
  assert.equal(selected.selected.model, 'deepseek-flash')
  const prompt = '请调用 auto_publish_list 查看当前发布任务和回执。'
  const accepted = await rpc('session/prompt', {
    request: {
      requestId: 'session-smoke-1', sessionId: created.sessionId, mode: 'queue',
      content: [{ type: 'text', text: prompt }], clientTimeZone: 'Asia/Shanghai',
    },
  })
  assert.equal(accepted.accepted, true)

  let page = null
  let last = null
  for (let attempt = 0; attempt < 150; attempt++) {
    await delay(250)
    page = await rpc('session/page', { request: { address: { kind: 'session', sessionId: created.sessionId }, maxMessages: 60 } })
    const events = (page.records || []).map(row => row.event).filter(Boolean)
    last = events
    if (events.some(event => event.type === 'tool/result') && events.some(event => event.type === 'turn/end')) break
  }
  const events = last || []
  const call = events.find(event => event.type === 'tool/call')
  const result = events.find(event => event.type === 'tool/result')
  assert.ok(call, 'the session should record an auto_publish_list tool call')
  assert.equal(call.data.name, 'auto_publish_list')
  assert.equal(call.data.arguments, '{}')
  assert.ok(result, 'the session should record a tool result')
  const body = JSON.parse(result.data.message.content.map(part => part.text || '').join(''))
  assert.equal(body.count, 0, 'a fresh scratch home starts with no publish tasks')
  assert.equal(body.total, 0)
  assert.deepEqual(body.tasks, [])
  assert.match(body.hint, /多平台自动发布/u)
  const final = events.filter(event => event.type === 'assistant/message')
    .map(event => event.data.message.content.filter(part => part.type === 'text').map(part => part.text).join(''))
    .filter(Boolean).pop()
  assert.equal(final, '已读取发布任务与回执（脚本化模型响应）。')

  const firstRequest = mock.requests[0]
  const visible = (firstRequest?.body?.tools || []).map(tool => tool.name)
  for (const name of ['auto_publish_list', 'auto_publish_inspect', 'auto_publish_prepare_draft']) {
    assert.ok(visible.includes(name), `${name} should be offered to the session model`)
  }
  assert.equal(firstRequest.body.model, 'deepseek-flash')

  // A second session reaches the same tool transport with a real cross-pack
  // handoff: one synthetic QC-passed video becomes an unsubmitted draft.
  const spoken = await rpc('lwbPacks/load', { request: { id: 'spoken-video' } })
  assert.equal(spoken.status, 'loaded')
  const sample = await seedCompletedVideo(join(home, 'pack-state', 'workspaces', 'spoken-video'))
  const studio = await rpc('lwbPacks/studio')
  assert.ok(
    (studio.sources || []).some(source => (source.rows || []).some(row => row.type === 'video' && row.id === sample.id)),
    'the seeded synthetic video should be a studio video candidate',
  )
  const mockPort = mock.port
  await mock.close()
  let rebound = false
  for (let attempt = 0; attempt < 20; attempt++) {
    try {
      mock = await startMockLlmServer({
        port: mockPort,
        apiKey: 'session-smoke-key',
        sequence: ['tool_call_success', 'success'],
        repeatLast: true,
        toolName: 'auto_publish_prepare_draft',
        toolArguments: JSON.stringify({ instruction: `把《${sample.title}》发到B站，立即发布` }),
        successText: '发布草稿已准备好（脚本化模型响应）。',
      })
      rebound = true
      break
    } catch (error) {
      if (attempt === 19) throw error
      await delay(200)
    }
  }
  assert.equal(rebound, true)
  const beforeDraft = await rpc('autoPublish/overview')
  const draftSession = await runSession({
    requestId: 'session-smoke-2',
    prompt: `请调用 auto_publish_prepare_draft，把《${sample.title}》发到B站，立即发布。`,
    successText: '发布草稿已准备好（脚本化模型响应）。',
  })
  assert.equal(draftSession.call.data.name, 'auto_publish_prepare_draft')
  assert.equal(draftSession.body.status, 'draft_ready')
  assert.equal(draftSession.body.video?.from, 'spoken-video')
  assert.ok(draftSession.body.taskId, 'draft_ready should name the created draft task')
  const bilibili = (draftSession.body.platforms || []).find(row => row.platform === 'bilibili')
  assert.equal(bilibili?.schedule?.mode, 'immediate')
  assert.equal(draftSession.body.batch, null)
  assert.ok((draftSession.body.blockers || []).some(line => line.includes('4:3')), 'the placeholder draft should still block on its missing cover')
  const afterDraft = await rpc('autoPublish/overview')
  assert.equal(afterDraft.tasks.length, beforeDraft.tasks.length + 1, 'exactly one draft task should be created')
  assert.equal(afterDraft.runs.length, beforeDraft.runs.length, 'draft preparation must not create any run')
  assert.equal(afterDraft.runs.length, 0)
  const secondVisible = (mock.requests[0]?.body?.tools || []).map(tool => tool.name)
  assert.ok(secondVisible.includes('auto_publish_prepare_draft'))

  // A third session inspects the newly created draft and confirms it still has
  // no execution run attached.
  const inspectPort = mock.port
  await mock.close()
  let inspectBound = false
  for (let attempt = 0; attempt < 20; attempt++) {
    try {
      mock = await startMockLlmServer({
        port: inspectPort,
        apiKey: 'session-smoke-key',
        sequence: ['tool_call_success', 'success'],
        repeatLast: true,
        toolName: 'auto_publish_inspect',
        toolArguments: JSON.stringify({ taskId: draftSession.body.taskId }),
        successText: '已查看这条发布草稿的详细回执（脚本化模型响应）。',
      })
      inspectBound = true
      break
    } catch (error) {
      if (attempt === 19) throw error
      await delay(200)
    }
  }
  assert.equal(inspectBound, true)
  const inspectSession = await runSession({
    requestId: 'session-smoke-3',
    prompt: `请调用 auto_publish_inspect 查看刚创建的发布草稿 ${draftSession.body.taskId} 的详细回执。`,
    successText: '已查看这条发布草稿的详细回执（脚本化模型响应）。',
  })
  assert.equal(inspectSession.call.data.name, 'auto_publish_inspect')
  assert.equal(inspectSession.body.status, 'ok')
  assert.ok(inspectSession.body.task, 'inspect should return the draft task')
  assert.equal(inspectSession.body.runs.length, 0, 'the draft still has no execution run')
  const afterInspect = await rpc('autoPublish/overview')
  assert.equal(afterInspect.tasks.length, afterDraft.tasks.length, 'inspect must not create or delete tasks')
  assert.equal(afterInspect.runs.length, 0, 'inspect must not create any run')
  const thirdVisible = (mock.requests[0]?.body?.tools || []).map(tool => tool.name)
  assert.ok(thirdVisible.includes('auto_publish_inspect'))
  console.log(`Session acceptance passed: ${visible.length} tools offered; auto_publish_list, draft-ready auto_publish_prepare_draft and auto_publish_inspect executed in real DSH sessions with a scripted model endpoint (${beforeDraft.tasks.length}→${afterDraft.tasks.length} drafts, 0 runs).`)
} catch (error) {
  console.error(output.replace(/token=[^\s&]+/gu, 'token=[redacted]'))
  throw error
} finally {
  await stop()
  await mock.close()
  await rm(home, { recursive: true, force: true })
}
