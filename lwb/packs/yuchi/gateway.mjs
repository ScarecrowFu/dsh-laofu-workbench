import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'

import { LwbPackGateway, declareRemote } from '@scitiger-ai/lwb-pack-sdk/gateway'
import { chibiActionDataUrl, chibiDataUrl, chibiSpriteDataUrl, portraitDataUrl, spriteDataUrl, voiceDataUrl, voiceManifest } from './assets.mjs'
import { getFishExtension, readCardFromPng, setFishExtension, writeCardToPng } from './card.mjs'
import { prepareCustomVoice } from './custom-voice.mjs'
import { lastAssistant, milestonesOf } from './fish.mjs'
import { entryFor, keys } from './channel/index.mjs'
import { MEMORY_LIMITS, memoryUsage } from './memory.mjs'
import { PERSONA_LIST } from './personas.mjs'
import {
  DEFAULT_SPEECH_MODEL, SPEECH_MODELS,
  resolveVoice, speak as speakLine, speechReadiness,
} from './speech.mjs'
import { PERSONAS, PERSONA_VOICE_IDS, VOICES, defaultVoiceId, voiceOf } from './voices.mjs'
import { TRIGGERS, activeRun, hostZone } from './tasks.mjs'

const remotes = []
function expose(prototype, method, name = method) {
  const operation = prototype[method]
  // Typert derives named wire arguments from this function's source. A rest
  // parameter is rejected, even when the wrapped implementation has no args.
  prototype[method] = function (request) {
    const scope = this.ctx.yuchiScope
    // Never run a browser-callable method outside the pack scope: the scope is
    // where the host checks membership and opens the workspace. A missing scope
    // is a broken mount, not a reason to skip the gate.
    if (!scope?.request) throw new Error('御池能力包作用域不可用，无法校验访问权限。')
    return scope.request(() => operation.call(this, request))
  }
  remotes.push(...declareRemote(prototype, method, name))
}

function text(value, label, max = 400) {
  if (typeof value !== 'string') throw new Error(`${label}必须是文本。`)
  const trimmed = value.trim()
  if (trimmed.length > max) throw new Error(`${label}太长了。`)
  return trimmed
}

const DIARY_MAX = 20_000

function diaryDate(value) {
  const date = text(value, '日期', 10)
  if (!/^\d{4}-\d{2}-\d{2}$/u.test(date)) throw new Error('日期格式无效。')
  return date
}

const PERMISSION_KEYS = ['read', 'write', 'command', 'offline', 'outbound']
const READ_CHOICES = new Set(['off', 'notify', 'auto'])
const WRITE_CHOICES = new Set(['off', 'ask', 'auto'])
const OFFLINE_CHOICES = new Set(['off', 'think', 'speak'])
const OUTBOUND_CHOICES = new Set(['off', 'reply', 'proactive'])

/**
 * The pack's page-facing surface.
 *
 * Every method here is something a page calls; nothing is exposed for the host's
 * benefit. Slow work (heartbeat, memory merge) is the only thing that can take
 * longer than a turn, and the pages call it explicitly so the delay is visible
 * instead of silently hanging a render.
 *
 * Per-fish methods take `request.fishId`; without one they act on the selected
 * fish, which is also what a page written for the one-fish pond would expect.
 */
export class YuchiGateway extends LwbPackGateway {
  static inject = ['yuchiPond', 'yuchiScope']
  constructor(ctx) {
    super(ctx, 'yuchi', remotes)
  }

  get pond() { return this.ctx.yuchiPond }

  fishOf(request) { return this.pond.resolve(request?.fishId) }

  /**
   * The channel adapter of the fish this request is about.
   *
   * Owned by the pond so the idle clock and the page drive the same socket;
   * see {@link Pond#channelOf}. `request.channel` names the platform and is
   * validated against the registry, so an unknown key fails here with the list
   * of what exists rather than halfway through a transport.
   */
  channelOf(request) {
    const key = request?.channel ? entryFor(request.channel).key : undefined
    return this.pond.channelOf(this.fishOf(request), key)
  }

  /** A task id off the wire. */
  taskId(request) { return text(request?.taskId, '任务', 64) }

  /* ---------------------------------------------------------------- pond */

