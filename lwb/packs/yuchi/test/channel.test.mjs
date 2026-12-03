import assert from 'node:assert/strict'
import test from 'node:test'
import { FeishuChannel } from '../channel.mjs'
import { VOICE_MARK } from '../persona.mjs'

/** One channel's slice, before anything is configured — the shape `store.mjs` writes. */
const CHANNEL = { appId: '', peerId: '', enabled: false, seenIds: [], lastAt: null, lastError: null, lastVoiceError: null }

function assistant(text, seq) {
  // The number belongs to the event, as on the wire: a wrapper-level `seq` is
  // what the reader would silently miss on a real host.
  return { type: 'event', event: { type: 'assistant/message', seq, data: { content: [{ type: 'text', text }] } } }
}

/** A Session whose log a fake `inbound` can append to, so "did this turn speak" is real. */
function fakeSession(records = []) {
  const box = { records }
  return {
    id: 'main-1',
    box,
    // eslint-disable-next-line require-yield
    async *follow() { yield { type: 'snapshot', records: box.records } },
    whenIdle: async () => {},
  }
}

/** A client whose sends are recorded, so ordering is assertable. */
function fakeSdk(calls) {
  const content = (raw) => {
    const parsed = JSON.parse(raw)
    return parsed.text ?? parsed.file_key
  }
  class Client {
    constructor() {
      this.im = {
        message: {
          reply: async ({ path, data }) => { calls.push(['reply', path.message_id, content(data.content)]) },
          create: async ({ params, data }) => { calls.push(['create', params.receive_id_type, content(data.content)]) },
        },
        v1: {
          file: {
            create: async ({ data }) => {
              calls.push(['upload', data.file_type, data.file_name, data.duration, data.file?.length ?? 0])
              return { file_key: 'file_v2_test' }
            },
          },
        },
      }
    }
  }
  class EventDispatcher { register() { return this } }
  class WSClient {
    constructor(options) { this.options = options }
    async start() { this.options.onReady?.() }
    close() {}
  }
  return { Client, EventDispatcher, WSClient, LoggerLevel: { warn: 2 } }
}

function event(overrides = {}) {
  return {
    event: {
      sender: { sender_type: 'user', sender_id: { open_id: 'ou-1' } },
      message: {
        message_id: 'om-1', chat_type: 'p2p', message_type: 'text',
        content: JSON.stringify({ text: '在吗' }),
        ...overrides,
      },
    },
  }
}

/**
 * @param options.replyWith - text the fake turn "says"; omit for a turn that said nothing.
 * @param options.inboundError - failure the host raises when admitting the message.
 * @param options.inboundHold - promise the fake host waits on before accepting.
 * @param options.speak - injected synthesis; defaults to a speaker that refuses, so
 *   a test that never expects audio cannot quietly start sending it.
 * @param options.voice - the fish's voice settings (`mode` decides whether she speaks).
 */
function harness({ channel: channelState, replyWith, records = [], inboundError, inboundHold, speak, voice } = {}) {
  const session = fakeSession(records)
  const calls = []
  const sent = []
  let state = {
    id: 'fish-1',
    channels: { feishu: { ...CHANNEL, ...channelState } },
    voice: voice || { mode: 'self' },
    mood: { emotion: 'neutral' },
  }
  const fish = {
    store: {
      stateOf: () => state,
      save: async (patch) => { state = { ...state, ...patch } },
    },
    ensureSession: async () => session,
  }
  const scope = {
    sessions: {
      inbound: async (sessionId, message) => {
        if (inboundHold) await inboundHold
        if (inboundError) throw inboundError
        sent.push([sessionId, message])
        if (replyWith) session.box.records = [...session.box.records, assistant(replyWith, 2)]
      },
    },
    credentials: { resolve: async () => ({ value: 'secret-value' }), set: async () => {} },
  }
  const sdk = fakeSdk(calls)
  const channel = new FeishuChannel({
    scope, fish, sdk,
    speak: speak || (async () => ({ ok: false, reason: '这个用例没有注入语音' })),
  })
  channel.client = new sdk.Client()
  return { channel, calls, sent, fish, session, stateOf: () => state }
}

