// Client half of the merged experiment handoff. StudioNext must check every
// selected task id/version, match the target by `experiment-set`, and send the
// whole ordered selection rather than the routing id alone.
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import vm from 'node:vm'
import test from 'node:test'

const source = await readFile(new URL('../client.js', import.meta.url), 'utf8')
const start = source.indexOf('    let studioNextOverview = null;')
const end = source.indexOf('    function CapabilityPage(', start)
assert.ok(start >= 0 && end > start, 'StudioNext helpers must sit above CapabilityPage')
const block = source.slice(start, end)

function helpers() {
  return vm.runInNewContext(
    `${block}\n;({ studioNextTargets, studioNextProblem, studioNextSelection, studioNextSelectionKey, studioNextMediaPath })`,
    { Date, Promise },
  )
}

const overview = {
  revision: 11,
  sources: [
    {
      id: 'model-review', name: '模型测评',
      rows: [
        { id: 't1', version: 'v1', type: 'experiment' },
        { id: 't2', version: 'v2', type: 'experiment' },
        { id: 't3', version: 'v3', type: 'running' },
      ],
      actions: [],
    },
    {
      id: 'review-film', name: '测评制片',
      rows: [],
      actions: [{ key: 'produce', label: '创建制片项目', accepts: ['experiment', 'idea', 'experiment-set'] }],
    },
    {
      id: 'other', name: '其他能力',
      rows: [],
      actions: [{ key: 'produce', label: '其他', accepts: ['experiment', 'idea'] }],
    },
  ],
}

function item(overrides = {}) {
  return {
    from: 'model-review', id: 't1', version: 'v1', type: 'experiment-set', title: '三道题一期',
    items: [
      { id: 't1', version: 'v1', media: [{ runId: 'run-1', path: 'a.mp4' }] },
      { id: 't2', version: 'v2', media: [] },
    ],
    labels: { produce: '合并为一期制片' },
    ...overrides,
  }
}

test('a merged selection targets only actions that accept experiment-set', () => {
  const { studioNextTargets } = helpers()
  const targets = studioNextTargets(overview, item())
  assert.equal(targets.map(row => `${row.to}:${row.action.key}`).join(','), 'review-film:produce')
  assert.equal(studioNextTargets(overview, item()).filter(row => row.to === 'other').length, 0)
  assert.equal(studioNextTargets(overview, item({ type: 'unknown' })).length, 0)
})

test('every selected task id and version is checked against the source', () => {
  const { studioNextProblem } = helpers()
  assert.equal(studioNextProblem(overview, item()), '')
  assert.equal(studioNextProblem(overview, item({ items: [] })), '合并制片需选择 1 至 20 道测评。')
  assert.match(studioNextProblem(overview, item({
    items: [{ id: 't1', version: 'v1', media: [] }, { id: 'missing', version: 'v2', media: [] }],
  })), /不在来源能力中/u)
  assert.match(studioNextProblem(overview, item({
    items: [{ id: 't1', version: 'v1', media: [] }, { id: 't2', version: 'old', media: [] }],
  })), /已有更新/u)
  assert.match(studioNextProblem(overview, item({
    items: [{ id: 't1', version: 'v1', media: [] }, { id: 't1', version: 'v1', media: [] }],
  })), /不能重复/u)
  assert.match(studioNextProblem(overview, item({
    items: [{ id: 't3', version: 'v3', media: [] }],
  })), /尚未结束/u)
  // The routing id/version must be the first selected task, not a hidden other one.
  assert.match(studioNextProblem(overview, item({ id: 't2', version: 'v2' })), /第一道测评不一致/u)
  assert.match(studioNextProblem(overview, item({
    items: [{ id: 't1', version: 'v1', media: [{ runId: 'run-1', path: '../escape.mp4' }] }],
  })), /视频选择无效/u)
  assert.match(studioNextProblem(overview, item({
    items: [{ id: 't1', version: 'v1', media: [{ runId: 'run-1', path: '/abs/a.mp4' }] }],
  })), /视频选择无效/u)
  assert.match(studioNextProblem(overview, item({
    items: [{ id: 't1', version: 'v1', media: [{ runId: '', path: 'a.mp4' }] }],
  })), /视频选择无效/u)
  assert.match(studioNextProblem(overview, item({
    items: Array.from({ length: 21 }, (_, index) => ({ id: `t${index}`, version: 'v', media: [] })),
  })), /1 至 20/u)
})

test('the payload carries every ordered task and only the checked recordings', () => {
  const { studioNextSelection, studioNextSelectionKey } = helpers()
  const selected = studioNextSelection({
    items: [
      { id: 't2', version: 'v2', media: [], ignored: 'x' },
      { id: 't1', version: 'v1', media: [{ runId: 'run-1', path: 'a.mp4', bytes: 99, open: 'nope' }] },
    ],
  })
  assert.deepEqual(JSON.parse(JSON.stringify(selected)), [
    { id: 't2', version: 'v2', media: [] },
    { id: 't1', version: 'v1', media: [{ runId: 'run-1', path: 'a.mp4' }] },
  ])
  assert.deepEqual(JSON.parse(JSON.stringify(studioNextSelection({}))), [])
  assert.notEqual(
    studioNextSelectionKey(item()),
    studioNextSelectionKey(item({
      items: [{ id: 't1', version: 'v1', media: [] }, { id: 't2', version: 'v2', media: [] }],
    })),
    'a changed recording selection must change the click-time signature',
  )
  const { studioNextMediaPath } = helpers()
  assert.equal(studioNextMediaPath('clips/run.mp4'), true)
  assert.equal(studioNextMediaPath('../run.mp4'), false)
  assert.equal(studioNextMediaPath('/tmp/run.mp4'), false)
  assert.equal(studioNextMediaPath('C:\\run.mp4'), false)
  assert.equal(studioNextMediaPath('a//b.mp4'), false)
})

test('the handoff sends items, rechecks the snapshot and cannot submit twice', () => {
  // Behavioural wiring that the helper tests above cannot reach.
  assert.match(block, /op: 'handoff'/)
  assert.match(block, /items: payloadItems/)
  assert.match(block, /studioNextSelectionKey\(item\) !== selectionSignature/)
  assert.match(block, /inFlight\.current \|\| done\.current/)
  assert.match(block, /done\.current = true/)
  assert.match(block, /disabled: Boolean\(busy\) \|\| finished/)
  assert.match(block, /const payloadItems = studioNextSelection\(item\)/)
  assert.doesNotMatch(block, /'(model-review|review-film|spoken-video|auto-publish|account-review)'/)
})

test('one merged link still answers every source without repeating the project', () => {
  // Home grouping keeps the first source as the parent; the row's “去向”
  // lookup uses the multi-source helper so the other tasks can find it too.
  assert.match(source, /const studioLinkSources = link =>/)
  assert.match(source, /const studioLinkCovers = \(link, from, id\) =>/)
  assert.match(source, /data\.links\.filter\(link => studioLinkCovers\(link, row\.from, row\.id\)\)/)
  assert.match(source, /const parentKey = studioRowKey\(link\?\.from, link\?\.id\);/)
  assert.doesNotMatch(source, /studioLinkSources\(link\)\.flatMap/u)
})