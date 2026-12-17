import assert from 'node:assert/strict'
import test from 'node:test'
import { createServer } from 'node:http'
import { once } from 'node:events'
import { LwbModelAdapter, lwbProfile } from '../dsh-adapter/lwb-model.mjs'
import { LWB_FALLBACK_OUTPUT_TOKENS } from '../dsh-adapter/pi-ai-defaults.mjs'
import { Config } from '@deepseek-ai/dsh-llm-pi-ai'
import { createAssistantMessage, createToolResultMessage, createUserMessage } from '@deepseek-ai/dsh-llm'

test('LWB delegates real SSE and tool calls to the official adapter with managed credentials', async t => {
  const requests = []
  const server = createServer(async (req, res) => {
    let raw = ''; for await (const data of req) raw += data
    requests.push({ path: req.url, key: req.headers.authorization, body: JSON.parse(raw) })
    res.writeHead(200, { 'content-type': 'text/event-stream' })
    const chunk = (delta, finish_reason = null) => res.write(`data: ${JSON.stringify({ id: 'msg-1', object: 'chat.completion.chunk', created: 1, model: 'deepseek-v4.1-flash', choices: [{ index: 0, delta, finish_reason }] })}\n\n`)
    if (requests.length === 1) { chunk({ role: 'assistant', content: '你好' }); chunk({}, 'stop') }
    else { chunk({ role: 'assistant', tool_calls: [{ index: 0, id: 'call-1', type: 'function', function: { name: 'lookup', arguments: '{"q":"test"}' } }] }); chunk({}, 'tool_calls') }
    res.end('data: [DONE]\n\n')
  })
  server.listen(0, '127.0.0.1'); await once(server, 'listening'); t.after(() => { server.closeAllConnections(); server.close() })
  const entry = { id: 'deepseek-v4.1-flash', name: 'DeepSeek V4.1 Flash', available: true, supportsTools: true, supportsVision: true, contextWindow: 1000000, maxOutputTokens: 393216 }
  const client = { baseUrl: `http://127.0.0.1:${server.address().port}`, generation: 0, serviceAbort: new AbortController(), catalog: async () => ({ models: [entry] }), readSession: async () => ({ user: { id: '7' } }), assertGeneration(g) { assert.equal(g, this.generation) }, serviceCredential: async () => ({ apiKey: 'local-test-key' }), changed() {} }
  const adapter = new LwbModelAdapter(client, { get() {} })
  const advertised = (await adapter.listModels())[0]
  assert.equal(advertised.name, 'DeepSeek V4.1 Flash')
  // The catalog's own capability is advertised unchanged; ATS owns the request budget.
  assert.equal(advertised.maxOutputTokens, 393216)
  assert.equal(advertised.defaultMaxTokens, undefined)
  const prepared = await adapter.prepareCall('lwb', 'deepseek-v4.1-flash')
  assert.equal(prepared.model.maxOutputTokens, 393216)
  assert.equal(prepared.model.defaultMaxTokens, undefined)
  const options = { provider: 'lwb', model: 'deepseek-v4.1-flash', messages: [createUserMessage({ content: [{ type: 'text', text: '测试' }], source: { kind: 'plugin', plugin: 'test' } })] }
  const textChunks = []; for await (const chunk of prepared.stream(options)) textChunks.push(chunk)
  assert.ok(JSON.stringify(textChunks).includes('你好'), JSON.stringify(textChunks))
  assert.ok(!textChunks.some(chunk => chunk.type === 'error'), JSON.stringify(textChunks))
  const toolChunks = []; for await (const chunk of adapter.stream({ ...options, tools: [{ name: 'lookup', description: 'test lookup', parameters: { type: 'object', properties: { q: { type: 'string' } }, required: ['q'] } }] })) toolChunks.push(chunk)
  assert.ok(JSON.stringify(toolChunks).includes('lookup'), JSON.stringify(toolChunks))
  assert.ok(JSON.stringify(toolChunks).includes('call-1'), JSON.stringify(toolChunks))
  assert.equal(requests.length, 2)
  assert.equal(requests[0].path, '/api/v2/chat/completions')
  assert.equal(requests[0].key, 'Bearer local-test-key')
  assert.equal(requests[0].body.model, 'deepseek-v4.1-flash')
  // ATS fills the request budget; the client must not declare max_tokens.
  assert.equal('max_tokens' in requests[0].body, false)
  assert.equal('max_tokens' in requests[1].body, false)
  assert.equal(requests[1].body.tools[0].function.name, 'lookup')
  client.generation++
  await assert.rejects(async () => { for await (const _ of prepared.stream(options)) {} }, /账号已变更/)
  assert.equal(requests.length, 2)
})

