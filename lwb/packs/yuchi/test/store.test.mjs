import assert from 'node:assert/strict'
import { test } from 'node:test'
import { mkdtemp, readFile, readdir, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { DOCS, FEED_DAYS, YuchiStore, addFeeding, blankState, normalizeState } from '../store.mjs'

const fresh = () => mkdtemp(join(tmpdir(), 'yuchi-store-'))

test('第一次打开就建出一个完整的空白状态', async () => {
  const root = await fresh()
  const store = await new YuchiStore(root).init()
  const state = store.stateOf()
  assert.equal(state.schemaVersion, 1)
  assert.equal(state.relation.stage, 'born')
  assert.equal(state.birth.done, false)
  assert.deepEqual(state.permissions, { read: 'off', write: 'off', command: 'off', offline: 'think', outbound: 'off' })
  assert.ok(state.id)
})

test('保存后重新打开能读回来', async () => {
  const root = await fresh()
  const first = await new YuchiStore(root).init()
  await first.save({ relation: { ...first.stateOf().relation, fed: 1234, turns: 7 } })
  const second = await new YuchiStore(root).init()
  assert.equal(second.stateOf().relation.fed, 1234)
  assert.equal(second.stateOf().relation.turns, 7)
})

test('写坏的文件被挪走而不是静默重置', async () => {
  const root = await fresh()
  await new YuchiStore(root).init()
  await writeFile(join(root, 'fish.json'), '{ 这不是 json', 'utf8')
  const store = await new YuchiStore(root).init()
  assert.ok(store.recovered, '必须报告恢复过')
  assert.ok(store.recovered.backup.includes('corrupt'))
  const names = await readdir(root)
  assert.ok(names.some((name) => name.includes('corrupt')), '坏文件要留着')
  assert.equal(store.stateOf().relation.fed, 0)
})

test('未知字段在保存时不会丢', async () => {
  const root = await fresh()
  const store = await new YuchiStore(root).init()
  await store.save({ futureField: { keep: true } })
  const reopened = await new YuchiStore(root).init()
  assert.deepEqual(reopened.stateOf().futureField, { keep: true })
})

test('Markdown 文档读写，缺文件返回空串', async () => {
  const root = await fresh()
  const store = await new YuchiStore(root).init()
  assert.equal(await store.readDoc(DOCS.memory), '')
  assert.equal(await store.docExists(DOCS.memory), false)
  await store.writeDoc(DOCS.memory, '- 一条记忆')
  assert.equal(await store.readDoc(DOCS.memory), '- 一条记忆\n')
  assert.equal(await store.docExists(DOCS.memory), true)
  await store.removeDoc(DOCS.memory)
  assert.equal(await store.docExists(DOCS.memory), false)
})

test('日记只追加，不覆盖', async () => {
  const root = await fresh()
  const store = await new YuchiStore(root).init()
  await store.appendDiary('2026-10-27', '- 第一件')
  await store.appendDiary('2026-10-27', '- 第二件')
  assert.equal(await store.readDiary('2026-10-27'), '- 第一件\n- 第二件\n')
  assert.deepEqual(await store.diaryDates(), ['2026-10-27'])
})

test('空白日记条目被拒绝', async () => {
  const root = await fresh()
  const store = await new YuchiStore(root).init()
  assert.equal(await store.appendDiary('2026-10-27', '   '), null)
  assert.deepEqual(await store.diaryDates(), [])
})

test('角色卡按二进制存取', async () => {
  const root = await fresh()
  const store = await new YuchiStore(root).init()
  assert.equal(await store.hasCard(), false)
  const bytes = Buffer.from([0x89, 0x50, 0x4e, 0x47])
  await store.writeCard(bytes)
  assert.deepEqual(await store.readCard(), bytes)
})

test('归一化挡住脏数据', () => {
  const state = normalizeState({ relation: { fed: 'x', turns: -3, activeDays: null }, permissions: null, unknown: 1 })
  assert.equal(state.relation.fed, 0)
  assert.equal(state.relation.turns, 0)
  assert.equal(state.relation.activeDays, 0)
  assert.equal(state.permissions.read, 'off')
  assert.equal(state.unknown, 1)
})

test('空白状态是独立的', () => {
  const a = blankState()
  const b = blankState()
  assert.notEqual(a.id, b.id)
  a.relation.fed = 99
  assert.equal(b.relation.fed, 0)
})

test('手改一天日记是整天替换，改空就把这一天删掉', async () => {
  const root = await fresh()
  const store = await new YuchiStore(root).init()
  await store.appendDiary('2026-10-27', '- 第一条')
  await store.appendDiary('2026-10-27', '- 第二条')
  await store.writeDiary('2026-10-27', '- 改过的一条')
  assert.equal(await store.readDiary('2026-10-27'), '- 改过的一条\n')
  await store.writeDiary('2026-10-27', '   ')
  assert.deepEqual(await store.diaryDates(), [])
})

test('手改日记和心跳追加排队进行，追加的那一行不会被冲掉', async () => {
  const root = await fresh()
  const store = await new YuchiStore(root).init()
  await store.appendDiary('2026-10-27', '- 原来的')
  await Promise.all([store.writeDiary('2026-10-27', '- 手改的'), store.appendDiary('2026-10-27', '- 心跳刚写的')])
  assert.equal(await store.readDiary('2026-10-27'), '- 手改的\n- 心跳刚写的\n')
})

test('里程碑字段默认为空，坏条目在读入时被丢掉', () => {
  assert.deepEqual(blankState().milestones, [])
  const state = normalizeState({ milestones: [{ key: 'born', at: 'x' }, null, { at: 'y' }] })
  assert.deepEqual(state.milestones, [{ key: 'born', at: 'x' }])
})

test('喂饭账本按天记，聊天和干活分开，只留最近 30 天', () => {
  let feeding = blankState().feeding
  assert.deepEqual(feeding, { work: 0, days: {} })
  feeding = addFeeding(feeding, { chat: 100 }, '2026-10-30')
  feeding = addFeeding(feeding, { work: 40 }, '2026-10-30')
  feeding = addFeeding(feeding, { chat: -5, work: Number.NaN }, '2026-10-30')
  assert.deepEqual(feeding, { work: 40, days: { '2026-10-30': { chat: 100, work: 40 } } }, '坏数据不记账')
  for (let day = 1; day <= FEED_DAYS + 5; day += 1) feeding = addFeeding(feeding, { work: 1 }, `2026-12-${String(day).padStart(2, '0')}`)
  const dates = Object.keys(feeding.days)
  assert.equal(dates.length, FEED_DAYS)
  assert.equal(dates[0], '2026-12-06', '最早的几天被挤掉')
  assert.equal(feeding.work, 40 + FEED_DAYS + 5, '总数不随日账被挤掉而减少')
})

test('两边同时记账不会丢一笔，也不会被旧快照的保存冲掉', async () => {
  const root = await fresh()
  const store = await new YuchiStore(root).init()
  const stale = store.stateOf()
  await Promise.all([
    store.feed({ chat: 10 }, '2026-10-30'),
    store.feed({ work: 5 }, '2026-10-30'),
    store.save({ relation: { ...stale.relation, turns: 3 } }),
  ])
  const reopened = await new YuchiStore(root).init()
  assert.deepEqual(reopened.stateOf().feeding.days['2026-10-30'], { chat: 10, work: 5 })
  assert.equal(reopened.stateOf().feeding.work, 5)
  assert.equal(reopened.stateOf().relation.turns, 3)
})
