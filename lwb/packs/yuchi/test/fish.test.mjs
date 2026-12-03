import assert from 'node:assert/strict'
import { test } from 'node:test'
import { mkdtemp } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { Fish, ThoughtOnlyError, UNANSWERED_LIMIT, answerText, inQuietHours, milestonesOf, recordSeq, withMilestone } from '../fish.mjs'
import { DOCS, YuchiStore } from '../store.mjs'
import { dateKey } from '../memory.mjs'

const fresh = () => mkdtemp(join(tmpdir(), 'yuchi-fish-'))

test('记录的序号长在 event 上，不在包裹层上', () => {
  // This is the shape `follow()` sends. Reading `record.seq` here yields
  // undefined, and `Number.isSafeInteger(undefined)` turns that into 0 — a
  // number that means "the oldest record", so every "is there anything new"
  // check matches everything and every "does this belong to that turn" check
  // matches nothing, both without an error to notice.
  assert.equal(recordSeq({ type: 'event', event: { type: 'assistant/message', seq: 377 } }), 377)
  // A wrapper that carries it too is accepted, and the event still wins.
  assert.equal(recordSeq({ seq: 1, event: { type: 'assistant/message', seq: 9 } }), 9)
  assert.equal(recordSeq({ event: { type: 'assistant/message' } }), 0)
  assert.equal(recordSeq({ seq: '12' }), 0, '字符串不是序号')
  assert.equal(recordSeq(null), 0)
})

/** `reply: null` answers the way a cut-off reasoning model does: thinking, then nothing. */
function handle(id, reply, calls) {
  const content = reply === null
    ? [{ type: 'reasoning', text: 'We need to classify the sentence. Let me think about the allowed list…' }]
    : [{ type: 'text', text: reply }]
  return {
    id,
    cwd: '/tmp/yuchi-workspace',
    followup: async (text) => { calls?.prompts.push({ id, text }) },
    whenIdle: async () => {},
    dispose: async () => {},
    // eslint-disable-next-line require-yield
    follow: async function* follow() {
      yield {
        type: 'snapshot',
        // The wire shape DSH actually sends: the number lives on the event.
        records: [{ type: 'event', event: { type: 'assistant/message', seq: 7, data: { message: { content } } } }],
      }
    },
  }
}

/** A scope that records what was asked of it and answers per session role. */
function fakeScope({ reply = 'HEARTBEAT_OK', moodReply = 'neutral', values = {} } = {}) {
  const calls = { create: [], resume: [], projections: 0, prompts: [] }
  const textFor = (sessionId) => {
    if (String(sessionId).includes('-mood-')) return moodReply
    return reply
  }
  const scope = {
    calls,
    readings: { values },
    sessions: {
      async create(options) { calls.create.push(options); return handle(options.sessionId, textFor(options.sessionId), calls) },
      async resume(id, options) { calls.resume.push({ id, options }); return handle(id, textFor(id), calls) },
      async projections() { calls.projections += 1; return { asOfSeq: 1, values: scope.readings.values } },
    },
  }
  return scope
}

async function makeFish(options = {}) {
  const root = await fresh()
  const store = await new YuchiStore(root).init()
  const scope = fakeScope(options)
  const fish = new Fish({ scope, store, now: options.now || (() => new Date('2026-10-27T14:00:00')), ...(options.speak ? { speak: options.speak } : {}) })
  return { fish, store, scope, root }
}

test('第一次会话用 create，之后走 resume，都使用 SDK 默认包工作区', async () => {
  const { fish, scope } = await makeFish()
  await fish.ensureSession('main')
  assert.equal(scope.calls.create.length, 1)
  const created = scope.calls.create[0]
  assert.equal(created.tools, undefined, '主会话走宿主标准预设，工具不能被限制')
  assert.ok(created.system.includes('不要自称 AI'))
  assert.ok(created.system.includes('查资料'), '主会话要知道自己能用工具')
  assert.equal(created.cwd, undefined, 'SDK 默认解析包工作区，不传绝对路径')

  await fish.ensureSession('main')
  assert.equal(scope.calls.resume.length, 1)
  assert.equal(scope.calls.resume[0].options.cwd, created.cwd)
})

