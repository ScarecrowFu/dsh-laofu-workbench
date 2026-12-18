// Home contract for the seeded studio. The page must report from real rows,
// turn a creation sentence into a saved brief, and keep the heavier panels out
// of the first read without removing any of their existing controls.
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import vm from 'node:vm'
import test from 'node:test'

const source = await readFile(new URL('../client.js', import.meta.url), 'utf8')

function studioSource() {
  const start = source.indexOf('function StudioHome() {')
  const end = source.indexOf('\n    function PacksPage() {', start)
  assert.ok(start >= 0 && end > start)
  return source.slice(start, end)
}

function homeHelpers() {
  const start = source.indexOf('    // --- studio home helpers ---')
  const end = source.indexOf('    // --- studio home helpers end ---', start)
  assert.ok(start >= 0 && end > start)
  return vm.runInNewContext(`${source.slice(start, end)}
    ;({ studioIntentOf, studioPublishIntent, studioCreationIntent, studioHomeBriefing,
        studioWorkGroups, studioNextStep, studioStageOf, studioBriefTitle })`, {})
}

test('the home leads with today, real decisions and a one-sentence report', () => {
  const studio = studioSource()
  for (const label of ['今日工作室', '待你决定', '最近继续', '按最新记录排序', '下一步：', '复盘选题机会', '后台进度']) {
    assert.ok(studio.includes(label), label)
  }
  assert.match(studio, /studioHomeBriefing\(\{/)
  assert.match(studio, /data\.pendingHandoffs\?\.length/)
  assert.match(studio, /attentionRows/)
  assert.match(studio, /runningRows/)
  assert.match(studio, /opportunityRows/)
  // The old engineering-first blocks no longer own the top of the page.
  assert.ok(!studio.includes("h('h1', null, data.profile.name ? data.profile.name + '，今天想做什么？'"))
  assert.match(studio, /studio-hero/)
  assert.match(studio, /studio-focus/)
})

test('the creation sentence is saved as a brief instead of entering distribution', () => {
  const helpers = homeHelpers()
  const news = '今天 deepseek-v4.1 flash 发布了 1214版本，我需要做一期视频'
  assert.equal(helpers.studioPublishIntent(news), false)
  assert.equal(helpers.studioCreationIntent(news), true)
  assert.equal(helpers.studioIntentOf(news), 'create')
  assert.equal(helpers.studioIntentOf('把成片发到抖音'), 'publish')
  assert.equal(helpers.studioIntentOf('只发抖音'), 'publish')
  assert.equal(helpers.studioIntentOf('把《一条成片》发到抖音和B站，明晚19:45'), 'publish')
  assert.equal(helpers.studioIntentOf('复盘上周'), 'review')
  assert.equal(helpers.studioIntentOf('找选题'), 'signal')
  assert.equal(helpers.studioIntentOf('开始测评'), 'experiment')
  assert.equal(helpers.studioIntentOf('随便记一句话'), 'idea')
  assert.equal(helpers.studioBriefTitle('  一条   想法  '), '一条 想法')

  const studio = studioSource()
  assert.match(studio, /if \(intent === 'publish'\)/)
  assert.match(studio, /if \(intent === 'create'\) return void startCreation\(text\)/)
  assert.match(studio, /op: 'brief', title/)
  assert.match(studio, /创作流程/)
  assert.match(studio, /加入待写稿/)
  assert.match(studio, /启用创作工具/)
  assert.match(studio, /继续本地编辑/)
  assert.match(studio, /没有能力包也能先保存/)
  assert.match(studio, /发布前另行确认/)
})

test('the briefing is one sentence and follows the real priority order', () => {
  const { studioHomeBriefing } = homeHelpers()
  const first = studioHomeBriefing({
    pending: 2, attention: [{ title: '待定' }], running: 3, recent: { title: '旧作品', next: '继续' }, ideas: 5, packs: 2,
  })
  assert.match(first, /2 条交接/)
  assert.ok(!first.includes('\n'), 'the daily report stays one sentence')
  assert.match(studioHomeBriefing({ attention: [{ title: '一条', status: '待处理' }], ideas: 2 }), /1 件需要你决定/)
  assert.match(studioHomeBriefing({ plan: { title: '周计划', step: '核对' }, ideas: 2 }), /周计划/)
  assert.match(studioHomeBriefing({ running: 2, recent: { title: '一期', next: '写稿' } }), /后台推进/)
  assert.match(studioHomeBriefing({ recent: { title: '一期', next: '写稿' } }), /最近在继续「一期」，下一步：写稿/)
  assert.match(studioHomeBriefing({ ideas: 3 }), /3 条灵感/)
  assert.match(studioHomeBriefing({ packs: 1 }), /已就绪/)
  assert.match(studioHomeBriefing({}), /先记一条灵感/)
})

test('works are grouped by recorded handoffs and sorted by the latest child', () => {
  const { studioWorkGroups, studioStageOf } = homeHelpers()
  const items = [
    { from: 'studio', id: 'a', title: 'A', type: 'idea', updatedAt: '2026-01-01T00:00:00.000Z' },
    { from: 'write', id: 'a1', title: 'A 的稿', type: 'project', updatedAt: '2026-03-01T00:00:00.000Z' },
    { from: 'studio', id: 'b', title: 'B', type: 'idea', updatedAt: '2026-02-01T00:00:00.000Z' },
    { from: 'write', id: 'b1', title: 'B 的稿', type: 'project', updatedAt: '2026-02-15T00:00:00.000Z' },
    { from: 'studio', id: 'c', title: 'C', type: 'idea', updatedAt: '2026-02-20T00:00:00.000Z' },
  ]
  const links = [
    { from: 'studio', id: 'a', to: 'write', result: { id: 'a1' } },
    { from: 'studio', id: 'b', to: 'write', result: { id: 'b1' } },
  ]
  const groups = studioWorkGroups(items, links)
  assert.deepEqual(groups.map(group => group.root.id), ['a', 'c', 'b'], 'A wins because its child is newest')
  assert.equal(groups[0].latest.row.id, 'a1')
  assert.equal(groups[0].latest.at, Date.parse('2026-03-01T00:00:00.000Z'))
  assert.equal(studioStageOf(groups[0].latest.row), '项目')
  assert.equal(studioStageOf({ type: 'script' }), '稿件')
  assert.equal(studioStageOf({ type: 'video' }), '成片')
})

test('next steps prefer the loaded writing handoff and stay local without a pack', () => {
  const { studioNextStep } = homeHelpers()
  const safeActions = [
    { to: 'film', action: 'produce', label: '创建制片项目', accepts: ['idea'] },
    { to: 'write', action: 'write', label: '加入待写稿', accepts: ['idea'] },
    { to: 'publish', action: 'prepare', label: '准备发布', accepts: ['video'] },
  ]
  const ideaStep = studioNextStep({ type: 'idea' }, safeActions)
  assert.equal(ideaStep.kind, 'handoff')
  assert.equal(ideaStep.label, '加入待写稿')
  assert.equal(ideaStep.action.to, 'write')
  assert.equal(studioNextStep({ type: 'video' }, safeActions).label, '准备发布')
  assert.equal(studioNextStep({ type: 'idea' }, []).kind, 'edit')
  assert.equal(studioNextStep({ type: 'idea' }, [{ to: 'film', action: 'produce', label: '创建制片项目', accepts: ['idea'] }]).label, '补充资料', 'production never becomes the default next step for an idea')
  assert.equal(studioNextStep({ type: 'script', from: 'studio' }, []).label, '继续编辑稿件')
  assert.equal(studioNextStep({ type: 'experiment' }, []).label, '查看测评')
})

test('the library, manuscript entry and secondary panels keep their call points', () => {
  const studio = studioSource()
  assert.ok(studio.includes('h(StudioLibrary,{data,mutate,open,change})'))
  assert.ok(studio.includes('h(StudioScriptEntry,{row,data,mutate,open})'))
  assert.ok(studio.includes('h(StudioScriptEntry,{row:null,data,mutate,open})'))
  assert.match(studio, /id: 'studio-script-entry'/)
  assert.match(studio, /id: 'studio-script-row-' \+ row\.id/)
  // The heavier surfaces are present, but behind native, keyboard-friendly
  // disclosure instead of owning the first screen.
  for (const label of ["'偏好'", "'后台计划'", "'工具'", 'studio-secondary']) {
    assert.ok(studio.includes(label), label)
  }
  // Existing search, filters, injection and independent DSH conversation stay.
  assert.match(studio, /type: 'search'/)
  assert.match(studio, /Object\.keys\(tabs\)/)
  assert.match(studio, /'待处理'/)
  assert.match(studio, /'归档'/)
  assert.match(studio, /打开 DSH 对话/)
  assert.match(studio, /showConversation\(\)/)
})

test('the new home has restrained, narrow-screen and keyboard-friendly CSS', () => {
  const css = source.match(/const css = `([\s\S]*?)`;/u)?.[1]
  assert.ok(css)
  for (const selector of ['.studio-hero', '.studio-focus', '.studio-panel', '.studio-flow', '.studio-secondary', '.studio-script-slot', '.studio-stage']) {
    assert.ok(css.includes(selector), selector)
  }
  assert.match(css, /@media\(max-width:640px\)/)
  assert.match(css, /\.studio-secondary > summary/)
})