/**
 * The pond: up to six fish, one directory each.
 *
 * Every fish keeps exactly the layout a single fish used to have at the workspace
 * root, so `YuchiStore` and `Fish` do not know a pond exists — the pond only
 * decides *which* directory a store is opened on. Things that belong to the user
 * rather than to one fish (the idle clock, quiet hours, uploaded voices) live in
 * `pond.json`.
 *
 * ```
 * <workspace>/
 * ├── pond.json          order, selection, shared settings, custom voice list
 * ├── voice/             the user's uploaded reference recordings (shared)
 * ├── fish/<id>/         one fish: fish.json, card.png, SOUL.md, memory/ …
 * └── archive/<id>/      a released fish, intact, waiting to be taken back
 * ```
 *
 * Releasing is a move, never a delete: the directory is the relationship.
 *
 * @module yuchi/pond
 */

import { randomUUID } from 'node:crypto'
import { mkdir, readFile, readdir, rename, rm, stat, writeFile } from 'node:fs/promises'
import { join } from 'node:path'

import { Fish, lastAssistant } from './fish.mjs'
import { allKeys, byKey, defaultKey, entryFor, keys, publicEntry } from './channel/index.mjs'
import { Tasks } from './tasks.mjs'
import { mediaTools } from './media-tools.mjs'
import { personaOf } from './personas.mjs'
import { progress as relationProgress } from './relation.mjs'
import { DOCS, YuchiStore } from './store.mjs'
import { VideoJobs } from './video.mjs'

/** Six personas, one fish each: two fish of one persona would share a face. */
export const MAX_FISH = 6

/**
 * How long a page counts as "on screen" after its last poll.
 *
 * Generous on purpose: the five-second poll is the heartbeat, and one missed
 * beat (a slow render, a sleeping tab) must not be read as "nobody is watching"
 * and skip the preparation the user is about to need.
 */
const PAGE_PRESENT_MS = 2 * 60_000

const POND_FILE = 'pond.json'
const FISH_DIR = 'fish'
const ARCHIVE_DIR = 'archive'
const STAGING = '.migrating-'
/** Everything a single fish used to keep at the workspace root. `voice/` stays: it is shared now. */
const LEGACY_ENTRIES = ['card.png', ...Object.values(DOCS), 'memory', 'speech']
const ID = /^[a-zA-Z0-9-]{8,64}$/u

export function blankPond() {
  return {
    schemaVersion: 1,
    order: [],
    selected: null,
    heartbeatMinutes: 30,
    quietHours: { from: 23, to: 8 },
    customVoices: [],
  }
}

/**
 * What she is told the moment a render settles.
 *
 * This wording is the fix, so it lives where it can be read and tested on its
 * own. For as long as it only said "tell the owner it's done", a finished film
 * arrived as a path in her prose: the file was real, the sentence was warm, and
 * the owner still could not open it, because a path is not a button. `present`
 * is the only call that turns a file into the card in the conversation, so it is
 * named here — at the one moment she is deciding what to do next — rather than
 * only in the persona rules she read an hour ago.
 *
 * The path printed is absolute because `job.output` is relative to her own
 * directory while the Session works from the pack root; presenting the relative
 * form would look for the film one directory too high.
 *
 * @param {object} job - a settled video job.
 * @param {object} [options]
 * @param {string} [options.root] - her workspace, which `job.output` is relative to.
 * @returns {{summary: string, text: string}} the notice the host delivers.
 */
export function filmNotice(job, { root = '' } = {}) {
  const ok = job?.status === 'done'
  const seconds = Math.round(Number(job?.durationSeconds) || 0)
  const title = job?.title || '这一支'
  const at = ok && root && job?.output ? join(root, job.output) : (job?.output || '')
  return {
    summary: `${ok ? '成片做好了' : '片子没渲成'} · ${title}`,
    text: [
      ok
        ? `你做的片子「${title}」渲完了，${seconds} 秒，文件在 ${at}。`
        : `你做的片子「${title}」这次没渲成：${job?.error || '渲染器没有说明原因'}。`,
      ok
        ? `先用 present 把成片交出去（files 里只填这一支，path 就用上面那个完整路径原样，description 写一句人话），再用你自己的口吻跟主人说一声做好了，一句话就够。片子和文字不是一回事，不能只写在回复里——present 说的"能用回复说清就别调"在这里不成立，不交出去，主人那边只剩一行点不开的路径。`
        : '跟主人说这次没成，说清卡在哪一步、你打算怎么办。',
      '不要提"通知""队列""会话"这些词。',
    ].join('\n'),
  }
}