/**
 * One message in, one message out. Nothing is said while the turn runs: the
 * callback is answered by `receive` returning, so a placeholder line would be a
 * message the user has to read past on every turn.
 */
test('a text message is handed to her conversation and answered, with nothing said in between', async () => {
  const { channel, calls, sent } = harness({ replyWith: '在的呀', records: [assistant('旧回答', 1)] })
  await channel.receive(event())
  await channel.idle()
  assert.deepEqual(sent, [['main-1', { text: '在吗', channel: 'feishu', externalId: 'ou-1', messageId: 'om-1' }]])
  assert.deepEqual(calls, [['reply', 'om-1', '在的呀']])
})

/**
 * Feishu retries until it is satisfied. Answering the same id twice is the
 * failure the user actually notices.
 */
test('a redelivered message id is dropped before it can be answered twice', async () => {
  const { channel, calls, sent } = harness({ channel: { peerId: 'ou-1', enabled: true, seenIds: ['om-1'] } })
  assert.deepEqual(await channel.receive(event()), { skipped: 'duplicate' })
  assert.equal(calls.length, 0)
  assert.equal(sent.length, 0)
})

/** Group chats, images and the bot's own echoes are not conversations. */
test('only a text message in a single chat is admitted', async () => {
  const { channel, sent } = harness()
  assert.deepEqual(await channel.receive(event({ chat_type: 'group' })), { skipped: 'not-p2p' })
  assert.deepEqual(await channel.receive(event({ message_type: 'image', content: '{"image_key":"k"}' })), { skipped: 'not-text' })
  const fromBot = event()
  fromBot.event.sender.sender_type = 'app'
  assert.deepEqual(await channel.receive(fromBot), { skipped: 'not-user' })
  assert.equal(sent.length, 0)
})

/**
 * A turn that ends in thinking only produces no text. Going silent reads exactly
 * like the bot being dead, so the user is told instead.
 */
test('a turn that said nothing still answers with a line the user can act on', async () => {
  const { channel, calls } = harness({ records: [assistant('旧回答', 1)] })
  await channel.receive(event())
  await channel.idle()
  assert.equal(calls.length, 1)
  assert.match(calls.at(-1)[2], /再问我一次/u)
})

/**
 * Two workbenches on one product home is the one failure that looks like a bug
 * but is a lock: a Session's write lease has exactly one owner, so whichever
 * host opened the conversation first keeps the channel out. The user is told
 * what to close instead of being handed an internal session id.
 */
test('a conversation held by another workbench is explained, not dumped raw', async () => {
  const held = Object.assign(
    new Error('session "lwb-yuchi-main-x-1" is already owned by an active write handle'),
    { code: 'session/writer-held' },
  )
  const { channel, calls, stateOf } = harness({ inboundError: held })
  await channel.receive(event())
  await channel.idle()
  assert.equal(calls.length, 1)
  assert.match(calls.at(-1)[2], /另一个工作台/u)
  assert.equal(calls.at(-1)[2].includes('lwb-yuchi-main'), false)
  assert.match(stateOf().channels.feishu.lastError, /另一个工作台/u)
})

/**
 * The SDK does not acknowledge the event until the handler's promise resolves,
 * and the platform redelivers anything unacknowledged after three seconds — on
 * whichever other client is connected. So `receive` must return before the turn
 * runs, not after it.
 */
test('the event handler returns before the turn ends, so the platform is answered in time', async () => {
  let release
  const held = new Promise((resolve) => { release = resolve })
  const { channel } = harness({ inboundHold: held })
  const verdict = await Promise.race([
    channel.receive(event()),
    new Promise((resolve) => { setTimeout(() => resolve('timed-out'), 50) }),
  ])
  assert.deepEqual(verdict, { accepted: true })
  release()
  await channel.idle()
})

