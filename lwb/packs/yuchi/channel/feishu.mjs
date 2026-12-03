/**
 * Feishu single chat for one fish — descriptor and transport.
 *
 * Transport is the long-connection mode: the app opens a WebSocket outbound, so
 * there is no public callback URL, no tunnel and no certificate to arrange. That
 * is the whole reason this is usable on a laptop.
 *
 * What stays here is only what Feishu decides: its registry record, how its event
 * payload is shaped, how a handshake is made, and how a message body is built.
 * Admission, dedupe, the turn, and the voice decision live in the base class —
 * they were written here first, and every one of them turned out to be about
 * channels rather than about Feishu.
 *
 * The record and the adapter sit in one file on purpose: a platform's limits are
 * facts about that platform, and keeping them next to the code that honours them
 * is what stops the two from drifting.
 *
 * @module yuchi/channel/feishu
 */

import { Client, EventDispatcher, LoggerLevel, WSClient } from '@larksuiteoapi/node-sdk'

import { opusDurationMs, speak as speakLine } from '../speech.mjs'
import { ChannelBase } from './base.mjs'

function messageText(message) {
  if (message?.message_type !== 'text') return ''
  try {
    const parsed = JSON.parse(message.content || '{}')
    return typeof parsed.text === 'string' ? parsed.text.trim() : ''
  } catch {
    return ''
  }
}

/**
 * What the page and the pond need to know about Feishu, as data.
 *
 * `supports.audio` names the container rather than saying "yes": the pack never
 * transcodes, so a channel that wants voice must say which one it eats. Feishu
 * takes Ogg/Opus and nothing else.
 */
export const FEISHU_ENTRY = Object.freeze({
  key: 'feishu',
  label: '飞书',
  glyph: '飞',
  fields: Object.freeze([{ name: 'appId', label: 'App ID', placeholder: 'cli_…' }]),
  secrets: Object.freeze([{ purpose: 'app_secret', label: 'App Secret', placeholder: '在飞书开放平台 → 凭证与基础信息' }]),
  supports: Object.freeze({ proactive: true, audio: 'opus' }),
  maxLength: 8_000,
  speak: speakLine,
  setup: Object.freeze([
    '机器人能力',
    '长连接方式收事件',
    '订阅「接收消息 im.message.receive_v1」',
    '发消息权限',
    '发布版本',
  ]),
  setupNote: '改过权限必须重新发布，否则连上了也收不到。',
  create: (options) => new FeishuChannel(options),
})

export class FeishuChannel extends ChannelBase {
  /**
   * @param options.scope - the pack's host facade (`sessions`, `credentials`, `account`).
   * @param options.fish - the fish whose conversation the messages land in.
   * @param options.entry - the registry record; defaults to this platform's own.
   * @param options.speak - injectable synthesis, so tests never touch the metered service.
   * @param options.sdk - injectable so tests can drive events without a network.
   */
  constructor({ scope, fish, key = FEISHU_ENTRY.key, entry = FEISHU_ENTRY, speak, sdk }) {
    super({ scope, fish, key, entry: speak ? { ...entry, speak } : entry })
    this.sdk = sdk || { Client, EventDispatcher, LoggerLevel, WSClient }
    this.client = null
    this.ws = null
  }

  /**
   * Unpack one `im.message.receive_v1` payload.
   *
   * The three filters that used to live at the top of `receive` are here because
   * they read Feishu's own fields: her own echoes come back with a non-`user`
   * sender, only `p2p` is a conversation with her, and only `text` is a message
   * this build can admit.
   */
  parse(payload) {
    const event = payload?.event ?? payload
    const message = event?.message
    const messageId = message?.message_id
    const peerId = event?.sender?.sender_id?.open_id
    if (!messageId || !peerId) return null
    if (event.sender?.sender_type && event.sender.sender_type !== 'user') return { skipped: 'not-user' }
    if (message.chat_type && message.chat_type !== 'p2p') return { skipped: 'not-p2p' }
    const text = messageText(message)
    if (!text) return { skipped: 'not-text' }
    return { messageId, peerId, text, replyTo: messageId, raw: payload }
  }