function asRecord(value) {
  return value && typeof value === 'object' && !Array.isArray(value) ? value : {}
}

export function normalizePond(raw) {
  const base = blankPond()
  const stored = asRecord(raw)
  const minutes = Number(stored.heartbeatMinutes)
  return {
    ...base,
    ...stored,
    schemaVersion: 1,
    order: Array.isArray(stored.order) ? stored.order.filter((id) => typeof id === 'string' && ID.test(id)) : [],
    selected: typeof stored.selected === 'string' ? stored.selected : null,
    heartbeatMinutes: Number.isFinite(minutes) ? Math.min(720, Math.max(5, Math.round(minutes))) : base.heartbeatMinutes,
    quietHours: { ...base.quietHours, ...asRecord(stored.quietHours) },
    customVoices: Array.isArray(stored.customVoices) ? stored.customVoices.filter((item) => item && typeof item.id === 'string') : [],
  }
}

async function exists(path) {
  try { await stat(path); return true } catch { return false }
}

async function readJson(path) {
  try { return JSON.parse(await readFile(path, 'utf8')) } catch { return null }
}

/** The figures the tank draws for one fish, without opening its conversation. */
function viewOf(fish) {
  const state = fish.store.stateOf()
  return {
    id: state.id,
    profile: state.profile,
    relation: state.relation,
    progress: relationProgress(state.relation),
    feeding: state.feeding,
    mood: state.mood,
    birth: state.birth,
    sessionId: state.sessionId,
    createdAt: state.createdAt,
  }
}

export class Pond {
  /**
   * @param {object} options
   * @param {object} options.scope - the pack scope.
   * @param {string} options.root - the pack workspace.
   * @param {() => Date} [options.now] - clock, injectable for tests.
   */
  constructor({ scope, root, now = () => new Date(), browserStatus }) {
    this.scope = scope
    this.root = root
    this.now = now
    this.readBrowsers = browserStatus || (async () => this.scope.browser?.status?.() ?? { ego: { available: false }, chromium: { available: false } })
    this.path = join(root, POND_FILE)
    this.fishDir = join(root, FISH_DIR)
    this.archiveDir = join(root, ARCHIVE_DIR)
    this.state = blankPond()
    /** @type {Map<string, Fish>} */
    this.fish = new Map()
    /** Last idle turn per fish, in memory: a restart simply starts the rotation over. */
    this.beats = new Map()
    /** The last spoken line already handed to the page, by fish id: delivered once. */
    this.voiceDelivered = new Map()
    /**
     * When the tank last asked us anything, in memory.
     *
     * Making a line audible costs a classification call and a synthesis, and
     * both are only worth paying for while someone could see the result. A page
     * that has not polled for a while means the conversation is happening
     * somewhere else (a Feishu chat, say) — there the audio is made on demand,
     * exactly as before.
     */
    this.pageSeenAt = 0
    this.pending = Promise.resolve()
  }

  async init() {
    await mkdir(this.fishDir, { recursive: true })
    await mkdir(this.archiveDir, { recursive: true })
    const stored = await readJson(this.path)
    this.state = normalizePond(stored)
    await this.recoverMigration()
    await this.migrateLegacy()
    for (const name of await readdir(this.fishDir)) {
      if (!ID.test(name)) continue
      if (!(await exists(join(this.fishDir, name, 'fish.json')))) continue
      await this.open(name)
    }
    const known = new Set(this.fish.keys())
    const order = this.state.order.filter((id) => known.has(id))
    for (const id of known) if (!order.includes(id)) order.push(id)
    this.state.order = order
    if (!known.has(this.state.selected)) this.state.selected = order[0] || null
    await this.write()
    return this
  }