/** The open id only ever comes from an inbound message, so it is bound by usage. */
test('the first message binds the open id that later sends go to', async () => {
  const { channel, stateOf } = harness()
  await channel.receive(event())
  await channel.idle()
  assert.equal(stateOf().channels.feishu.peerId, 'ou-1')
  assert.deepEqual(stateOf().channels.feishu.seenIds, ['om-1'])
})

/** A bot cannot open a conversation; that is a product state, not a crash. */
test('proactive speech is skipped rather than thrown when nobody is bound', async () => {
  const { channel } = harness()
  assert.deepEqual(await channel.proactive('在吗'), { skipped: 'unbound' })
})

test('a proactive line goes straight out without touching the conversation record', async () => {
  const { channel, calls, sent } = harness({ channel: { peerId: 'ou-1', enabled: true } })
  assert.deepEqual(await channel.proactive('我先睡了'), { sent: true })
  assert.deepEqual(calls, [['create', 'open_id', '我先睡了']])
  assert.equal(sent.length, 0)
})

/** Saving the secret must reach the credential namespace, never `fish.json`. */
test('the app secret is stored as a pack credential, not in the fish state', async () => {
  const stored = []
  const fish = { store: { stateOf: () => ({ id: 'f', channels: {} }), save: async (patch) => stored.push(patch) } }
  const scope = { credentials: { set: async (ref, value) => stored.push([ref, value]) } }
  const channel = new FeishuChannel({ scope, fish })
  await channel.configure({ values: { appId: ' cli_xxx ' }, secrets: { app_secret: ' s3cret ' } })
  assert.deepEqual(stored[0], { channels: { feishu: { ...CHANNEL, appId: 'cli_xxx' } } })
  assert.deepEqual(stored[1], ['feishu_app_secret', 's3cret'])
  // And nothing secret ended up in the fish state.
  assert.equal(JSON.stringify(stored[0]).includes('s3cret'), false)
})

/* --------------------------------------------------------------- 语音条 */

/**
 * A minimal Ogg/Opus stream: enough for the format check the uploader makes,
 * and a granule position that maps to a known duration so the bubble shows a
 * length instead of 0:00.
 */
function opusBytes(granule = 48_000 * 3) {
  const header = Buffer.alloc(27)
  header.write('OggS', 0, 'latin1')
  header.writeUInt32LE(granule % 2 ** 32, 6)
  header[26] = 8
  const table = Buffer.alloc(8, 1)
  return Buffer.concat([header, table, Buffer.from('OpusHead', 'latin1'), Buffer.alloc(16)])
}

const SPEAKS = async () => ({ ok: true, bytes: opusBytes(), durationMs: 2400, cached: false })

/**
 * She marked the line to be heard: the text goes out first, exactly as written,
 * and the bubble follows it. Two messages, because a Feishu message carries one
 * type — the mixed "voice with transcript" bubble only exists for recordings.
 */
test('a marked line is sent as text and then as a voice bubble', async () => {
  const { channel, calls } = harness({ replyWith: `${VOICE_MARK}在的呀`, speak: SPEAKS })
  const verdict = await channel.receive(event())
  await channel.idle()
  assert.deepEqual(verdict, { accepted: true })
  assert.deepEqual(calls[0], ['reply', 'om-1', '在的呀'])
  assert.deepEqual(calls[1], ['upload', 'opus', 'voice.opus', 2400, opusBytes().length])
  assert.deepEqual(calls[2], ['reply', 'om-1', 'file_v2_test'])
})

