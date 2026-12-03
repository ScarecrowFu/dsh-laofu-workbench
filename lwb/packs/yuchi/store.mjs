/**
 * Durable state for one fish.
 *
 * Two storage shapes on purpose: `fish.json` is machine-owned, hot, and validated
 * on every read; the Markdown files are human-owned and may be edited by hand. A
 * single file holding both would mean one careless edit loses the relationship
 * progress, so they never mix.
 *
 * @module yuchi/store
 */

import { randomUUID } from 'node:crypto'
import { appendFile, mkdir, readFile, rename, stat, writeFile, readdir, rm } from 'node:fs/promises'
import { join } from 'node:path'

const STATE_FILE = 'fish.json'
const CARD_FILE = 'card.png'
const DIARY_DIR = 'memory'
/** Markdown the fish reads every turn; absent files simply contribute nothing. */
export const DOCS = Object.freeze({
  soul: 'SOUL.md',
  user: 'USER.md',
  memory: 'MEMORY.md',
  heartbeat: 'HEARTBEAT.md',
  bootstrap: 'BOOTSTRAP.md',
})

/** Days of the feeding ledger kept; the page shows today, the rest is a short memory. */
export const FEED_DAYS = 30

const DEFAULT_PERMISSIONS = Object.freeze({
  read: 'off', write: 'off', command: 'off', offline: 'think', outbound: 'off',
})

/** A fresh fish: born, hungry, and not yet named. */
export function blankState() {
  return {
    schemaVersion: 1,
    id: randomUUID(),
    createdAt: new Date().toISOString(),
    profile: { name: '', template: 'pet', callUser: '', callSelf: '' },
    sessionId: null,
    mindSessionId: null,
    moodSessionId: null,
    /** Where she organises her long-term note; kept apart so idle turns stay small. */
    memorySessionId: null,
    cwd: null,
    /**
     * Which build created the main conversation.
     *
     * `0` means a tool-less build: that Session was created on the no-tools
     * preset and cannot be given tools afterwards, so the fish needs a new
     * conversation. Memory and the card live on disk and survive the swap.
     */
    abilitiesVersion: 0,
    sessionGeneration: 0,
    /** Conversations replaced by a generation bump; kept so nothing is destroyed. */
    retiredSessions: [],
    relation: { stage: 'born', milestone: 0, fed: 0, activeDays: 0, turns: 0,
      lastActiveDate: '', lastTurnAt: null, lastSpokeAt: null },
    /** `proactiveLog`: the last few lines she said unprompted, so her own conversation knows them. */
    mood: {
      unanswered: 0, emotion: 'neutral', lastReply: '', lastProactive: null, lastProactiveAt: null, proactiveLog: [],
      /**
       * The line she meant to be heard, and where its audio stands.
       *
       * `{ text, seq, emotion, at, state: 'pending'|'ready'|'failed', reason }`.
       * The audio is synthesized the moment the turn closes, not when someone
       * presses play, so the bar can appear as "still making it" and turn into a
       * playable one — a voice message that needs several seconds after a click
       * reads as a broken button, not as a slow service.
       */
      voiceAudio: null,
    },
    lastSeen: { turns: 0, fed: 0 },
    /**
     * What she has eaten besides her conversation, and when. Chat's running total
     * stays `relation.fed`; `work` is the tasks she ran, counted as each run ends
     * because a task keeps only its last runs. `days` holds both per local date.
     * Bookkeeping only: none of it moves her growth.
     */
    feeding: { work: 0, days: {} },
    /** When `MEMORY.md` was last organised from the conversation. */
    lastMergedAt: null,
    /**
     * Organising the note from the conversation: `seq` is the last Session record
     * already folded in, `pressure`/`window` the last context reading, `armed`
     * whether this fill toward compaction has been organised yet.
     */
    memoryFlush: { seq: 0, at: null, armed: true, pressure: 0, window: 0 },
    /** The last Session record an idle turn has already read for the diary. */
    diarySeq: 0,
    heartbeatMinutes: 30,
    quietHours: { from: 23, to: 8 },
    /**
     * 已废弃：日额度取消后没人再读写它。
     *
     * 字段留着是因为老 `fish.json` 里有它——`normalizeState` 会原样保留未知字段，
     * 删掉这一行只会让新鱼缸少一个没人看的键，却让「老状态文件长什么样」在两份代码之间
     * 产生分歧。想查历史用量就看这里，别再往上写。
     */
    quota: { voiceUsedToday: 0, voiceDate: '' },
    permissions: { ...DEFAULT_PERMISSIONS },
    voice: { provider: 'bailian', model: 'qwen-audio-3.1-tts-plus', voiceId: null, mode: 'self' },
    /** 用户自己上传的参考音频，一条一条列出来凭 id 引用文件。 */
    customVoices: [],
    /**
     * 渠道：每个平台一格里子，谁在跟她说话、哪些消息已经回过。
     *
     * `peerId` 只能从一条入站消息里得到——机器人不能主动开一个会话——所以它是
     * 被第一次对话填上的，不是配置项。`seenIds` 是平台重推的去重窗口，落盘而不是
     * 只放内存，因为重推最可能发生在重启之后。
     *
     * 以前这里是一个扁平的飞书对象（`channel`），字段名就叫 `appId` / `openId`。
     * 多渠之后那样一份状态说不清"这是哪个渠道的"，所以折成按 key 分格；
     * 旧字段由 `normalizeState` 一次性搬进 `channels.feishu`，不在这里出现。
     */
    channels: {},
    /** Which of the owner's ego lite profiles she browses in; empty is ego's own default. */
    browser: { egoProfile: '' },
    /** What happened between you, oldest first: `{ key, at, detail }`. Machine-owned. */
    milestones: [],
    birth: { done: false },
  }
}

