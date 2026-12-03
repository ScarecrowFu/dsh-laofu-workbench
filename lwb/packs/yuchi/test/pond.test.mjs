import assert from 'node:assert/strict'
import { test } from 'node:test'
import { mkdir, mkdtemp, readFile, readdir, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { MAX_FISH, Pond, filmNotice } from '../pond.mjs'
import { PERSONA_LIST } from '../personas.mjs'
import { blankState } from '../store.mjs'

const fresh = () => mkdtemp(join(tmpdir(), 'yuchi-pond-'))

/** Sessions that always answer with one line; enough for a birth ritual. */
function fakeScope() {
  const handle = (id) => ({
    id,
    followup: async () => {},
    whenIdle: async () => {},
    // eslint-disable-next-line require-yield
    follow: async function* follow() {
      yield { type: 'snapshot', records: [{ type: 'event', event: { type: 'assistant/message', seq: 1, data: { message: { content: [{ type: 'text', text: '……你好。' }] } } } }] }
    },
  })
  return {
    sessions: {
      async create(options) { return handle(options.sessionId) },
      async resume(id) { return handle(id) },
      async projections() { return { values: {} } },
    },
  }
}

const open = (root, now = () => new Date('2026-10-28T10:00:00')) => new Pond({ scope: fakeScope(), root, now }).init()

/** A pre-pond workspace: one born fish at the root. */
async function legacyWorkspace({ born = true } = {}) {
  const root = await fresh()
  const state = {
    ...blankState(),
    profile: { name: '老鱼', template: 'sister', callUser: '你', callSelf: '' },
    sessionId: 'lwb-yuchi-main-legacy',
    birth: born ? { done: true, at: '2026-10-01T00:00:00.000Z', firstLine: '嗯。' } : { done: false },
    heartbeatMinutes: 45,
    quietHours: { from: 22, to: 9 },
    customVoices: [{ id: 'my-0123456789', label: '我的' }],
  }
  await writeFile(join(root, 'fish.json'), JSON.stringify(state))
  await writeFile(join(root, 'MEMORY.md'), '- 他喜欢桂花茶。\n')
  await mkdir(join(root, 'memory'))
  await writeFile(join(root, 'memory', '2026-10-01.md'), '- 我出生了。\n')
  await mkdir(join(root, 'voice'))
  await writeFile(join(root, 'voice', 'my-0123456789.wav'), 'RIFF')
  return { root, state }
}

test('a pre-pond fish moves into fish/<id>/ with its memory, and shared things stay shared', async () => {
  const { root, state } = await legacyWorkspace()
  const pond = await open(root)
  const fish = pond.resolve()
  assert.equal(fish.store.stateOf().id, state.id)
  assert.equal(fish.store.stateOf().sessionId, 'lwb-yuchi-main-legacy', 'the conversation is kept')
  assert.match(await fish.store.readDoc('MEMORY.md'), /桂花茶/)
  assert.deepEqual(await fish.store.diaryDates(), ['2026-10-01'])
  assert.equal(pond.state.heartbeatMinutes, 45)
  assert.deepEqual(pond.state.quietHours, { from: 22, to: 9 })
  assert.deepEqual(pond.state.customVoices.map((item) => item.id), ['my-0123456789'])
  const left = await readdir(root)
  assert.ok(!left.includes('fish.json') && !left.includes('MEMORY.md') && !left.includes('memory'))
  assert.ok(left.includes('voice'), 'uploaded voices belong to the pond')
  // Second start: nothing left to migrate, nothing duplicated.
  const again = await open(root)
  assert.equal(again.list().length, 1)
})

test('an unborn pre-pond state is set aside, not turned into a fish', async () => {
  const { root } = await legacyWorkspace({ born: false })
  const pond = await open(root)
  assert.equal(pond.list().length, 0)
  assert.ok((await readdir(root)).some((name) => name.startsWith('fish.json.unborn-')))
  assert.equal(pond.state.customVoices.length, 1)
})

test('a migration interrupted before fish.json moved is rolled back and redone', async () => {
  const { root, state } = await legacyWorkspace()
  const staging = join(root, 'fish', `.migrating-${state.id}`)
  await mkdir(staging, { recursive: true })
  const { rename } = await import('node:fs/promises')
  await rename(join(root, 'MEMORY.md'), join(staging, 'MEMORY.md'))
  const pond = await open(root)
  assert.match(await pond.resolve().store.readDoc('MEMORY.md'), /桂花茶/)
  assert.ok(!(await readdir(join(root, 'fish'))).some((name) => name.startsWith('.migrating-')))
})

test('a migration interrupted after fish.json moved is completed', async () => {
  const { root, state } = await legacyWorkspace()
  const staging = join(root, 'fish', `.migrating-${state.id}`)
  await mkdir(staging, { recursive: true })
  const { rename } = await import('node:fs/promises')
  await rename(join(root, 'MEMORY.md'), join(staging, 'MEMORY.md'))
  await rename(join(root, 'fish.json'), join(staging, 'fish.json'))
  const pond = await open(root)
  assert.equal(pond.resolve().store.stateOf().id, state.id)
  assert.match(await pond.resolve().store.readDoc('MEMORY.md'), /桂花茶/)
})

test('six fish at most, one per persona', async () => {
  const pond = await open(await fresh())
  for (const persona of PERSONA_LIST) await pond.adopt({ name: persona.name, template: persona.id })
  assert.equal(pond.list().length, MAX_FISH)
  await assert.rejects(pond.adopt({ name: '第七条', template: 'pet' }), /最多住 6 条/)
})

test('concurrent adoptions of the same persona cannot both succeed', async () => {
  const pond = await open(await fresh())
  const results = await Promise.allSettled([pond.adopt({ name: '甲', template: 'pet' }), pond.adopt({ name: '乙', template: 'pet' })])
  assert.deepEqual(results.map((item) => item.status).sort(), ['fulfilled', 'rejected'])
  assert.equal(pond.list().length, 1)
})

test('one idle beat per tick, longest-waiting fish first', async () => {
  let clock = Date.parse('2026-10-28T10:00:00')
  const pond = await open(await fresh(), () => new Date(clock))
  const a = await pond.adopt({ name: '甲', template: 'pet' })
  const b = await pond.adopt({ name: '乙', template: 'roommate' })
  const turns = []
  for (let index = 0; index < 4; index += 1) {
    clock += 60_000
    turns.push(pond.nextHeartbeat().store.stateOf().id)
  }
  assert.deepEqual(turns, [a.fishId, b.fishId, a.fishId, b.fishId])
  await pond.resolve(a.fishId).store.save({ permissions: { ...pond.resolve(a.fishId).store.stateOf().permissions, offline: 'off' } })
  clock += 60_000
  assert.equal(pond.nextHeartbeat().store.stateOf().id, b.fishId, 'a fish told to do nothing is skipped')
})

test('pond settings reach every fish, including one adopted later', async () => {
  const root = await fresh()
  const pond = await open(root)
  await pond.adopt({ name: '甲', template: 'pet' })
  await pond.saveSettings({ heartbeatMinutes: 60, quietHours: { from: 0, to: 6 } })
  const later = await pond.adopt({ name: '乙', template: 'roommate' })
  for (const fish of pond.list()) assert.deepEqual(fish.store.stateOf().quietHours, { from: 0, to: 6 })
  assert.equal(pond.resolve(later.fishId).store.stateOf().heartbeatMinutes, 60)
  const stored = JSON.parse(await readFile(join(root, 'pond.json'), 'utf8'))
  assert.equal(stored.heartbeatMinutes, 60)
})

test('渲完那一句必须让她交片，不能只说"跟主人说一声"', () => {
  const done = filmNotice(
    { status: 'done', title: '复盘', durationSeconds: 6.4, output: 'video/v-1/final.mp4' },
    { root: '/w/fish/a' },
  )
  assert.match(done.summary, /成片做好了/u)
  assert.ok(done.text.includes('present'), '不调 present，成片就只剩正文里一行路径')
  assert.ok(done.text.includes('/w/fish/a/video/v-1/final.mp4'), '给完整路径：output 相对她自己那层目录，会话 cwd 是包根')
  assert.match(done.text, /点不开/u, '不说后果，她会省掉这一步')
  assert.ok(done.text.includes('6 秒'), '时长是主人唯一能核对的数字')
})

test('没渲成就别催她交片，交不出东西', () => {
  const failed = filmNotice({ status: 'failed', title: '复盘', error: '渲染器退出码 1' })
  assert.match(failed.summary, /没渲成/u)
  assert.ok(!failed.text.includes('present'))
  assert.ok(failed.text.includes('渲染器退出码 1'), '她把原因说给主人听，不是只说"没成"')
})