test('LWB leaves the output budget to ATS and honours an explicit caller cap', async t => {
  const requests = []
  const server = createServer(async (req, res) => {
    let raw = ''; for await (const data of req) raw += data
    requests.push(JSON.parse(raw))
    res.writeHead(200, { 'content-type': 'text/event-stream' })
    res.write(`data: ${JSON.stringify({ id: 'm', object: 'chat.completion.chunk', created: 1, model: 'x', choices: [{ index: 0, delta: { role: 'assistant', content: 'ok' }, finish_reason: null }] })}\n\n`)
    res.write(`data: ${JSON.stringify({ id: 'm', object: 'chat.completion.chunk', created: 1, model: 'x', choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] })}\n\n`)
    res.end('data: [DONE]\n\n')
  })
  server.listen(0, '127.0.0.1'); await once(server, 'listening'); t.after(() => { server.closeAllConnections(); server.close() })
  const models = [
    { id: 'kimi-k3', name: 'Kimi-K3', available: true, supportsTools: true, supportsVision: true, contextWindow: 1000000, maxOutputTokens: 1048576 },
    { id: 'low-cap', name: 'Low', available: true, supportsTools: true, contextWindow: 262144, maxOutputTokens: 20000 },
    { id: 'no-cap', name: 'Unstated', available: true, supportsTools: true, contextWindow: 131072 },
  ]
  const client = { baseUrl: `http://127.0.0.1:${server.address().port}`, generation: 0, serviceAbort: new AbortController(), catalog: async () => ({ models }), readSession: async () => ({ user: { id: '7' } }), assertGeneration() {}, serviceCredential: async () => ({ apiKey: 'k' }), changed() {} }
  const adapter = new LwbModelAdapter(client, { get() {} })
  const message = createUserMessage({ content: [{ type: 'text', text: 'hi' }], source: { kind: 'plugin', plugin: 'test' } })
  const byId = new Map((await adapter.listModels()).map(model => [model.id, model]))
  // The advertised capability stays the official ceiling; ATS owns the request budget.
  assert.equal(byId.get('kimi-k3').maxOutputTokens, 1048576)
  assert.equal(byId.get('kimi-k3').defaultMaxTokens, undefined)
  assert.equal(byId.get('low-cap').maxOutputTokens, 20000)
  assert.equal(byId.get('low-cap').defaultMaxTokens, undefined)
  // An unstated capability falls back to the catalog fallback, not a request cap.
  assert.equal(byId.get('no-cap').maxOutputTokens, LWB_FALLBACK_OUTPUT_TOKENS)
  assert.equal(byId.get('no-cap').defaultMaxTokens, undefined)
  for (const id of ['kimi-k3', 'low-cap', 'no-cap']) {
    const prepared = await adapter.prepareCall('lwb', id)
    for await (const _ of prepared.stream({ provider: 'lwb', model: id, messages: [message] })) {}
  }
  const explicit = await adapter.prepareCall('lwb', 'kimi-k3')
  for await (const _ of explicit.stream({ provider: 'lwb', model: 'kimi-k3', messages: [message], maxTokens: 131072 })) {}
  assert.deepEqual(requests.map(body => [body.model, body.max_tokens]), [
    ['kimi-k3', undefined],
    ['low-cap', undefined],
    ['no-cap', undefined],
    ['kimi-k3', 131072],
  ])
})