function asRecord(value) {
  return value && typeof value === 'object' && !Array.isArray(value) ? value : {}
}

/**
 * Fold a stored state into the shape this build expects.
 *
 * Unknown fields are kept: a newer build wrote them, and dropping them here would
 * silently downgrade the file on the next save.
 */
export function normalizeState(raw) {
  const base = blankState()
  const stored = asRecord(raw)
  const relation = asRecord(stored.relation)
  const number = (value, fallback = 0) => (Number.isFinite(Number(value)) ? Math.max(0, Number(value)) : fallback)
  return {
    ...base,
    ...stored,
    schemaVersion: 1,
    id: typeof stored.id === 'string' && stored.id ? stored.id : base.id,
    profile: { ...base.profile, ...asRecord(stored.profile) },
    relation: {
      ...base.relation,
      ...relation,
      fed: number(relation.fed),
      activeDays: number(relation.activeDays),
      turns: number(relation.turns),
      milestone: number(relation.milestone),
    },
    mood: {
      ...base.mood,
      ...asRecord(stored.mood),
      unanswered: number(asRecord(stored.mood).unanswered),
      proactiveLog: Array.isArray(asRecord(stored.mood).proactiveLog)
        ? asRecord(stored.mood).proactiveLog.filter((item) => item && typeof item.text === 'string')
        : base.mood.proactiveLog,
    },
    lastSeen: { ...base.lastSeen, ...asRecord(stored.lastSeen) },
    feeding: normalizeFeeding(stored.feeding),
    memoryFlush: { ...base.memoryFlush, ...asRecord(stored.memoryFlush) },
    diarySeq: number(stored.diarySeq),
    quota: { ...base.quota, ...asRecord(stored.quota) },
    permissions: { ...base.permissions, ...asRecord(stored.permissions), read: 'off', write: 'off', command: 'off', outbound: 'off' },
    voice: { ...base.voice, ...asRecord(stored.voice) },
    customVoices: Array.isArray(stored.customVoices) ? stored.customVoices.filter((item) => item && typeof item.id === 'string') : [],
    quietHours: { ...base.quietHours, ...asRecord(stored.quietHours) },
    channels: normalizeChannels(stored),
    browser: { ...base.browser, ...asRecord(stored.browser), egoProfile: typeof asRecord(stored.browser).egoProfile === 'string' ? asRecord(stored.browser).egoProfile : '' },
    milestones: Array.isArray(stored.milestones) ? stored.milestones.filter((item) => item && typeof item.key === 'string') : [],
    birth: { ...base.birth, ...asRecord(stored.birth) },
  }
}

/**
 * Fold every channel's slice into the shape this build expects.
 *
 * Two jobs, and the first one is a migration rather than validation. Until the
 * channel layer was split there was exactly one channel, stored flat as
 * `channel: { appId, openId, … }` — field names that only made sense for Feishu.
 * Where that block exists and `channels` does not, it is moved into
 * `channels.feishu` here. `openId` becomes `peerId` because the binding is the
 * same fact on every platform (Feishu's open_id, WeCom's chatid, QQ's openid) and
 * keeping the Feishu name would keep misleading whoever reads the next adapter.
 *
 * The second job is the dedupe window: it is the one field with a cap, and it is
 * per channel because two platforms never share a message id.
 *
 * The old `channel` block is left in place. `normalizeState` keeps unknown fields
 * on purpose, and a build that rolls back needs to find it where it left it.
 */