  /**
   * Whether a scene task model is selected at all, asked before the ritual.
   *
   * `birth` opens her `mind` Session on that model and waits for the first line
   * it writes, so a fresh install — signed in to LWB, no model picked yet —
   * fails *inside* the hatch, where the only place to say so is a 13px line at
   * the bottom of a form the user may never scroll to. That reads exactly like
   * a button that does nothing. The adoption page therefore asks this first and
   * says it up front, while the user is still choosing an egg.
   *
   * Selection is not availability: a configured route whose credential is dead
   * still fails in `birth`, and that failure carries its own reason. This only
   * answers "did anyone choose a model", which is the case nothing else covers.
   */
  readiness() {
    const probe = this.ctx.yuchiScope?.modelSelection
    // A host without the seam cannot answer, and "unknown" must not read as "refused".
    if (typeof probe !== 'function') return { ready: null, provider: null, model: null, reason: null }
    const selection = probe() || null
    if (!selection?.provider || !selection?.model) {
      return {
        ready: false, provider: null, model: null,
        reason: '它要先有一句话才能出生，这句话得由模型来写。',
      }
    }
    return { ready: true, provider: selection.provider, model: selection.model, reason: null }
  }

  /** Every fish's figures for the tank, without opening any conversation. */
  pondView() { return this.viewOfPond() }

  /**
   * The view itself, for callers inside this class.
   *
   * Every exposed method is wrapped to run inside the pack scope, which makes
   * it return a Promise. `syncPond` once embedded `this.pondView()` directly,
   * so the page received `pond: {}` on its first poll, emptied its fish list —
   * and the old tank then forced 「领养你的第一条鱼」 open over a pond that
   * had fish in it.
   */
  viewOfPond() {
    const view = this.pond.view()
    // Which fish is out working right now. A run a dead host left behind is
    // settled as interrupted on load, so `running` here is real.
    for (const fish of view.fish) fish.away = Boolean(this.pond.fish.get(fish.id)?.tasks?.list().some(activeRun))
    return view
  }

  /** Fold every fish's new turns into its growth; returns what moved, for the animations. */
  async syncPond() {
    const events = await this.pond.syncAll()
    return { events, pond: this.viewOfPond() }
  }

  /**
   * Where each fish's spoken line stands, for the tank's fast poll.
   *
   * Deliberately touches no Session: this is asked about once a second while a
   * conversation is open, and the only thing the bar needs to know is whether the
   * line under the last reply has its audio yet. Reading the conversation stays
   * on `syncPond`'s slower clock.
   */
  voiceSignal() { return this.pond.voiceSignal() }

  async select(request) {
    await this.pond.select(text(request?.fishId, '鱼', 64))
    return this.pond.view()
  }

  /** Adopt a new fish: the birth ritual in its own directory. */
  async birth(request) {
    const template = request?.template
    const wanted = text(request?.voiceId ?? '', '音色', 40)
    const known = await this.knownVoiceIds()
    const fallback = defaultVoiceId(template)
    const voiceId = known.has(wanted) ? wanted : known.has(fallback) ? fallback : null
    return this.pond.adopt({
      name: text(request?.name, '名字', 40),
      callUser: text(request?.callUser ?? '', '称呼', 40),
      callSelf: text(request?.callSelf ?? '', '自称', 40),
      description: text(request?.description ?? '', '设定', 600),
      template,
      voiceId,
    })
  }

  async release(request) { return this.pond.release(text(request?.fishId, '鱼', 64)) }

  async archived() { return { list: await this.pond.archived() } }

  async restore(request) { return this.pond.restore(text(request?.fishId, '鱼', 64)) }

  /* ------------------------------------------------------------ one fish */

  /** Growth figures, name, memory usage — everything one fish's pages render. */
  async state(request) {
    const fish = this.fishOf(request)
    return { fishId: fish.store.stateOf().id, ...(await fish.snapshot()) }
  }

  /** Re-read the conversation's figures and fold the delta into the relationship. */
  sync(request) { return this.fishOf(request).sync() }

  /**
   * Give a fish born before tool access a new conversation.
   *
   * Her preset is fixed per Session, so this is the only way to hand her the
   * standard tool set. Memory and the card stay; the chat log starts over.
   */
  rebuildSession(request) { return this.fishOf(request).rebuildSession() }

