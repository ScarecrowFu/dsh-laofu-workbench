/**
 * What every channel does the same way, and the seams a channel fills in.
 *
 * A channel is the same product on every platform: a message arrives, it becomes
 * one turn in her conversation, her answer goes back out, and every so often she
 * says something nobody asked for. Only two things differ per platform — how a
 * native payload is unpacked, and how a line is handed to the network. Everything
 * else is one behaviour, and duplicating it per platform is how "answered twice"
 * and "went silent" come back.
 *
 * So this class owns the parts that are not about any platform:
 *
 * - **Admission.** Duplicate ids are dropped against a window that is persisted,
 *   because a platform most often redelivers after a restart. A handler must
 *   return before the turn runs: on every platform we support, the acknowledgement
 *   is the handler's resolution, and a turn takes tens of seconds. Returning the
 *   turn's own promise makes every message a timeout, and a timed-out event is
 *   redelivered to whichever other client happens to be connected.
 * - **Binding.** Which peer lines go to is learned from the first inbound
 *   message, never configured: no bot may open a conversation on its own.
 * - **The turn.** Read the last answer, admit the message, wait, read again, send
 *   only if she actually said something new.
 * - **The voice decision.** Three settings, her mark, and a plain "read it to me".
 *   Only the container belongs to the platform.
 *
 * A subclass implements `parse`, `connect`, `disconnect`, `deliver` and — when the
 * platform has voice bubbles — `deliverAudio`. It must not re-implement `receive`
 * or `answer`: those are where the two failures above live.
 *
 * @module yuchi/channel/base
 */

import { lastAssistant } from '../fish.mjs'
import { VOICE_REQUEST } from '../persona.mjs'
import { humanReason } from '../wording.mjs'

/** How many answered message ids are kept for the retry window. */
const SEEN_LIMIT = 100

/** Longest single reply; platforms differ, this is the page's own reading limit. */
const REPLY_LIMIT = 8_000

export class ChannelBase {
  /**
   * @param options.scope - the pack's host facade (`sessions`, `credentials`, `account`).
   * @param options.fish - the fish whose conversation the messages land in.
   * @param options.key - the registry key this adapter serves (`feishu`, `wecom`, …).
   * @param options.entry - the registry record: label, credential ref, fields, capabilities.
   */
  constructor({ scope, fish, key, entry }) {
    this.scope = scope
    this.fish = fish
    this.key = key
    this.entry = entry
    /** Connection state for the page; the adapter moves it as its transport does. */
    this.state = 'idle'
    this.queue = Promise.resolve()
  }

  /* ------------------------------------------------------------ host seams */

  /**
   * Unpack one native payload into the shape the base class understands, or say
   * why it is not a conversation with her.
   *
   * Two ways to say no, and the difference matters for diagnosis:
   *
   * - `{ skipped: 'not-p2p' }` — the payload *was* a message, and this channel
   *   refuses that kind on purpose (a group, her own echo, an image). The reason
   *   is returned to the caller as-is, which is what makes "connected but nothing
   *   happens" answerable instead of mysterious.
   * - `null` — nothing to look at at all.
   *
   * @param payload - whatever the platform handed the socket handler.
   * @returns `{ messageId, peerId, text, replyTo?, raw? }` or `{ skipped }` or `null`.
   */
  parse(payload) { // eslint-disable-line no-unused-vars
    throw new Error('每个渠道都要实现 parse()。')
  }

  /** Open the transport. Resolves once the handshake was attempted, not when messages arrive. */
  async connect() { throw new Error('每个渠道都要实现 connect()。') }

  /** Close the transport. Must be safe to call twice. */
  async disconnect() {}

  /**
   * Hand one line to the peer.
   * @param peerId - who to send to.
   * @param text - already trimmed and length-capped by `send`.
   * @param replyTo - the inbound message this answers, when the platform wants one.
   */
  async deliver(peerId, text, replyTo) { // eslint-disable-line no-unused-vars
    throw new Error('每个渠道都要实现 deliver()。')
  }

  /**
   * Hand one recorded line to the peer as audio.
   *
   * Only called when `entry.supports.audio` is truthy. The base class has already
   * synthesised the bytes in the container this channel named, so an adapter that
   * declares audio receives bytes it can send — and one that does not is never
   * asked.
   */
  async deliverAudio(peerId, bytes, meta, replyTo) { // eslint-disable-line no-unused-vars
    return { skipped: 'unsupported' }
  }