test('LWB retries transient provider failures instead of ending the turn', () => {
  const adapter = new LwbModelAdapter({}, { get() {} })
  const policy = adapter.providerRetryPolicy()
  // An upstream engine abort reports `SERVER`; without a retry the 500 ends the
  // whole turn, which for a task run is minutes of work thrown away.
  assert.equal(policy.mode, 'normal')
  assert.ok(policy.maxRetries > 0, 'transient failures must be retried')
  assert.ok(policy.retryableCodes.includes('SERVER'), 'an engine abort is a transient failure')
  assert.ok(policy.retryableCodes.includes('RATE_LIMIT'))
  assert.ok(policy.retryableCodes.includes('TIMEOUT'))
})

test('the LWB profile restates no default the provider schema already owns', () => {
  // Read the defaults the way the provider does, not through our own module, so a
  // pasted-back number fails here instead of outliving an upstream release. This is
  // the guard for the drift that cost a 47-minute video run: the profile pinned the
  // stream idle deadline at 90s while upstream had already moved to 300s, and the
  // image budgets were 4.8x/10x looser than official.
  const official = Config({ providers: { lwb: {} } }).providers.get().lwb
  const profile = lwbProfile({ baseURL: 'https://example.invalid/api/v2', modelMaxTokens: 4096, piProvider: { id: 'lwb' } })
  for (const key of ['streamIdleTimeoutMs', 'maxRequestImageBytes', 'requestImagePixelBudget', 'requestImageMaxBytes']) {
    assert.equal(profile[key], official[key], `${key} 必须跟随已安装的 llm-pi-ai 默认值`)
  }
  // The request budget is ATS's; the retry budget is the only request control
  // LWB still overrides here.
  assert.equal(profile.defaultMaxTokens, 4096, 'the profile only carries a catalog fallback')
  assert.equal(profile.configuredMaxTokens.size, 0, 'DSH must not inject a request cap')
  assert.equal(profile.retryPolicy.maxRetries, 2)
  assert.equal(profile.baseURL, 'https://example.invalid/api/v2', 'runtime handles stay ours')
  assert.ok(profile.configuredMaxTokens instanceof Map, 'Maps are merged after the schema, which rejects them')
})

test('LWB normalizes a tool-only assistant turn to an empty content string', async t => {
  // The production shape: the model spent a turn on reasoning + one tool call,
  // produced no visible text, and the next request replayed that assistant
  // message with `content: null`. ATS rejected the whole request with
  // `400 messages[n].content must be a string or a non-empty array`.
  const requests = []
  const server = createServer(async (req, res) => {
    let raw = ''; for await (const data of req) raw += data
    requests.push(JSON.parse(raw))
    res.writeHead(200, { 'content-type': 'text/event-stream' })
    res.write(`data: ${JSON.stringify({ id: 'm', object: 'chat.completion.chunk', created: 1, model: 'deepseek-v4.1-flash', choices: [{ index: 0, delta: { role: 'assistant', content: 'ok' }, finish_reason: null }] })}\n\n`)
    res.write(`data: ${JSON.stringify({ id: 'm', object: 'chat.completion.chunk', created: 1, model: 'deepseek-v4.1-flash', choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] })}\n\n`)
    res.end('data: [DONE]\n\n')
  })
  server.listen(0, '127.0.0.1'); await once(server, 'listening'); t.after(() => { server.closeAllConnections(); server.close() })
  const entry = { id: 'deepseek-v4.1-flash', name: 'DeepSeek V4.1 Flash', available: true, supportsTools: true, supportsVision: true, contextWindow: 1000000, maxOutputTokens: 393216 }
  const client = { baseUrl: `http://127.0.0.1:${server.address().port}`, generation: 0, serviceAbort: new AbortController(), catalog: async () => ({ models: [entry] }), readSession: async () => ({ user: { id: '7' } }), assertGeneration() {}, serviceCredential: async () => ({ apiKey: 'k' }), changed() {} }
  const adapter = new LwbModelAdapter(client, { get() {} })
  const user = createUserMessage({ content: [{ type: 'text', text: 'hi' }], source: { kind: 'plugin', plugin: 'test' } })
  const assistant = createAssistantMessage({
    content: [
      { type: 'reasoning', text: 'plan' },
      { type: 'tool-call', id: 'call-1', name: 'lookup', arguments: '{"q":"test"}' },
    ],
    source: {
      provider: 'lwb',
      model: 'deepseek-v4.1-flash',
      replayState: {
        kind: 'pi-ai',
        version: 2,
        api: 'openai-completions',
        provider: 'lwb',
        model: 'deepseek-v4.1-flash',
        stopReason: 'toolUse',
        blocks: [{ type: 'reasoning', thinkingSignature: 'reasoning_content' }, { type: 'tool-call' }],
      },
    },
  })
  const toolResult = createToolResultMessage({ callId: 'call-1', content: [{ type: 'text', text: 'ok' }], isError: false })
  const prepared = await adapter.prepareCall('lwb', 'deepseek-v4.1-flash')
  for await (const _ of prepared.stream({ provider: 'lwb', model: 'deepseek-v4.1-flash', messages: [user, assistant, toolResult] })) {}

  assert.equal(requests.length, 1)
  const sentAssistant = requests[0].messages.find(message => message.role === 'assistant')
  assert.equal(sentAssistant.content, '', 'tool-only content is sent as an empty string')
  assert.equal(sentAssistant.tool_calls[0].function.name, 'lookup', 'the tool call itself is preserved')
})

