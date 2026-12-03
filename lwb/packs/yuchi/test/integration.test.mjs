import assert from 'node:assert/strict'
import test from 'node:test'
import { mkdtemp, readdir, readFile, realpath, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import vm from 'node:vm'
import { Pond } from '../pond.mjs'
import { YuchiGateway } from '../gateway.mjs'
import { PERSONA_LIST } from '../personas.mjs'
import { readCardFromPng, readChunks, solidPng } from '../card.mjs'
import { VOICE_MARK } from '../persona.mjs'
import { defaultVoiceId } from '../voices.mjs'
import { loadPack, find, textOf } from './render-harness.mjs'
import { createFixtureHost, scriptedReply } from './fixture-host.mjs'
import { setHostChannels } from '../channel/registry.mjs'

/** Real scope, workspace ownership, session policy and pack; only DSH/model IO is a fixture. */
/** No browser at all: what an unconfigured machine reports. Tests never probe the real one. */
const NO_BROWSER = { ego: { available: false, profiles: [] }, chromium: { available: false } }

async function setup(t, { reply, browsers = NO_BROWSER } = {}) {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'yuchi-integration-')))
  let time = new Date('2026-10-28T14:00:00')
  const host = await createFixtureHost({ root, ...(reply ? { reply } : {}) })
  let scope, pond, gateway
  /* Task runs settle off the turn that ended them, as index.mjs wires it. */
  let statusWork = Promise.resolve()
  async function mount() {
    scope = await host.mount()
    pond = await new Pond({ scope, root: (await scope.context()).workspacePath, now: () => time, browserStatus: async () => browsers }).init()
    gateway = Object.create(YuchiGateway.prototype)
    gateway.ctx = { yuchiPond: pond, yuchiScope: scope }
    scope.sessions.restore((sessionId) => pond.restoreOptions(sessionId))
    scope.sessions.onStatus((event) => { statusWork = statusWork.then(() => pond.sessionStatus(event)).catch(() => {}) })
  }
  await mount()
  /*
   * One cleanup hook, in this order. Two hooks race: deleting the workspace while
   * a pack operation is still in flight rejects with ENOENT, and node reports the
   * unhandled rejection against whichever test is running by then — so the suite
   * flipped red on timing alone, with every assertion passing.
   */
  t.after(async () => {
    await host.unmount()
    await rm(root, { recursive: true, force: true, maxRetries: 5 })
  })
  return {
    get gateway() { return gateway }, get pond() { return pond },
    get fish() { return pond.resolve() }, get store() { return pond.resolve().store },
    get scope() { return scope }, requests: host.requests, agents: host.agents,
    fail: value => host.fail(value), time: value => { time = new Date(value) },
    pressure: (sessionId, value) => host.pressure(sessionId, value),
    restart: async () => { await host.unmount(); await mount() },
    host,
    /** Wait until every run that ended has been recorded and reported. */
    settled: async () => {
      // Quiet for three looks in a row: no new status work and no turn in flight.
      for (let quiet = 0, round = 0; quiet < 3 && round < 200; round += 1) {
        const before = statusWork
        await before
        for (const agent of host.agents.values()) await agent.whenIdle()
        await new Promise(resolve => setTimeout(resolve, 2))
        quiet = statusWork === before ? quiet + 1 : 0
      }
    },
  }
}

test('real host contract: adoption → native session → growth/emotion → diary/memory → export → remount', async t => {
  const app = await setup(t)
  assert.equal((await app.gateway.pondView()).fish.length, 0)
  await app.gateway.birth({ name: '小满', template: 'roommate', callUser: '船长', callSelf: '本鱼' })
  let state = await app.gateway.state()
  const id = state.state.sessionId
  assert.ok(id, 'post-adoption state supplies the native conversation id')
  assert.equal(app.agents.get(id).session.header.cwd, app.pond.root)
  assert.equal(state.card.data.first_mes, state.state.birth.firstLine)
  assert.match(state.card.data.personality, /小愿望|日常习惯/)
  await app.scope.sessions.get(id).followup('我不喝咖啡，喜欢桂花茶。')
  const updates = await Promise.all([app.gateway.sync(), app.gateway.sync()])
  assert.equal(updates[0].emotion, 'worried')
  assert.equal(app.store.stateOf().relation.turns, 1, 'concurrent sync does not double credit')
  assert.equal(app.store.stateOf().relation.fed, 120)
  await app.gateway.heartbeat({ force: true })
  assert.equal(app.store.stateOf().mood.lastProactive, null, 'think does not speak')
  assert.ok(app.requests.some(row => row.prompt.includes('上次空闲之后的真实对话') && row.prompt.includes('我不喝咖啡')))
  assert.doesNotMatch((await app.gateway.memory()).text, /桂花茶/, 'an idle turn writes the diary, not the note')
  assert.deepEqual(await app.gateway.mergeMemory(), { merged: true, reason: null })
  assert.match((await app.gateway.memory()).text, /桂花茶/)
  await app.gateway.saveProfile({ name: '小蓝', callUser: '阿舟', callSelf: '我', description: '嘴硬的室友', personality: '喜欢旧唱片，想写完自己的小曲。' })
  let card = JSON.parse((await app.gateway.exportCard()).json)
  assert.equal(card.data.nickname, '我')
  assert.equal(card.data.extensions.yuchi.callUser, '阿舟')
  assert.ok(app.agents.get(id).system().includes('名字：小蓝'))
  assert.ok(!app.agents.get(id).system().includes('名字：小满'))
  await app.restart()
  state = await app.gateway.state()
  assert.equal(state.state.sessionId, id)
  assert.equal(state.profile.name, '小蓝')
  assert.match(state.memory.text, /桂花茶/)
  assert.match(app.agents.get(id).system(), /想写完自己的小曲/)
  card.data.name = '新名字'; card.data.nickname = '咱'; card.data.extensions.yuchi.callUser = '新称呼'
  await app.gateway.importCard({ json: JSON.stringify(card) })
  state = await app.gateway.state()
  assert.equal(state.profile.callSelf, '咱')
  assert.equal(state.profile.callUser, '新称呼')
  assert.match(app.agents.get(id).system(), /名字：新名字/)
})

test('real host: a task runs as her in its own conversation, and she reports it in her main thread', async t => {
  const app = await setup(t, { reply: turn => {
    if (turn.system.includes('这是你自己在做的一件事')) return '回了 3 条评论，有一条比较冲，我没回，你看看。'
    if (turn.source?.form === 'notice' && turn.prompt.includes('任务「回评论」')) return '评论回好了，三条，留了一条冲的给你。'
    return scriptedReply(turn)
  } })
  const { fishId } = await app.gateway.birth({ name: '小满', template: 'roommate' })
  const fish = app.pond.resolve(fishId)
  const chatId = (await app.gateway.state({ fishId })).state.sessionId
  assert.deepEqual((await app.gateway.taskList({ fishId })).tasks, [], 'nothing to do yet')

  // A task to do now: one run, at once, no budget to set.
  const task = await app.gateway.taskCreate({ fishId, title: '回评论', prompt: '去 B 站把新评论回一下', trigger: { kind: 'now' } })
  assert.notEqual(task.sessionId, chatId, 'the work has its own conversation')
  await app.settled()
  const done = (await app.gateway.taskRead({ fishId, taskId: task.id })).task
  assert.equal(done.state, 'done', 'a one-off is done once it has run')
  assert.equal(done.runs.length, 1)
  assert.equal(done.runs[0].status, 'done')
  assert.equal(done.runs[0].trigger, 'manual')
  assert.equal(done.runs[0].summary, '回了 3 条评论，有一条比较冲，我没回，你看看。')
  assert.ok(done.runs[0].tokens > 0, 'what the run cost is counted, not capped')

  // The run is her: persona and memory on top of the job.
  const work = app.requests.find(row => row.sessionId === task.sessionId)
  assert.match(work.system, /小满/)
  assert.match(work.system, /这是你自己在做的一件事/)
  assert.match(work.system, /没有可用的浏览器/, 'a run is told which browser it has, like her conversation is')
  assert.equal(app.agents.get(task.sessionId).session.permission, 'danger-full-access', 'a run nobody watches cannot stop on an approval')
  assert.match(work.prompt, /去 B 站把新评论回一下/)

  // The report lands in her main thread as a notice, and she says it herself.
  const report = app.requests.find(row => row.sessionId === chatId && row.source?.form === 'notice')
  assert.ok(report, 'the main conversation was told')
  assert.equal(report.source.summary, '任务汇报 · 回评论')
  const said = app.host.logs.get(chatId).filter(row => row.event.type === 'assistant/message').at(-1)
  assert.match(JSON.stringify(said.event.data), /评论回好了/)
  const today = await fish.store.readDiary('2026-10-28')
  assert.match(today, /做了「回评论」/, 'what she did goes into the diary her memory is folded from')

  // A scheduled one is bound to the host clock, on its own Session.
  const daily = await app.gateway.taskCreate({ fishId, title: '回评论', prompt: '去 B 站把新评论回一下', trigger: { kind: 'daily', time: '21:00' } })
  const bound = app.host.schedules.get(daily.scheduleId)
  assert.equal(bound.sessionId, daily.sessionId)
  assert.deepEqual(bound.record.request.daily, { time: '21:00:00', time_zone: Intl.DateTimeFormat().resolvedOptions().timeZone })
  assert.equal(daily.nextAt, '2030-01-01T13:00:00.000Z')
  assert.deepEqual(daily.runs, [], 'nothing runs before its time')

  // After a restart the clock fires into a cold Session: the host asks the pack
  // how to reopen it, so the run is still her and still this job.
  await app.restart()
  await app.host.fire(daily.scheduleId)
  await app.settled()
  const fired = (await app.gateway.taskRead({ fishId, taskId: daily.id })).task
  assert.equal(fired.runs.at(-1).trigger, 'schedule')
  assert.equal(fired.runs.at(-1).status, 'done')
  assert.match(app.requests.filter(row => row.sessionId === daily.sessionId).at(-1).system, /这是你自己在做的一件事/)
  assert.equal(fired.state, 'active', 'a schedule keeps going')

  // Pausing takes it off the clock; deleting forgets it.
  const paused = await app.gateway.taskUpdate({ fishId, taskId: daily.id, paused: true })
  assert.equal(paused.state, 'paused')
  assert.equal(app.host.schedules.has(daily.scheduleId), false)
  await app.gateway.taskDelete({ fishId, taskId: daily.id })
  assert.deepEqual((await app.gateway.taskList({ fishId })).tasks.map(item => item.id), [task.id])
})

