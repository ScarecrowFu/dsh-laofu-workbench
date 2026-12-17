/** Keyless session acceptance: a real DSH session reaches auto-publish tools through a scripted model endpoint. */
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { mkdtemp, realpath, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { once } from 'node:events'
import { createServer } from 'node:net'
import { setTimeout as delay } from 'node:timers/promises'
import { startMockLlmServer } from '../../vendor/deepseek-harness/packages/test-support/llm-mock-server/lib/index.js'

const home = await realpath(await mkdtemp(join(tmpdir(), 'lwb-session-acceptance-')))
const mock = await startMockLlmServer({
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
  console.log(`Session acceptance passed: ${visible.length} tools offered; auto_publish_list executed in a real DSH session with a scripted model endpoint.`)
} catch (error) {
  console.error(output.replace(/token=[^\s&]+/gu, 'token=[redacted]'))
  throw error
} finally {
  await stop()
  await mock.close()
  await rm(home, { recursive: true, force: true })
}