test('a gateway-timeout finish chunk becomes a non-retryable provider error', async t => {
  // ATS closes its own 60-minute timer with `finish_reason: "upstream_error"`
  // so a bare EOF is not mistaken for a retryable transport drop. Verify the
  // client turns that terminal chunk into PI_AI_ERROR, which the LWB retry
  // policy does not retry.
  const server = createServer(async (req, res) => {
    for await (const _ of req) { /* drain */ }
    res.writeHead(200, { 'content-type': 'text/event-stream' })
    res.write(`data: ${JSON.stringify({ id: 'm', object: 'chat.completion.chunk', created: 1, model: 'deepseek-v4.1-flash', choices: [{ index: 0, delta: { role: 'assistant', content: 'partial' }, finish_reason: null }] })}\n\n`)
    res.write(`data: ${JSON.stringify({ id: 'm', object: 'chat.completion.chunk', created: 1, model: 'deepseek-v4.1-flash', choices: [{ index: 0, delta: {}, finish_reason: 'upstream_error' }] })}\n\n`)
    res.end('data: [DONE]\n\n')
  })
  server.listen(0, '127.0.0.1'); await once(server, 'listening'); t.after(() => { server.closeAllConnections(); server.close() })
  const entry = { id: 'deepseek-v4.1-flash', name: 'DeepSeek V4.1 Flash', available: true, supportsTools: true, supportsVision: true, contextWindow: 1000000, maxOutputTokens: 393216 }
  const client = { baseUrl: `http://127.0.0.1:${server.address().port}`, generation: 0, serviceAbort: new AbortController(), catalog: async () => ({ models: [entry] }), readSession: async () => ({ user: { id: '7' } }), assertGeneration() {}, serviceCredential: async () => ({ apiKey: 'k' }), changed() {} }
  const adapter = new LwbModelAdapter(client, { get() {} })
  const prepared = await adapter.prepareCall('lwb', 'deepseek-v4.1-flash')
  const chunks = []
  for await (const chunk of prepared.stream({ provider: 'lwb', model: 'deepseek-v4.1-flash', messages: [createUserMessage({ content: [{ type: 'text', text: 'hi' }], source: { kind: 'plugin', plugin: 'test' } })] })) chunks.push(chunk)
  const finish = chunks.find(chunk => chunk.type === 'finish')
  assert.equal(finish.reason.kind, 'error')
  assert.equal(finish.reason.failure.code, 'PI_AI_ERROR')
  assert.match(finish.reason.failure.message, /upstream_error/u)
  assert.equal(adapter.providerRetryPolicy().retryableCodes.includes('PI_AI_ERROR'), false, 'a gateway timeout is not retried')
})