  async open(id) {
    const store = await new YuchiStore(join(this.fishDir, id)).init()
    const fish = await this.attach(new Fish({ scope: this.scope, store, now: this.now, browsers: () => this.browsers() }))
    this.fish.set(id, fish)
    return fish
  }

  /**
   * Give a fish her tasks and her media tools.
   *
   * The task tools are handed to her main conversation through `fish.tools`;
   * what she says after a report is forwarded through her own Feishu socket.
   *
   * The video jobs are built here rather than in `Fish` for one reason: a
   * finished render has nobody waiting on it, so the pond has to be the one
   * that tells the owner. Building the tool list once and closing over it keeps
   * every turn from re-allocating a dozen descriptions.
   */
  async attach(fish) {
    fish.tasks = await new Tasks({ scope: this.scope, fish, root: this.root, now: this.now, forward: (line) => this.channelOf(fish).proactive(line) }).init()
    fish.videos = await new VideoJobs({
      scope: this.scope,
      root: fish.workspacePath,
      store: fish.store,
      now: this.now,
      onDone: (job) => this.videoDone(fish, job),
    }).init()
    fish.tools = () => fish.tasks.tools()
    const media = mediaTools({ scope: this.scope, root: fish.workspacePath, videos: fish.videos })
    fish.videoTools = () => media
    return fish
  }

  /**
   * What browsers this computer has, read at most once a minute.
   *
   * Asking ego lite for its profiles starts a process; every prompt assembly
   * needs the answer. `fresh` is the page's 重新检测 after an install.
   */
  async browsers({ fresh = false } = {}) {
    const now = Date.now()
    if (fresh || !this.browserCache || now - this.browserCache.at > 60_000) {
      this.browserCache = { at: now, value: Promise.resolve().then(() => this.readBrowsers()).catch(() => ({ ego: { available: false }, chromium: { available: false } })) }
    }
    return this.browserCache.value
  }

  /**
   * The host says one of this pack's Sessions started or stopped working.
   *
   * A main conversation going idle is the earliest honest moment to know a reply
   * exists, and therefore the moment to start making its audio: the bar mounts
   * when the turn closes, so anything started later is started after the user is
   * already looking at a control they cannot use.
   */
  async sessionStatus({ sessionId, status }) {
    for (const fish of this.list()) {
      await fish.tasks?.status(sessionId, status)
      if (status !== 'idle' || fish.sessionKindOf(sessionId) !== 'main') continue
      await this.voiceAfterTurn(fish)
    }
  }

  /**
   * Fold the turn that just ended into her growth, and speak the line if it was
   * meant to be heard.
   *
   * Only while the tank is on screen: the classification and the synthesis are
   * both paid for, and a conversation carried on from the phone has no bar to
   * fill. The poll path picks it up when a page comes back.
   *
   * The preparation is not awaited: a synthesis takes seconds, and holding the
   * status queue open for it would delay every other fish's bookkeeping. It is
   * handed to the pack's background scope so unloading still waits for it.
   */
  async voiceAfterTurn(fish) {
    if (this.now().getTime() - this.pageSeenAt > PAGE_PRESENT_MS) return
    try {
      const result = await fish.sync()
      if (!result?.voice) return
      fish.announceVoice({ text: result.voice, seq: result.voiceSeq, emotion: result.emotion }).catch(() => {})
    } catch { /* a click can still try; the bar reports whatever went wrong */ }
  }

  /**
   * Options for a Session the host restored before anything here reopened it:
   * one of a fish's own conversations, or one of her task Sessions.
   */
  async restoreOptions(sessionId) {
    for (const fish of this.list()) {
      const kind = fish.sessionKindOf(sessionId)
      if (kind) return fish.sessionOptions(kind)
      const taskId = fish.tasks?.taskIdOf(sessionId)
      if (taskId) return fish.tasks.sessionOptions(fish.tasks.read(taskId))
    }
    return null
  }