  /** Rename and re-describe her. Writes the card, so the change is exportable. */
  async saveProfile(request) {
    const fish = this.fishOf(request)
    const card = await fish.card()
    if (!card) throw new Error('还没有角色卡，先完成出生仪式。')
    const next = { ...card, data: { ...card.data } }
    if (request?.name !== undefined) next.data.name = text(request.name, '名字', 40) || next.data.name
    if (request?.nickname !== undefined) next.data.nickname = text(request.nickname, '别名', 40)
    if (request?.description !== undefined) next.data.description = text(request.description, '设定', 2000)
    if (request?.personality !== undefined) next.data.personality = text(request.personality, '性格', 600)
    if (request?.scenario !== undefined) next.data.scenario = text(request.scenario, '场景', 300)
    if (request?.systemPrompt !== undefined) next.data.system_prompt = text(request.systemPrompt, '设定补充', 2000)
    const state = fish.store.stateOf()
    const profile = {
      ...state.profile,
      ...(request?.name === undefined ? {} : { name: next.data.name }),
      ...(request?.callUser === undefined ? {} : { callUser: text(request.callUser, '称呼', 40) }),
      ...(request?.callSelf === undefined ? {} : { callSelf: text(request.callSelf, '自称', 40) }),
    }
    if (request?.callSelf !== undefined) next.data.nickname = profile.callSelf
    const updated = setFishExtension(next, { ...getFishExtension(next), callUser: profile.callUser })
    const saved = await fish.saveCard(updated)
    await fish.store.save({ profile })
    await fish.refreshIdentityDocs()
    if (state.birth.done) await fish.ensureSession('main')
    return saved
  }

  /** The five permission dimensions; unknown values are rejected, not coerced. */
  async savePermissions(request) {
    const fish = this.fishOf(request)
    const state = fish.store.stateOf()
    const next = { ...state.permissions }
    const checks = { read: READ_CHOICES, write: WRITE_CHOICES, command: WRITE_CHOICES, offline: OFFLINE_CHOICES, outbound: OUTBOUND_CHOICES }
    for (const key of PERMISSION_KEYS) {
      if (request?.[key] === undefined) continue
      if (!checks[key].has(request[key])) throw new Error(`「${key}」的取值无效。`)
      if (key !== 'offline' && request[key] !== 'off') throw new Error('当前版本只开放对话、记事和鱼缸留话。')
      next[key] = request[key]
    }
    await fish.store.save({ permissions: next })
    return next
  }

  /**
   * Heartbeat cadence and quiet hours belong to the pond; how she uses her voice
   * belongs to the fish. One form saves both, so both are validated here.
   */
  async saveSettings(request) {
    const pondPatch = {}
    if (request?.heartbeatMinutes !== undefined) {
      const minutes = Number(request.heartbeatMinutes)
      if (!Number.isFinite(minutes) || minutes < 5 || minutes > 720) throw new Error('心跳间隔必须在 5—720 分钟之间。')
      pondPatch.heartbeatMinutes = Math.round(minutes)
    }
    if (request?.quietHours !== undefined) {
      const from = Number(request.quietHours?.from)
      const to = Number(request.quietHours?.to)
      if (!Number.isInteger(from) || !Number.isInteger(to) || from < 0 || from > 23 || to < 0 || to > 23) throw new Error('免打扰时段无效。')
      // Switched off, the hours are kept so switching back on restores them.
      pondPatch.quietHours = request.quietHours?.off === true ? { from, to, off: true } : { from, to }
    }
    const fishPatch = {}
    if (request?.voiceMode !== undefined || request?.voiceId !== undefined) {
      const state = this.fishOf(request).store.stateOf()
      if (request?.voiceMode !== undefined) {
        if (!['self', 'always', 'never'].includes(request.voiceMode)) throw new Error('语音模式无效。')
        fishPatch.voice = { ...state.voice, mode: request.voiceMode }
      }
      if (request?.voiceId !== undefined) {
        const wanted = text(request.voiceId, '音色', 40)
        if (wanted && !(await this.knownVoiceIds()).has(wanted)) throw new Error('这个音色没有装进包里。')
        fishPatch.voice = { ...(fishPatch.voice || state.voice), voiceId: wanted || null }
      }
    }
    if (Object.keys(pondPatch).length) await this.pond.saveSettings(pondPatch)
    if (Object.keys(fishPatch).length) await this.fishOf(request).store.save(fishPatch)
    return this.pond.list().length ? this.fishOf(request).store.stateOf() : this.pond.state
  }

  /** Everything the memory page shows: the note and its cost, the diary index, what happened. */
  async memory(request) {
    const store = this.fishOf(request).store
    const body = await store.readDoc('MEMORY.md')
    const state = store.stateOf()
    return {
      text: body,
      usage: memoryUsage(body),
      limits: MEMORY_LIMITS,
      dates: await store.diaryDates(),
      milestones: milestonesOf(state),
      lastProactive: state.mood?.lastProactive || null,
      lastMergedAt: state.lastMergedAt || null,
    }
  }

  async readDiary(request) {
    const date = diaryDate(request?.date)
    return { date, text: await this.fishOf(request).store.readDiary(date) }
  }