function normalizeChannels(stored) {
  const known = asRecord(stored.channels)
  const channels = {}
  for (const [key, slice] of Object.entries(known)) {
    const value = asRecord(slice)
    channels[key] = {
      ...value,
      seenIds: Array.isArray(value.seenIds)
        ? value.seenIds.filter((id) => typeof id === 'string').slice(-100)
        : [],
    }
  }
  const legacy = asRecord(stored.channel)
  const used = legacy.appId || legacy.openId || legacy.enabled || (legacy.seenIds?.length ?? 0) > 0
  if (used && !channels.feishu) {
    channels.feishu = {
      appId: typeof legacy.appId === 'string' ? legacy.appId : '',
      peerId: typeof legacy.openId === 'string' ? legacy.openId : '',
      enabled: Boolean(legacy.enabled),
      seenIds: Array.isArray(legacy.seenIds) ? legacy.seenIds.filter((id) => typeof id === 'string').slice(-100) : [],
      lastAt: legacy.lastAt ?? null,
      lastError: legacy.lastError ?? null,
      lastVoiceError: legacy.lastVoiceError ?? null,
    }
  }
  return channels
}

function normalizeFeeding(raw) {
  const feeding = asRecord(raw)
  const count = (value) => (Number.isFinite(Number(value)) ? Math.max(0, Math.round(Number(value))) : 0)
  const days = Object.entries(asRecord(feeding.days))
    .filter(([date]) => /^\d{4}-\d{2}-\d{2}$/u.test(date))
    .sort(([a], [b]) => (a < b ? -1 : 1))
    .slice(-FEED_DAYS)
    .map(([date, day]) => [date, { chat: count(asRecord(day).chat), work: count(asRecord(day).work) }])
  return { work: count(feeding.work), days: Object.fromEntries(days) }
}

/**
 * Add one meal to the feeding ledger.
 * @param {object} feeding - the current `feeding` block.
 * @param {{ chat?: number, work?: number }} meal - tokens just spent.
 * @param {string} date - local `YYYY-MM-DD`.
 */
export function addFeeding(feeding, { chat = 0, work = 0 }, date) {
  const base = normalizeFeeding(feeding)
  const day = base.days[date] || { chat: 0, work: 0 }
  return normalizeFeeding({
    work: base.work + Math.max(0, Number(work) || 0),
    days: { ...base.days, [date]: { chat: day.chat + Math.max(0, Number(chat) || 0), work: day.work + Math.max(0, Number(work) || 0) } },
  })
}

export class YuchiStore {
  /** @param {string} workspacePath - the pack's own workspace root. */
  constructor(workspacePath) {
    this.root = workspacePath
    this.statePath = join(workspacePath, STATE_FILE)
    this.cardPath = join(workspacePath, CARD_FILE)
    this.diaryDir = join(workspacePath, DIARY_DIR)
    this.state = null
    this.recovered = null
  }

  /** Load state, creating a workspace for a brand-new fish. */
  async init() {
    await mkdir(this.root, { recursive: true })
    await mkdir(this.diaryDir, { recursive: true })
    try {
      const text = await readFile(this.statePath, 'utf8')
      this.state = normalizeState(JSON.parse(text))
    } catch (error) {
      if (error?.code === 'ENOENT') this.state = blankState()
      else {
        // A broken file is moved aside, not overwritten: the user's progress may be
        // recoverable by hand, and a silent reset is indistinguishable from a bug.
        const stamp = new Date().toISOString().replace(/[:.]/gu, '-')
        const backup = `${this.statePath}.corrupt-${stamp}`
        await rename(this.statePath, backup).catch(() => {})
        this.recovered = { backup, reason: error instanceof Error ? error.message : String(error) }
        this.state = blankState()
      }
      await this.write(this.state)
    }
    return this
  }

  stateOf() {
    if (!this.state) throw new Error('鱼池状态尚未加载。')
    return this.state
  }

  /** Atomic replace: a crash mid-write leaves the previous file intact. */
  async write(next) {
    const body = `${JSON.stringify(next, null, 2)}\n`
    const temporary = `${this.statePath}.tmp-${randomUUID()}`
    await writeFile(temporary, body, { encoding: 'utf8', mode: 0o600 })
    await rename(temporary, this.statePath)
    this.state = next
    return next
  }