  /**
   * A line she decided to say in her own time, said in her conversation.
   *
   * Told to the main Session as a notice that wakes her, so the line is in the
   * thread the tank shows and she knows she said it; what she says is then
   * sent to the bound Feishu chat as well.
   */
  async speakUp(fish, line) {
    const said = String(line || '').trim()
    if (!said) return { skipped: 'empty' }
    const main = await fish.ensureSession('main')
    const before = await lastAssistant(main)
    await this.scope.sessions.notice(main.id, {
      summary: '你想对主人说一句',
      text: `（这是你空闲时自己想说的一句话：「${said}」。现在就对主人说出来，只说这一句，可以按你的语气微调，不要解释为什么。）`,
    })
    await main.whenIdle()
    const after = await lastAssistant(main)
    const spoken = after.seq > before.seq && after.text ? after.text : said
    return this.channelOf(fish).proactive(spoken)
  }

  /**
   * Tell her the film is done.
   *
   * Rendering is the one stage of the video pipeline nobody waits on: it takes
   * minutes, it happens after her turn has ended, and without this the owner
   * would only ever learn about the film by going to look for it. So the notice
   * *is* the delivery — she says it in the thread the tank shows, and the bound
   * Feishu chat gets the same line.
   *
   * A run is told to her the same way; see `Tasks#report`. This is that, for the
   * one kind of work that finishes after everyone has gone home.
   */
  async videoDone(fish, job) {
    const main = await fish.ensureSession('main')
    const before = await lastAssistant(main)
    await this.scope.sessions.notice(main.id, filmNotice(job, { root: fish.workspacePath }))
    await main.whenIdle()
    const after = await lastAssistant(main)
    if (after.text && after.seq > before.seq) await this.channelOf(fish).proactive(after.text).catch(() => {})
  }

  async write() {
    const body = `${JSON.stringify(this.state, null, 2)}\n`
    const temporary = `${this.path}.tmp-${randomUUID()}`
    await writeFile(temporary, body, { encoding: 'utf8', mode: 0o600 })
    await rename(temporary, this.path)
  }

  async save(patch) {
    this.state = normalizePond({ ...this.state, ...asRecord(patch) })
    await this.write()
    return this.state
  }

  /** Pond-changing operations run one at a time: two adoptions must not both see five fish. */
  serial(operation) {
    const next = this.pending.catch(() => {}).then(operation)
    this.pending = next
    return next
  }

  /* ------------------------------------------------------------ migration */

  /**
   * Move a pre-pond fish from the workspace root into `fish/<id>/`.
   *
   * Every entry goes into a staging directory first and `fish.json` goes last, so
   * the presence of `fish.json` in staging is the commit marker: a crash before it
   * is rolled back to the root, a crash after it is completed on the next start.
   */
  async migrateLegacy() {
    const legacyPath = join(this.root, 'fish.json')
    const legacy = await readJson(legacyPath)
    if (!legacy) return
    if (Array.isArray(legacy.customVoices) && legacy.customVoices.length) {
      const known = new Set(this.state.customVoices.map((item) => item.id))
      this.state.customVoices = [...this.state.customVoices, ...legacy.customVoices.filter((item) => item?.id && !known.has(item.id))]
    }
    if (Number.isFinite(Number(legacy.heartbeatMinutes))) this.state.heartbeatMinutes = Number(legacy.heartbeatMinutes)
    if (legacy.quietHours) this.state.quietHours = { ...this.state.quietHours, ...asRecord(legacy.quietHours) }
    this.state = normalizePond(this.state)
    if (!legacy.birth?.done || typeof legacy.id !== 'string' || !ID.test(legacy.id)) {
      // Never adopted: nothing in it is a relationship. Kept aside, not deleted.
      await rename(legacyPath, `${legacyPath}.unborn-${Date.now()}`)
      return
    }
    const staging = join(this.fishDir, `${STAGING}${legacy.id}`)
    await mkdir(staging, { recursive: true })
    for (const name of LEGACY_ENTRIES) {
      if (await exists(join(this.root, name))) await rename(join(this.root, name), join(staging, name))
    }
    await rename(legacyPath, join(staging, 'fish.json'))
    await rename(staging, join(this.fishDir, legacy.id))
    if (!this.state.order.includes(legacy.id)) this.state.order.unshift(legacy.id)
    this.state.selected ||= legacy.id
  }