test('后台会话仍然无工具，也不能自称能查东西', async () => {
  const { fish, scope } = await makeFish()
  await fish.ensureSession('mind')
  const created = scope.calls.create[0]
  assert.equal(created.tools, 'none', '心跳与整理不该为了空闲回合去调工具')
  assert.ok(!created.system.includes('查资料'), '没有工具的会话不该被许诺工具')
})

test('主会话与后台会话是两条不同的会话', async () => {
  const { fish, store } = await makeFish()
  await fish.ensureSession('main')
  await fish.ensureSession('mind')
  const state = store.stateOf()
  assert.ok(state.sessionId)
  assert.ok(state.mindSessionId)
  assert.notEqual(state.sessionId, state.mindSessionId)
})

test('投影增量只算一次，重复同步不会重复计数', async () => {
  const { fish, store, scope } = await makeFish({ values: { sessionStats: { turns: 10 }, tokenUsage: { outputTokens: 500, uncachedInputTokens: 1500 } } })
  await fish.ensureSession('main')
  const first = await fish.sync()
  assert.equal(first.changed, true)
  assert.equal(first.deltaTurns, 10)
  assert.equal(first.deltaFed, 2000)
  assert.equal(store.stateOf().relation.turns, 10)
  assert.equal(store.stateOf().relation.fed, 2000)
  assert.equal(store.stateOf().feeding.days[dateKey(fish.now())].chat, 2000, '今天吃了多少记在鱼自己的日子上')

  const second = await fish.sync()
  assert.equal(second.changed, false)
  assert.equal(store.stateOf().relation.turns, 10)
  assert.equal(scope.calls.projections, 2)
})

test('增量增长会继续累加，并记一天相处', async () => {
  const { fish, store, scope } = await makeFish({ values: { sessionStats: { turns: 4 }, tokenUsage: { outputTokens: 100 } } })
  await fish.ensureSession('main')
  await fish.sync()
  assert.equal(store.stateOf().relation.activeDays, 1)
  scope.readings.values = { sessionStats: { turns: 12 }, tokenUsage: { outputTokens: 900 } }
  const grown = await fish.sync()
  assert.equal(grown.changed, true)
  assert.equal(store.stateOf().relation.turns, 12)
  assert.equal(store.stateOf().relation.fed, 900)
  assert.equal(store.stateOf().relation.activeDays, 1, '同一天只记一次')
})

test('投影读不到时安静降级，不抛错也不乱计数', async () => {
  const { fish, store } = await makeFish()
  await fish.ensureSession('main')
  const result = await fish.sync()
  assert.equal(result.changed, false)
  assert.equal(store.stateOf().relation.turns, 0)
})

test('免打扰时段支持跨午夜', () => {
  const window = { from: 23, to: 8 }
  assert.equal(inQuietHours(new Date(2026, 9, 27, 23, 30), window), true)
  assert.equal(inQuietHours(new Date(2026, 9, 27, 3, 0), window), true)
  assert.equal(inQuietHours(new Date(2026, 9, 27, 12, 0), window), false)
  assert.equal(inQuietHours(new Date(2026, 9, 27, 12, 0), { from: 8, to: 8 }), false)
})

test('没出生就不心跳', async () => {
  const { fish } = await makeFish()
  assert.deepEqual(await fish.heartbeat(), { skipped: 'not-born' })
})

test('免打扰时段直接跳过', async () => {
  const { fish, store } = await makeFish({ now: () => new Date(2026, 9, 27, 2, 0) })
  await store.save({ birth: { done: true } })
  assert.deepEqual(await fish.heartbeat(), { skipped: 'quiet-hours' })
})

test('心跳只写日记时不说话', async () => {
  const { fish, store } = await makeFish({ reply: '- 他今天换了个项目' })
  await store.save({ birth: { done: true } })
  const result = await fish.heartbeat()
  assert.equal(result.quiet, true)
  assert.equal(result.spoken, '')
  assert.deepEqual(result.diary, ['- 他今天换了个项目'])
  assert.equal(await store.readDiary('2026-10-27'), '- 他今天换了个项目\n')
})