  /**
   * Rewrite one day of her diary by hand. Only days that exist: the page edits what
   * she wrote, it does not let anyone backfill days she never lived.
   */
  async saveDiary(request) {
    const date = diaryDate(request?.date)
    if (typeof request?.text !== 'string') throw new Error('日记必须是文本。')
    if (request.text.length > DIARY_MAX) throw new Error('这一天的日记太长了。')
    const store = this.fishOf(request).store
    if (!(await store.diaryDates()).includes(date)) throw new Error('这一天没有日记。')
    return { date, text: await store.writeDiary(date, request.text) }
  }

  async saveMemory(request) {
    if (typeof request?.text !== 'string') throw new Error('记忆必须是文本。')
    const fish = this.fishOf(request)
    const body = request.text
    if (memoryUsage(body && !body.endsWith('\n') ? `${body}\n` : body).over) throw new Error(`长期记忆最多 ${MEMORY_LIMITS.lines} 行、${MEMORY_LIMITS.bytes} 字节，请精简后再保存。`)
    await fish.store.writeDoc('MEMORY.md', body)
    if (fish.store.stateOf().birth.done) await fish.ensureSession('main')
    return { text: body }
  }

  /**
   * Organise the note from the conversation now, for 「让它自己整理一遍」.
   * The two ways it does nothing come back as `reason`, so the page can say which.
   */
  async mergeMemory(request) {
    const { merged, reason = null } = await this.fishOf(request).flushMemory()
    return { merged, reason }
  }

  /** Swap her persona; memory, diary and growth stay. */
  async changePersona(request) {
    const fish = this.fishOf(request)
    return this.pond.changePersona(fish.store.stateOf().id, {
      template: text(request?.template, '人设', 32),
      resetPersonality: request?.resetPersonality === true,
    })
  }

  /**
   * One emotion frame, as a data URL the browser can draw directly.
   *
   * `persona` decides which face: the same emotion on two personas are two different
   * faces, and serving the shared set here would swap her for someone else mid-chat.
   */
  async sprite(request) {
    const key = request?.key || 'neutral'
    return { key, dataUrl: await spriteDataUrl(key, request?.persona) }
  }

  /** The large portrait, used by the adoption screen and the tank header. */
  async portrait(request) { return { dataUrl: await portraitDataUrl(request?.persona) } }

  /** The Q version, for the desktop pet and the compact switcher. */
  async chibi(request) { return { dataUrl: await chibiDataUrl(request?.persona) } }

  /** One Q-version emotion frame: what swims in the tank. */
  async chibiSprite(request) {
    const key = request?.key || 'neutral'
    return { key, dataUrl: await chibiSpriteDataUrl(key, request?.persona) }
  }

  /** One Q-version pose for a tank behaviour; null until this persona has it. */
  async chibiAction(request) {
    const key = String(request?.key || '')
    return { key, dataUrl: await chibiActionDataUrl(key, request?.persona) }
  }

  /**
   * The six personas, for the adopt page.
   *
   * Served from the host so the browser never keeps a second copy of the names —
   * the same list decides the template whitelist and the behaviour brief.
   */
  async personas() {
    return {
      list: PERSONA_LIST.map((persona) => ({
        id: persona.id,
        name: persona.name,
        hint: persona.hint,
        who: persona.who,
      })),
    }
  }

  /**
   * The voice candidates, grouped by persona.
   *
   * The catalog lives in `voices.mjs` (host side) and the recordings live in the
   * pack; this method is the only place both are joined, so the page never has to
   * know either. Candidates whose recording is missing from the pack are dropped
   * rather than shown as dead buttons.
   *
   * Custom uploads belong to the pond and are appended to every persona's list:
   * the user picked a voice because they liked it, and forcing them to re-upload it
   * for the next fish would be a strange kind of punishment.
   *
   * `selected` is what the given fish uses now — null on the adoption screen, which
   * asks without a `fishId`.
   */
  async voices(request) {
    const installed = await voiceManifest()
    const fish = request?.fishId ? this.fishOf(request) : null
    const custom = (this.pond.state.customVoices || []).map((item) => ({
      id: item.id,
      label: item.label || '我的音色',
      kind: 'custom',
      exclusive: false,
      seconds: item.seconds || null,
      custom: true,
    }))
    const byPersona = {}
    for (const persona of PERSONAS) {
      const builtIn = (PERSONA_VOICE_IDS[persona] || [])
        .filter((id) => installed[id])
        .map((id) => {
          const voice = voiceOf(id)
          const record = installed[id]
          return {
            id,
            label: record.label || voice.label,
            kind: record.kind || voice.kind,
            exclusive: (record.kind || voice.kind) === 'exclusive',
            seconds: record.seconds || null,
            custom: false,
          }
        })
      byPersona[persona] = [...builtIn, ...custom]
    }
    return {
      byPersona,
      total: Object.keys(installed).length,
      expected: VOICES.length,
      selected: fish?.store.stateOf().voice?.voiceId || null,
      defaultOf: Object.fromEntries(PERSONAS.map((persona) => [persona, defaultVoiceId(persona)])),
      customCount: custom.length,
    }
  }