  async recoverMigration() {
    for (const name of await readdir(this.fishDir)) {
      if (!name.startsWith(STAGING)) continue
      const staging = join(this.fishDir, name)
      const id = name.slice(STAGING.length)
      if (await exists(join(staging, 'fish.json'))) {
        await rename(staging, join(this.fishDir, id))
        continue
      }
      for (const entry of await readdir(staging)) {
        if (!(await exists(join(this.root, entry)))) await rename(join(staging, entry), join(this.root, entry))
      }
      await rm(staging, { recursive: true, force: true })
    }
  }

  /* --------------------------------------------------------------- lookup */

  list() {
    return this.state.order.map((id) => this.fish.get(id)).filter(Boolean)
  }

  /** A fish by id, or the selected one when no id is given. Throws when there is none. */
  resolve(id) {
    const key = typeof id === 'string' && id ? id : this.state.selected || this.state.order[0]
    const fish = key ? this.fish.get(key) : null
    if (!fish) throw new Error(id ? '找不到这条鱼，它可能已经被放生了。' : '鱼缸里还没有鱼，先领养一条。')
    return fish
  }

  takenPersonas(except = null) {
    return new Set(this.list().filter((fish) => fish.store.stateOf().id !== except).map((fish) => fish.store.stateOf().profile.template))
  }

  /**
   * One channel adapter for one fish, created once per process per channel.
   *
   * The pond owns them rather than the gateway because there are two callers that
   * must share one socket: the page (status, test send) and the idle clock (the
   * line she decided to say). Two instances would mean two WebSocket clients on
   * one app and every message handled twice.
   *
   * Keyed by fish **and** channel: two platforms are two transports, and the same
   * fish can be reachable on both. With `key` omitted the channel that is actually
   * connected wins, so the idle clock and the old single-channel callers keep
   * working without naming one.
   */
  channelOf(fish, key) {
    const id = fish.store.stateOf().id
    const chosen = key || defaultKey(fish.store.stateOf().channels)
    this.channels ||= new Map()
    const cacheKey = `${id}:${chosen}`
    if (!this.channels.has(cacheKey)) {
      const entry = entryFor(chosen)
      this.channels.set(cacheKey, entry.create({ scope: this.scope, fish, key: chosen, entry }))
    }
    return this.channels.get(cacheKey)
  }

  /** Every channel this fish has switched on, in registry order. */
  channelsOf(fish) {
    const channels = fish.store.stateOf().channels || {}
    return keys()
      .filter((key) => channels[key]?.enabled)
      .map((key) => this.channelOf(fish, key))
  }

  /**
   * What the page renders: one card per channel this build ships, in registry
   * order — including the ones this host will not carry.
   *
   * A card that disappears when the host is too old reads as "this product
   * never had that channel", and the owner's next move (upgrade the workbench)
   * is exactly the thing they cannot guess. So the card stays and carries the
   * reason; `available: false` is what the page disables it on.
   */
  channelView() {
    return allKeys().map((key) => publicEntry(byKey(key)))
  }

  view() {
    this.touch()
    return {
      max: MAX_FISH,
      selected: this.state.selected,
      heartbeatMinutes: this.state.heartbeatMinutes,
      quietHours: this.state.quietHours,
      fish: this.list().map(viewOf),
    }
  }

  /** Someone is looking: that is what makes paying for a line's audio worthwhile. */
  touch() { this.pageSeenAt = this.now().getTime() }

  /**
   * Where each fish's spoken line stands, for the tank's fast poll.
   *
   * Read off state alone — no Session is opened, no conversation read — because
   * the page asks about once a second while a reply is being turned into audio.
   */
  voiceSignal() {
    this.touch()
    const lines = {}
    for (const fish of this.list()) {
      const state = fish.store.stateOf()
      const audio = state.mood?.voiceAudio
      if (!audio?.text) continue
      lines[state.id] = {
        text: audio.text,
        seq: Number(audio.seq) || 0,
        emotion: audio.emotion || '',
        at: audio.at || '',
        state: audio.state || 'ready',
        reason: audio.reason || '',
      }
    }
    return lines
  }

