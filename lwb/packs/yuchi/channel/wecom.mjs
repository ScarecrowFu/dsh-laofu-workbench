/**
 * WeCom (企业微信) smart robot — descriptor and transport.
 *
 * The transport is the robot's own long connection: we dial out to
 * `wss://openws.work.weixin.qq.com`, subscribe with the bot id and secret, and
 * from then on messages arrive on the same socket. No public callback URL, no
 * tunnel, no certificate — the same reason the Feishu channel is usable on a
 * laptop.
 *
 * There is no official Node SDK, so this speaks the frames itself. What that
 * costs, and what it buys:
 *
 * - **Frames are trivial, correlation is not.** Every request carries a
 *   `headers.req_id` and the server answers with the same id — but the answer
 *   carries **no `cmd`**, so a frame can only be matched by id. Verified against
 *   the live endpoint; matching on `cmd` silently never resolves.
 * - **A reply has two roads.** Replying inside the turn's window means
 *   `aibot_respond_msg` with the *inbound* `req_id`; outside it (or in a group,
 *   which this build does not serve) the only road is `aibot_send_msg` with the
 *   chat id. The window is minutes and a turn can outlive it, so `deliver` tries
 *   the anchor and falls through to a push rather than failing the reply.
 * - **The socket drops.** Unlike the Feishu SDK there is nobody to reconnect for
 *   us, so this class owns the heartbeat and the backoff.
 *
 * Voice is deliberately absent: WeCom only accepts `audio/amr` and the pack does
 * not transcode (see the plan §3.7). `supports.audio: null` is what makes the
 * base class skip synthesis instead of uploading something that cannot play.
 *
 * @module yuchi/channel/wecom
 */

import { randomUUID } from 'node:crypto'

import { humanReason } from '../wording.mjs'
import { ChannelBase } from './base.mjs'

const WS_URL = 'wss://openws.work.weixin.qq.com'
const OPEN = 1

/** Long enough for a slow network, short enough that "连不上" is still an answer. */
const HANDSHAKE_TIMEOUT_MS = 20_000
const REQUEST_TIMEOUT_MS = 15_000

/** The server pings nothing at us; silence is what kills the connection. */
const HEARTBEAT_MS = 30_000

/**
 * How long an inbound `req_id` stays usable for a passive reply.
 *
 * The server's own window is about six minutes; 330s is the value Hermes settled
 * on, and going past it just means a failed frame and a fallback — so the exact
 * number is not load-bearing, the *fallback* is.
 */
const REPLY_WINDOW_MS = 330_000

/** The server's per-frame cap, counted in UTF-8 bytes rather than characters. */
const MAX_BYTES = 4_000

const RECONNECT_BACKOFF_MS = [2_000, 5_000, 10_000, 30_000, 60_000]

/**
 * bot id → the adapter that currently holds the subscription.
 *
 * Module-level because the mistake it catches is cross-fish: two fish configured
 * with the same robot are two adapters in one process. See {@link WecomChannel.claim}.
 */
const holders = new Map()

const CALLBACK_COMMANDS = new Set(['aibot_msg_callback', 'aibot_callback'])

const newReqId = (prefix) => `${prefix}-${randomUUID().replaceAll('-', '')}`

function textBody(content) {
  return { msgtype: 'markdown', markdown: { content } }
}

/**
 * Cut a line to the byte budget without splitting a character.
 *
 * `String.slice` counts UTF-16 units, so a thousand Chinese characters pass a
 * "4000 characters" check while being 12000 bytes on the wire — the server then
 * rejects the whole message. Cutting on bytes is the only cap that matches what
 * the platform actually enforces.
 */
export function truncateBytes(text, limit = MAX_BYTES) {
  const value = String(text ?? '')
  if (Buffer.byteLength(value, 'utf8') <= limit) return value
  let bytes = 0
  let out = ''
  for (const character of value) {
    bytes += Buffer.byteLength(character, 'utf8')
    if (bytes > limit) break
    out += character
  }
  return out
}

/**
 * Open one socket, preferring `ws` over the built-in.
 *
 * Not a style choice: the built-in `WebSocket` ignores `HTTPS_PROXY`, and an
 * enterprise network is exactly where WeCom users live. Both are loaded late so
 * a missing package degrades to the built-in instead of taking the whole pack
 * down with it — the same blast-radius rule the registry follows.
 *
 * Behind a proxy there is **no** fallback on purpose: the built-in would connect
 * around the proxy and fail with a status code nobody can act on, so the honest
 * answer is "装依赖", which the owner can actually do.
 */