test('心跳说话会被记下来，且未回复数加一', async () => {
  const { fish, store } = await makeFish({ reply: '你今天的键盘声比平时轻。' })
  await store.save({ birth: { done: true }, permissions: { ...store.stateOf().permissions, offline: 'speak' } })
  const result = await fish.heartbeat()
  assert.equal(result.quiet, false)
  assert.equal(store.stateOf().mood.lastProactive.text, '你今天的键盘声比平时轻。')
  assert.equal(store.stateOf().mood.unanswered, 1)
})

test('HEARTBEAT_OK 一个字都不会被当成话', async () => {
  const { fish, store } = await makeFish({ reply: 'HEARTBEAT_OK' })
  await store.save({ birth: { done: true } })
  const result = await fish.heartbeat()
  assert.equal(result.quiet, true)
  assert.equal(store.stateOf().mood.lastProactive, null)
})

test('被冷落够了就不再开口，但还是会记事', async () => {
  const { fish, store } = await makeFish({ reply: '算了。\n- 他今天没来' })
  await store.save({ birth: { done: true }, mood: { unanswered: UNANSWERED_LIMIT, lastProactive: null, lastProactiveAt: null, emotion: 'neutral' } })
  const result = await fish.heartbeat()
  assert.equal(result.spoken, '')
  assert.deepEqual(result.diary, ['- 他今天没来'])
})

test('用户说话会清掉冷落计数', async () => {
  const { fish, store } = await makeFish({ values: { sessionStats: { turns: 3 }, tokenUsage: { outputTokens: 10 } } })
  await store.save({ birth: { done: true }, mood: { unanswered: 2, lastProactive: null, lastProactiveAt: null, emotion: 'neutral' } })
  await fish.ensureSession('main')
  await fish.sync()
  assert.equal(store.stateOf().mood.unanswered, 0)
})

test('出生仪式写完卡和文档，删掉引导，并给出一句开场白', async () => {
  const { fish, store, scope } = await makeFish({ reply: '……你就是把我带回来的人？' })
  await store.writeDoc(DOCS.bootstrap, '待办')
  const result = await fish.birth({ name: '大肥鱼', callUser: '主人', description: '嘴硬', template: 'pet' })
  assert.equal(result.firstLine, '……你就是把我带回来的人？')
  const state = store.stateOf()
  assert.equal(state.birth.done, true)
  assert.equal(state.profile.name, '大肥鱼')
  assert.equal(state.profile.callUser, '主人')
  assert.equal(await store.docExists(DOCS.bootstrap), false)
  assert.ok((await store.readDoc(DOCS.soul)).includes('大肥鱼'))
  assert.ok((await store.readDoc(DOCS.user)).includes('主人'))
  assert.ok(await store.hasCard())
  assert.equal(scope.calls.create.length, 1, '用的后台会话，不污染对话')
})

test('没有名字不许出生', async () => {
  const { fish } = await makeFish()
  await assert.rejects(() => fish.birth({ name: '  ' }), /起个名字/u)
})

test('同一条鱼不能出生两次', async () => {
  const { fish, store } = await makeFish({ reply: '嗯。' })
  await store.save({ birth: { done: true } })
  await assert.rejects(() => fish.birth({ name: '再来一次' }), /已经出生/u)
})

test('空白开场白不能把领养标为完成', async () => {
  const { fish, store } = await makeFish({ reply: '' })
  await assert.rejects(fish.birth({ name: '小鱼' }), /检查模型连接/)
  assert.equal(store.stateOf().birth.done, false)
})

test('模型不可用时仍能读到鱼的档案和记忆，并显示会话错误', async () => {
  const { fish, store, scope } = await makeFish({ reply: '嗯。' })
  await fish.birth({ name: '小鱼' })
  await fish.snapshot()
  scope.sessions.resume = async () => { throw new Error('尚未选择可用的模型') }
  const snapshot = await fish.snapshot()
  assert.equal(snapshot.profile.name, '小鱼')
  assert.equal(snapshot.state.birth.done, true)
  assert.match(snapshot.sessionError, /尚未选择/)
})

