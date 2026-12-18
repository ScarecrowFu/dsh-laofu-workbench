// The history page's selection bar serves two different exits: a fact report
// and one episode. This exercises the second with the real page component:
// question order, per-model video ticks, empty footage, clearing, and the item
// the host receives. The report controls must stay where they were.
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'
import { find, loadPack, textOf } from './render-harness.mjs'
import { apiFor, questions, tasks } from './preview-data.mjs'

function taskWithVideos() {
  return structuredClone(tasks).map(task => {
    if (task.id === 'task-two') {
      return {
        ...task,
        runs: task.runs.map(run => run.id === 'run-e' ? {
          ...run,
          artifacts: [
            { path: 'recordings/two-e.mp4', bytes: 120, updatedAt: '2026-10-06T02:00:00.000Z' },
            { path: 'unrelated.html', bytes: 40, updatedAt: '2026-10-06T02:00:00.000Z' },
          ],
        } : run),
      }
    }
    if (task.id === 'task-four') {
      return {
        ...task,
        runs: task.runs.map(run => run.id === 'run-b' ? {
          ...run,
          artifacts: [{ path: 'recordings/four-b.webm', bytes: 80, updatedAt: '2026-10-06T02:00:00.000Z' }],
        } : run),
      }
    }
    return task
  })
}

function studioStub() {
  return props => ({
    __el: true, type: 'div', props: { className: 'stub-studio' },
    children: [JSON.stringify(props.item)],
  })
}

async function renderHistory() {
  const list = taskWithVideos()
  const pack = loadPack({ api: apiFor({ tasks: list }) })
  const page = await pack.render('history', { StudioNext: studioStub(), openPacks: () => {} })
  await page.settle()
  return { page, list }
}

const itemOf = page => {
  const node = find(page.tree, { className: 'stub-studio' }).at(-1)
  return node ? JSON.parse(textOf(node)) : null
}

test('the picked order becomes the question order of one episode', async () => {
  const { page, list } = await renderHistory()
  const order = ['task-two', 'task-legacy', 'task-four']
  for (const id of order) {
    const task = list.find(item => item.id === id)
    await page.change({ aria: `选择「${task.question.title}」用于报告` })
  }

  assert.match(page.html, /合并为一期制片/u)
  assert.match(page.html, /这不是测评报告/u)
  assert.match(page.html, /导出测评报告/u, 'the report exit is still available')
  assert.match(page.html, /3 题/u)
  assert.match(page.html, /待补画面/u)

  const item = itemOf(page)
  assert.equal(item.from, 'model-review')
  assert.equal(item.type, 'experiment-set')
  assert.equal(item.id, 'task-two', 'the first picked task supplies the version check')
  assert.equal(item.version, list.find(task => task.id === 'task-two').updatedAt)
  assert.deepEqual(item.items.map(entry => entry.id), order)
  assert.deepEqual(item.items.map(entry => entry.version), order.map(id => list.find(task => task.id === id).updatedAt))
  assert.deepEqual(item.items.map(entry => entry.media), [[], [], []], 'nothing is attached until the user ticks a video')
  assert.deepEqual(item.labels, { produce: '合并为一期制片' })
})

test('videos are ticked per question and model, and clear independently', async () => {
  const { page, list } = await renderHistory()
  const two = list.find(task => task.id === 'task-two')
  const four = list.find(task => task.id === 'task-four')
  const legacy = list.find(task => task.id === 'task-legacy')
  await page.change({ aria: `选择「${two.question.title}」用于报告` })
  await page.change({ aria: `选择「${legacy.question.title}」用于报告` })
  await page.change({ aria: `选择「${four.question.title}」用于报告` })

  // Only the moving picture is offered; the run's HTML is not footage.
  assert.match(page.html, /recordings\/two-e\.mp4/u)
  assert.match(page.html, /recordings\/four-b\.webm/u)
  assert.doesNotMatch(page.html, /unrelated\.html/u)
  assert.match(page.html, /没有已登记的视频产物/u)

  await page.change({ aria: '选择视频 recordings/two-e.mp4' })
  await page.change({ aria: '选择视频 recordings/four-b.webm' })
  let item = itemOf(page)
  assert.deepEqual(item.items.find(entry => entry.id === two.id).media, [{ runId: 'run-e', path: 'recordings/two-e.mp4' }])
  assert.deepEqual(item.items.find(entry => entry.id === four.id).media, [{ runId: 'run-b', path: 'recordings/four-b.webm' }])
  assert.deepEqual(item.items.find(entry => entry.id === legacy.id).media, [])
  assert.match(page.html, /已关联视频 2/u)

  await page.click({ text: '取消视频勾选' })
  item = itemOf(page)
  assert.deepEqual(item.items.map(entry => entry.media), [[], [], []])
  assert.match(page.html, /待补画面/u)
})

test('the footer always offers a produce shortcut and only jumps when asked', async () => {
  const { page, list } = await renderHistory()
  const shortcut = () => find(page.tree, { tag: 'button', text: '准备制片' })[0]
  assert.ok(shortcut(), 'the shortcut exists before anything is picked')
  assert.equal(shortcut().props.disabled, true, 'without a selection there is nothing to prepare')
  assert.equal(shortcut().props['aria-label'], '准备制片：查看合并面板和视频选择')

  const two = list.find(task => task.id === 'task-two')
  await page.change({ aria: `选择「${two.question.title}」用于报告` })
  assert.equal(shortcut().props.disabled, false)
  const before = itemOf(page)

  await page.click({ text: '准备制片' })
  assert.deepEqual(itemOf(page), before, 'the jump never changes the picked set or handoff')
  assert.match(page.html, /data-produce-jump="true"/u)

  // The action that hands off the episode is above the per-question video
  // list, so it is visible as soon as the panel is reached.
  const actionsAt = page.html.indexOf('class="mr-produce-actions"')
  const listAt = page.html.indexOf('class="mr-produce-list"')
  assert.ok(actionsAt >= 0 && listAt > actionsAt, 'the primary action comes before the video list')
  assert.ok(page.html.indexOf('stub-studio') < listAt, 'the host handoff button is visible with the action row')
  assert.match(page.html, /未勾选视频/u)
})

test('the single-task detail keeps the original experiment continuation', async () => {
  const text = await readFile(new URL('../client.js', import.meta.url), 'utf8')
  assert.match(text, /type: 'experiment'[\s\S]{0,160}?labels: \{ produce: '用本次结果制片' \}/u)
})