  /**
   * One recording, on demand.
   *
   * Loaded when the user presses 试听 rather than with the page: five candidates at
   * roughly half a megabyte each would otherwise ride along on every first render.
   */
  async voicePreview(request) {
    const id = text(request?.voiceId, '音色', 40)
    const dataUrl = id.startsWith('my-')
      ? await this.readCustomVoice(id)
      : await voiceDataUrl(id)
    if (!dataUrl) throw new Error('这段音色还没有装进包里。')
    return { voiceId: id, dataUrl }
  }

  get voiceDir() { return join(this.pond.root, 'voice') }

  /**
   * Accept a user's own reference recording.
   *
   * The three things that can quietly ruin a clone (format, length, loudness) are
   * settled in `custom-voice.mjs` before anything is written. Same recording under
   * a different filename lands on the same id, so re-uploading is harmless.
   *
   * `gainApplied` is returned rather than hidden: the user should know their file
   * was adjusted, because a normalised copy will not sound byte-identical to what
   * they recorded.
   */
  async saveCustomVoice(request) {
    const label = text(request?.label ?? '', '名字', 40) || '我的音色'
    const encoded = request?.data
    if (typeof encoded !== 'string' || !encoded.trim()) throw new Error('没有收到音频。')
    const bytes = Buffer.from(encoded.replace(/^data:[^,]*,/u, ''), 'base64')
    if (!bytes.length) throw new Error('没有收到音频。')
    if (bytes.length > 12 * 1024 * 1024) throw new Error('这段音频超过 12 MB。参考音频最多用 20 秒，剪一段再传就行。')

    const prepared = prepareCustomVoice(bytes)
    const id = `my-${prepared.digest.slice(0, 10)}`
    /*
     * The same recording under a different filename lands on the same id. That is
     * the right behaviour, but saying nothing about it looks like the upload was
     * ignored — the list is unchanged, and a second card never appears.
     */
    const already = (this.pond.state.customVoices || []).some((item) => item.id === id)
    await mkdir(this.voiceDir, { recursive: true })
    await writeFile(join(this.voiceDir, `${id}.wav`), prepared.bytes, { mode: 0o600 })

    const entry = {
      id,
      label,
      seconds: prepared.seconds,
      /* 原始时长只在被裁过时才和 seconds 不同；留着便于页面上说清「原来多少秒」。 */
      sourceSeconds: prepared.sourceSeconds,
      trimmed: prepared.trimmed,
      sampleRate: prepared.sampleRate,
      channels: prepared.channels,
      digest: prepared.digest,
      createdAt: new Date().toISOString(),
    }
    const list = [entry, ...(this.pond.state.customVoices || []).filter((item) => item.id !== id)].slice(0, 12)
    await this.pond.saveCustomVoices(list)
    return { voice: entry, already, trimmed: prepared.trimmed, droppedSilence: prepared.droppedSilence, gainApplied: prepared.gainApplied }
  }

  /** Drop one custom recording. The file goes too — an orphan wav is dead weight. */
  async removeCustomVoice(request) {
    const id = text(request?.voiceId, '音色', 40)
    if (!/^my-[a-f0-9]{10}$/u.test(id)) throw new Error('只能删自己上传的音色。')
    await this.pond.saveCustomVoices((this.pond.state.customVoices || []).filter((item) => item.id !== id))
    for (const fish of this.pond.list()) {
      const voice = fish.store.stateOf().voice
      if (voice?.voiceId === id) await fish.store.save({ voice: { ...voice, voiceId: null } })
    }
    const { rm } = await import('node:fs/promises')
    await rm(join(this.voiceDir, `${id}.wav`), { force: true })
    return { removed: id }
  }

  /** A custom recording as a data URL, read from the workspace rather than the pack. */
  async readCustomVoice(id) {
    if (!(this.pond.state.customVoices || []).some((item) => item.id === id)) return null
    try {
      const bytes = await readFile(join(this.voiceDir, `${id}.wav`))
      return `data:audio/wav;base64,${bytes.toString('base64')}`
    } catch {
      return null
    }
  }

