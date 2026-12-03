/**
 * 企业微信适配器。
 *
 * 全部用假 socket：这个渠道最贵的错误都不是靠读代码能看出来的 —— 帧怎么配对、
 * 回复走哪条路、断了以后谁来重连。这三件事写错，表现都只是「连上了，她从来不
 * 回」，而在真机上复现一次要一台手机加一个人的时间。所以这里把协议摊平成一个
 * 可断言的对象：发了哪些帧、按什么顺序、带的是谁的 req_id。
 *
 * 假 socket 刻意模仿协议里最反直觉的一条：**ack 帧没有 `cmd`**。哪天 `onFrame`
 * 又开始按 `cmd` 配对，这些用例会红，而不是等到真机上发一条卡十五秒。
 */

import assert from 'node:assert/strict'
import test from 'node:test'

import { WECOM_ENTRY, WecomChannel, openWebSocket, truncateBytes } from '../channel/wecom.mjs'

/** The credential the fake host hands back; never a real secret. */
const SECRET = 'secret-value'

/**
 * A socket that answers like the real endpoint and records what was sent.
 *
 * `auto` maps a command to a responder `(body, reqId) => payload`. Returning
 * `undefined` means "the server says nothing", which is how a fifteen-second
 * timeout is simulated without waiting for one.
 */
class FakeSocket {
  constructor({ auto = {} } = {}) {
    this.readyState = 1
    this.listeners = new Map()
    this.sent = []
    this.auto = auto
    this.closed = false
  }

  addEventListener(type, fn, options = {}) {
    const list = this.listeners.get(type) || []
    list.push({ fn, once: Boolean(options.once) })
    this.listeners.set(type, list)
  }

  emit(type, event = {}) {
    for (const entry of [...(this.listeners.get(type) || [])]) {
      if (entry.once) {
        this.listeners.set(type, (this.listeners.get(type) || []).filter((item) => item !== entry))
      }
      entry.fn(event)
    }
  }

  send(raw) {
    const frame = JSON.parse(raw)
    this.sent.push(frame)
    const responder = this.auto[frame.cmd]
    if (!responder) return
    const payload = responder(frame.body, frame.headers.req_id)
    if (!payload) return
    // Out of the current tick on purpose: the channel registers its pending
    // entry and *then* sends, and a real socket never answers inside `send`.
    queueMicrotask(() => this.emit('message', { data: JSON.stringify(payload) }))
  }

  close() {
    this.readyState = 3
    this.closed = true
    this.emit('close', {})
  }

  /** Deliver one server frame as if it arrived on the wire. */
  push(payload) { this.emit('message', { data: JSON.stringify(payload) }) }
}

/** The acks the platform actually sends: a `req_id` and an errcode, no `cmd`. */
function acks({ respond = 0, push = 0 } = {}) {
  const ack = (errcode = 0, errmsg) => (_body, reqId) => ({
    headers: { req_id: reqId },
    errcode,
    errmsg: errmsg ?? (errcode ? `failed with ${errcode}` : 'ok'),
  })
  return {
    aibot_subscribe: ack(),
    aibot_respond_msg: ack(respond),
    aibot_send_msg: ack(push),
    ping: ack(),
  }
}

function assistant(text, seq) {
  return { type: 'event', event: { type: 'assistant/message', seq, data: { content: [{ type: 'text', text }] } } }
}

function fakeSession(records = []) {
  const box = { records }
  return { id: 'main-1', box, async *follow() { yield { type: 'snapshot', records: box.records } }, whenIdle: async () => {} }
}

/**
 * One callback frame, shaped like `aibot_msg_callback`.
 *
 * `chattype: 'single'` is a direct chat with the robot; WeCom delivers groups on
 * the same socket, which this build does not serve.
 */