  /** Say why nobody is bound yet, in this channel's own words. */
  unboundMessage() { return '还没人跟它说过话，先在渠道里发一条。' }

  /**
   * Whether a line could go out right now.
   *
   * The base answer is the connection state, but a channel may know better: a
   * transport can be mid-reconnect while its client object is still usable, and
   * one can be "connected" with nothing bound yet. Adapters override this rather
   * than the callers testing their own transport — otherwise each of `send`,
   * `proactive` and `sayVoice` grows a platform-shaped condition.
   */
  online() { return this.state === 'connected' }

  /* ---------------------------------------------------------- state, status */

  /** This channel's slice of `fish.json`; a fresh slice when it was never used. */
  stateOf() {
    const entry = this.fish.store.stateOf().channels?.[this.key]
    return { ...blankChannelState(this.entry), ...(entry && typeof entry === 'object' ? entry : {}) }
  }

  /**
   * Merge a patch into this channel's slice only; other channels are untouched.
   *
   * This is the state write, not the configuration write: `enabled`, `peerId`,
   * `seenIds`, `lastError` and every platform field go through untouched. Naming
   * it `save` next to `configure` keeps the two apart — an earlier version had one
   * method doing both, and it silently dropped every status field that was not a
   * configured field, which looked exactly like the status never being written.
   */
  async save(patch) {
    const channels = { ...(this.fish.store.stateOf().channels || {}) }
    channels[this.key] = { ...this.stateOf(), ...patch }
    return this.fish.store.save({ channels })
  }

  /**
   * What the page renders: is the socket up, who is bound, what went wrong last.
   *
   * `hasSecret` says whether a secret exists, never the secret: the page needs to
   * know if it can leave the field alone, not what was typed there.
   */
  async status() {
    const channel = this.stateOf()
    const status = {
      key: this.key,
      label: this.entry.label,
      state: this.state,
      hasSecret: Boolean(await this.secret().catch(() => '')),
      bound: Boolean(channel.peerId),
      enabled: Boolean(channel.enabled),
      lastAt: channel.lastAt ?? null,
      lastError: channel.lastError ?? null,
      // Why the last voice bubble did not go out — points, format, a refused
      // upload. Kept apart from `lastError` because the text reply still worked
      // and the settings page should not show a red "connection failed" for it.
      lastVoiceError: channel.lastVoiceError ?? null,
    }
    // The configured fields under their own names, so a one-channel page keeps
    // reading `status.appId`. Multi-channel reads `status.fields`.
    for (const field of this.entry.fields || []) {
      status[field.name] = channel[field.name] ?? ''
    }
    status.fields = Object.fromEntries((this.entry.fields || []).map((field) => [field.name, channel[field.name] ?? '']))
    return status
  }

  /**
   * Remember the configured fields and the secrets that go with them.
   *
   * Distinct from `save`: this one is fed by the settings form, so it knows which
   * names are configuration and which are secrets, and it drops anything blank
   * (an untouched password field must not erase a stored one).
   *
   * Credential refs are written with underscores because the host only accepts
   * `[A-Za-z_][A-Za-z0-9_]*`; it turns them back into dashes itself.
   */
  async configure({ values = {}, secrets = {} } = {}) {
    const patch = {}
    for (const field of this.entry.fields || []) {
      const value = values[field.name]
      if (typeof value === 'string' && value.trim()) patch[field.name] = value.trim()
    }
    if (Object.keys(patch).length) await this.save(patch)
    for (const [purpose, value] of Object.entries(secrets)) {
      if (typeof value === 'string' && value.trim()) await this.scope.credentials.set(credentialRef(this.key, purpose), value.trim())
    }
    return this.status()
  }

  /** The stored secret for `purpose`, or an empty string. */
  async secret(purpose) {
    const found = await this.scope.credentials.resolve(credentialRef(this.key, purpose)).catch(() => null)
    return found?.value || ''
  }

  /* -------------------------------------------------------------- lifecycle */