/** Feishu takes Ogg/Opus only, so the request goes out as opus and never as mp3. */
test('the bubble is asked for as opus, not converted from mp3', async () => {
  const seen = []
  const { channel } = harness({
    replyWith: `${VOICE_MARK}嗯`,
    speak: async (options) => { seen.push(options.format); return { ok: true, bytes: opusBytes(), durationMs: 900 } },
  })
  await channel.receive(event())
  await channel.idle()
  assert.deepEqual(seen, ['opus'])
})

/** A plain request to be spoken to counts even when she forgot her mark. */
test('「念给我听」is honoured without the mark', async () => {
  const { channel, calls } = harness({ replyWith: '在的呀', speak: SPEAKS })
  const asked = event({ content: JSON.stringify({ text: '念给我听' }) })
  await channel.receive(asked)
  await channel.idle()
  assert.equal(calls.filter((call) => call[0] === 'upload').length, 1)
})

/** An ordinary reply stays text: audio is the exception, not the default. */
test('an unmarked reply with nothing asked sends no audio at all', async () => {
  const { channel, calls } = harness({ replyWith: '在的呀', speak: SPEAKS })
  await channel.receive(event())
  await channel.idle()
  assert.deepEqual(calls, [['reply', 'om-1', '在的呀']])
})

/** `只发文字` means exactly that, whatever she marked. */
test('the never mode drops the bubble even for a marked line', async () => {
  let called = 0
  const { channel, calls } = harness({
    replyWith: `${VOICE_MARK}在的呀`,
    voice: { mode: 'never' },
    speak: async () => { called += 1; return SPEAKS() },
  })
  await channel.receive(event())
  await channel.idle()
  assert.equal(called, 0, '不该为一条不会发出去的语音花钱')
  assert.deepEqual(calls, [['reply', 'om-1', '在的呀']])
})

/** `每条都发` is the owner's decision, so the mark stops mattering. */
test('the always mode speaks every reply', async () => {
  const { channel, calls } = harness({ replyWith: '在的呀', voice: { mode: 'always' }, speak: SPEAKS })
  await channel.receive(event())
  await channel.idle()
  assert.equal(calls.filter((call) => call[0] === 'upload').length, 1)
})

/**
 * Synthesis can say no for a dozen ordinary reasons — points, a long line, a
 * service that ignored the format. The answer is already sent by then, so this
 * is a note in the settings page, not a failed turn.
 */
test('a refused line still delivers the text and leaves the reason behind', async () => {
  const { channel, calls, stateOf } = harness({
    replyWith: `${VOICE_MARK}在的呀`,
    speak: async () => ({ ok: false, reason: '积分不足，语音需要至少 10000 分，现在有 2000 分。' }),
  })
  const result = await channel.receive(event())
  await channel.idle()
  assert.deepEqual(result, { accepted: true })
  assert.deepEqual(calls, [['reply', 'om-1', '在的呀']])
  assert.match(stateOf().channels.feishu.lastVoiceError, /积分/u)
})

/** A refused upload is the same kind of "not now": text out, reason kept. */
test('a failed upload does not take the answer down with it', async () => {
  const sdk = fakeSdk([])
  const { channel, stateOf } = harness({ replyWith: `${VOICE_MARK}在的呀`, speak: SPEAKS })
  channel.client = new sdk.Client()
  channel.client.im.v1.file.create = async () => { throw new Error('upload boom') }
  await channel.receive(event())
  await channel.idle()
  assert.match(stateOf().channels.feishu.lastVoiceError, /upload boom/u)
})

/**
 * A long answer is meant to stay text. Saying so in the settings page every time
 * would look like a fault, so the length refusal stays quiet.
 */
test('an over-long answer is not reported as a voice failure', async () => {
  const { channel, stateOf } = harness({
    replyWith: `${VOICE_MARK}${'啊'.repeat(300)}`,
    speak: async () => ({ ok: false, reason: '太长了，语音只念 240 字以内的短句。' }),
  })
  await channel.receive(event())
  await channel.idle()
  assert.equal(stateOf().channels.feishu.lastVoiceError ?? null, null)
})