test('长期记忆从上次整理之后的对话里整理，整理过的不再重读', async () => {
  const { fish, store } = await makeFish({ reply: '- 他喜欢深夜工作' })
  assert.deepEqual(await fish.flushMemory(), { merged: false, reason: 'no-conversation' }, '还没有对话')
  await store.save({ birth: { done: true }, sessionId: 'lwb-yuchi-main-x' })
  assert.deepEqual(await fish.flushMemory(), { merged: true })
  assert.equal(await store.readDoc(DOCS.memory), '- 他喜欢深夜工作\n')
  assert.ok(store.stateOf().lastMergedAt)
  // The watermark is the newest record read, not a count: the fixture's one
  // reply sits at seq 7, and that is what the next flush must skip past.
  assert.equal(store.stateOf().memoryFlush.seq, 7)
  assert.deepEqual(await fish.flushMemory(), { merged: false, reason: 'no-conversation' })
})

test('有新的一轮就去认一下她的表情', async () => {
  const { fish, store } = await makeFish({
    reply: '你三天没理我了。',
    moodReply: 'sad',
    values: { sessionStats: { turns: 1 }, tokenUsage: { outputTokens: 20 } },
  })
  await store.save({ birth: { done: true } })
  await fish.ensureSession('main')
  const result = await fish.sync()
  assert.equal(result.emotion, 'sad')
  assert.equal(store.stateOf().mood.emotion, 'sad')
  assert.equal(store.stateOf().mood.lastReply, '你三天没理我了。')
})

test('同一句话不会重复分类', async () => {
  const { fish, store, scope } = await makeFish({
    reply: '你三天没理我了。',
    moodReply: 'sad',
    values: { sessionStats: { turns: 1 }, tokenUsage: { outputTokens: 20 } },
  })
  await store.save({ birth: { done: true } })
  await fish.ensureSession('main')
  await fish.sync()
  const before = scope.calls.prompts.length
  scope.readings.values = { sessionStats: { turns: 2 }, tokenUsage: { outputTokens: 40 } }
  await fish.sync()
  // 第二轮回复内容没变，情绪判定走缓存，只多读了一次会话日志
  assert.equal(scope.calls.prompts.length, before)
  assert.equal(store.stateOf().mood.emotion, 'sad')
})

test('分类器看不懂也没关系，回落平常', async () => {
  const { fish, store } = await makeFish({
    reply: '嗯。',
    moodReply: '我不知道',
    values: { sessionStats: { turns: 1 }, tokenUsage: { outputTokens: 5 } },
  })
  await store.save({ birth: { done: true } })
  await fish.ensureSession('main')
  const result = await fish.sync()
  assert.equal(result.emotion, 'neutral')
})

test('心跳说了话，表情跟着那句话走', async () => {
  const { fish, store } = await makeFish({ reply: '你今天的键盘声比平时轻。', moodReply: 'worried' })
  await store.save({ birth: { done: true }, permissions: { ...store.stateOf().permissions, offline: 'speak' } })
  await fish.heartbeat()
  assert.equal(store.stateOf().mood.emotion, 'worried')
})

test('推理模型的思考块不算她说的话', () => {
  const payload = { message: { content: [
    { type: 'reasoning', text: '我们需要扮演阿蓝，用户要求只输出一句话。' },
    { type: 'text', text: '灯好亮……船长？' },
  ] } }
  assert.equal(answerText(payload), '灯好亮……船长？')
  assert.equal(answerText({ content: [{ type: 'thinking', text: '想一想' }, { text: '嗯。' }, '对'] }), '嗯。对')
  assert.equal(answerText({ content: '直接一句' }), '直接一句')
})