export async function openWebSocket(url) {
  const proxy = process.env.HTTPS_PROXY || process.env.https_proxy
  if (proxy) {
    let WebSocket
    let HttpsProxyAgent
    try {
      ({ WebSocket } = await import('ws'))
      const module = await import('https-proxy-agent')
      // Named export in v7, `default` only in v5 — the `||` is what lets a
      // deduped older copy in someone's tree still work.
      HttpsProxyAgent = module.HttpsProxyAgent || module.default?.HttpsProxyAgent
    } catch {
      throw new Error(`这个网络要走代理（${proxy}），但缺少 ws 依赖，企业微信连不上。`)
    }
    if (!HttpsProxyAgent) throw new Error('https-proxy-agent 版本太旧，企业微信连不上。')
    const socket = new WebSocket(url, { agent: new HttpsProxyAgent(proxy) })
    socket.binaryType = 'nodebuffer'
    return socket
  }
  try {
    const { WebSocket } = await import('ws')
    const socket = new WebSocket(url)
    socket.binaryType = 'nodebuffer'
    return socket
  } catch (error) {
    if (typeof globalThis.WebSocket !== 'function') throw error
    return new globalThis.WebSocket(url)
  }
}

/**
 * What the page and the pond need to know about WeCom, as data.
 *
 * `audio: null` rather than `false` because the field is "which container", and
 * "none" has to be sayable; `supports.audio` is what the base class branches on.
 *
 * `requiresNewerHost` is not decoration: the oldest host this pack still runs on
 * has a fixed channel list that predates WeCom, so on that host this card is
 * drawn disabled (`setHostChannels` does the work). The flag is what stops the
 * next channel from being added without anyone deciding that on purpose.
 */
export const WECOM_ENTRY = Object.freeze({
  key: 'wecom',
  label: '企业微信',
  glyph: '企',
  requiresNewerHost: true,
  fields: Object.freeze([{ name: 'botId', label: '机器人 ID', placeholder: 'aib…' }]),
  secrets: Object.freeze([{ purpose: 'bot_secret', label: 'Secret', placeholder: '企微后台 → 智能机器人 → 机器人信息' }]),
  supports: Object.freeze({ proactive: true, audio: null }),
  maxLength: MAX_BYTES,
  // Never called: `supports.audio` is null, so the base class decides not to
  // synthesise at all. Present because the registry requires a callable.
  speak: () => ({ ok: false, reason: '企业微信这个渠道只发文字。' }),
  setup: Object.freeze([
    '在企微后台建一个智能机器人',
    '拿机器人的 ID 和 Secret',
    '在企微里先给它发一句话',
  ]),
  setupNote: '机器人不能主动开会话，得你先开口；之后它才认得你。这个渠道只发文字，没有语音条。',
  create: (options) => new WecomChannel(options),
})

export class WecomChannel extends ChannelBase {
  /**
   * @param options.scope - the pack's host facade (`sessions`, `credentials`, `account`).
   * @param options.fish - the fish whose conversation the messages land in.
   * @param options.entry - the registry record; defaults to this platform's own.
   * @param options.speak - injectable synthesis, so tests never touch the metered service.
   * @param options.openSocket - injectable transport, so tests need no network.
   */
  constructor({ scope, fish, key = WECOM_ENTRY.key, entry = WECOM_ENTRY, speak, openSocket }) {
    super({ scope, fish, key, entry: speak ? { ...entry, speak } : entry })
    this.openSocket = openSocket || openWebSocket
    this.socket = null
    /** req_id → settle pair, for every frame we are waiting on. */
    this.pending = new Map()
    /** peerId → the inbound `req_id` a passive reply must quote. */
    this.anchors = new Map()
    this.heartbeat = null
    this.retryTimer = null
    this.retries = 0
    this.stopping = false
    this.deviceId = newReqId('device')
    /** The bot id this adapter holds, so a stop gives it back. */
    this.claimed = null
  }

  /**
   * Unpack one `aibot_msg_callback`.
   *
   * The three filters read WeCom's own fields: a group is not a conversation with
   * her (this build serves single chats only), anything but text is something it
   * cannot read yet, and a payload without a chat id has nowhere to answer.
   */
  parse(payload) {
    const body = payload?.body
    if (!body || typeof body !== 'object') return null
    const chattype = String(body.chattype || '').toLowerCase()
    if (chattype === 'group') return { skipped: 'not-p2p' }
    const messageId = String(body.msgid || payload?.headers?.req_id || '')
    const peerId = String(body.chatid || body.from?.userid || '').trim()
    if (!messageId || !peerId) return null
    if (body.msgtype && body.msgtype !== 'text') return { skipped: 'not-text' }
    const text = typeof body.text?.content === 'string' ? body.text.content.trim() : ''
    if (!text) return { skipped: 'not-text' }
    return { messageId, peerId, text, replyTo: payload?.headers?.req_id, raw: payload }
  }

  /* ------------------------------------------------------------- transport */

