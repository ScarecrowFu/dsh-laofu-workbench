import assert from 'node:assert/strict'
import test from 'node:test'
import { loadPack } from './render-harness.mjs'
import { apiFor, questions, tasks } from './preview-data.mjs'

const reportJson = value => JSON.stringify(value)

test('the history page reports the selected experiment as {id,title,status} and follows a switch', async () => {
  const reports = []
  const pack = loadPack({ api: apiFor({}) })
  const page = await pack.render('history', { onWorkItemChange: item => reports.push(item) })
  await page.settle()

  assert.ok(reports.length >= 1, 'the page reports once it knows its selection')
  assert.equal(reports.at(-1), null, 'no selection means tool scope, not a bare id')
  assert.ok(reports.every(item => item === null || (item.id && item.title)), 'a report never uses an id as a title')

  const first = tasks.find(task => task.id === 'task-two')
  await page.click({ className: 'mr-hrow', text: questions[1].title })
  await page.settle()
  assert.equal(reportJson(reports.at(-1)), reportJson({ id: first.id, title: first.question.title, status: '已完成' }))

  const second = tasks.find(task => task.id === 'task-four')
  await page.click({ text: '← 返回历史任务' })
  await page.settle()
  await page.click({ className: 'mr-hrow', text: questions[0].title })
  await page.settle()
  assert.equal(reportJson(reports.at(-1)), reportJson({ id: second.id, title: second.question.title, status: '失败' }),
    'choosing another experiment moves the work association with it')
})

test('a studio handoff is resolved by the page report, never by its bare id', async () => {
  const reports = []
  const pack = loadPack({ api: apiFor({}) })
  const page = await pack.render('history', { studioItem: 'task-two', onWorkItemChange: item => reports.push(item) })
  await page.settle()

  const task = tasks.find(row => row.id === 'task-two')
  assert.equal(reportJson(reports.at(-1)), reportJson({ id: task.id, title: task.question.title, status: '已完成' }))
  assert.ok(reports.every(item => item === null || item.title !== 'task-two'), 'the handoff id is never rendered as a title')
})