  /**
   * Open the socket.
   *
   * `connect()` resolves once the handshake has been attempted, not when messages
   * begin arriving, so the page can show "connecting" instead of claiming a
   * connection it does not have.
   */
  async connect() {
    const { appId } = this.stateOf()
    const secret = await this.secret('app_secret')
    if (!appId || !secret) throw new Error('先填飞书应用的 App ID 和 App Secret。')
    const options = { appId, appSecret: secret, loggerLevel: this.sdk.LoggerLevel?.warn ?? 2 }
    const dispatcher = new this.sdk.EventDispatcher({}).register({
      'im.message.receive_v1': (event) => this.receive(event),
    })
    this.client = new this.sdk.Client(options)
    this.ws = new this.sdk.WSClient({
      ...options,
      onReady: () => { this.state = 'connected'; this.save({ enabled: true, lastError: null }).catch(() => {}) },
      onError: (error) => { this.state = 'failed'; this.save({ enabled: false, lastError: error?.message || '连接失败' }).catch(() => {}) },
      onReconnecting: () => { this.state = 'connecting' },
      onReconnected: () => { this.state = 'connected' },
    })
    await this.ws.start({ eventDispatcher: dispatcher })
    if (this.state === 'connecting') this.state = 'connected'
  }

  async disconnect() {
    try { this.ws?.close({ force: true }) } catch { /* already gone */ }
    this.ws = null
    this.client = null
  }

  unboundMessage() { return '还没人跟它说过话，先在飞书里发一条。' }

  /**
   * A built client is enough to send: the SDK's `Client` makes its own HTTP
   * calls and does not depend on the WebSocket being up. The socket is for
   * receiving only, which is why a test (and a real reconnect) can send with
   * `state` still `idle`.
   */
  online() { return Boolean(this.client) }

  async deliver(peerId, text, replyTo) {
    if (!this.client) throw new Error('飞书连接还没建好。')
    const body = { msg_type: 'text', content: JSON.stringify({ text: String(text) }) }
    if (replyTo) {
      return this.client.im.message.reply({ path: { message_id: replyTo }, data: body })
    }
    return this.client.im.message.create({
      params: { receive_id_type: 'open_id' },
      data: { receive_id: peerId, ...body },
    })
  }

  /**
   * Upload the line she just said and send it as a voice bubble.
   *
   * Two calls, one bubble. A Feishu message carries one type, so the audio is a
   * second message under the same question rather than a track inside the text
   * one — the mixed "voice with a transcript" bubble only exists for recordings
   * made in the client, not for anything the API can send.
   *
   * Feishu shows the length from this number; a missing one reads 0:00 even for a
   * perfectly good recording, so the duration is measured from the container when
   * the synthesiser did not report one.
   */
  async deliverAudio(peerId, bytes, meta, replyTo) {
    if (!this.client) throw new Error('飞书连接还没建好。')
    const duration = meta?.durationMs ?? opusDurationMs(bytes) ?? 1000
    const uploaded = await this.client.im.v1.file.create({
      data: { file_type: 'opus', file_name: 'voice.opus', duration, file: bytes },
    })
    const fileKey = uploaded?.file_key ?? uploaded?.data?.file_key
    if (!fileKey) throw new Error('上传语音后没拿到 file_key。')
    const body = { msg_type: 'audio', content: JSON.stringify({ file_key: fileKey }) }
    if (replyTo) {
      return this.client.im.message.reply({ path: { message_id: replyTo }, data: body })
    }
    return this.client.im.message.create({
      params: { receive_id_type: 'open_id' },
      data: { receive_id: peerId, ...body },
    })
  }
}

export default FeishuChannel