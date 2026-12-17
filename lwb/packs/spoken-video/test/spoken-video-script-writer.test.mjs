import assert from 'node:assert/strict'
import test from 'node:test'
import { createScriptWriterExecutor } from '../spoken-video-script-writer.mjs'

function harness({ answers, reason = 'completed' }) {
  const observers = []
  const prompts = []
  let options = null
  const queue = [...answers]
  const ctx = {
    on: (type, handler, config) => {
      if (type === 'session/event') observers.push({ handler, config })
      return () => {}
    },
    lwbPackServices: {
      forPack: (id) => ({
        id,
        signal: new AbortController().signal,
        withAgent: async (operation, _signal, withOptions) => {
          options = withOptions
          let seq = 0
          const agent = {
            id: 'writer-session-1',
            session: { get seq() { return seq } },
            followup: (message) => {
              const text = (message.content || []).map((item) => item.text || '').join('')
              prompts.push(text)
              const answer = queue.shift() ?? ''
              seq += 1
              for (const observer of observers) {
                observer.handler({ id: agent.id }, { type: 'assistant/message', seq, data: { message: { content: [{ type: 'text', text: answer }] } } })
                observer.handler({ id: agent.id }, { type: 'turn/end', seq: seq + 1, data: { reason: { kind: reason } } })
              }
            },
            whenIdle: async () => {},
          }
          return operation(agent)
        },
      }),
    },
  }
  const executor = createScriptWriterExecutor({ ctx, packId: 'spoken-video', fallback: async () => ({ script: 'fallback' }) })
  return { executor, prompts, getOptions: () => options }
}

function makeInput(overrides = {}) {
  const capture = { started: null, events: [] }
  return {
    capture,
    input: {
      prompt: '写一篇稿子',
      schema: { type: 'object', required: ['script'] },
      agent: { id: 'parent', options: { provider: 'lwb', model: 'qwen4-max', reasoningEffort: 'high' } },
      onDshStarted: (run) => { capture.started = run },
      onDshEvent: (event) => { capture.events.push(event) },
      ...overrides,
    },
  }
}

test('the writer runs one tool-less turn and parses the JSON answer', async () => {
  const { executor, prompts, getOptions } = harness({
    answers: ['好的：\n```json\n{"title":"标题","script":"正文"}\n```'],
  })
  const { input, capture } = makeInput()
  const draft = await executor(input)
  assert.deepEqual(draft, { title: '标题', script: '正文' })
  assert.deepEqual(prompts, ['写一篇稿子'])
  assert.ok(capture.started.childSessionId)
  assert.ok(capture.events.some((event) => event.type === 'assistant/message'))
  const options = getOptions()
  assert.equal(options.policy.tools, 'none')
  assert.ok(options.policy.system.includes('没有任何工具'))
  assert.ok(options.policy.system.includes('只输出一个 JSON 对象'))
  assert.deepEqual(options.agentOptions, { provider: 'lwb', model: 'qwen4-max', reasoningEffort: 'high' })
})

test('a malformed answer is repaired with exactly one follow-up turn', async () => {
  const { executor, prompts } = harness({ answers: ['我想想怎么写。', '{"script":"第二遍正文"}'] })
  const draft = await executor(makeInput().input)
  assert.equal(draft.script, '第二遍正文')
  assert.equal(prompts.length, 2)
  assert.ok(prompts[1].includes('JSON'))
})

test('a turn that did not complete fails the generation with its reason', async () => {
  const { executor } = harness({ answers: ['{"script":"正文"}'], reason: 'max-tokens' })
  await assert.rejects(executor(makeInput().input), /max-tokens/u)
})

test('without the owned-agent policy seam the structured fallback still runs', async () => {
  const executor = createScriptWriterExecutor({
    ctx: { on: () => () => {} },
    packId: 'spoken-video',
    fallback: async () => ({ script: 'fallback' }),
  })
  assert.equal((await executor(makeInput().input)).script, 'fallback')
})