test('三种会话都不设自己的输出上限，显式传 null 清掉老会话的旧上限', async () => {
  const { fish, store, scope } = await makeFish()
  for (const kind of ['main', 'mind', 'mood']) await fish.ensureSession(kind)
  assert.deepEqual(scope.calls.create.map((options) => options.maxTokens), [null, null, null])
  // Resumed sessions must also send null: leaving the field out keeps the old 128.
  await store.save({ birth: { done: true } })
  await fish.ensureSession('mood')
  assert.equal(scope.calls.resume.at(-1).options.maxTokens, null)
})

test('心跳只想不说就算失败：不写日记、不留话', async () => {
  const { fish, store } = await makeFish({ reply: null })
  await store.save({ birth: { done: true }, permissions: { ...store.stateOf().permissions, offline: 'speak' } })
  await assert.rejects(fish.heartbeat({ force: true }), ThoughtOnlyError)
  assert.equal(await store.readDiary('2026-10-27'), '')
  assert.equal(store.stateOf().mood.lastProactive, null)
})

test('分类器被截断时保留旧表情，但她刚说的话照样记下', async () => {
  const { fish, store } = await makeFish({
    reply: '又？你确定？我懒得管你。',
    moodReply: null,
    values: { sessionStats: { turns: 1 }, tokenUsage: { outputTokens: 20 } },
  })
  await store.save({ birth: { done: true }, mood: { ...store.stateOf().mood, emotion: 'happy' } })
  await fish.ensureSession('main')
  await fish.sync()
  assert.equal(store.stateOf().mood.emotion, 'happy', 'a guess that never arrived does not overwrite the face')
  assert.equal(store.stateOf().mood.lastReply, '又？你确定？我懒得管你。')
})

test('出生时第一句话被截断，领养失败且可以重试', async () => {
  const { fish, store } = await makeFish({ reply: null })
  await assert.rejects(fish.birth({ name: '阿蓝', template: 'roommate' }), /只有思考/)
  assert.equal(store.stateOf().birth.done, false)
})

test('免打扰关掉以后任何时间都不算免打扰', () => {
  assert.equal(inQuietHours(new Date('2026-10-27T23:30:00'), { from: 23, to: 8 }), true)
  assert.equal(inQuietHours(new Date('2026-10-27T23:30:00'), { from: 23, to: 8, off: true }), false)
})

test('只发生一次的里程碑不会重复记，换人格可以记多次', () => {
  let list = withMilestone([], 'born', { at: 'a' })
  list = withMilestone(list, 'born', { at: 'b' })
  list = withMilestone(list, 'persona', { detail: 'pet' })
  list = withMilestone(list, 'persona', { detail: 'sister' })
  assert.deepEqual(list.map((item) => item.key), ['born', 'persona', 'persona'])
  assert.equal(list[0].at, 'a')
})

test('早于里程碑记录的老鱼按现有状态补出来，补的条目不编时间', () => {
  const list = milestonesOf({
    birth: { done: true, at: '2026-10-01T00:00:00.000Z' }, profile: { name: '老鱼' },
    relation: { stage: 'close', turns: 40 }, mood: { lastProactiveAt: '2026-10-20T00:00:00.000Z' }, milestones: [],
  })
  assert.deepEqual(list.map((item) => item.key), ['born', 'first-turn', 'first-proactive', 'stage:familiar', 'stage:close'])
  assert.equal(list[0].at, '2026-10-01T00:00:00.000Z')
  assert.equal(list[1].at, null)
})

test('出生、第一次说话、升阶都会落进里程碑；老鱼的下一轮不会被当成第一次', async () => {
  const { fish, store, scope } = await makeFish({ reply: '……你好。' })
  await fish.birth({ name: '小满', template: 'pet' })
  await fish.ensureSession('main')
  assert.deepEqual(store.stateOf().milestones.map((item) => item.key), ['born'])
  scope.readings.values = { sessionStats: { turns: 1 }, tokenUsage: { outputTokens: 10 } }
  await fish.sync()
  assert.deepEqual(store.stateOf().milestones.map((item) => item.key), ['born', 'first-turn'])
  scope.readings.values = { sessionStats: { turns: 40 }, tokenUsage: { outputTokens: 60_000 } }
  await store.save({ relation: { ...store.stateOf().relation, activeDays: 3 } })
  await fish.sync()
  assert.ok(store.stateOf().milestones.some((item) => item.key === 'stage:familiar'))

  const old = await makeFish({ reply: '……你好。' })
  await old.fish.birth({ name: '老鱼', template: 'pet' })
  await old.fish.ensureSession('main')
  await old.store.save({ milestones: [], relation: { ...old.store.stateOf().relation, turns: 9 }, lastSeen: { turns: 9, fed: 0 } })
  old.scope.readings.values = { sessionStats: { turns: 10 }, tokenUsage: {} }
  await old.fish.sync()
  assert.ok(!old.store.stateOf().milestones.some((item) => item.key === 'first-turn'))
})

