import assert from 'node:assert/strict'
import test from 'node:test'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import {
  BRIEF_CHARS, RUNS_SHOWN, appendRunLine, backfill, briefText, countRuns, ensureNotes, listOutputs, notesStamp, parseNotes, runLine, writeNotes,
} from '../worklog.mjs'

async function workspace(t) {
  const dir = await realpathTemp()
  t.after(() => rm(dir, { recursive: true, force: true }))
  return dir
}

async function realpathTemp() {
  const made = await mkdtemp(join(tmpdir(), 'yuchi-worklog-'))
  const { realpath } = await import('node:fs/promises')
  return realpath(made)
}

test('runs.md 一行写清时间、来源、结果、花费与它说的第一句', () => {
  const line = runLine({
    at: '2026-10-30T02:10:29.142Z', trigger: 'schedule', status: 'done', tokens: 961_783,
    summary: '发了第 3 期，标题定了。\n第二行不进这一行。',
  })
  assert.match(line, /^\- \d{4}-\d{2}-\d{2} \d{2}:\d{2} · 定时 · 完成 · 96\.2 万 token · 发了第 3 期，标题定了。$/)
})

test('失败那次把原因写在行上，因为「没做成」本身不说明任何事', () => {
  const line = runLine({ at: '2026-10-30T02:10:29.142Z', trigger: 'manual', status: 'failed', error: 'stream idle timeout after 90000ms', summary: '中途出错：…' })
  assert.match(line, /手动 · 没做成/)
  assert.match(line, /stream idle timeout/)
})

test('被叫停与工作台关掉，是两种不同的结尾，都要能认出来', () => {
  assert.match(runLine({ at: '2026-10-30T02:10:29.142Z', status: 'cancelled' }), /你叫停了/)
  assert.match(runLine({ at: '2026-10-30T02:10:29.142Z', status: 'interrupted' }), /中断了/)
})

test('笔记分成「当前状态」和「流水」，没有标题的整篇当状态', () => {
  const split = parseNotes('## 当前状态\n- 做到第 3 期\n- 下一步拍第 4 期\n\n## 流水\n- 10-29 发了第 2 期\n- 10-30 发了第 3 期')
  assert.deepEqual(split.state, ['- 做到第 3 期', '- 下一步拍第 4 期'])
  assert.deepEqual(split.log, ['- 10-29 发了第 2 期', '- 10-30 发了第 3 期'])
  assert.deepEqual(parseNotes('- 只有一句状态').state, ['- 只有一句状态'])
})

test('注入块把最近几次、她的状态和上次的失败摆在一起', () => {
  const brief = briefText({
    runs: ['- 2026-10-28 21:00 · 定时 · 完成 · 1.2 万 token · 发了第 2 期', '- 2026-10-29 21:00 · 定时 · 完成 · 1.1 万 token · 发了第 3 期'],
    notes: '## 当前状态\n- 第 4 期选题还没定\n## 流水\n- 10-29 发了第 3 期',
    last: { status: 'failed', error: 'stream idle timeout' },
  })
  assert.match(brief, /这件事之前做到哪/)
  assert.match(brief, /最近 2 次运行/)
  assert.match(brief, /发了第 3 期/)
  assert.match(brief, /上次的结尾/)
  assert.match(brief, /stream idle timeout/)
  assert.match(brief, /第 4 期选题还没定/)
  assert.ok(brief.indexOf('上次的结尾') < brief.indexOf('你自己的工作笔记'), '失败要排在笔记前面')
})

test('上次做成了就不提失败，也不编造上一次', () => {
  const brief = briefText({ runs: ['- 2026-10-29 21:00 · 定时 · 完成 · 发了第 3 期'], last: { status: 'done' } })
  assert.doesNotMatch(brief, /上次的结尾/)
  assert.match(brief, /上次运行：/)
})

test('第一次运行还没有记录，就不给空壳', () => {
  assert.equal(briefText({ runs: [], notes: '', last: null }), '')
})

test('记录再多也不越预算，砍的是最旧的那些', () => {
  const runs = Array.from({ length: 40 }, (_, index) => `- 2026-09-${String(index + 1).padStart(2, '0')} 21:00 · 定时 · 完成 · ${'很长的汇报'.repeat(20)}`)
  const notes = `## 当前状态\n${Array.from({ length: 60 }, (_, index) => `- 状态 ${index}`).join('\n')}`
  const brief = briefText({ runs, notes })
  assert.ok(brief.length <= BRIEF_CHARS, `brief 超了预算：${brief.length}`)
  assert.match(brief, /状态 59/, '最新的状态要留下')
  assert.ok(runs.filter((line) => brief.includes(line)).length <= RUNS_SHOWN, '只给最近几次')
})

