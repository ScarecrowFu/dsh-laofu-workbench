// StudioNext is the host-wide continuation strip professional pages embed.
// These checks keep its contract intact: it discovers targets from the studio
// overview instead of naming packs, refuses a stale id/version, and routes to
// the target menu the handoff reports.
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
    `${block}\n;({ studioNextTargets, studioNextProblem })`,
    { Date, Promise },
  )
}

const overview = {
  revision: 7,
  sources: [
    {
      id: 'model-review', name: '模型测评',
      rows: [{ id: 'task-1', version: '2026-12-18T01:00:00.000Z', type: 'experiment' }],
      actions: [],
    },
    {
      id: 'review-film', name: '测评制片',
      rows: [],
      actions: [{ key: 'produce', label: '创建制片项目', accepts: ['experiment', 'idea'] }],
    },
    {
      id: 'spoken-video', name: '口播创作',
      rows: [{ id: 'project-1', version: 4, type: 'video' }],
      actions: [{ key: 'write', label: '加入待写稿', accepts: ['idea'] }],
    },
    {
      id: 'auto-publish', name: '多平台自动发布',
      rows: [],
      actions: [{ key: 'prepare', label: '准备发布', accepts: ['video'] }],
    },
  ],
}

test('targets come from loaded actions that accept the item type', () => {
  const { studioNextTargets } = helpers()
  const keys = item => studioNextTargets(overview, item).map(row => `${row.to}:${row.action.key}`).join(',')
  assert.equal(keys({ type: 'experiment' }), 'review-film:produce')
  assert.equal(keys({ type: 'video' }), 'auto-publish:prepare')

  // An idea can go to two loaded packs; the page's preference only orders
  // them, so the action it names is still the first thing in reach.
  assert.equal(keys({ type: 'idea' }), 'review-film:produce,spoken-video:write')
  assert.equal(keys({ type: 'idea', prefer: ['write'] }), 'spoken-video:write,review-film:produce')

  assert.equal(keys({ type: 'unknown' }), '')
  assert.equal(studioNextTargets(null, { type: 'idea' }).length, 0)
})

test('a stale or differently typed version is refused before any handoff', () => {
  const { studioNextProblem } = helpers()
  const valid = { from: 'model-review', id: 'task-1', version: '2026-12-18T01:00:00.000Z', type: 'experiment' }
  assert.equal(studioNextProblem(overview, valid), '')
  assert.match(studioNextProblem(overview, { ...valid, version: 'older' }), /已有更新/u)
  assert.match(studioNextProblem(overview, { ...valid, type: 'video' }), /当前类型/u)
  assert.match(studioNextProblem(overview, { ...valid, id: 'missing' }), /不在来源能力中/u)
  assert.match(studioNextProblem(overview, { ...valid, source: 'model-review', from: 'unloaded' }), /不在来源能力中|尚未加载/u)
  assert.match(studioNextProblem(overview, { from: 'model-review', id: 'task-1', type: 'experiment' }), /缺少来源、版本或类型/u)
  assert.match(studioNextProblem({ sources: [{ id: 'model-review', error: '读取失败', rows: [] }] }, valid), /读取失败/u)
})

test('the host wires StudioNext and openStudio into every capability page', () => {
  assert.match(block, /op: 'handoff'/)
  assert.match(block, /from: item\.from, id: item\.id, version: item\.version/)
  assert.match(block, /to: target\.to, action: target\.action\.key/)
  assert.match(block, /String\(row\.version\) !== String\(item\.version\)/)
  assert.match(block, /capabilityRoute\(target\.to, result\.menu\)/)
  assert.match(block, /readStudioNextOverview\(true\)/)
  // No target pack is named here: the page supplies the source, the studio
  // overview supplies every target.
  assert.doesNotMatch(block, /'(model-review|review-film|spoken-video|auto-publish|account-review)'/)
  assert.doesNotMatch(block, /op: '(publish|upload|submit)'/)

  const capability = source.slice(end, source.indexOf('    function MobileNavToggle()', end))
  assert.match(capability, /StudioNext,/)
  assert.match(capability, /openStudio: \(\) => navTo\('studio'\)/)
})