function callback({ reqId = 'req-in-1', msgid = 'msg-1', chatid = 'u1', chattype = 'single', msgtype = 'text', content = '在吗' } = {}) {
  return {
    cmd: 'aibot_msg_callback',
    headers: { req_id: reqId },
    body: {
      msgid,
      chatid,
      chattype,
      msgtype,
      from: { userid: chatid },
      ...(msgtype === 'text' ? { text: { content } } : { image: { url: 'https://example.invalid/a.png' } }),
    },
  }
}

/**
 * @param options.replyWith - what the fake turn says; omit for a silent turn.
 * @param options.records - the conversation already on disk.
 * @param options.handshake - errcode the subscribe ack carries.
 * @param options.respond / options.push - errcode each outbound road carries.
 * @param options.channel - the stored slice (botId, peerId, seenIds…).
 */
function harness({ replyWith, records = [], handshake = 0, respond = 0, push = 0, channel: slice, voice, speak } = {}) {
  const session = fakeSession(records)
  const auto = acks({ respond, push })
  if (handshake !== 0) {
    auto.aibot_subscribe = (_body, reqId) => ({ headers: { req_id: reqId }, errcode: handshake, errmsg: 'invalid credential' })
  }

  // One fresh socket per dial: a reconnect that got the dead instance back would
  // never open, and the test would sit on the handshake timeout instead.
  const sockets = []
  const dial = async () => {
    const socket = new FakeSocket({ auto })
    sockets.push(socket)
    return socket
  }

  let state = {
    id: 'fish-1',
    name: '小满',
    channels: { wecom: { botId: 'aibTest', ...slice } },
    voice: voice || { mode: 'self' },
    mood: { emotion: 'neutral' },
  }
  const fish = {
    store: { stateOf: () => state, save: async (patch) => { state = { ...state, ...patch } } },
    ensureSession: async () => session,
  }
  const inbound = []
  const scope = {
    sessions: {
      inbound: async (sessionId, message) => {
        inbound.push([sessionId, message])
        if (replyWith) session.box.records = [...session.box.records, assistant(replyWith, 2)]
      },
    },
    credentials: { resolve: async () => ({ value: SECRET }), set: async () => {} },
  }

  const channel = new WecomChannel({ scope, fish, openSocket: dial, ...(speak ? { speak } : {}) })

  return {
    channel,
    sockets,
    inbound,
    stateOf: () => state,
    // The live one while connected, the last one after a drop or a stop — which
    // is what an assertion about "what happened to the socket" means either way.
    get socket() { return channel.socket ?? sockets.at(-1) },
    sentTo: (cmd) => (channel.socket ?? sockets.at(-1)).sent.filter((frame) => frame.cmd === cmd),
  }
}

/** Connect and let the caller register the teardown that stops the heartbeat. */
async function connected(options) {
  const box = harness(options)
  await box.channel.start()
  return box
}

/* ------------------------------------------------------------- 握手与凭据 */

test('the subscribe frame carries the bot id, the secret and a stable device id', async (t) => {
  const { channel, sentTo } = await connected({})
  t.after(() => channel.disconnect())

  const [subscribe] = sentTo('aibot_subscribe')
  assert.equal(subscribe.body.bot_id, 'aibTest')
  assert.equal(subscribe.body.secret, SECRET)
  assert.match(subscribe.body.device_id, /^device-[0-9a-f]{32}$/u)
  assert.equal(channel.state, 'connected')

  // A reconnect reuses the device id: a new one reads as a second device, and the
  // stale subscription is what gets torn down server-side.
  await channel.disconnect()
  await channel.start()
  assert.equal(sentTo('aibot_subscribe').at(-1).body.device_id, subscribe.body.device_id)
})

/** Nothing to connect with is a form that was not filled, not a network fault. */
test('connecting without a bot id or a secret says what is missing', async () => {
  const empty = harness({ channel: { botId: '' } })
  await assert.rejects(() => empty.channel.connect(), /先填企业微信机器人的 ID 和 Secret/u)

  const noSecret = new WecomChannel({
    scope: { credentials: { resolve: async () => null, set: async () => {} } },
    fish: {
      store: { stateOf: () => ({ channels: {} }), save: async () => {} },
      ensureSession: async () => fakeSession(),
    },
  })
  await assert.rejects(() => noSecret.connect(), /先填企业微信机器人的 ID 和 Secret/u)
})