/* ------------------------------------------------------------ 先合成，再显示 */

test('回合结束就先合成，点播放不用等', async () => {
  const calls = []
  const { fish, store } = await makeFish({ speak: async (input) => { calls.push(input); return { ok: true, dataUrl: 'data:audio/mpeg;base64,AA' } } })
  await fish.ensureSession('main')
  await store.save({ mood: { ...store.stateOf().mood, voiceAudio: { text: '桂花茶在第二个柜子。', seq: 2, emotion: 'worried', at: '2026-10-27T14:00:00.000Z', state: 'pending' } } })

  const result = await fish.announceVoice({ text: '桂花茶在第二个柜子。', seq: 2, emotion: 'worried' })
  assert.equal(result.ok, true)
  assert.equal(calls.length, 1, '一句话只合成一次')
  assert.equal(calls[0].text, '桂花茶在第二个柜子。')
  assert.equal(calls[0].emotion, 'worried', '语气必须和页面上那张脸一致，否则缓存键不同，等于白合成一次')
  assert.equal(store.stateOf().mood.voiceAudio.state, 'ready', '合成完了才把条子变成可点的')

  await fish.announceVoice({ text: '桂花茶在第二个柜子。', seq: 2, emotion: 'worried' })
  assert.equal(calls.length, 1, '已经就绪的那句再问一次不该重复付费')
})

test('合成失败要如实记下原因，但不能每轮轮询都重试', async () => {
  const calls = []
  const { fish, store } = await makeFish({ speak: async (input) => { calls.push(input); return { ok: false, reason: '积分不足，语音需要至少 10000 分，现在有 2000 分。' } } })
  await fish.ensureSession('main')
  await store.save({ mood: { ...store.stateOf().mood, voiceAudio: { text: '在的。', seq: 3, emotion: 'neutral', at: '2026-10-27T14:00:00.000Z', state: 'pending' } } })

  await fish.announceVoice({ text: '在的。', seq: 3, emotion: 'neutral' })
  assert.equal(store.stateOf().mood.voiceAudio.state, 'failed')
  assert.match(store.stateOf().mood.voiceAudio.reason, /积分/u)

  await fish.announceVoice({ text: '在的。', seq: 3, emotion: 'neutral' })
  assert.equal(calls.length, 1, '失败还每五秒问一次服务，等于把一次失败变成噪声')
})

test('新的一句会顶掉旧的，晚到的结果不能覆盖它', async () => {
  let release
  const gate = new Promise((resolve) => { release = resolve })
  const { fish, store } = await makeFish({ speak: async () => { await gate; return { ok: true } } })
  await fish.ensureSession('main')
  await store.save({ mood: { ...store.stateOf().mood, voiceAudio: { text: '第一句。', seq: 4, emotion: 'neutral', at: '2026-10-27T14:00:00.000Z', state: 'pending' } } })

  const slow = fish.announceVoice({ text: '第一句。', seq: 4, emotion: 'neutral' })
  await store.save({ mood: { ...store.stateOf().mood, voiceAudio: { text: '第二句。', seq: 5, emotion: 'happy', at: '2026-10-27T14:01:00.000Z', state: 'pending' } } })
  release()
  await slow
  const audio = store.stateOf().mood.voiceAudio
  assert.equal(audio.seq, 5, '旧那一句的结果只能落回它自己身上')
  assert.equal(audio.state, 'pending')
  assert.equal(audio.text, '第二句。')
})