  async select(id) {
    this.resolve(id)
    return this.save({ selected: id })
  }

  /* ------------------------------------------------------------ lifecycle */

  /**
   * Hatch a new fish. A failed birth leaves no half-made fish behind: the directory
   * is removed, so the slot and the persona are free for the retry.
   */
  async adopt(payload = {}) {
    return this.serial(async () => {
      if (this.fish.size >= MAX_FISH) throw new Error(`鱼缸最多住 ${MAX_FISH} 条鱼。`)
      const persona = personaOf(payload.template || 'pet')
      if (!persona) throw new Error('这个人设不存在，请重新选择。')
      if (this.takenPersonas().has(persona.id)) throw new Error(`缸里已经有一条「${persona.name}」了，换一个吧。`)
      const id = randomUUID()
      const dir = join(this.fishDir, id)
      const store = await new YuchiStore(dir).init()
      await store.save({ id, quietHours: this.state.quietHours, heartbeatMinutes: this.state.heartbeatMinutes })
      const fish = await this.attach(new Fish({ scope: this.scope, store, now: this.now, browsers: () => this.browsers() }))
      let born
      try {
        born = await fish.birth({ ...payload, template: persona.id })
      } catch (error) {
        await rm(dir, { recursive: true, force: true })
        throw error
      }
      this.fish.set(id, fish)
      await this.save({ order: [...this.state.order, id], selected: id })
      return { fishId: id, ...born }
    })
  }

  /** Release: the whole directory moves to the archive, untouched apart from a timestamp. */
  async release(id) {
    return this.serial(async () => {
      const fish = this.resolve(id)
      const key = fish.store.stateOf().id
      // A released fish does not keep working: her tasks come off the clock and
      // go back on it when she is taken back.
      for (const task of fish.tasks?.list() || []) await fish.tasks.disarm(task)
      await fish.store.save({ releasedAt: this.now().toISOString() })
      await rename(join(this.fishDir, key), join(this.archiveDir, key))
      this.fish.delete(key)
      this.beats.delete(key)
      const order = this.state.order.filter((item) => item !== key)
      await this.save({ order, selected: this.state.selected === key ? order[0] || null : this.state.selected })
      return { released: key }
    })
  }

  async archived() {
    const list = []
    for (const name of await readdir(this.archiveDir)) {
      if (!ID.test(name)) continue
      const state = await readJson(join(this.archiveDir, name, 'fish.json'))
      if (!state?.birth?.done) continue
      list.push({
        id: name,
        profile: state.profile || {},
        relation: state.relation || {},
        birth: state.birth,
        releasedAt: state.releasedAt || null,
      })
    }
    return list.sort((a, b) => String(b.releasedAt || '').localeCompare(String(a.releasedAt || '')))
  }

  async restore(id) {
    return this.serial(async () => {
      if (typeof id !== 'string' || !ID.test(id)) throw new Error('找不到这条鱼。')
      const source = join(this.archiveDir, id)
      const state = await readJson(join(source, 'fish.json'))
      if (!state) throw new Error('找不到这条鱼。')
      if (this.fish.size >= MAX_FISH) throw new Error(`鱼缸最多住 ${MAX_FISH} 条鱼，先放生一条再接它回来。`)
      const persona = personaOf(state.profile?.template)
      if (persona && this.takenPersonas().has(persona.id)) throw new Error(`缸里已经有一条「${persona.name}」了，它们会长得一模一样。`)
      await rename(source, join(this.fishDir, id))
      const fish = await this.open(id)
      const rest = { ...fish.store.stateOf() }
      delete rest.releasedAt
      await fish.store.write(rest)
      await fish.store.save({ quietHours: this.state.quietHours, heartbeatMinutes: this.state.heartbeatMinutes })
      for (const task of fish.tasks.list()) {
        if (task.state === 'active' && task.trigger.kind !== 'now') await fish.tasks.open(task).then(() => fish.tasks.arm(task)).catch(() => {})
      }
      await this.save({ order: [...this.state.order, id], selected: id })
      return { restored: id }
    })
  }