/** A refused subscription is reported as a credential problem, with the reason. */
test('a refused subscription surfaces the platform reason instead of "connect failed"', async (t) => {
  const { channel } = harness({ handshake: 60020 })
  t.after(() => channel.disconnect())
  await assert.rejects(() => channel.connect(), /企业微信不接受这组凭据：invalid credential/u)
})

/**
 * A handshake that failed must not leave a live socket behind. Its close would
 * arrive with nobody owning it and read as a dropped network, so the adapter
 * would start reconnecting with the very credentials that just failed — and a
 * wrong secret never starts working, so that loop never ends and the card keeps
 * flipping between "连不上" and "正在连".
 */
test('a refused handshake leaves no socket and no reconnect loop behind', async () => {
  const box = harness({ handshake: 60020 })
  const { channel } = box
  let retries = 0
  channel.scheduleReconnect = () => { retries += 1 }

  await assert.rejects(() => channel.start(), /不接受这组凭据/u)
  // Read the socket after the attempt: it only exists once the dial ran.
  const socket = box.socket
  assert.equal(channel.state, 'failed')
  assert.equal(socket.closed, true, '失败就别把 socket 挂着')
  assert.equal(channel.socket, null)
  assert.equal(channel.heartbeat, null)

  // A close arriving after we let go is not a drop.
  socket.emit('close', {})
  assert.equal(retries, 0)
  assert.equal(channel.state, 'failed', '别把「连不上」冲成「没开」')
})

/**
 * A socket we replaced still emits its own close afterwards. Acting on it would
 * clear the *new* socket and kill its heartbeat — the channel would look
 * connected in the page and be dead on the wire.
 */
test('a close from a socket we already replaced leaves the live one alone', async (t) => {
  const { channel } = await connected({})
  t.after(() => channel.disconnect())

  const old = channel.socket
  const fresh = new FakeSocket({ auto: acks() })
  channel.socket = fresh
  old.emit('close', {})
  assert.equal(channel.socket, fresh, '新 socket 不能被旧 socket 的 close 清掉')
  assert.equal(channel.state, 'connected')
})

/**
 * The frame-shape fact this whole adapter turns on: **acks carry no `cmd`**, so a
 * request can only be matched by `req_id`. Matching on `cmd` would leave every
 * send waiting out the fifteen-second timeout, which on a real phone reads as the
 * bot going silent.
 */
test('a request is resolved by its req_id even though the ack names no command', async (t) => {
  const { channel, socket } = await connected({})
  t.after(() => channel.disconnect())

  // A command with no automatic responder, so only the frame below can settle it.
  const pending = channel.request('mystery_cmd', {})
  const sent = socket.sent.at(-1)
  assert.equal(sent.cmd, 'mystery_cmd')
  // Exactly what the server sends back: headers and an errcode, no cmd.
  socket.push({ headers: { req_id: sent.headers.req_id }, errcode: 0 })
  assert.deepEqual(await pending, { headers: { req_id: sent.headers.req_id }, errcode: 0 })
})

/** A frame nobody is waiting on, and that is not a callback, is ignored quietly. */
test('an unknown frame neither throws nor starts a turn', async (t) => {
  const { channel, socket, inbound } = await connected({ replyWith: '不该出现' })
  t.after(() => channel.disconnect())

  socket.push({ headers: { req_id: 'nobody-waits' }, cmd: 'aibot_unknown_thing' })
  socket.emit('message', { data: 'not json' })
  await channel.idle()
  assert.equal(inbound.length, 0)
})

/* ------------------------------------------------------------------ 收消息 */