  /** Start listening; the adapter's `connect` does the work and reports state. */
  async start() {
    if (this.state === 'connected' || this.state === 'connecting') return this.status()
    this.state = 'connecting'
    try {
      await this.connect()
      if (this.state === 'connecting') this.state = 'connected'
      await this.save({ enabled: true, lastError: null })
    } catch (error) {
      this.state = 'failed'
      await this.save({ enabled: false, lastError: humanReason(error, '连接失败') })
      throw error
    }
    return this.status()
  }

  async stop() {
    try { await this.disconnect() } catch { /* already gone */ }
    this.state = 'idle'
    await this.save({ enabled: false })
    return this.status()
  }

  /* ---------------------------------------------------------------- sending */

  /**
   * Send one line to the bound peer, or say why nobody is bound yet.
   *
   * Reported as a product state ("先跟她打个招呼"), not as an error, because that
   * is what the user has to do next.
   */
  async send(text) {
    const channel = this.stateOf()
    if (!channel.peerId) throw new Error(this.unboundMessage())
    return this.deliver(channel.peerId, String(text).slice(0, this.maxLength()), undefined)
  }

  maxLength() { return this.entry.maxLength || REPLY_LIMIT }

  /** One line to the bound chat, used by the idle turn when she decides to speak. */
  async proactive(text) {
    const line = String(text || '').trim()
    if (!line) return { skipped: 'empty' }
    // A platform that cannot push on its own is a product boundary, not a fault:
    // the caller is a clock with nobody watching, so a throw would be swallowed
    // and read as a bug in the clock.
    if (!this.entry.supports?.proactive) return { skipped: 'unsupported' }
    if (!this.stateOf().peerId) return { skipped: 'unbound' }
    if (!this.online()) return { skipped: 'offline' }
    try {
      await this.send(line)
      return { sent: true }
    } catch (error) {
      await this.save({ lastError: humanReason(error) })
      return { skipped: 'failed', reason: humanReason(error) }
    }
  }

  /* --------------------------------------------------------------- inbound */

  /**
   * Admit one payload: unpack, filter, dedupe, then queue the turn and return now.
   *
   * The platform's window runs until this promise resolves, and a turn here takes
   * tens of seconds. So this resolves immediately and the work finishes in the
   * queue; `idle()` is the handle for tests and for a shutdown drain.
   */
  receive(payload) {
    let parsed
    try {
      parsed = this.parse(payload)
    } catch (error) {
      return Promise.resolve({ skipped: 'unparsable', reason: humanReason(error) })
    }
    if (!parsed) return Promise.resolve({ skipped: 'not-admitted' })
    // A channel may refuse a payload it did understand; it says why, and that
    // reason is the answer ("not-p2p" is how a misrouted group message reads).
    if (parsed.skipped) return Promise.resolve({ skipped: parsed.skipped })
    const messageId = typeof parsed.messageId === 'string' ? parsed.messageId : ''
    const peerId = typeof parsed.peerId === 'string' ? parsed.peerId : ''
    if (!messageId || !peerId) return Promise.resolve({ skipped: 'no-id' })
    const text = typeof parsed.text === 'string' ? parsed.text.trim() : ''
    if (!text) return Promise.resolve({ skipped: 'not-text' })
    const channel = this.stateOf()
    if (channel.seenIds?.includes(messageId)) return Promise.resolve({ skipped: 'duplicate' })
    const seenIds = [...(channel.seenIds || []), messageId].slice(-SEEN_LIMIT)
    const replyTo = typeof parsed.replyTo === 'string' ? parsed.replyTo : undefined
    this.queue = this.queue
      .catch(() => {})
      .then(() => this.answer({ messageId, peerId, text, seenIds, replyTo }))
    return Promise.resolve({ accepted: true })
  }

  /** Resolves when every admitted message has been answered. Tests and shutdown. */
  idle() {
    return this.queue
  }