  /** Merge a shallow patch and persist. Deep merging is each caller's job. */
  async save(patch) {
    return this.queue((state) => ({ ...state, ...asRecord(patch) }))
  }

  /**
   * Add tokens to the feeding ledger. The addition reads the state inside the
   * save chain: a task run ending while a chat turn is being counted would lose
   * one of the two if either side added to a snapshot taken earlier.
   */
  async feed(meal, date) {
    return this.queue((state) => ({ ...state, feeding: addFeeding(state.feeding, meal, date) }))
  }

  /** Writes happen one at a time, each on the state the previous one left. */
  queue(change) {
    const operation = (this.pendingSave || Promise.resolve()).catch(() => {}).then(() => this.write(normalizeState(change(this.stateOf()))))
    this.pendingSave = operation
    return operation
  }

  /** Read one of the Markdown docs, or an empty string when it is not there. */
  async readDoc(name) {
    if (!name) return ''
    try {
      return await readFile(join(this.root, name), 'utf8')
    } catch (error) {
      if (error?.code === 'ENOENT') return ''
      throw error
    }
  }

  async docExists(name) {
    try {
      await stat(join(this.root, name))
      return true
    } catch {
      return false
    }
  }

  async writeDoc(name, text) {
    const body = String(text ?? '')
    const path = join(this.root, name)
    const temporary = `${path}.tmp-${randomUUID()}`
    await writeFile(temporary, body.endsWith('\n') || !body ? body : `${body}\n`, { encoding: 'utf8', mode: 0o600 })
    await rename(temporary, path)
  }

  async removeDoc(name) {
    await rm(join(this.root, name), { force: true })
  }

  async readCard() {
    try {
      return await readFile(this.cardPath)
    } catch (error) {
      if (error?.code === 'ENOENT') return null
      throw error
    }
  }

  async writeCard(buffer) {
    const temporary = `${this.cardPath}.tmp-${randomUUID()}`
    await writeFile(temporary, buffer, { mode: 0o600 })
    await rename(temporary, this.cardPath)
  }

  async hasCard() {
    try {
      await stat(this.cardPath)
      return true
    } catch {
      return false
    }
  }

  /**
   * Run diary writes one at a time.
   *
   * The heartbeat appends while the user may be saving the same day by hand; without
   * a queue, a save that read the day before the append would erase that line.
   */
  diarySerial(operation) {
    const next = (this.pendingDiary || Promise.resolve()).catch(() => {}).then(operation)
    this.pendingDiary = next
    return next
  }

  /**
   * Append one line to a day's diary.
   *
   * The system only ever appends: the diary is a log of what happened. Rewriting a
   * day is the user's prerogative alone, through `writeDiary`.
   */
  async appendDiary(date, line) {
    const body = String(line ?? '').trim()
    if (!body) return null
    return this.diarySerial(async () => {
      await mkdir(this.diaryDir, { recursive: true })
      await appendFile(join(this.diaryDir, `${date}.md`), `${body}\n`, { encoding: 'utf8', mode: 0o600 })
      return body
    })
  }

  /** Replace one day by hand. An emptied day is removed, so it leaves the index too. */
  async writeDiary(date, text) {
    const body = String(text ?? '').trim()
    return this.diarySerial(async () => {
      const path = join(this.diaryDir, `${date}.md`)
      if (!body) { await rm(path, { force: true }); return '' }
      await mkdir(this.diaryDir, { recursive: true })
      const temporary = `${path}.tmp-${randomUUID()}`
      await writeFile(temporary, `${body}\n`, { encoding: 'utf8', mode: 0o600 })
      await rename(temporary, path)
      return `${body}\n`
    })
  }

  async readDiary(date) {
    try {
      return await readFile(join(this.diaryDir, `${date}.md`), 'utf8')
    } catch (error) {
      if (error?.code === 'ENOENT') return ''
      throw error
    }
  }

  async diaryDates() {
    try {
      const names = await readdir(this.diaryDir)
      return names.filter((name) => /^\d{4}-\d{2}-\d{2}\.md$/u.test(name)).map((name) => name.slice(0, 10)).sort((a, b) => b.localeCompare(a))
    } catch (error) {
      if (error?.code === 'ENOENT') return []
      throw error
    }
  }
}