  async connect() {
    const { botId } = this.stateOf()
    const secret = await this.secret('bot_secret')
    if (!botId || !secret) throw new Error('先填企业微信机器人的 ID 和 Secret。')
    this.claim(botId)
    this.stopping = false
    try {
      await this.dial(botId, secret)
    } catch (error) {
      // A handshake that failed must not leave a live socket behind: its close
      // would arrive without an owner and read as a dropped network, and the
      // adapter would start reconnecting with the very credentials that just
      // failed — forever, since a wrong secret never starts working.
      this.abandon()
      throw error
    }
    this.retries = 0
  }

  /** Drop the socket of a failed attempt without treating it as a drop. */
  abandon() {
    const socket = this.socket
    this.socket = null
    this.stopHeartbeat()
    this.rejectPending('企业微信连接没建起来。')
    this.release()
    try { socket?.close() } catch { /* already gone */ }
  }

  /**
   * Take the subscription for this bot id, or refuse because someone else has it.
   *
   * WeCom allows one live subscription per robot, and two adapters on the same
   * credentials kick each other off in a loop: the owner sees a channel that
   * reconnects every few seconds and, worse, answers from two fish. It is a
   * configuration mistake, so it is refused where it can still be explained
   * instead of turning into a reconnect storm nobody can read.
   */
  claim(botId) {
    const held = holders.get(botId)
    if (held && held !== this) {
      const other = held.fish?.store?.stateOf?.() || {}
      throw new Error(`这个企业微信机器人已经被「${other.name || other.id || '另一条鱼'}」占着，一个机器人只能接一条鱼。`)
    }
    holders.set(botId, this)
    this.claimed = botId
  }

  release() {
    if (this.claimed && holders.get(this.claimed) === this) holders.delete(this.claimed)
    this.claimed = null
  }

  /** One connection attempt: open, subscribe, start the heartbeat. */
  async dial(botId, secret) {
    const socket = await this.openSocket(WS_URL)
    this.socket = socket
    socket.addEventListener('message', (event) => this.onFrame(event?.data))
    socket.addEventListener('error', () => { /* the close event carries the story */ })
    socket.addEventListener('close', () => this.onDrop(socket))

    await this.opened(socket)
    const ack = await this.request('aibot_subscribe', { bot_id: botId, secret, device_id: this.deviceId })
    const errcode = ack?.errcode ?? 0
    if (errcode !== 0) throw new Error(`企业微信不接受这组凭据：${ack?.errmsg || `errcode ${errcode}`}`)
    this.state = 'connected'
    this.startHeartbeat()
  }