  /**
   * Run one turn and answer it.
   *
   * The order is the design. Binding happens before the first await, so a retry
   * arriving while the turn runs sees the id rather than racing it. Nothing is
   * said before there is something to say — the callback is already answered by
   * `receive` returning, so a "let me think" bubble would not buy a shorter window,
   * only one more message to scroll past on every single turn.
   */
  async answer({ messageId, peerId, text, seenIds, replyTo }) {
    await this.save({ peerId, seenIds, lastAt: new Date().toISOString() })
    try {
      const session = await this.fish.ensureSession('main')
      const before = await lastAssistant(session)
      await this.scope.sessions.inbound(session.id, {
        text,
        channel: this.key,
        externalId: peerId,
        messageId,
      })
      await session.whenIdle()
      const after = await lastAssistant(session)
      if (after.text && after.seq >= before.seq && after.text !== before.text) {
        await this.deliver(peerId, after.text.slice(0, this.maxLength()), messageId ?? replyTo)
        const voice = await this.sayVoice({
          peerId,
          messageId: messageId ?? replyTo,
          text: after.text,
          marked: Boolean(after.voice),
          asked: VOICE_REQUEST.test(text),
        })
        return { replied: true, voice }
      }
      // A turn that ended in thinking only leaves nothing to send; say so rather
      // than going silent, which reads exactly like the channel being dead.
      await this.deliver(peerId, '这条我没想好怎么回，你再问我一次？', messageId ?? replyTo)
      return { replied: false }
    } catch (error) {
      const reason = humanReason(error)
      await this.save({ lastError: reason })
      try {
        await this.deliver(peerId, `我卡住了：${reason}`, messageId ?? replyTo)
      } catch { /* the transport is the problem, not the text */ }
      return { replied: false, error: reason }
    }
  }

  /* ------------------------------------------------------------------ voice */

  /**
   * Send the line she just said as audio, or say why not.
   *
   * Three ways in, all decided elsewhere: the mark she wrote (she chose to be
   * heard), a plain "念给我听" (the owner asked), or `always` in settings (the
   * owner already decided). `never` wins over all three.
   *
   * Nothing here can fail the reply: the text is already out by the time this
   * runs, and a quiet fish is a product decision while a lost answer is a bug.
   */
  async sayVoice({ peerId, messageId, text, marked, asked }) {
    if (!this.entry.supports?.audio) return { skipped: 'unsupported' }
    if (!this.online()) return { skipped: 'offline' }
    const state = this.fish.store.stateOf()
    const mode = state.voice?.mode || 'self'
    if (mode === 'never') return { skipped: 'never' }
    if (mode !== 'always' && !marked && !asked) return { skipped: 'text-only' }
    try {
      const line = await this.entry.speak({
        scope: this.scope,
        store: this.fish.store,
        text,
        emotion: state.mood?.emotion,
        format: this.entry.supports.audio,
      })
      if (!line?.ok || !line.bytes?.length) {
        const reason = line?.reason || '语音没合成出来。'
        // A long answer is supposed to stay text — the design rule is that voice
        // carries mood, not information. Recording that as a failure would put a
        // permanent red note under the settings of anyone on `always`.
        if (/太长/u.test(reason)) return { skipped: 'too-long', reason }
        await this.noteVoiceError(reason)
        return { skipped: 'unavailable', reason }
      }
      const result = await this.deliverAudio(peerId, line.bytes, {
        durationMs: line.durationMs,
        format: this.entry.supports.audio,
      }, messageId)
      if (result?.skipped) {
        if (result.reason) await this.noteVoiceError(result.reason)
        return result
      }
      if (this.stateOf().lastVoiceError) await this.noteVoiceError(null)
      return { sent: true, cached: Boolean(line.cached) }
    } catch (error) {
      const reason = humanReason(error)
      await this.noteVoiceError(reason)
      return { skipped: 'failed', reason }
    }
  }

  async noteVoiceError(reason) {
    await this.save({ lastVoiceError: reason ? String(reason).slice(0, 300) : null })
      .catch(() => { /* the transport is the problem, not the note */ })
  }
}

/** The credential namespace ref this channel's `purpose` lives under. */
export function credentialRef(key, purpose) {
  return `${key}_${String(purpose).toLowerCase().replaceAll('-', '_')}`
}

/**
 * One channel's slice, before anything was configured.
 *
 * Built from the registry entry rather than hardcoded so that a new channel gets
 * a valid slice without touching this file: configured fields default to empty,
 * the rest is the four facts every channel records.
 */
export function blankChannelState(entry) {
  return {
    ...Object.fromEntries((entry?.fields || []).map((field) => [field.name, ''])),
    peerId: '',
    enabled: false,
    seenIds: [],
    lastAt: null,
    lastError: null,
    lastVoiceError: null,
  }
}