/** One text message in a single chat becomes one turn, and one reply goes back. */
test('a single-chat text message is answered on the passive road, quoting the inbound req_id', async (t) => {
  const { channel, socket, inbound, sentTo } = await connected({ replyWith: '在的呀', records: [assistant('旧回答', 1)] })
  t.after(() => channel.disconnect())

  socket.push(callback())
  await channel.idle()

  assert.deepEqual(inbound, [['main-1', { text: '在吗', channel: 'wecom', externalId: 'u1', messageId: 'msg-1' }]])
  const [reply] = sentTo('aibot_respond_msg')
  assert.equal(reply.headers.req_id, 'req-in-1', '被动回复必须引用进来那条的 req_id')
  assert.equal(reply.body.msgtype, 'markdown')
  assert.equal(reply.body.markdown.content, '在的呀')
  assert.equal(sentTo('aibot_send_msg').length, 0, '被动能发就别再推一条')
})

/**
 * Groups arrive on the same socket but are not a conversation with her, and only
 * text is something this build can read. Both are answers, not silence.
 */
test('groups and non-text messages are refused with a reason, not dropped in silence', async (t) => {
  const { channel, socket, inbound } = await connected({ replyWith: '不该出现' })
  t.after(() => channel.disconnect())

  assert.deepEqual(channel.parse(callback({ chattype: 'group' })), { skipped: 'not-p2p' })
  assert.deepEqual(channel.parse(callback({ msgtype: 'image' })), { skipped: 'not-text' })
  assert.deepEqual(channel.parse(callback({ content: '   ' })), { skipped: 'not-text' })
  assert.equal(channel.parse({ body: {} }), null, '没有 chat id 就没地方回')
  assert.equal(channel.parse(null), null)

  socket.push(callback({ chattype: 'group' }))
  socket.push(callback({ msgtype: 'image' }))
  await channel.idle()
  assert.equal(inbound.length, 0)
  assert.equal(channel.stateOf().peerId, '', '群消息不该把绑定改成群')
})

/** A payload with only a userid still has somewhere to answer. */
test('a direct chat without a chat id falls back to the sender userid', () => {
  const { channel } = harness({})
  const parsed = channel.parse({
    headers: { req_id: 'r1' },
    body: { msgid: 'm1', msgtype: 'text', from: { userid: 'zhangsan' }, text: { content: '在吗' } },
  })
  assert.equal(parsed.peerId, 'zhangsan')
  assert.equal(parsed.replyTo, 'r1')
})

/** The first message binds the peer; a bot cannot open a conversation itself. */
test('the first message binds the peer that later sends go to', async (t) => {
  const { channel, socket, stateOf } = await connected({ replyWith: '在的呀' })
  t.after(() => channel.disconnect())

  assert.match(channel.unboundMessage(), /先在企业微信里发一条/u)
  await assert.rejects(() => channel.send('在吗'), /还没人跟它说过话/u)

  socket.push(callback())
  await channel.idle()
  assert.equal(stateOf().channels.wecom.peerId, 'u1')
  assert.deepEqual(stateOf().channels.wecom.seenIds, ['msg-1'])
})

/** WeCom redelivers until it is satisfied; answering twice is what a user notices. */
test('a redelivered message id is dropped before it can be answered twice', async (t) => {
  const { channel, socket, inbound } = await connected({ replyWith: '在的呀', channel: { peerId: 'u1', seenIds: ['msg-1'] } })
  t.after(() => channel.disconnect())

  socket.push(callback())
  await channel.idle()
  assert.equal(inbound.length, 0)
  assert.equal(socket.sent.filter((frame) => frame.cmd === 'aibot_respond_msg').length, 0)
})

/* ------------------------------------------------------------- 出站两条路 */

/**
 * `846609` means the passive window closed. It is an ordinary answer at the end
 * of a long turn, so the reply goes out the other road — and the socket is *not*
 * torn down over it: the connection is healthy, only the anchor is stale.
 */