  /** Resolve once the socket is usable, or reject when it never opens. */
  opened(socket) {
    if (socket.readyState === OPEN) return Promise.resolve()
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('连企业微信超时了，检查网络或代理。')), HANDSHAKE_TIMEOUT_MS)
      const done = (error) => {
        clearTimeout(timer)
        if (error) reject(error)
        else resolve()
      }
      socket.addEventListener('open', () => done(), { once: true })
      socket.addEventListener('close', () => done(new Error('企业微信连接被关掉了。')), { once: true })
    })
  }

  startHeartbeat() {
    this.stopHeartbeat()
    this.heartbeat = setInterval(() => {
      if (this.socket?.readyState !== OPEN) return
      // No answer is awaited: a ping that is silently dropped says nothing the
      // close event will not say louder, and queueing one per interval would
      // pile up requests on a half-dead socket.
      this.request('ping', {}).catch(() => {})
    }, HEARTBEAT_MS)
    this.heartbeat.unref?.()
  }

  stopHeartbeat() {
    if (this.heartbeat) clearInterval(this.heartbeat)
    this.heartbeat = null
  }

  /**
   * The socket went away: say so, then try to come back.
   *
   * Two things have to be told apart first.
   *
   * **Whose close was it.** A socket we already replaced or let go still emits
   * its own close afterwards; acting on it would clear the *new* socket and kill
   * its heartbeat. Identity is the only reliable answer, so a close that is not
   * from the current socket is ignored. This is also what makes a deliberate
   * `disconnect()` quiet, since it clears `this.socket` before closing.
   *
   * **Was it a decision.** `stopping` covers the narrower race where a reconnect
   * lands between the owner pressing stop and the socket actually closing:
   * reconnecting after a stop is a channel that cannot be turned off.
   */
  onDrop(socket) {
    if (socket !== this.socket) return
    this.stopHeartbeat()
    this.socket = null
    this.rejectPending('企业微信连接断了。')
    if (this.stopping) { this.state = 'idle'; return }
    this.state = 'failed'
    void this.save({ lastError: '企业微信连接断了，正在重连。' }).catch(() => {})
    this.scheduleReconnect()
  }

  scheduleReconnect() {
    if (this.stopping || this.retryTimer) return
    const delay = RECONNECT_BACKOFF_MS[Math.min(this.retries, RECONNECT_BACKOFF_MS.length - 1)]
    this.retries += 1
    this.retryTimer = setTimeout(() => {
      this.retryTimer = null
      void this.reconnect()
    }, delay)
    this.retryTimer.unref?.()
  }

  async reconnect() {
    if (this.stopping || this.state === 'connected') return
    const { botId } = this.stateOf()
    const secret = await this.secret('bot_secret').catch(() => '')
    if (!botId || !secret) return
    this.state = 'connecting'
    try {
      await this.dial(botId, secret)
      // The owner may have switched the channel off while the handshake was in
      // flight. Without this the timer would turn it back on, and `enabled: true`
      // would survive the next restart.
      if (this.stopping) { await this.disconnect(); return }
      this.retries = 0
      await this.save({ enabled: true, lastError: null })
    } catch (error) {
      this.state = 'failed'
      await this.save({ lastError: humanReason(error, '重连失败') }).catch(() => {})
      this.scheduleReconnect()
    }
  }

  async disconnect() {
    this.stopping = true
    this.stopHeartbeat()
    if (this.retryTimer) { clearTimeout(this.retryTimer); this.retryTimer = null }
    this.rejectPending('企业微信连接已断开。')
    const socket = this.socket
    this.socket = null
    try { socket?.close() } catch { /* already gone */ }
    this.anchors.clear()
    this.release()
    this.state = 'idle'
  }

  /** Send one frame and wait for the ack that quotes the same `req_id`. */
  request(cmd, body, reqId = newReqId(cmd)) {
    const socket = this.socket
    if (!socket || socket.readyState !== OPEN) return Promise.reject(new Error('企业微信连接没打开。'))
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(reqId)
        reject(new Error(`企业微信没有回应「${cmd}」。`))
      }, REQUEST_TIMEOUT_MS)
      timer.unref?.()
      this.pending.set(reqId, {
        resolve: (payload) => { clearTimeout(timer); this.pending.delete(reqId); resolve(payload) },
        reject: (error) => { clearTimeout(timer); this.pending.delete(reqId); reject(error) },
      })
      try {
        socket.send(JSON.stringify({ cmd, headers: { req_id: reqId }, body }))
      } catch (error) {
        this.pending.get(reqId)?.reject(error)
      }
    })
  }

  /**
   * One frame in.
   *
   * Ack frames carry **no `cmd`**, so correlation is by `req_id` first and the
   * command only decides what is left over. Getting this order wrong is the
   * difference between "every send hangs for fifteen seconds" and working.
   */
  onFrame(data) {
    let payload
    try {
      payload = JSON.parse(typeof data === 'string' ? data : Buffer.from(data).toString('utf8'))
    } catch {
      return
    }
    const reqId = String(payload?.headers?.req_id || '')
    const waiting = reqId ? this.pending.get(reqId) : undefined
    if (waiting) { waiting.resolve(payload); return }
    if (!CALLBACK_COMMANDS.has(payload?.cmd)) return
    if (reqId) this.anchors.set(String(payload.body?.chatid || payload.body?.from?.userid || ''), { reqId, at: Date.now() })
    // The turn runs in the base class's queue; this handler returns immediately.
    this.receive(payload)
  }

  rejectPending(reason) {
    for (const pair of [...this.pending.values()]) pair.reject(new Error(reason))
    this.pending.clear()
  }

  online() { return this.socket?.readyState === OPEN }

  unboundMessage() { return '还没人跟它说过话，先在企业微信里发一条。' }

  /**
   * Send one line: passive first, push second.
   *
   * The passive road is the one that reads as a reply; the push is the one that
   * still works when the turn outlived the window. Falling through on *any*
   * failure is deliberate — `846609` means the socket lost its subscription and
   * must not be answered by tearing the connection down, and a stale anchor is
   * exactly what a long turn produces.
   */
  async deliver(peerId, text) {
    if (!this.online()) throw new Error('企业微信连接没打开。')
    const content = truncateBytes(text)
    const anchor = this.anchors.get(peerId)
    if (anchor && Date.now() - anchor.at < REPLY_WINDOW_MS) {
      try {
        const ack = await this.request('aibot_respond_msg', textBody(content), anchor.reqId)
        if ((ack?.errcode ?? 0) === 0) return { sent: true, passive: true }
      } catch { /* expired or already answered: the push below is the answer */ }
      this.anchors.delete(peerId)
    }
    const ack = await this.request('aibot_send_msg', { chatid: peerId, ...textBody(content) })
    const errcode = ack?.errcode ?? 0
    if (errcode !== 0) throw new Error(`企业微信没发出去：${ack?.errmsg || `errcode ${errcode}`}`)
    return { sent: true, passive: false }
  }
}

export default WecomChannel