  /**
   * Give a fish another persona. Serialised with adoption and restore, which are the
   * other two ways a persona gets claimed, so two fish can never end up wearing one.
   */
  async changePersona(id, { template, resetPersonality = false } = {}) {
    return this.serial(async () => {
      const fish = this.resolve(id)
      const persona = personaOf(template)
      if (!persona) throw new Error('这个人设不存在，请重新选择。')
      if (this.takenPersonas(fish.store.stateOf().id).has(persona.id)) throw new Error(`缸里已经有一条「${persona.name}」了，换一个吧。`)
      return fish.changePersona({ template: persona.id, resetPersonality })
    })
  }

  /* ------------------------------------------------------------- settings */

  /**
   * Cadence and quiet hours are the user's, not one fish's. They are copied into
   * every fish's state as well, because `Fish` enforces quiet hours on its own.
   */
  async saveSettings({ heartbeatMinutes, quietHours } = {}) {
    const patch = {}
    if (heartbeatMinutes !== undefined) patch.heartbeatMinutes = heartbeatMinutes
    if (quietHours !== undefined) patch.quietHours = quietHours
    if (!Object.keys(patch).length) return this.state
    await this.save(patch)
    for (const fish of this.list()) await fish.store.save({ quietHours: this.state.quietHours, heartbeatMinutes: this.state.heartbeatMinutes })
    return this.state
  }

  async saveCustomVoices(list) {
    return this.save({ customVoices: list })
  }

  /**
   * The fish whose turn it is for an idle beat.
   *
   * One beat per tick no matter how many fish there are: six fish must not cost six
   * times as much in the background. The one that has waited longest goes first.
   */
  nextHeartbeat() {
    const candidates = this.list().filter((fish) => {
      const state = fish.store.stateOf()
      return state.birth.done && state.permissions.offline !== 'off'
    })
    if (!candidates.length) return null
    const lastBeat = (fish) => this.beats.get(fish.store.stateOf().id) || 0
    const next = candidates.reduce((best, fish) => (lastBeat(fish) < lastBeat(best) ? fish : best))
    this.beats.set(next.store.stateOf().id, this.now().getTime())
    return next
  }

  /**
   * Read every fish's conversation figures; returns what changed, keyed by fish id.
   *
   * The spoken line is delivered once per line, not once per poll. It is read
   * from state rather than from this round's delta, because the idle hook has
   * already folded that turn in — on the poll that follows, `changed` is false
   * and the page would never learn there is a line to draw. Where that line's
   * audio stands afterwards travels on `voiceSignal`, which is cheap enough to
   * ask every second.
   */
  async syncAll() {
    const events = {}
    for (const fish of this.list()) {
      try {
        const result = await fish.sync()
        const state = fish.store.stateOf()
        const audio = state.mood?.voiceAudio
        const seq = audio?.text ? Number(audio.seq) || 0 : 0
        const freshLine = Boolean(seq) && this.voiceDelivered.get(state.id) !== seq
        if (!result?.changed && !freshLine) continue
        events[state.id] = {
          deltaFed: result?.deltaFed || 0,
          deltaTurns: result?.deltaTurns || 0,
          promoted: Boolean(result?.promoted),
          stage: result?.relation?.stage,
          voice: freshLine ? audio.text : '',
          // The turn this line belongs to, and how it was said: the tail under
          // that turn is the only place the player may appear.
          voiceSeq: freshLine ? seq : 0,
          emotion: audio?.emotion || result?.emotion || '',
          // `pending` draws the waiting dots, `ready` makes the bar pressable.
          voiceState: freshLine ? audio.state || '' : '',
          voiceAt: freshLine ? audio.at || '' : '',
          voiceReason: freshLine ? audio.reason || '' : '',
        }
        if (!freshLine) continue
        this.voiceDelivered.set(state.id, seq)
        /* A host that never reports a Session going idle has no other way to
           start the audio; the poll that first sees the line does it. */
        if (result?.voice) fish.announceVoice({ text: result.voice, seq: result.voiceSeq, emotion: result.emotion }).catch(() => {})
      } catch { /* one fish's broken session must not stall the others */ }
    }
    return events
  }
}