test('写账：第一行带标题，第二行不再重复标题', async t => {
  const dir = await workspace(t)
  await appendRunLine(dir, '- 第一行')
  await appendRunLine(dir, '- 第二行')
  const text = await readFile(join(dir, 'runs.md'), 'utf8')
  assert.equal(text.match(/# 运行记录/gu).length, 1)
  assert.equal(text.split('\n').filter((line) => line.startsWith('- ')).length, 2)
})

test('老任务：从 task.json 的历史补出 runs.md，已有文件不覆盖', async t => {
  const dir = await workspace(t)
  const runs = [{ at: '2026-10-28T13:00:00Z', trigger: 'schedule', status: 'done', summary: '回了 3 条评论' }]
  assert.equal(await backfill(dir, runs), true)
  assert.match(await readFile(join(dir, 'runs.md'), 'utf8'), /回了 3 条评论/)
  assert.equal(await backfill(dir, runs), false, '第二次是空操作')
})

test('笔记骨架只建一次，她不写内容也不覆盖', async t => {
  const dir = await workspace(t)
  assert.equal(await ensureNotes(dir), true)
  await writeFile(join(dir, 'notes.md'), '## 当前状态\n- 我改过了\n')
  const stamp = await notesStamp(dir)
  assert.equal(await ensureNotes(dir), false)
  assert.equal(await notesStamp(dir), stamp)
  assert.match(await readFile(join(dir, 'notes.md'), 'utf8'), /我改过了/)
})

test('页面上改笔记就是改下一轮读到的内容；清空会回到骨架而不是零字节', async t => {
  const dir = await workspace(t)
  await ensureNotes(dir)
  assert.match(await writeNotes(dir, '## 当前状态\n- 主人改的\n'), /主人改的/)
  const emptied = await writeNotes(dir, '   ')
  assert.match(emptied, /## 当前状态/, 'an emptied note keeps the two headings')
  assert.match(emptied, /## 流水/)
})

test('数得出一条账里跑过几次：删任务时要跟着一起没的就是这个数', async t => {
  const dir = await workspace(t)
  assert.equal(await countRuns(dir), 0, '还没跑过就是零')
  await appendRunLine(dir, '- 第一次')
  await appendRunLine(dir, '- 第二次')
  assert.equal(await countRuns(dir), 2)
})

test('产出：只数这次之后动过的文件，鱼缸自己的账不算', async t => {
  const root = await workspace(t)
  const { mkdir, utimes } = await import('node:fs/promises')
  const report = join(root, 'bili-review/2026-10-30/bili-review.html')
  await mkdir(join(root, 'bili-review/2026-10-30'), { recursive: true })
  await mkdir(join(root, 'fish/b75/tasks/t1'), { recursive: true })
  await mkdir(join(root, 'memory'), { recursive: true })
  await writeFile(report, '<h1>日报</h1>')
  // The pond's own bookkeeping changes on every run and is not an output.
  await writeFile(join(root, 'fish/b75/tasks/t1/notes.md'), '## 当前状态\n')
  await writeFile(join(root, 'memory/2026-10-30.md'), '- 一句日记\n')
  await writeFile(join(root, 'fish/b75/MEMORY.md'), '旧的\n')
  // A file from before this run is not something this run made.
  const earlier = join(root, 'yesterday.md')
  await writeFile(earlier, '昨天的\n')
  const past = new Date(Date.now() - 3_600_000)
  await utimes(earlier, past, past)

  const found = await listOutputs(root, Date.now() - 60_000)
  assert.deepEqual(found.map((item) => item.path), ['bili-review/2026-10-30/bili-review.html'])
  assert.equal(found[0].bytes, Buffer.byteLength('<h1>日报</h1>'))
  // The script that built the report is newer than the report; the report still
  // comes first, because it is the thing the run was for.
  await writeFile(join(root, 'build_report.py'), 'print(1)')
  const ranked = await listOutputs(root, Date.now() - 60_000)
  assert.deepEqual(ranked.map((item) => item.path), ['bili-review/2026-10-30/bili-review.html', 'build_report.py'])
  // Newest first, and bounded.
  await writeFile(join(root, 'second.txt'), 'second')
  const both = await listOutputs(root, Date.now() - 60_000, { limit: 1 })
  assert.equal(both.length, 1)
  assert.equal(both[0].path, 'second.txt')
})
