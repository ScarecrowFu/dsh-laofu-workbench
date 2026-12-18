// M3 UI contract: the new studio panels are real parts of the shipped client,
// not only server-side helpers. Real browser evidence lives in
// .tooling/handoff-m3.md; this keeps the wiring from silently disappearing.
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import vm from 'node:vm'
import test from 'node:test'

const source = await readFile(new URL('../client.js', import.meta.url), 'utf8')

test('StudioHome routes AI planning through the cost quote and single-use authorization', () => {
  const start = source.indexOf('function StudioHome() {')
  const end = source.indexOf('\n    function PacksPage() {', start)
  assert.ok(start >= 0 && end > start)
  const studio = source.slice(start, end)
  assert.match(studio, /op: 'cost-quote'/)
  assert.match(studio, /op: 'cost-authorize'/)
  assert.match(studio, /packOperation\('studioSuggest', \{[\s\S]*?planId: cost\.id[\s\S]*?authorizationId: authorized\.authorization\.id/u)
  assert.doesNotMatch(studio, /await packOperation\('studioSuggest', \{ prompt, includeTitles \}\)/, 'the old unconfirmed AI call is gone')
  assert.match(studio, /确认本次 AI 策划的范围与费用/)
  assert.match(studio, /模型路由与计费方/)
  assert.match(studio, /消耗边界（模拟）/)
  assert.match(studio, /不连接支付、不扣费/)
  assert.match(studio, /这次授权覆盖什么、不覆盖什么/)
  assert.match(studio, /未真实扣费/)
  assert.match(studio, /单次授权上限/)
  assert.match(studio, /重新确认费用/)
  // The quoted route/model/billing party, estimates and cap are all rendered.
  assert.match(studio, /cost\.route\.billingParty/)
  assert.match(studio, /cost\.estimate\.creditsMax/)
  assert.match(studio, /cost\.scope\.preferenceSources/)
})

test('preference layers, plan editor and plan actions are wired into the studio page', () => {
  const start = source.indexOf('function StudioHome() {')
  const end = source.indexOf('\n    function PacksPage() {', start)
  const studio = source.slice(start, end)
  for (const label of ['偏好分层', '编辑通用偏好', '＋ 平台偏好', '＋ 系列偏好', '撤销通用偏好', '常用平台']) assert.ok(studio.includes(label), label)
  assert.match(studio, /优先级：本次指令 > 已确认平台稿 > 系列设置 > 平台设置 > 通用偏好/)
  assert.match(studio, /历史观察和过往链接不会自动成为规则/)
  assert.match(studio, /op: 'preference'/)
  assert.match(studio, /remove: true/)

  for (const op of ['plan-create', 'plan-pause', 'plan-resume', 'plan-retry-step', 'plan-cancel', 'plan-remove']) assert.ok(studio.includes(`'${op}'`), op)
  for (const label of ['后台计划', '立即检查到期步骤', '＋ 一周计划', '＋ 跨阶段计划', '继续计划', '已核对，重试此步', '取消计划', '移除']) assert.ok(studio.includes(label), label)
  assert.match(studio, /packApi\('lwbPacks'\)\('studioPlanTick'\)/)
  assert.match(studio, /不自动发布、不上传、不调用模型、不扣费/)
  assert.match(studio, /只能执行检查、提醒和本地准备交接/)
  assert.match(studio, /本地准备交接/)
  assert.match(studio, /safeHandoffActions/)
  assert.match(studio, /date-time|datetime-local/)
  // No control may offer a publish/upload action from a plan step.
  assert.doesNotMatch(studio, /action: 'submit'|op: 'publish'|op: 'upload'/)
})

test('the new studio panels have product CSS and do not depend on unseen classes', () => {
  const css = source.match(/const css = `([\s\S]*?)`;/u)?.[1]
  assert.ok(css)
  for (const selector of ['.studio-cost-grid', '.studio-pref-layer', '.studio-plan', '.studio-plan-step', '.studio-context-grid', '.studio-plan-editor-step']) {
    assert.ok(css.includes(selector), selector)
  }
})

test('the pure studio display helpers behave as labelled', () => {
  const start = source.indexOf('    const STUDIO_PREF_FIELDS = [')
  const end = source.indexOf('    function StudioHome() {', start)
  assert.ok(start >= 0 && end > start)
  const helpers = vm.runInNewContext(`${source.slice(start, end)}\n;({ studioPrefSummary, studioRequirementLabel, studioPlatformName, studioDueLabel })`, {})
  assert.equal(helpers.studioPrefSummary({ audience: '咖啡爱好者', platforms: ['douyin', 'bilibili'] }), '目标观众：咖啡爱好者 · 常用平台：抖音、哔哩哔哩')
  assert.equal(helpers.studioPrefSummary({}), '')
  assert.equal(helpers.studioRequirementLabel('login:lwb'), 'LWB 账号已登录')
  assert.equal(helpers.studioRequirementLabel('budget:5'), '模拟预算 ≥ 5 点')
  assert.equal(helpers.studioRequirementLabel('service:spoken-video'), '服务 spoken-video 已加载')
  assert.equal(helpers.studioPlatformName('xiaohongshu'), '小红书')
  assert.equal(helpers.studioDueLabel('not-a-date'), '未设时间')
  assert.match(helpers.studioDueLabel('2026-12-18T09:30:00.000Z'), /12\/18|12月18|18日/)
})