test('an expired passive window falls through to a push and keeps the connection', async (t) => {
  const { channel, socket, sentTo } = await connected({ replyWith: '在的呀', respond: 846609 })
  t.after(() => channel.disconnect())

  socket.push(callback())
  await channel.idle()

  assert.equal(sentTo('aibot_respond_msg').length, 1, '先试被动')
  const [push] = sentTo('aibot_send_msg')
  assert.equal(push.body.chatid, 'u1')
  assert.equal(push.body.markdown.content, '在的呀')
  assert.equal(socket.closed, false, '846609 不是断线，别把连接关了')
  assert.equal(channel.state, 'connected')
})

/** Past the window there is no point sending the passive frame at all. */
test('a stale anchor skips the passive road entirely', async (t) => {
  const { channel, sentTo } = await connected({})
  t.after(() => channel.disconnect())

  channel.anchors.set('u1', { reqId: 'req-old', at: Date.now() - 400_000 })
  assert.deepEqual(await channel.deliver('u1', '我还在'), { sent: true, passive: false })
  assert.equal(sentTo('aibot_respond_msg').length, 0)
  assert.equal(sentTo('aibot_send_msg').at(-1).body.chatid, 'u1')
})

/** A push the platform refuses is a send failure the page has to show. */
test('a refused push reports the platform reason', async (t) => {
  const { channel } = await connected({ respond: 846609, push: 45009 })
  t.after(() => channel.disconnect())

  channel.anchors.set('u1', { reqId: 'req-1', at: Date.now() })
  await assert.rejects(() => channel.deliver('u1', '在的呀'), /企业微信没发出去：failed with 45009/u)
})

/** Nothing can go out on a socket that is not open — say it, do not hang. */
test('sending without a live socket fails immediately', async () => {
  const { channel } = harness({})
  assert.equal(channel.online(), false)
  await assert.rejects(() => channel.deliver('u1', '在吗'), /连接没打开/u)
})

/** The idle clock pushes through the same road; an offline channel is a skip, not a throw. */
test('a proactive line goes out on the push road, and is skipped when offline', async (t) => {
  const { channel, socket, sentTo } = await connected({ channel: { peerId: 'u1', enabled: true } })
  t.after(() => channel.disconnect())

  assert.deepEqual(await channel.proactive('我先睡了'), { sent: true })
  assert.equal(sentTo('aibot_send_msg').at(-1).body.markdown.content, '我先睡了')

  socket.readyState = 3
  assert.deepEqual(await channel.proactive('还在吗'), { skipped: 'offline' })
})

/* -------------------------------------------------------------------- 长度 */

/**
 * The server's cap is 4000 **bytes**, not characters. A thousand characters of
 * Chinese is 3000 bytes, but "4000 characters" of it is 12000 — the whole message
 * is rejected, so the cut has to be on bytes.
 */
test('a long line is cut on bytes, never inside a character', () => {
  const short = '在的呀'
  assert.equal(truncateBytes(short), short)

  const long = '啊'.repeat(2000)
  const cut = truncateBytes(long, 4000)
  assert.equal(Buffer.byteLength(cut, 'utf8') <= 4000, true)
  assert.equal(cut.length, 1333, '1333 × 3 = 3999，再多一个就超了')
  assert.equal(cut.includes('\uFFFD'), false, '不能切出半个字符')

  // Mixed widths: the cut lands on a byte and character boundary at once.
  const mixed = `a${'啊'.repeat(1999)}`
  const mixedCut = truncateBytes(mixed, 4000)
  assert.equal(Buffer.byteLength(mixedCut, 'utf8') <= 4000, true)
  assert.equal(mixedCut.startsWith('a啊'), true)

  // Exactly at the limit is not a cut.
  const exact = `${'啊'.repeat(1333)}a`
  assert.equal(Buffer.byteLength(exact, 'utf8'), 4000)
  assert.equal(truncateBytes(exact, 4000), exact)
})