  /**
   * Which voice ids may be selected: the ones in the pack plus the user's own.
   *
   * One helper so `birth` and `saveSettings` cannot disagree about what is legal —
   * they did drift apart in a previous life and the symptom was a fish that sounded
   * right in settings but wrong in the tank.
   */
  async knownVoiceIds() {
    const installed = await voiceManifest()
    return new Set([...Object.keys(installed), ...(this.pond.state.customVoices || []).map((item) => item.id)])
  }

  /**
   * One heartbeat turn, on demand.
   *
   * If she decided to say something, it also goes to the phone. This is the
   * first place "she reaches out to you" is actually true rather than a line
   * sitting in a drawer: before the channel, a proactive line had nowhere to go.
   */
  async heartbeat(request) {
    const result = await this.fishOf(request).heartbeat({ force: request?.force === true })
    if (result?.spoken) await this.channelOf(request).proactive(result.spoken)
    return result
  }

  /* -------------------------------------------------------------- channel */

  /**
   * What channels this build ships, so the page renders one card per platform
   * instead of writing the Feishu form into the settings page.
   *
   * Data only: descriptors carry no `create`, so nothing executable crosses the
   * wire.
   */
  channelList() { return this.pond.channelView() }

  /** Every channel of this fish at once — one status per shipped platform. */
  async channelStates(request) {
    const fish = this.fishOf(request)
    return Promise.all(keys().map((key) => this.pond.channelOf(fish, key).status()))
  }

  /** Whether the socket is up, who is bound, and what went wrong last. */
  channelStatus(request) { return this.channelOf(request).status() }

  /**
   * Remember the configured fields and start listening.
   *
   * `fields` and `secrets` are the multi-channel shape; `appId` / `appSecret` are
   * kept because the one-channel page and its tests still pass them, and they mean
   * the same thing on the one platform that had a name.
   */
  channelSave(request) {
    const adapter = this.channelOf(request)
    const values = { ...(request?.fields || {}) }
    const secrets = { ...(request?.secrets || {}) }
    if (request?.appId !== undefined) values[adapter.entry.fields[0]?.name || 'appId'] = request.appId
    if (request?.appSecret !== undefined) secrets[adapter.entry.secrets[0]?.purpose || 'app_secret'] = request.appSecret
    return adapter.configure({ values, secrets })
  }

  channelStart(request) { return this.channelOf(request).start() }

  channelStop(request) { return this.channelOf(request).stop() }

  /**
   * Send one line right now, to prove the wiring works.
   *
   * Separate from `heartbeat` on purpose: this is the user checking a
   * configuration, so it must not wait for her to feel like talking.
   */
  async channelSay(request) {
    const channel = this.channelOf(request)
    const line = text(request?.text, '要说的话', 500) || '喂，能收到吗？'
    await channel.send(line)
    return { sent: true }
  }

  /**
   * Can she be heard right now, and with whose voice?
   *
   * Separate from `speak` so the tank can grey out the button and say why before
   * the user presses it, instead of turning a press into an error toast.
   *
   * No per-day count is returned. The account's points are the budget and the
   * service is what enforces them, so there is no local allowance to report —
   * only whether she can speak at all, and which voice she would use.
   */
  async speechStatus(request) {
    const state = this.fishOf(request).store.stateOf()
    const readiness = await speechReadiness(this.ctx.yuchiScope)
    const packVoiceId = state.voice?.voiceId || defaultVoiceId(state.profile?.template) || null
    const voice = await resolveVoice(packVoiceId, { store: this.fishOf(request).store })
    return {
      available: readiness.ok,
      reason: readiness.reason,
      mode: state.voice?.mode || 'self',
      model: SPEECH_MODELS.includes(state.voice?.model) ? state.voice.model : DEFAULT_SPEECH_MODEL,
      voiceId: voice.voiceId,
      voiceMode: voice.kind,
      packVoiceId: voice.packVoiceId,
      registered: voice.registered,
      custom: Boolean(voice.packVoiceId && voice.packVoiceId.startsWith('my-')),
    }
  }