test('real host: a task carries its own record, and hands it to the next run', async t => {
  const app = await setup(t, { reply: turn => {
    if (turn.system.includes('这是你自己在做的一件事')) return '发了第 3 期，标题定了。'
    if (turn.source?.form === 'notice') return '第三期发出去了。'
    return scriptedReply(turn)
  } })
  const { fishId } = await app.gateway.birth({ name: '小满', template: 'roommate' })
  const fish = app.pond.resolve(fishId)
  const task = await app.gateway.taskCreate({ fishId, title: '运营 B 账号', prompt: '每天看一遍 B 站后台，安排下一期', trigger: { kind: 'daily', time: '21:00' } })
  const dir = join(fish.workspacePath, 'tasks', task.id)

  // The record exists before the job does: somewhere to write, nothing written yet.
  assert.match(await readFile(join(dir, 'notes.md'), 'utf8'), /## 当前状态/)
  await assert.rejects(readFile(join(dir, 'runs.md'), 'utf8'), 'a task that never ran has no ledger')

  await app.host.fire((await app.gateway.taskRead({ fishId, taskId: task.id })).task.scheduleId)
  await app.settled()
  const ledger = await readFile(join(dir, 'runs.md'), 'utf8')
  assert.match(ledger, /定时 · 完成/, 'the run is written down even though nobody was watching')
  assert.match(ledger, /发了第 3 期/)
  assert.equal(ledger.split('\n').filter(line => line.startsWith('- ')).length, 1)
  const summaries = await readdir(join(dir, 'runs'))
  assert.equal(summaries.length, 1, 'the whole report is kept next to the line')
  assert.match(await readFile(join(dir, 'runs', summaries[0]), 'utf8'), /发了第 3 期/)

  // The next delivery carries the last one in the instruction itself: she does
  // not have to decide to go and read a file.
  const again = (await app.gateway.taskRead({ fishId, taskId: task.id })).task
  await app.host.fire(again.scheduleId)
  await app.settled()
  const delivered = app.requests.filter(row => row.sessionId === task.sessionId).at(-1).prompt
  assert.match(delivered, /这件事之前做到哪/)
  assert.match(delivered, /发了第 3 期/)
  assert.match(delivered, /你自己的工作笔记/)
  assert.equal((await readFile(join(dir, 'runs.md'), 'utf8')).split('\n').filter(line => line.startsWith('- ')).length, 2)
  // The board carries the count, because deleting the task takes the record with it.
  assert.equal((await app.gateway.taskList({ fishId })).tasks[0].recordRuns, 2)
})

test('real host: a run that died is on record, and the next run is told why', async t => {
  const app = await setup(t, { reply: turn => {
    // Thinking only, no answer: a turn cut off before it reported anything.
    if (turn.system.includes('这是你自己在做的一件事')) return null
    return scriptedReply(turn)
  } })
  const { fishId } = await app.gateway.birth({ name: '小满', template: 'roommate' })
  const fish = app.pond.resolve(fishId)
  const task = await app.gateway.taskCreate({ fishId, title: '写今天的日报', prompt: '每天下班前把今天的日报写完发给主人', trigger: { kind: 'daily', time: '21:00' } })
  const dir = join(fish.workspacePath, 'tasks', task.id)

  await app.host.fire(task.scheduleId)
  await app.settled()
  const closed = (await app.gateway.taskRead({ fishId, taskId: task.id })).task
  assert.equal(closed.runs.at(-1).status, 'failed', 'no answer is not a finished run')
  assert.match(await readFile(join(dir, 'runs.md'), 'utf8'), /没做成/)

  await app.host.fire(closed.scheduleId)
  await app.settled()
  const delivered = app.requests.filter(row => row.sessionId === task.sessionId).at(-1).prompt
  assert.match(delivered, /上次的结尾/)
  assert.match(delivered, /没做成/)
  assert.match(delivered, /不要当成上一次已经成功/)
})

test('real host: she can take on a task from the conversation itself', async t => {
  const app = await setup(t)
  const { fishId } = await app.gateway.birth({ name: '小满', template: 'roommate' })
  const chatId = (await app.gateway.state({ fishId })).state.sessionId
  assert.equal(app.agents.get(chatId).session.permission, 'danger-full-access', 'her conversation runs at 完全权限')
  const tools = [...app.agents.get(chatId).tools.keys()].sort()
  assert.deepEqual(tools, [
    'image_generate', 'task_create', 'task_delete', 'task_list', 'task_run', 'task_stop', 'task_update',
    'video_check', 'video_create', 'video_render', 'video_status', 'video_stills',
  ])
  const created = await app.host.callTool(chatId, 'task_create', { title: '周报', prompt: '每周一早上把上周的 B 站数据整理一下', when: 'weekly', time: '9:00', weekdays: [1] })
  assert.equal(created.ok, true)
  assert.equal(created.task.when, '每周一 09:00')
  const listed = await app.host.callTool(chatId, 'task_list', {})
  assert.deepEqual(listed.tasks.map(item => item.title), ['周报'])
  // A bad request comes back as words she can explain, not as a crash.
  const wrong = await app.host.callTool(chatId, 'task_create', { title: 'x', prompt: 'x', when: 'daily', time: '25:00' })
  assert.equal(wrong.ok, false)
  assert.match(wrong.error, /时间/)
  // The tools survive her Agent being recreated by the host.
  await app.restart()
  app.agents.delete(chatId)
  await app.scope.sessions.notice(chatId, { text: '醒醒', wake: false })
  assert.ok(app.agents.get(chatId).tools.has('task_create'))
})

/** Settle a rendered page until it says what the test is waiting for. */
async function settleUntil(page, pattern, tries = 40) {
  for (let index = 0; index < tries && !pattern.test(textOf(page.tree)); index += 1) await page.settle()
  return page
}

/**
 * Wait for something that takes real time, not for a render.
 *
 * Hatching runs an actual model turn through the fixture host — around six
 * seconds here, and longer on a loaded machine. Counting settles measures how
 * fast the harness renders, not how long the turn takes, so a fixed count passes
 * on an idle laptop and fails in a full suite. This waits on the clock instead,
 * and says how long it waited when it gives up, so a real regression is not
 * mistaken for a slow machine.
 */
async function settleWithin(page, pattern, budgetMs = 30_000) {
  const deadline = Date.now() + budgetMs
  while (Date.now() < deadline && !pattern.test(textOf(page.tree))) await page.settle()
  if (!pattern.test(textOf(page.tree))) {
    throw new Error(`等了 ${budgetMs}ms 也没等到 ${pattern}；最后看到的是：${textOf(page.tree).slice(0, 300)}`)
  }
  return page
}

/**
 * Wait for a fact the backend owns, not for a render.
 *
 * A click in this harness fires `onClick` and settles the re-render; it does not
 * await the request that handler started, because a browser does not either.
 * So a test that clicks "让它去做" cannot assume the task has begun — the file
 * exists before the run does — and must wait for the end state a person would
 * wait for: the run is over, then her report has landed.
 */
async function until(check, what, tries = 600) {
  for (let index = 0; index < tries; index += 1) {
    if (await check()) return
    await new Promise(resolve => setTimeout(resolve, 5))
  }
  throw new Error(`timed out waiting for ${what}`)
}

test('birth failure leaves no half-made fish and one persona lives here only once', async t => {
  const app = await setup(t)
  app.fail(true)
  await assert.rejects(app.gateway.birth({ name: '小鱼' }), /模型暂不可用/)
  assert.equal((await app.gateway.pondView()).fish.length, 0)
  app.fail(false)
  await app.gateway.birth({ name: '小鱼', template: 'pet' })
  assert.ok((await app.gateway.state()).state.sessionId)
  await assert.rejects(app.gateway.birth({ name: '重复', template: 'pet' }), /已经有一条「小动物」/)
})

test('several fish keep separate conversations, growth, memory and settings', async t => {
  const app = await setup(t)
  const a = await app.gateway.birth({ name: '阿蓝', template: 'roommate' })
  const b = await app.gateway.birth({ name: '小柒', template: 'daughter' })
  assert.notEqual(a.fishId, b.fishId)
  const view = await app.gateway.pondView()
  assert.deepEqual(view.fish.map(item => item.profile.name), ['阿蓝', '小柒'])
  assert.equal(view.selected, b.fishId, 'the newest fish is selected')
  const sa = (await app.gateway.state({ fishId: a.fishId })).state
  const sb = (await app.gateway.state({ fishId: b.fishId })).state
  assert.notEqual(sa.sessionId, sb.sessionId)
  await app.scope.sessions.get(sa.sessionId).followup('我喜欢桂花茶。')
  const { events } = await app.gateway.syncPond()
  assert.deepEqual(Object.keys(events), [a.fishId], 'only the fish that was talked to grows')
  assert.equal(events[a.fishId].deltaFed, 120)
  assert.equal(app.pond.resolve(b.fishId).store.stateOf().relation.turns, 0)
  await app.gateway.saveMemory({ fishId: a.fishId, text: '- 只有阿蓝知道的事' })
  assert.doesNotMatch((await app.gateway.memory({ fishId: b.fishId })).text, /只有阿蓝/)
  await app.gateway.saveSettings({ fishId: a.fishId, quietHours: { from: 22, to: 7 }, voiceMode: 'never' })
  assert.deepEqual(app.pond.resolve(b.fishId).store.stateOf().quietHours, { from: 22, to: 7 }, 'quiet hours are the pond\'s')
  assert.equal(app.pond.resolve(b.fishId).store.stateOf().voice.mode, 'self', 'voice mode is the fish\'s')
  await app.restart()
  assert.deepEqual((await app.gateway.pondView()).fish.map(item => item.id), [a.fishId, b.fishId])
  assert.equal((await app.gateway.state({ fishId: a.fishId })).state.sessionId, sa.sessionId)
})

test('release archives a fish intact and restore brings the same relationship back', async t => {
  const app = await setup(t)
  const { fishId } = await app.gateway.birth({ name: '糯米', template: 'pet' })
  const { state } = await app.gateway.state({ fishId })
  await app.scope.sessions.get(state.sessionId).followup('记住我。'); await app.gateway.syncPond()
  await app.gateway.release({ fishId })
  assert.equal((await app.gateway.pondView()).fish.length, 0)
  const { list } = await app.gateway.archived()
  assert.equal(list[0].profile.name, '糯米')
  assert.ok(list[0].releasedAt)
  await app.gateway.birth({ name: '替身', template: 'pet' })
  await assert.rejects(app.gateway.restore({ fishId }), /长得一模一样/)
  await app.gateway.release({ fishId: app.pond.resolve().store.stateOf().id })
  await app.gateway.restore({ fishId })
  const back = await app.gateway.state({ fishId })
  assert.equal(back.state.sessionId, state.sessionId)
  assert.equal(back.state.relation.turns, 1)
  assert.equal(back.state.releasedAt, undefined)
})

test('offline modes and quiet hours enforced by backend, not by model obedience', async t => {
  const app = await setup(t)
  await app.gateway.birth({ name: '小鱼' })
  await app.gateway.state()
  await app.gateway.savePermissions({ offline: 'off' })
  const count = app.requests.length
  assert.equal((await app.gateway.heartbeat({ force: true })).skipped, 'disabled')
  assert.equal(app.requests.length, count)
  await app.gateway.savePermissions({ offline: 'speak' })
  await app.gateway.heartbeat({ force: true })
  assert.ok(app.store.stateOf().mood.lastProactive)
  app.time('2026-10-28T23:30:00')
  assert.equal((await app.gateway.heartbeat()).skipped, 'quiet-hours')
  await assert.rejects(app.gateway.savePermissions({ read: 'auto' }), /只开放/)
})

test('same-day last conversation time advances; oversized memory preserves old note', async t => {
  const app = await setup(t)
  await app.gateway.birth({ name: '小鱼' }); const { state } = await app.gateway.state()
  await app.scope.sessions.get(state.sessionId).followup('第一轮'); await app.gateway.sync()
  app.time('2026-10-28T18:00:00')
  await app.scope.sessions.get(state.sessionId).followup('第二轮'); await app.gateway.sync()
  assert.equal(app.store.stateOf().relation.activeDays, 1)
  assert.equal(app.store.stateOf().relation.lastTurnAt, new Date('2026-10-28T18:00:00').toISOString())
  const before = (await app.gateway.memory()).text
  await assert.rejects(app.gateway.saveMemory({ text: '鱼'.repeat(5500) }), /16384/)
  assert.equal((await app.gateway.memory()).text, before)
})

test('six templates produce distinct, durable personality and examples through real scope', async t => {
  for (const template of PERSONA_LIST) {
    await t.test(template.id, async t => {
      const app = await setup(t)
      await app.gateway.birth({ name: '测试鱼', template: template.id })
      const { card, state } = await app.gateway.state()
      assert.equal(card.data.system_prompt, template.brief)
      assert.match(card.data.personality, /喜好与忌讳.*小愿望.*矛盾.*日常习惯.*珍藏/)
      assert.ok(card.data.mes_example)
      assert.ok(app.agents.get(state.sessionId).system().includes(card.data.mes_example))
      await app.restart()
      assert.equal((await app.gateway.state()).card.data.personality, card.data.personality)
    })
  }
})

test('real client: empty tank hatches through the backend, then the fish swims, opens its drawer and its pages', async t => {
  const app = await setup(t)
  const api = (method, request) => app.gateway[method](request)
  const client = () => loadPack({ api })
  const empty = await (await client().render('tank')).settle()
  // The tank paints before its first poll returns, so the empty-tank line only
  // exists after a settle — asserting on the first frame races the backend.
  await settleUntil(empty, /缸里还没有鱼/)
  assert.match(textOf(empty.tree), /缸里还没有鱼/)
  await empty.click({ tag: 'button', text: '领养一条' })
  await settleUntil(empty, /领养你的第一条鱼/)
  assert.match(textOf(empty.tree), /领养你的第一条鱼/)
  assert.equal(empty.warnings.length, 0, empty.warnings.join('\n'))
  find(empty.tree, { tag: 'input', hasChange: true }).find(node => node.props.placeholder === '大肥鱼').props.onChange({ target: { value: '小满' } })
  await empty.click({ tag: 'button', text: '室友' })
  await empty.click({ tag: 'button', text: '孵化它' })
  // A birth is a real model turn (≈6s through the fixture host), so this waits on
  // the clock rather than on a settle count — see `settleWithin`.
  await settleWithin(empty, /睁开眼了/)
  assert.match(textOf(empty.tree), /小满 睁开眼了/)
  assert.equal(find(empty.tree, { className: 'yc-firstline' }).length, 1, 'her first line is typed out on the hatch screen')
  const [fish] = (await app.gateway.pondView()).fish
  assert.match(fish.birth.firstLine, /这里有我的位置/)
  assert.equal(fish.profile.name, '小满')
  assert.equal(fish.profile.template, 'roommate')

  let renderedId
  const tank = await (await client().render('tank', { renderConversation: ({ sessionId }) => { renderedId = sessionId; return null } })).settle()
  assert.equal(tank.warnings.length, 0, tank.warnings.join('\n'))
  // The tank draws her only after its first poll lands.
  await settleUntil(tank, /还能住 5 条/)
  assert.equal(find(tank.tree, { className: 'yc-actor' }).length, 1, 'the fish is in the water')
  assert.match(textOf(find(tank.tree, { className: 'yc-dock' })[0]), /小满.*还能住 5 条/)
  await tank.click({ className: 'yc-actor' })
  // Opening the drawer resumes her Session, which is not instant.
  for (let tries = 0; tries < 400 && !renderedId; tries += 1) await tank.settle()
  assert.ok(renderedId)
  assert.equal(renderedId, app.pond.resolve(fish.id).store.stateOf().sessionId, 'the drawer embeds this fish\'s own conversation')
  assert.match(textOf(tank.tree), /卡在「/)
  assert.match(textOf(tank.tree), /长到「熟悉」后：你的指针靠近时会跟着游/, 'the drawer says what growing up brings')
  // Face to face: the full-size figure stands beside the drawer in her current mood.
  for (let tries = 0; tries < 400 && !find(tank.tree, { className: 'yc-closeup' }).length; tries += 1) await tank.settle()
  const closeup = find(tank.tree, { className: 'yc-closeup' })[0]
  assert.ok(closeup, 'opening her drawer brings her up close')
  assert.match(String(find(closeup, { tag: 'img' })[0].props.src), /^data:image\/webp;base64,/u)
  assert.equal(find(tank.tree, { className: 'yc-aquarium' })[0].props['data-closeup'], 'true', 'the Q version steps out while she is up close')
  // Up close she is in 'attend', which has no pose: the face shows, and the bite
  // waits hidden for the next pellet she catches.
  const body = find(tank.tree, { className: 'yc-actor-body' })[0]
  assert.deepEqual(find(body, { className: 'yc-actor-sprite' }).map(node => node.props['data-layer']), ['face', 'bite'])
  assert.equal(body.props['data-posed'], undefined, 'no pose for this behaviour')

  // Furniture is earned by the oldest friend in the tank.
  assert.equal(find(tank.tree, { className: 'yc-prop' }).filter(node => node.props['data-earned']).length, 0, 'a newborn tank has only the starting props')
  const grown = app.pond.resolve(fish.id).store
  await grown.save({ relation: { ...grown.stateOf().relation, stage: 'close' } })
  const furnished = await (await client().render('tank')).settle()
  for (let tries = 0; tries < 400 && !find(furnished.tree, { className: 'yc-actor' }).length; tries += 1) await furnished.settle()
  assert.deepEqual(find(furnished.tree, { className: 'yc-prop' }).map(node => node.props['data-earned']).filter(Boolean), ['familiar', 'close'])

  const settings = await (await (await client().render('settings')).settle()).settle()
  for (let tries = 0; tries < 400 && !find(settings.tree, { tag: 'textarea' }).some(node => String(node.props.value).includes('小愿望')); tries += 1) await settings.settle()
  assert.equal(settings.warnings.length, 0, settings.warnings.join('\n'))
  assert.ok(find(settings.tree, { tag: 'textarea' }).some(node => String(node.props.value).includes('小愿望')))
  assert.match(textOf(settings.tree), /整个鱼缸/)
  const memory = await (await client().render('memory')).settle()
  for (let tries = 0; tries < 400 && !/小满的记忆/.test(textOf(memory.tree)); tries += 1) await memory.settle()
  assert.equal(memory.warnings.length, 0, memory.warnings.join('\n'))
  assert.match(textOf(memory.tree), /小满的记忆/)
})

/**
 * The channel panel is rendered from the registry, so a second channel shows up
 * without touching the page. What this watches is the part that would regress
 * silently: one card per shipped channel, each with its own fields, and the
 * "text only" channels saying so instead of promising a voice bubble.
 */
test('real client: the settings page draws one channel card per shipped channel', async t => {
  const app = await setup(t)
  await app.gateway.birth({ name: '小满', template: 'roommate' })
  const api = (method, request) => app.gateway[method](request)
  const client = () => loadPack({ api })

  const settings = await (await (await client().render('settings')).settle()).settle()
  await settleUntil(settings, /App Secret/)
  assert.equal(settings.warnings.length, 0, settings.warnings.join('\n'))

  const shipped = await api('channelList')
  assert.ok(shipped.length >= 1)
  for (const entry of shipped.filter(card => card.available !== false)) {
    assert.match(textOf(settings.tree), new RegExp(entry.label, 'u'), `${entry.label} 的卡片没画出来`)
    for (const field of entry.fields) assert.match(textOf(settings.tree), new RegExp(field.label, 'u'))
    for (const secret of entry.secrets) assert.match(textOf(settings.tree), new RegExp(secret.label, 'u'))
    assert.match(textOf(settings.tree), new RegExp(entry.setup[0], 'u'), '引导第一步要露出来')
  }

  // A channel without voice must say so; one that has it keeps the voice hint.
  const hasAudio = shipped.some(entry => entry.supports.audio)
  const textOnly = shipped.filter(entry => !entry.supports.audio)
  if (hasAudio) assert.match(textOf(settings.tree), /语音条/u)
  if (textOnly.length) assert.match(textOf(settings.tree), /只发文字/u)
})

/**
 * The host is older than the pack: one channel is out of service. The card must
 * stay — a disappearing card reads as "this product never had it" — and it must
 * say what to do instead of leaving an empty form that saves and never connects.
 */
test('real client: a channel this host does not carry is drawn disabled with the reason', async t => {
  const app = await setup(t)
  await app.gateway.birth({ name: '小满', template: 'roommate' })
  t.after(() => setHostChannels(null))
  // A host that admits a name this build does not ship yet: nothing here works.
  setHostChannels(['qq'])

  const api = (method, request) => app.gateway[method](request)
  const shipped = await api('channelList')
  assert.ok(shipped.length >= 1)
  assert.ok(shipped.every(card => card.available === false), '前提：这个宿主一个都不认')

  const settings = await (await (await loadPack({ api }).render('settings')).settle()).settle()
  await settleUntil(settings, /升级工作台/u)
  assert.equal(settings.warnings.length, 0, settings.warnings.join('\n'))
  const text = textOf(settings.tree)
  for (const entry of shipped) {
    assert.match(text, new RegExp(entry.label, 'u'), '卡片不能消失')
    assert.match(text, /升级工作台/u, '要指到下一步')
  }
  // No form, no buttons: nothing here can be filled in to any effect.
  assert.equal(text.includes('App Secret'), false, '不该留下一个填了也没用的表单')
})

test('real client: the work page takes what to do and when, and shows how each run went', async t => {
  const app = await setup(t, { reply: turn => (turn.system.includes('这是你自己在做的一件事')
    ? '看了首页，有三条新公告。'
    : scriptedReply(turn)) })
  await app.gateway.birth({ name: '小满', template: 'roommate' })
  const api = (method, request) => app.gateway[method](request);
  const client = () => loadPack({ api })

  const empty = await (await client().render('work')).settle()
  await settleUntil(empty, /派一件活给它/)
  assert.equal(empty.warnings.length, 0, empty.warnings.join('\n'))
  assert.match(textOf(empty.tree), /什么时候做/)
  assert.doesNotMatch(textOf(empty.tree), /最多几步|最多花/, 'no budget to set: a run ends when she is done')

  find(empty.tree, { tag: 'textarea' })[0].props.onChange({ target: { value: '看一眼首页有没有新公告' } })
  await empty.settle()
  await empty.click({ tag: 'button', text: '让它去做' })
  // Wait for the run itself, not for the task file: the click did not await it.
  await until(async () => (await app.gateway.taskList({})).tasks[0]?.runs?.at(-1)?.status === 'done', 'the first run to end')
  await app.settled()
  // What the run ate is on her bill as work, not lost with the task's old runs.
  const ran = (await app.gateway.taskList({})).tasks[0].runs.at(-1)
  assert.ok(ran.tokens > 0)
  const { feeding } = (await app.gateway.state()).state
  assert.equal(feeding.work, ran.tokens)
  assert.equal(Object.values(feeding.days).reduce((sum, day) => sum + day.work, 0), ran.tokens)

  const page = await (await client().render('work')).settle()
  await settleUntil(page, /最近一次/)
  assert.equal(page.warnings.length, 0, page.warnings.join('\n'))
  assert.match(textOf(page.tree), /看一眼首页有没有新公告/)
  const latest = find(page.tree, { className: 'yc-latest' })[0]
  assert.ok(latest, 'the last run is shown whole')
  assert.match(textOf(latest), /做完了/)
  assert.match(textOf(latest), /看了首页，有三条新公告。/)
  assert.match(textOf(latest), /手动/)
  // The record is one click away, not spread over the page.
  assert.match(textOf(page.tree), /它的工作记录/, 'the record the next run will read is on the page')
  assert.equal(find(page.tree, { className: 'yc-ledger' }).length, 0, 'the record starts folded')
  await page.click({ tag: 'button', text: '它的工作记录' })
  await settleUntil(page, /手动 · 完成/)
  const ledger = find(page.tree, { className: 'yc-ledger' })[0]
  assert.ok(ledger, 'the run ledger is shown')
  assert.match(textOf(ledger), /手动 · 完成/)
  assert.match(textOf(ledger), /看了首页，有三条新公告。/)
  assert.match(textOf(page.tree), /没有更新笔记/, 'a run that did not touch her note says so')
  // The owner can correct the note here; it is the same file the next run reads.
  const taskId = (await app.gateway.taskList({})).tasks[0].id
  find(page.tree, { className: 'yc-notes' })[0].props.onChange({ target: { value: '## 当前状态\n- 三条公告已看过，等主人定\n' } })
  await page.settle()
  await page.click({ tag: 'button', text: '保存笔记' })
  await until(async () => (await app.gateway.taskRecord({ taskId })).notes.includes('三条公告已看过'), 'the edited note to be saved')
  assert.match((await readFile(join(app.fish.workspacePath, 'tasks', taskId, 'notes.md'), 'utf8')), /三条公告已看过/)
  // Deleting says how much record goes with it.
  assert.match(textOf(page.tree), /流水 1 条/)
  await page.click({ tag: 'button', text: '删掉这件活' })
  await page.settle()
  assert.match(textOf(page.tree), /连同 1 条记录一起没/)

  // A schedule is a choice in the same form.
  await page.click({ tag: 'button', text: '派一件新活' })
  find(page.tree, { tag: 'textarea' })[0].props.onChange({ target: { value: '每天晚上回评论' } })
  find(page.tree, { tag: 'select' })[0].props.onChange({ target: { value: 'daily' } })
  await page.settle()
  await page.click({ tag: 'button', text: '排上日程' })
  for (let tries = 0; tries < 400 && (await app.gateway.taskList({})).tasks.length < 2; tries += 1) await new Promise(resolve => setTimeout(resolve, 5))
  const scheduled = (await app.gateway.taskList({})).tasks.find(item => item.prompt === '每天晚上回评论')
  assert.equal(scheduled.trigger.kind, 'daily')
  assert.equal(scheduled.trigger.time, '21:00:00')

  /*
   * A read-only embed carries the sentence of whichever pack built it. The host
   * used to keep 竞技台's sentence inside the shared read-only shell, so a run's
   * process ended with 「比赛会话只读，请通过竞技台控制比赛」 — a place this pack has
   * nothing to do with. Ours says what is read-only and where to change it.
   */
  let embed = null
  const process_ = await (await client().render('work', { renderConversation: (args) => { embed = args; return null } })).settle()
  await settleUntil(process_, /看它是怎么做的/)
  await process_.click({ tag: 'button', text: '看它是怎么做的' })
  for (let tries = 0; tries < 10 && !embed; tries += 1) await process_.settle()
  assert.ok(embed, 'the run process is embedded')
  assert.equal(embed.readOnly, true)
  assert.match(embed.notice, /只读/u)
  assert.match(embed.notice, /回上面改这件活/u, 'it says where the run can be changed')
  assert.doesNotMatch(embed.notice, /竞技台/u, 'and it is not 竞技台 talking')
})

test('real host accepts an uncapped session, and a classifier cut off mid-thought keeps the old face', async t => {
  let cut = false
  let classified = 0
  const app = await setup(t, { reply: turn => {
    if (turn.system.includes('情绪分类器')) { classified += 1; return cut ? null : 'worried' }
    if (turn.prompt === '第二句') return '又？你确定？我懒得管你。'
    return scriptedReply(turn)
  } })
  const { fishId } = await app.gateway.birth({ name: '阿蓝', template: 'roommate' })
  const { state } = await app.gateway.state({ fishId })
  await app.scope.sessions.get(state.sessionId).followup('第一句')
  await app.gateway.syncPond()
  assert.equal(app.pond.resolve(fishId).store.stateOf().mood.emotion, 'worried')
  cut = true
  await app.scope.sessions.get(state.sessionId).followup('第二句')
  const { events } = await app.gateway.syncPond()
  assert.equal(events[fishId].deltaTurns, 1, 'growth still counts the turn')
  const mood = app.pond.resolve(fishId).store.stateOf().mood
  assert.equal(classified, 2, 'the cut-off classifier was really asked')
  assert.equal(mood.emotion, 'worried', 'no silent fall back to neutral')
  assert.equal(mood.lastReply, '又？你确定？我懒得管你。', 'the new line is kept')
})

test('behaviour follows the host state: quiet hours, unread notes, silence and mood', async () => {
  const { internals } = clientInternals()
  const fish = (mood = {}, relation = {}) => ({ id: 'a', mood: { emotion: 'neutral', ...mood }, relation: { lastTurnAt: '2026-10-28T10:00:00Z', ...relation }, birth: { at: '2026-10-01T00:00:00Z' } })
  const now = Date.parse('2026-10-28T12:00:00Z')
  assert.equal(internals.behaviorOf(fish(), { now }).mode, 'wander')
  assert.equal(internals.behaviorOf(fish({ emotion: 'happy' }), { now }).mode, 'play')
  assert.equal(internals.behaviorOf(fish({ emotion: 'sulky' }), { now }).mode, 'sulk')
  assert.equal(internals.behaviorOf(fish({ emotion: 'curious' }), { now }).follow, true)
  const note = { lastProactive: { at: '2026-10-28T11:00:00Z', text: '在吗' } }
  assert.equal(internals.behaviorOf(fish(note), { now }).mode, 'knock')
  assert.equal(internals.behaviorOf(fish(note), { now, letterRead: true }).mode, 'wander')
  const asleep = internals.behaviorOf(fish(note), { now, quiet: true })
  assert.deepEqual([asleep.mode, asleep.bubble, asleep.emotion], ['sleep', 'letter', 'tired'], 'asleep, sleepy-faced, and the note is still beside her')
  assert.equal(internals.behaviorOf(fish({}, { lastTurnAt: '2026-10-20T00:00:00Z' }), { now }).mode, 'hide')
  assert.equal(internals.behaviorOf(fish({}, { lastTurnAt: '2026-10-20T00:00:00Z' }), { now }).bubble, 'sigh')
  assert.equal(internals.behaviorOf(fish({ emotion: 'happy' }), { now, selected: true }).mode, 'attend')
  // Each stage adds habits on top of the last; a newborn has none.
  assert.equal(internals.behaviorOf(fish(), { now }).follow, false, 'a newborn does not chase the pointer')
  assert.equal(internals.behaviorOf(fish({}, { stage: 'familiar' }), { now }).follow, 'near', 'a familiar fish follows a pointer that comes close')
  // The client lives in its own realm; compare plain copies, not prototypes.
  const plain = (value) => JSON.parse(JSON.stringify(value))
  assert.deepEqual(plain(internals.perksOf('born')), {})
  assert.deepEqual(plain(internals.perksOf('close')), { follow: true, trail: true, greet: true, brave: true })
  assert.deepEqual(plain(internals.perksOf('bonded')), { follow: true, trail: true, greet: true, brave: true, hearts: true })
  assert.deepEqual(plain(internals.perksOf('nonsense')), {}, 'an unknown stage grants nothing')
  for (const { stage } of internals.STAGE_PERKS) assert.ok(internals.unlocksOf(stage).length > 0, `${stage} promises something`)
  assert.deepEqual([5, 9, 18, 23].map(internals.periodOf), ['dawn', 'day', 'dusk', 'night'])
  assert.equal(internals.inQuietHours(new Date('2026-10-28T23:30:00'), { from: 23, to: 8 }), true)
  assert.equal(internals.inQuietHours(new Date('2026-10-28T12:00:00'), { from: 23, to: 8 }), false)
})

test('a line she wants spoken keeps its mark out of state and reaches the page once', async t => {
  const app = await setup(t, { reply: turn => (turn.prompt.includes('用语音') ? `${VOICE_MARK}桂花茶在第二个柜子。` : scriptedReply(turn)) })
  const { fishId } = await app.gateway.birth({ name: '小满', template: 'roommate' })
  const { state } = await app.gateway.state({ fishId })
  await app.scope.sessions.get(state.sessionId).followup('用语音跟我说')
  const first = await app.gateway.syncPond()
  assert.equal(first.events[fishId].voice, '桂花茶在第二个柜子。', '页面收到要念的那一句')
  const stored = app.store.stateOf()
  assert.equal(stored.mood.lastReply, '桂花茶在第二个柜子。', '不可见标记不进状态，也不进记忆')
  assert.equal(stored.mood.lastVoice.text, '桂花茶在第二个柜子。')
  assert.ok(!stored.mood.lastReply.includes(VOICE_MARK))
  const again = await app.gateway.syncPond()
  assert.equal(again.events[fishId], undefined, '同一句话不会每次轮询都重播')
})

test('an old fish can trade its tool-less conversation for a new one', async t => {
  const app = await setup(t)
  const { fishId } = await app.gateway.birth({ name: '老鱼', template: 'roommate' })
  // A fish born before this build: its Session was created on the no-tools
  // preset, and that name may no longer resolve at all.
  await app.store.save({ abilitiesVersion: 0, sessionId: 'lwb-yuchi-main-legacy' })
  const before = app.store.stateOf().sessionId
  assert.equal((await app.gateway.state({ fishId })).needsSessionUpgrade, true, '设置页要能看到这条老鱼')
  assert.equal(app.store.stateOf().sessionError, undefined)
  const after = await app.gateway.rebuildSession({ fishId })
  const next = app.store.stateOf()
  assert.ok(next.sessionId)
  assert.notEqual(next.sessionId, before, '新会话必须是新 id，否则拿回的还是旧预设')
  assert.equal(next.sessionGeneration, 1)
  assert.deepEqual(next.retiredSessions, [before], '旧会话留着，不删')
  assert.equal(after.needsSessionUpgrade, false)
  assert.equal((await app.gateway.state({ fishId })).card.data.name, '老鱼', '人设和记忆不跟着会话一起换')
})

test('a plain request for sound is honoured without the marker', async t => {
  const app = await setup(t)
  const { fishId } = await app.gateway.birth({ name: '小满', template: 'roommate' })
  const { state } = await app.gateway.state({ fishId })
  await app.scope.sessions.get(state.sessionId).followup('用语音说给我听')
  const events = await app.gateway.syncPond()
  assert.equal(events.events[fishId].voice, '面包放这了。吃了再忙。', '用户要声音，模型忘了标记也要念')
})

test('an ordinary line is never queued for speech', async t => {  const app = await setup(t)
  await app.gateway.birth({ name: '小满', template: 'roommate' })
  const { state } = await app.gateway.state()
  await app.scope.sessions.get(state.sessionId).followup('在吗')
  const events = await app.gateway.syncPond()
  const id = app.pond.resolve().store.stateOf().id
  assert.equal(events.events[id].voice, '')
  assert.equal(app.store.stateOf().mood.lastVoice, undefined)
})

/**
 * The page puts the player under one specific reply, so the queue has to say
 * which reply that is. A sentence with no sequence can only ever be replayed
 * from the top of the drawer, which is the thing this replaces.
 */
test('a spoken line carries the turn it belongs to', async t => {
  const app = await setup(t)
  const { fishId } = await app.gateway.birth({ name: '小满', template: 'roommate' })
  const { state } = await app.gateway.state({ fishId })
  await app.scope.sessions.get(state.sessionId).followup('用语音说给我听')
  const events = await app.gateway.syncPond()
  const event = events.events[fishId]
  assert.equal(event.voice, '面包放这了。吃了再忙。')
  assert.ok(Number.isSafeInteger(event.voiceSeq) && event.voiceSeq > 0, '轮次序号要跟着语音一起回来')
  assert.equal(app.store.stateOf().mood.lastVoice.seq, event.voiceSeq, '存下来那条带同一个序号')
})

/** The client's pure helpers, evaluated the way the browser would load them. */function clientInternals() {
  let exported = null
  const sandbox = { window: { __ModuleLoader__: { load: ({ factory }) => { exported = factory(() => ({ createElement() {} })) } } } }
  vm.runInNewContext(readFileSync(new URL('../client.js', import.meta.url), 'utf8'), sandbox)
  return exported
}

test('memory page: usage, milestones, editable diary, and why a merge did nothing', async t => {
  const app = await setup(t)
  const { fishId } = await app.gateway.birth({ name: '小满', template: 'roommate' })
  let memory = await app.gateway.memory({ fishId })
  assert.equal(memory.usage.lines, 1)
  assert.deepEqual(memory.limits, { lines: 200, bytes: 16384 })
  assert.deepEqual(memory.milestones.map(item => item.key), ['born'])
  const [day] = memory.dates
  assert.ok(day, 'birth writes the first diary line')
  await app.gateway.saveDiary({ fishId, date: day, text: '- 我出生了，名字是小满。\n- 手补的一句' })
  assert.match((await app.gateway.readDiary({ fishId, date: day })).text, /手补的一句/)
  await assert.rejects(app.gateway.saveDiary({ fishId, date: '2020-01-01', text: '- 编的' }), /这一天没有日记/)
  await assert.rejects(app.gateway.saveDiary({ fishId, date: 'nope', text: '' }), /日期格式无效/)
  // Organising reads the conversation, not the diary: before the first turn there is nothing new.
  assert.deepEqual(await app.gateway.mergeMemory({ fishId }), { merged: false, reason: 'no-conversation' })
  const { sessionId } = (await app.gateway.state({ fishId })).state
  await app.scope.sessions.get(sessionId).followup('我不喝咖啡，喜欢桂花茶。')
  assert.deepEqual(await app.gateway.mergeMemory({ fishId }), { merged: true, reason: null })
  assert.deepEqual(await app.gateway.mergeMemory({ fishId }), { merged: false, reason: 'no-conversation' }, 'what was organised is not read again')
  await app.gateway.saveDiary({ fishId, date: day, text: '' })
  memory = await app.gateway.memory({ fishId })
  assert.deepEqual(memory.dates, [])
  assert.ok(memory.lastMergedAt)
})

test('the note is organised once as her context fills toward compaction, from turns after the last pass', async t => {
  const app = await setup(t)
  const { fishId } = await app.gateway.birth({ name: '小满', template: 'roommate' })
  const { sessionId } = (await app.gateway.state({ fishId })).state
  const session = app.scope.sessions.get(sessionId)
  const memoryPasses = () => app.requests.filter(row => row.prompt.includes('更新进你的长期记忆'))
  await session.followup('我不喝咖啡，喜欢桂花茶。')
  app.pressure(sessionId, { pressureTokens: 200_000, contextWindow: 1_000_000 })
  await app.gateway.sync({ fishId })
  assert.equal(memoryPasses().length, 0, 'well below the line nothing is organised')
  await session.followup('下周三我要出差。')
  app.pressure(sessionId, { pressureTokens: 420_000, contextWindow: 1_000_000 })
  await app.gateway.sync({ fishId })
  await app.fish.flushing
  assert.equal(memoryPasses().length, 1)
  assert.match(memoryPasses()[0].prompt, /桂花茶[\s\S]*出差/)
  assert.match((await app.gateway.memory({ fishId })).text, /桂花茶/)
  assert.notEqual(memoryPasses()[0].sessionId, sessionId, 'organised in its own session, not in the conversation')
  await session.followup('还有一件事。')
  app.pressure(sessionId, { pressureTokens: 480_000, contextWindow: 1_000_000 })
  await app.gateway.sync({ fishId })
  await app.fish.flushing
  assert.equal(memoryPasses().length, 1, 'one pass per fill')
  // Compaction drops the pressure; the next fill is organised again, from where the last pass stopped.
  app.pressure(sessionId, { pressureTokens: 90_000, contextWindow: 1_000_000 })
  await session.followup('我搬家了。')
  await app.gateway.sync({ fishId })
  await session.followup('新家在河边。')
  app.pressure(sessionId, { pressureTokens: 410_000, contextWindow: 1_000_000 })
  await app.gateway.sync({ fishId })
  await app.fish.flushing
  assert.equal(memoryPasses().length, 2)
  assert.doesNotMatch(memoryPasses()[1].prompt, /出差/)
  assert.match(memoryPasses()[1].prompt, /还有一件事[\s\S]*河边/)
})

test('what she said unprompted reaches her own conversation', async t => {
  const app = await setup(t, { reply: ({ system, prompt }) => {
    if (system.includes('情绪分类器')) return 'happy'
    if (prompt.includes('第一次睁开眼睛')) return '……这里有我的位置？'
    if (prompt.includes('空闲回合')) return '记得喝水。'
    return '嗯。'
  } })
  const { fishId } = await app.gateway.birth({ name: '小满', template: 'roommate' })
  await app.gateway.savePermissions({ fishId, offline: 'speak' })
  await app.gateway.heartbeat({ fishId, force: true })
  const { sessionId, mood } = app.store.stateOf()
  assert.deepEqual(mood.proactiveLog.map(item => item.text), ['记得喝水。'])
  assert.match(app.agents.get(sessionId).system(), /你最近主动留给对方的话[\s\S]*记得喝水。/)
})

test('persona change keeps the fish, its memory and its session; the face, rules and own voice follow', async t => {
  const app = await setup(t)
  const a = await app.gateway.birth({ name: '阿蓝', template: 'roommate' })
  await app.gateway.birth({ name: '小柒', template: 'daughter' })
  const before = (await app.gateway.state({ fishId: a.fishId })).state
  await app.gateway.saveMemory({ fishId: a.fishId, text: '- 他喜欢桂花茶。' })
  await assert.rejects(app.gateway.changePersona({ fishId: a.fishId, template: 'daughter' }), /已经有一条「小孩」/)
  await assert.rejects(app.gateway.changePersona({ fishId: a.fishId, template: 'ghost' }), /人设不存在/)
  const personality = (await app.gateway.state({ fishId: a.fishId })).card.data.personality
  const result = await app.gateway.changePersona({ fishId: a.fishId, template: 'sister' })
  assert.deepEqual(result, { template: 'sister', changed: true })
  const after = await app.gateway.state({ fishId: a.fishId })
  assert.equal(after.state.profile.template, 'sister')
  assert.equal(after.state.sessionId, before.sessionId, 'same conversation')
  assert.equal(after.card.data.extensions.yuchi.template, 'sister')
  assert.equal(after.card.data.personality, personality, 'her personality text is kept unless asked')
  assert.match(after.memory.text, /桂花茶/)
  assert.equal(after.state.relation.turns, before.relation.turns)
  assert.ok(app.agents.get(before.sessionId).system().includes(PERSONA_LIST.find(p => p.id === 'sister').brief.split('\n')[0]))
  assert.deepEqual(after.state.milestones.map(item => item.key), ['born', 'persona'])
  await app.gateway.changePersona({ fishId: a.fishId, template: 'roommate', resetPersonality: true })
  assert.match((await app.gateway.state({ fishId: a.fishId })).card.data.personality, /旧唱片/)
})

test('a fish wearing its persona\'s own voice gets the new persona\'s own voice', async t => {
  const app = await setup(t)
  const { fishId } = await app.gateway.birth({ name: '阿蓝', template: 'roommate' })
  const store = app.pond.resolve(fishId).store
  await store.save({ voice: { ...store.stateOf().voice, voiceId: defaultVoiceId('roommate') } })
  await app.gateway.changePersona({ fishId, template: 'sister' })
  assert.equal(store.stateOf().voice.voiceId, null, 'falls through to the new persona\'s default')
  await store.save({ voice: { ...store.stateOf().voice, voiceId: 'lib-gentle' } })
  await app.gateway.changePersona({ fishId, template: 'pet' })
  assert.equal(store.stateOf().voice.voiceId, 'lib-gentle', 'a voice the user picked stays')
})

test('card exports as a downloadable PNG that reads back; quiet hours can be switched off and on', async t => {
  const app = await setup(t)
  const { fishId } = await app.gateway.birth({ name: '小满', template: 'pet' })
  const exported = await app.gateway.exportCard({ fishId, format: 'png' })
  assert.equal(exported.name, '小满')
  assert.equal(readCardFromPng(Buffer.from(exported.png, 'base64')).data.name, '小满')
  // The page sends her portrait; the export is that picture with the card written in.
  const portrait = solidPng(7, 9, [10, 20, 30])
  const pictured = Buffer.from((await app.gateway.exportCard({ fishId, format: 'png', image: portrait.toString('base64') })).png, 'base64')
  assert.equal(readCardFromPng(pictured).data.name, '小满')
  assert.equal(readChunks(pictured).find(chunk => chunk.type === 'IHDR').data.readUInt32BE(0), 7)
  await app.gateway.saveSettings({ fishId, quietHours: { from: 22, to: 7, off: true } })
  assert.deepEqual(app.pond.state.quietHours, { from: 22, to: 7, off: true })
  assert.deepEqual(app.store.stateOf().quietHours, { from: 22, to: 7, off: true })
  await app.gateway.saveSettings({ fishId, quietHours: { from: 22, to: 7 } })
  assert.deepEqual(app.pond.state.quietHours, { from: 22, to: 7 })
})

/* The cause of 「鱼缸里有鱼，却弹出领养你的第一条鱼」: the poll answered `pond: {}`. */
test('the tank poll answers the pond itself, not a promise of it', async t => {
  const app = await setup(t)
  const { fishId } = await app.gateway.birth({ name: '小满', template: 'roommate' })
  const { pond } = await app.gateway.syncPond()
  assert.ok(!(pond instanceof Promise))
  assert.deepEqual(pond.fish.map(fish => fish.id), [fishId])
  assert.deepEqual(JSON.parse(JSON.stringify(pond)).fish.map(fish => fish.id), [fishId], 'it survives the wire')
})

test('she is told the browser this computer really has: ego with its profile, her own Chrome, or none', async t => {
  const ego = { ego: { available: true, command: '/usr/local/bin/ego-browser', profiles: [{ id: 'Default', name: 'Alan', isDefault: true }, { id: 'Profile 1', name: 'tiger', isDefault: false }] }, chromium: { available: true, name: 'Google Chrome' } }
  const app = await setup(t, { browsers: ego })
  const { fishId } = await app.gateway.birth({ name: '小满', template: 'roommate' })
  const chatId = (await app.gateway.state({ fishId })).state.sessionId
  let view = await app.gateway.browserStatus({ fishId })
  assert.equal(view.route.kind, 'ego', 'ego lite wins when it is installed')
  assert.equal(view.route.profile.id, 'Default')
  assert.match(app.agents.get(chatId).system(), /ego-browser skill/)
  assert.match(app.agents.get(chatId).system(), /profileId: "Default"/)
  view = await app.gateway.browserSave({ fishId, egoProfile: 'Profile 1' })
  assert.equal(view.route.profile.name, 'tiger')
  assert.match(app.agents.get(chatId).system(), /主人的「tiger」/, 'her conversation is told at once')
})

test('without ego lite she drives her own Chrome profile, kept in her own directory', async t => {
  const app = await setup(t, { browsers: { ego: { available: false, profiles: [] }, chromium: { available: true, name: 'Google Chrome' } } })
  const { fishId } = await app.gateway.birth({ name: '小满', template: 'roommate' })
  const fish = app.pond.resolve(fishId)
  const route = await fish.browserRoute()
  assert.equal(route.kind, 'chrome')
  assert.equal(route.dir, join(app.pond.root, 'fish', fishId, 'browser'), 'one profile per fish, inside her workspace')
  assert.match(route.command, /pack-browser\.mjs' run --dir /)
  const chatId = (await app.gateway.state({ fishId })).state.sessionId
  assert.ok(app.agents.get(chatId).system().includes(route.command))
  assert.match(app.agents.get(chatId).system(), /打开她的浏览器/)
})

test('with no browser she says so instead of pretending', async t => {
  const app = await setup(t)
  const { fishId } = await app.gateway.birth({ name: '小满', template: 'roommate' })
  assert.equal((await app.gateway.browserStatus({ fishId })).route.kind, 'none')
  const chatId = (await app.gateway.state({ fishId })).state.sessionId
  assert.match(app.agents.get(chatId).system(), /没有可用的浏览器/)
  assert.doesNotMatch(app.agents.get(chatId).system(), /ego-browser skill/)
})

test('real client: a run shows what it made, and the report opens in place', async t => {
  let app
  const report = 'daily/2026-10-30/report.html'
  app = await setup(t, { reply: turn => {
    if (turn.system.includes('这是你自己在做的一件事') && turn.prompt.includes('做一份日报')) {
      // A report normally comes out of a shell command, so the file — not a tool
      // call — is what has to be noticed.
      mkdirSync(join(app.pond.root, 'daily/2026-10-30'), { recursive: true })
      writeFileSync(join(app.pond.root, report), '<h1>今天三条公告</h1>')
    }
    return turn.system.includes('这是你自己在做的一件事') ? '做好了，报告在 daily/2026-10-30/report.html。' : scriptedReply(turn)
  } })
  await app.gateway.birth({ name: '小满', template: 'roommate' })
  const api = (method, request) => app.gateway[method](request)
  const client = () => loadPack({ api })

  await app.gateway.taskCreate({ prompt: '做一份日报', trigger: { kind: 'now' } })
  await app.settled()
  const run = (await app.gateway.taskList({})).tasks[0].runs.at(-1)
  assert.equal(run.status, 'done')
  assert.deepEqual(run.outputs.map((item) => item.path), [report], 'the file it produced is on record')

  const pack = loadPack({ api })
  const page = await (await pack.render('work')).settle()
  await settleUntil(page, /最近一次/)
  assert.match(textOf(find(page.tree, { className: 'yc-latest' })[0]), /report\.html/, 'the file sits with the run that made it')
  assert.doesNotMatch(textOf(page.tree), /今天三条公告/, 'nothing is read until it is asked for')

  // One click reads the file back and draws it the size of the window, not
  // inside the run list.
  await page.click({ className: 'yc-output', text: '查看报告' })
  for (let tries = 0; tries < 20 && !find(page.tree, { tag: 'iframe' }).length; tries += 1) await page.settle()
  const viewer = find(page.tree, { className: 'yc-viewer' })[0]
  assert.ok(viewer, 'the report opens in the viewer')
  assert.equal(viewer.props.role, 'dialog')
  const frame = find(viewer, { tag: 'iframe' })[0]
  assert.match(String(frame.props.srcDoc), /今天三条公告/)
  assert.equal(frame.props.sandbox, 'allow-scripts allow-popups', 'it draws itself and cannot reach the app')
  assert.equal(find(find(page.tree, { className: 'yc-latest' })[0], { tag: 'iframe' }).length, 0, 'the run list itself stays a list')
  assert.equal(find(viewer, { tag: 'button', text: '更早' }).length, 0, 'one file needs no arrows')

  // 下载 hands over the same bytes the frame drew.
  await page.click({ tag: 'button', text: '下载' })
  assert.equal(pack.blobs.at(-1), '<h1>今天三条公告</h1>')

  await page.click({ tag: 'button', text: '关闭' })
  assert.equal(find(page.tree, { className: 'yc-viewer' }).length, 0, 'closing leaves the page as it was')
})

test('real client: older runs are a row each, and the viewer walks back through their files', async t => {
  let app
  let day = 0
  app = await setup(t, { reply: turn => {
    if (!turn.system.includes('这是你自己在做的一件事')) return scriptedReply(turn)
    day += 1
    const path = `daily/day-${day}.html`
    mkdirSync(join(app.pond.root, 'daily'), { recursive: true })
    writeFileSync(join(app.pond.root, path), `<h1>第 ${day} 天</h1>`)
    return `第 ${day} 天的报告写好了。`
  } })
  await app.gateway.birth({ name: '小满', template: 'roommate' })
  const api = (method, request) => app.gateway[method](request)

  const task = await app.gateway.taskCreate({ prompt: '做一份日报', trigger: { kind: 'now' } })
  await app.settled()
  // Two files cannot share a modification second on every filesystem; the scan
  // keys on the run's start, so the second run starts after the first file.
  await new Promise(resolve => setTimeout(resolve, 1100))
  await app.gateway.taskRun({ taskId: task.id })
  await until(async () => (await app.gateway.taskList({})).tasks[0].runs.filter(run => run.status === 'done').length === 2, 'the second run to end')
  await app.settled()

  const page = await (await loadPack({ api }).render('work')).settle()
  await settleUntil(page, /以前的 1 次/)
  assert.match(textOf(find(page.tree, { className: 'yc-latest' })[0]), /第 2 天的报告写好了。/, 'the newest run is the one shown whole')
  assert.doesNotMatch(textOf(page.tree), /第 1 天的报告写好了。/, 'an older run is one row until opened')
  await page.click({ className: 'yc-history-row' })
  assert.match(textOf(find(page.tree, { className: 'yc-history-body' })[0]), /第 1 天的报告写好了。/)

  await page.click({ className: 'yc-output', text: 'day-2.html' })
  for (let tries = 0; tries < 20 && !find(page.tree, { tag: 'iframe' }).length; tries += 1) await page.settle()
  assert.match(String(find(page.tree, { tag: 'iframe' })[0].props.srcDoc), /第 2 天/)
  assert.match(textOf(find(page.tree, { className: 'yc-viewer' })[0]), /1 \/ 2/)
  await page.click({ tag: 'button', text: '更早' })
  for (let tries = 0; tries < 20 && !/第 1 天/.test(String(find(page.tree, { tag: 'iframe' })[0]?.props.srcDoc)); tries += 1) await page.settle()
  assert.match(String(find(page.tree, { tag: 'iframe' })[0].props.srcDoc), /第 1 天/, 'the arrows walk back to the older file')
  assert.match(textOf(find(page.tree, { className: 'yc-viewer' })[0]), /2 \/ 2/)
})

test('the turn that closes starts the audio, before anyone presses play', async t => {
  const app = await setup(t, { reply: turn => (turn.prompt.includes('用语音') ? `${VOICE_MARK}桂花茶在第二个柜子。` : scriptedReply(turn)) })
  const { fishId } = await app.gateway.birth({ name: '小满', template: 'roommate' })
  const { state } = await app.gateway.state({ fishId })
  /* The tank is open: that is the condition under which the audio is worth
     making. A conversation carried on from the phone makes it on demand. */
  await app.gateway.pondView()
  await app.scope.sessions.get(state.sessionId).followup('用语音跟我说')
  await app.settled()

  /* The host reported the Session idle; that is when the preparation starts. This
     fixture has no voice service, so it ends in `failed` — what matters is that
     the attempt happened without a click, and that it left a reason behind. */
  for (let wait = 0; wait < 100 && app.store.stateOf().mood.voiceAudio?.state === 'pending'; wait += 1) {
    await new Promise((resolve) => setTimeout(resolve, 10))
  }
  const audio = app.store.stateOf().mood.voiceAudio
  assert.equal(audio.text, '桂花茶在第二个柜子。')
  assert.ok(audio.seq > 0, '这句话属于哪一轮')
  assert.equal(audio.state, 'failed', '没有语音服务时要留下原因，而不是一直转圈')
  assert.ok(audio.reason, '说清为什么没念出来')

  const lines = await app.gateway.voiceSignal()
  assert.equal(lines[fishId].text, '桂花茶在第二个柜子。', '页面按秒问的就是这份东西')
  assert.equal(lines[fishId].state, 'failed')
})

test('with no tank open, nothing is synthesized behind your back', async t => {
  const app = await setup(t, { reply: turn => (turn.prompt.includes('用语音') ? `${VOICE_MARK}桂花茶在第二个柜子。` : scriptedReply(turn)) })
  const { fishId } = await app.gateway.birth({ name: '小满', template: 'roommate' })
  const { state } = await app.gateway.state({ fishId })
  await app.scope.sessions.get(state.sessionId).followup('用语音跟我说')
  await app.settled()

  /* A conversation can be carried on from the phone, or through a channel: with
     no page polling, the classification and the synthesis are both cost with
     nothing on screen to show for them. The line is made when someone looks. */
  assert.equal(app.store.stateOf().mood.voiceAudio, null)
  const lines = await app.gateway.voiceSignal()
  assert.equal(lines[fishId], undefined)
})