/** The cap is applied on the way out, not only where the page happens to check. */
test('the delivered frame never exceeds the byte budget', async (t) => {
  const { channel, sentTo } = await connected({ channel: { peerId: 'u1', enabled: true } })
  t.after(() => channel.disconnect())

  await channel.deliver('u1', '啊'.repeat(3000))
  const sent = sentTo('aibot_send_msg').at(-1)
  assert.equal(Buffer.byteLength(sent.body.markdown.content, 'utf8') <= 4000, true)
  assert.equal(sent.body.markdown.content.length, 1333)
})

/* ------------------------------------------------------------------ 断与续 */

/**
 * A dropped socket is not a broken channel: it says so, then comes back. The
 * reconnect *decision* is asserted here and the backoff is stubbed, because
 * waiting two seconds to prove a `setTimeout` was armed proves nothing.
 */
test('a dropped socket reports the drop, clears in-flight requests, and schedules a retry', async (t) => {
  const { channel, socket, stateOf } = await connected({})
  t.after(() => channel.disconnect())

  const waiting = channel.request('mystery_cmd', {})
  let retries = 0
  channel.scheduleReconnect = () => { retries += 1 }

  socket.close()
  await assert.rejects(() => waiting, /企业微信连接断了/u)
  assert.equal(channel.state, 'failed')
  assert.equal(channel.socket, null)
  assert.equal(channel.online(), false)
  assert.equal(retries, 1)
  assert.match(stateOf().channels.wecom.lastError, /正在重连/u)
})

/**
 * Switching the channel off must actually switch it off. The close event looks
 * identical in both cases, so `stopping` is the only thing that tells a dropped
 * network from the owner's decision — without it the channel reconnects itself a
 * second after being turned off.
 */
test('a deliberate stop does not reconnect, and closes the socket once', async (t) => {
  const { channel, socket } = await connected({})
  let retries = 0
  channel.scheduleReconnect = () => { retries += 1 }

  await channel.stop()
  assert.equal(socket.closed, true)
  assert.equal(channel.state, 'idle')
  assert.equal(channel.heartbeat, null)
  assert.equal(retries, 0, '关了就是关了')

  // A close arriving after the fact must not resurrect it either.
  socket.emit('close', {})
  assert.equal(retries, 0)
  assert.equal(channel.state, 'idle')
})

/** A reconnect that fails says why and keeps trying, rather than dying quietly. */
test('a failed reconnect records the reason and stays scheduled', async (t) => {
  const { channel } = await connected({})
  t.after(() => channel.disconnect())

  channel.state = 'failed'
  channel.openSocket = async () => { throw new Error('network down') }
  let retries = 0
  channel.scheduleReconnect = () => { retries += 1 }
  await channel.reconnect()
  assert.equal(channel.state, 'failed')
  assert.equal(retries, 1)
  assert.match(channel.stateOf().lastError, /network down/u)
})

/** A reconnect with nothing configured must not hammer the network. */
test('a reconnect with no stored credential gives up instead of dialling', async (t) => {
  const { channel, sockets } = await connected({})
  t.after(() => channel.disconnect())

  channel.state = 'failed'
  channel.stateOf = () => ({ botId: '' })
  const before = sockets.length
  await channel.reconnect()
  assert.equal(sockets.length, before, '没凭据就别连')
})

/** Heartbeat only while connected: a ping on a dead socket is noise. */
test('the heartbeat runs while connected and stops on disconnect', async (t) => {
  const { channel } = await connected({})
  assert.ok(channel.heartbeat, '连上就该有心跳')
  await channel.disconnect()
  assert.equal(channel.heartbeat, null)
})

/* ------------------------------------------------------------ 一个机器人一条鱼 */

/**
 * Two fish on one robot is two subscriptions on one credential, and WeCom kicks
 * the older one off — the owner sees a channel reconnecting every few seconds and
 * answers arriving from two fish. A mistake that loud has to be refused where it
 * can still be explained, not discovered from the symptom.
 */