  /**
   * Read her last line out loud.
   *
   * Defaults to what she actually said — the proactive note if there is one, then
   * the last reply, then her very first line — so the button never needs the page
   * to remember a sentence. The mood comes from state for the same reason: the face
   * on screen and the tone in the audio must be the same mood, or the tank shows a
   * crying fish saying something cheerful.
   */
  async speak(request) {
    const fish = this.fishOf(request)
    const store = fish.store
    const state = store.stateOf()
    const fallback = state.mood?.lastProactive?.text || state.mood?.lastReply || state.birth?.firstLine || ''
    const text = request?.text === undefined ? fallback : String(request.text)
    if (!String(text).trim()) return { ok: false, reason: '她还没说过话。' }
    const result = await speakLine({
      scope: this.ctx.yuchiScope,
      store,
      text,
      emotion: typeof request?.emotion === 'string' && request.emotion ? request.emotion : state.mood?.emotion,
      voiceId: typeof request?.voiceId === 'string' && request.voiceId ? request.voiceId : undefined,
      model: typeof request?.model === 'string' && request.model ? request.model : undefined,
    })
    // A click that succeeded after a failed preparation leaves the bar saying
    // "failed" until the next poll; record the truth instead.
    const audio = store.stateOf().mood?.voiceAudio
    if (audio && audio.text === text.trim() && (result.ok ? audio.state !== 'ready' : audio.state === 'pending')) {
      await fish.markVoiceAudio(audio.seq, result.ok
        ? { state: 'ready', reason: '' }
        : { state: 'failed', reason: result.reason || '这条语音没念出来。' }).catch(() => {})
    }
    // The page gets a data URL; the raw bytes exist for the Feishu adapter, which
    // runs in this process and never crosses the RPC boundary.
    const { bytes, ...rest } = result
    void bytes
    return rest
  }

  /**
   * Export the card as JSON or PNG so it can leave the workbench.
   *
   * The stored `card.png` is a plain swatch that only carries the data. A PNG
   * export is something people look at, so the browser renders her portrait
   * (the art is WebP and the host has no decoder) and the card is written into
   * that image here, where the only card writer lives.
   */
  async exportCard(request) {
    const fish = this.fishOf(request)
    const card = await fish.card()
    if (!card) throw new Error('还没有角色卡。')
    const name = card.data?.name || '角色卡'
    if (request?.format === 'png') {
      const image = typeof request.image === 'string' && request.image ? Buffer.from(request.image, 'base64') : null
      const png = image ? writeCardToPng(image, card) : await fish.store.readCard()
      return { name, png: png.toString('base64') }
    }
    return { name, json: JSON.stringify(card, null, 2) }
  }

  /**
   * Import a card from JSON text or a base64 PNG.
   *
   * The reader lives in `card.mjs`, so the browser never parses card bytes itself:
   * one implementation, and the PNG path gets the same ccv3/chara handling the
   * files on disk do. A card whose persona another fish already wears keeps this
   * fish's persona: two identical faces in one tank cannot be told apart.
   */
  async importCard(request) {
    const fish = this.fishOf(request)
    let parsed = null
    if (typeof request?.png === 'string' && request.png.trim()) {
      parsed = readCardFromPng(Buffer.from(request.png, 'base64'))
    } else {
      const raw = request?.json
      parsed = typeof raw === 'string' ? JSON.parse(raw) : raw
    }
    if (!parsed || typeof parsed !== 'object') throw new Error('角色卡内容无效。')
    if (!String(parsed.data?.name || parsed.name || '').trim()) throw new Error('角色卡必须有名字。')
    const state = fish.store.stateOf()
    const saved = await fish.saveCard(parsed)
    const extension = getFishExtension(saved)
    const taken = this.pond.takenPersonas(state.id)
    const template = PERSONA_LIST.some(item => item.id === extension.template) && !taken.has(extension.template)
      ? extension.template
      : state.profile.template
    await fish.store.save({ profile: {
      ...state.profile, name: saved.data.name,
      callSelf: saved.data.nickname || '',
      callUser: typeof extension.callUser === 'string' ? extension.callUser : state.profile.callUser,
      template,
    } })
    await fish.refreshIdentityDocs()
    if (state.birth.done) await fish.ensureSession('main')
    return saved
  }

  /* ------------------------------------------------------------- browser */

  /**
   * Which browser she uses, and what the owner can do about it.
   * `fresh` re-detects, for the page's 「我装好了，重新检测」.
   */
  async browserStatus(request) {
    const fish = this.fishOf(request)
    const status = await this.pond.browsers({ fresh: Boolean(request?.fresh) })
    const route = await fish.browserRoute()
    return {
      route: { kind: route.kind, name: route.name || null, profile: route.profile || null },
      ego: { available: Boolean(status?.ego?.available), profiles: status?.ego?.profiles || [], error: status?.ego?.error || null },
      chromium: { available: Boolean(status?.chromium?.available), name: status?.chromium?.name || null },
      platform: status?.platform || null,
      egoProfile: fish.store.stateOf().browser?.egoProfile || '',
    }
  }

  /** Put her in one of the owner's ego profiles; her conversation hears it on its next turn. */
  async browserSave(request) {
    const fish = this.fishOf(request)
    const egoProfile = text(request?.egoProfile ?? '', 'ego profile', 120)
    await fish.store.save({ browser: { ...fish.store.stateOf().browser, egoProfile } })
    if (fish.store.stateOf().birth.done) await fish.ensureSession('main')
    return this.browserStatus({ fishId: request?.fishId })
  }

