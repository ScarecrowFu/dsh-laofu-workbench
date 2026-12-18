// The history page must offer only footage the film engine can cut, and must
// never rebuild a checked episode from a refreshed version or a smaller subset.
// The report exit stays independent of the produce handoff.
import assert from 'node:assert/strict'
import test from 'node:test'
import { find, loadPack, textOf } from './render-harness.mjs'
import { apiFor, tasks } from './preview-data.mjs'

function studioStub() {
  return props => ({
    __el: true, type: 'div', props: { className: 'stub-studio' },
    children: [JSON.stringify(props.item)],
  })
}

const itemOf = page => {
  const node = find(page.tree, { className: 'stub-studio' }).at(-1)
  return node ? JSON.parse(textOf(node)) : null
}

async function renderHistory(list) {
  const pack = loadPack({ api: apiFor({ tasks: list }) })
  const page = await pack.render('history', { StudioNext: studioStub(), openPacks: () => {} })
  await page.settle()
  return page
}

const taskOf = (list, id) => list.find(task => task.id === id)

test('AVI and other unsupported containers are not offered as footage', async () => {
  const list = structuredClone(tasks)
  const two = taskOf(list, 'task-two')
  two.runs = two.runs.map(run => run.id !== 'run-e' ? run : {
    ...run,
    artifacts: [
      'recordings/clip.mp4', 'recordings/clip.m4v', 'recordings/clip.mov',
      'recordings/clip.webm', 'recordings/clip.mkv',
      'recordings/clip.avi', 'recordings/clip.ogv', 'recordings/clip.mpeg', 'recordings/clip.mpg',
    ].map((path, index) => ({ path, bytes: 10 + index, updatedAt: '2026-10-06T02:00:00.000Z' })),
  })
  const page = await renderHistory(list)
  await page.change({ aria: `选择「${two.question.title}」用于报告` })

  for (const path of ['clip.mp4', 'clip.m4v', 'clip.mov', 'clip.webm', 'clip.mkv']) {
    assert.match(page.html, new RegExp(path.replace('.', '\\.'), 'u'), path)
  }
  for (const path of ['clip.avi', 'clip.ogv', 'clip.mpeg', 'clip.mpg']) {
    assert.doesNotMatch(page.html, new RegExp(path.replace('.', '\\.'), 'u'), path)
  }

  await page.change({ aria: '选择视频 recordings/clip.m4v' })
  const item = itemOf(page)
  assert.deepEqual(item.items[0].media, [{ runId: 'run-e', path: 'recordings/clip.m4v' }])
})

test('an updated tick pauses produce but the report still works', async () => {
  const list = structuredClone(tasks)
  const page = await renderHistory(list)
  const two = taskOf(list, 'task-two')
  const four = taskOf(list, 'task-four')
  await page.change({ aria: `选择「${two.question.title}」用于报告` })
  await page.change({ aria: `选择「${four.question.title}」用于报告` })
  assert.ok(itemOf(page), 'the handoff exists while every tick still matches')

  const index = list.findIndex(task => task.id === two.id)
  list[index] = { ...list[index], updatedAt: new Date(Date.now() + 60_000).toISOString() }
  await page.click({ text: '刷新' })
  await page.settle()

  assert.equal(itemOf(page), null, 'no handoff is built from the updated version')
  assert.match(page.html, /请重新勾选/u)
  assert.match(page.html, /测评报告不受影响/u)
  assert.match(page.html, /导出测评报告/u)

  await page.click({ text: '导出测评报告' })
  assert.match(page.html, /已生成 2 道题/u, 'the report exit is still usable')
})

test('a partially disappeared tick does not become a smaller episode', async () => {
  const list = structuredClone(tasks)
  const page = await renderHistory(list)
  const two = taskOf(list, 'task-two')
  const four = taskOf(list, 'task-four')
  await page.change({ aria: `选择「${two.question.title}」用于报告` })
  await page.change({ aria: `选择「${four.question.title}」用于报告` })
  assert.ok(itemOf(page))

  const index = list.findIndex(task => task.id === four.id)
  list.splice(index, 1)
  await page.click({ text: '刷新' })
  await page.settle()

  assert.equal(itemOf(page), null, 'the remaining subset is not handed off')
  assert.doesNotMatch(page.html, /stub-studio/u)
  assert.match(page.html, /请重新勾选/u)
  assert.match(page.html, /不在当前列表/u)
  assert.match(page.html, /测评报告不受影响/u)
})