test('a second fish on the same robot is refused by name, not left to fight for the subscription', async (t) => {
  const first = await connected({})
  t.after(() => first.channel.disconnect())

  const second = harness({})
  await assert.rejects(() => second.channel.connect(), /已经被「小满」占着/u)
  assert.equal(second.sockets.length, 0, '抢不到就别去连')

  // Letting go frees it: the guard is a lease, not a ban.
  await first.channel.disconnect()
  await second.channel.connect()
  assert.equal(second.channel.state, 'connected')
  await second.channel.disconnect()
})

/**
 * A failed handshake must give the claim back. Without it, one wrong secret would
 * lock the robot out of the process until a restart — and the owner, having just
 * fixed the form, would be told the robot belongs to a fish that is not connected.
 */
test('a failed connect gives the claim back, so fixing the form and retrying works', async (t) => {
  const wrong = harness({ handshake: 60020 })
  await assert.rejects(() => wrong.channel.connect(), /不接受这组凭据/u)

  const fixed = await connected({})
  t.after(() => fixed.channel.disconnect())
  assert.equal(fixed.channel.state, 'connected')
})

/* -------------------------------------------------------------------- 语音 */

/**
 * WeCom takes `audio/amr` only, ATS cannot produce amr, and the upstream model
 * cannot either — so this channel declares no voice at all and C3.5 closed as
 * "text only" (docs §3.7). What that has to mean in code: **nothing is
 * synthesised**, so a marked line costs nothing and uploads nothing. Saying
 * "no voice" while still paying for a recording every reply would be the worst
 * version of this.
 */
test('a marked line is sent as text only, and no synthesis is paid for', async (t) => {
  let synthesised = 0
  const { channel, socket, sentTo } = await connected({
    replyWith: '嗯',
    voice: { mode: 'always' },
    speak: async () => { synthesised += 1; return { ok: true, bytes: Buffer.alloc(16), durationMs: 900 } },
  })
  t.after(() => channel.disconnect())

  assert.equal(WECOM_ENTRY.supports.audio, null)
  socket.push(callback())
  await channel.idle()

  assert.equal(synthesised, 0, '不该为一条不会发出去的语音花钱')
  assert.equal(sentTo('aibot_respond_msg').length, 1)
  assert.equal(sentTo('aibot_respond_msg')[0].body.msgtype, 'markdown', '没有语音条，只发文字')
  assert.equal(socket.sent.filter((frame) => !['aibot_subscribe', 'aibot_respond_msg'].includes(frame.cmd)).length, 0)
})

/* ---------------------------------------------------------------- 传输选择 */

/**
 * The built-in `WebSocket` ignores `HTTPS_PROXY`, and an enterprise network is
 * exactly where a WeCom user lives. So behind a proxy the adapter has to use the
 * `ws` package: the built-in would connect around the proxy and fail with a
 * status code nobody can act on.
 *
 * Asserted by shape, not by connecting — `terminate` only exists on `ws`, and the
 * proxy here is deliberately unreachable so no real network is touched.
 */
test('a proxied network is dialled through the proxy agent, not the built-in socket', async (t) => {
  const before = { upper: process.env.HTTPS_PROXY, lower: process.env.https_proxy }
  t.after(() => {
    if (before.upper) process.env.HTTPS_PROXY = before.upper
    else delete process.env.HTTPS_PROXY
    if (before.lower) process.env.https_proxy = before.lower
    else delete process.env.https_proxy
  })

  process.env.HTTPS_PROXY = 'http://127.0.0.1:1'
  delete process.env.https_proxy
  const socket = await openWebSocket('wss://openws.work.weixin.qq.com')
  t.after(() => { try { socket.terminate() } catch { /* already gone */ } })
  socket.on?.('error', () => { /* the proxy is a dead end on purpose */ })
  assert.equal(typeof socket.terminate, 'function', '只有 ws 才有 terminate；内建的 WebSocket 没有')
})