  /** Open her dedicated Chrome/Edge for the owner to sign in. */
  async browserOpen(request) {
    const fish = this.fishOf(request)
    const url = typeof request?.url === 'string' ? request.url.trim().slice(0, 2000) : ''
    return this.ctx.yuchiScope.browser.open(fish.browserDir, url)
  }

  /* --------------------------------------------------------------- tasks */

  /** The fish's tasks: what she was asked to do, when, and how each run went. */
  async taskList(request) {
    const tasks = this.fishOf(request).tasks
    return { tasks: await tasks.board(), triggers: TRIGGERS, zone: hostZone() }
  }

  /** One task, with its runs. */
  async taskRead(request) {
    return { task: this.fishOf(request).tasks.read(this.taskId(request)) }
  }

  /**
   * The record the task carries: the ledger lines and her own note.
   *
   * Read straight off disk, because this is what the next run will be handed —
   * the page exists so a person can see that before it happens, and fix it.
   */
  async taskRecord(request) {
    return this.fishOf(request).tasks.readRecord(this.taskId(request))
  }

  /** Replace her note. The next run reads it exactly as written. */
  async taskNotesSave(request) {
    return this.fishOf(request).tasks.saveNotes(this.taskId(request), request?.text)
  }

  /**
   * Read back one file a run produced, for the page to show in place.
   *
   * The reply is the file's text, not a URL: the host has no route that serves a
   * workspace file, and the page is not allowed to read one itself.
   */
  async taskOutput(request) {
    return this.fishOf(request).tasks.readOutput(this.taskId(request), request?.path)
  }

  /** Write what to do and when. `now` starts at once. */
  async taskCreate(request) {
    return this.fishOf(request).tasks.create({ title: request?.title, prompt: request?.prompt, trigger: request?.trigger })
  }

  /** Reword it, retime it, pause or resume it. */
  async taskUpdate(request) {
    const patch = {}
    for (const key of ['title', 'prompt', 'trigger', 'paused']) if (request?.[key] !== undefined) patch[key] = request[key]
    return this.fishOf(request).tasks.update(this.taskId(request), patch)
  }

  /** Run it now, not waiting for its time. */
  async taskRun(request) { return this.fishOf(request).tasks.run(this.taskId(request)) }

  /** Stop the run in flight. The schedule stays. */
  async taskStop(request) { return this.fishOf(request).tasks.stop(this.taskId(request)) }

  /** Forget it. */
  async taskDelete(request) { return this.fishOf(request).tasks.remove(this.taskId(request)) }

  /* --------------------------------------------------------------- videos */

  /**
   * The films she has made, newest first.
   *
   * Read from the jobs rather than from the tasks' output lists: a film can be
   * made in her conversation, where there is no task to hang it on. The page
   * uses this to show what 「工作」 has produced over time.
   */
  async videoList(request) {
    const videos = this.fishOf(request).videos
    if (!videos) return { videos: [], ready: false, reason: null }
    const kit = await videos.renderKit()
    return { videos: (await videos.list()).slice(0, 20).map((job) => videos.describe(job)), ready: kit.ok, reason: kit.reason || null }
  }

  /** One film: which stage it is in, and what to read or repair. */
  async videoRead(request) {
    const videos = this.fishOf(request).videos
    const id = text(request?.videoId, '片子', 64)
    return { video: videos.describe(await videos.read(id)) }
  }
}

for (const method of ['readiness', 'pondView', 'syncPond', 'voiceSignal', 'select', 'birth', 'release', 'archived', 'restore', 'state', 'sync', 'rebuildSession', 'saveProfile', 'savePermissions', 'saveSettings', 'memory', 'readDiary', 'saveDiary', 'saveMemory', 'mergeMemory', 'changePersona', 'sprite', 'portrait', 'chibi', 'chibiSprite', 'chibiAction', 'personas', 'voices', 'voicePreview', 'saveCustomVoice', 'removeCustomVoice', 'heartbeat', 'speechStatus', 'speak', 'exportCard', 'importCard', 'browserStatus', 'browserSave', 'browserOpen', 'taskList', 'taskRead', 'taskRecord', 'taskNotesSave', 'taskOutput', 'taskCreate', 'taskUpdate', 'taskRun', 'taskStop', 'taskDelete', 'videoList', 'videoRead', 'channelList', 'channelStates', 'channelStatus', 'channelSave', 'channelStart', 'channelStop', 'channelSay']) {
  expose(YuchiGateway.prototype, method)
}

export default YuchiGateway
