// M3 long-lived preference layers: general / platform / series are editable
// and revocable; priority is 本次指令 > 已确认平台稿 > 系列设置 > 平台设置 >
// 通用偏好. One-off instructions and history observations never become rules.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Studio } from '../studio.mjs'
import { resolveStudioPreferences, normalizePreferences } from '../studio-preferences.mjs'

const T0 = Date.parse('2026-12-18T09:00:00+08:00')
const ROUTE = { provider: 'lwb', model: 'deepseek-v4.1-flash', state: 'ready' }

async function setup(t) {
  const root = await mkdtemp(join(tmpdir(), 'studio-m3-pref-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const clock = { ms: T0 }
  const studio = new Studio(root, { now: () => clock.ms, bootId: 'boot-pref', route: async () => ROUTE })
  return { root, studio, clock }
}

const state = {
  profile: { name: '老傅', audience: '通用观众', style: '通用风格' },
  preferences: {
    general: { tone: '通用语气', avoid: '通用避免' },
    platforms: { douyin: { audience: '抖音观众', tone: '抖音语气' } },
    series: { 咖啡: { audience: '咖啡观众', style: '系列风格' } },
  },
  briefs: [{ id: 'history', title: '历史标题', series: '咖啡', note: '历史备注' }],
  links: [{ key: 'k', from: 'studio', id: 'history' }],
}

test('the merged layer order is instruction > confirmed draft > series > platform > general, with per-field sources', () => {
  const base = resolveStudioPreferences(state, {})
  assert.equal(base.values.audience, '通用观众')
  assert.equal(base.values.style, '通用风格')
  assert.equal(base.values.tone, '通用语气')
  assert.equal(base.values.avoid, '通用避免')
  assert.equal(base.sources.audience.label, '通用偏好')
  assert.equal(base.values.title, undefined, 'history briefs are not a preference source')

  const platform = resolveStudioPreferences(state, { platform: 'douyin' })
  assert.equal(platform.values.audience, '抖音观众')
  assert.equal(platform.values.tone, '抖音语气')
  assert.equal(platform.sources.audience.label, '平台设置')
  assert.equal(platform.values.style, '通用风格')

  const series = resolveStudioPreferences(state, { platform: 'douyin', series: '咖啡' })
  assert.equal(series.values.audience, '咖啡观众')
  assert.equal(series.values.style, '系列风格')
  assert.equal(series.sources.audience.label, '系列设置')
  assert.equal(series.values.tone, '抖音语气', 'a series layer without tone falls through to the platform layer')

  const draft = resolveStudioPreferences(state, {
    platform: 'douyin', series: '咖啡',
    confirmedDraft: { audience: '稿件观众', title: '已确认的标题', tags: ['咖啡'] },
  })
  assert.equal(draft.values.audience, '稿件观众')
  assert.equal(draft.values.title, '已确认的标题')
  assert.equal(draft.values.tags[0], '咖啡')
  assert.equal(draft.sources.audience.label, '已确认平台稿')
  assert.equal(draft.sources.title.label, '已确认平台稿')
  assert.equal(draft.values.style, '系列风格', 'fields absent from the draft fall through')

  const once = resolveStudioPreferences(state, {
    platform: 'douyin', series: '咖啡',
    confirmedDraft: { audience: '稿件观众' },
    once: { audience: '本次观众', tone: '本次语气' },
  })
  assert.equal(once.values.audience, '本次观众')
  assert.equal(once.sources.audience.label, '本次指令')
  assert.equal(once.values.tone, '本次语气')
  assert.equal(once.values.avoid, '通用避免')
  // Unknown extra keys are only allowed on a confirmed draft, not on a one-off.
  const smuggled = resolveStudioPreferences(state, { once: { title: '不应进入', arbitrary: 'x' } })
  assert.equal(smuggled.values.title, undefined)
  assert.equal(smuggled.values.arbitrary, undefined)
})

test('one-off instructions and history observations never change saved layers', async t => {
  const { studio, clock } = await setup(t)
  await studio.change({ op: 'profile', revision: 0, name: '老傅', audience: '通用观众', style: '通用风格' })
  let revision = (await studio.read()).revision
  await studio.change({ op: 'preference', revision, scope: 'general', values: { tone: '冷静' } })
  revision = (await studio.read()).revision
  await studio.change({ op: 'preference', revision, scope: 'series', key: '咖啡', values: { style: '口语实验开头' } })
  revision = (await studio.read()).revision
  await studio.change({ op: 'brief', revision, title: '历史内容', series: '咖啡', note: '历史观察：观众似乎偏爱长视频' })
  const before = JSON.stringify((await studio.read()).preferences)

  // A one-off instruction is a merge input for that call only.
  const resolvedOnce = await studio.resolvePreferences({ series: '咖啡', once: { style: '本次只要短句' } })
  assert.equal(resolvedOnce.values.style, '本次只要短句')
  assert.equal(resolvedOnce.sources.style.label, '本次指令')
  assert.equal(JSON.stringify((await studio.read()).preferences), before, 'the one-off was not persisted')
  const resolvedAfter = await studio.resolvePreferences({ series: '咖啡' })
  assert.equal(resolvedAfter.values.style, '口语实验开头')

  // Briefs, links and an unknown observations array never contribute rules.
  const stateWithHistory = { ...state, observations: [{ text: '以后都用夸张标题', at: '2026-12-17T00:00:00Z' }] }
  const merged = resolveStudioPreferences(stateWithHistory, { series: '咖啡' })
  assert.equal(merged.values.style, '系列风格')
  assert.equal(merged.values.title, undefined)
  assert.equal(JSON.stringify(merged.values).includes('夸张标题'), false)
  assert.equal(JSON.stringify(merged.values).includes('历史观察'), false)
})

test('general, platform and series preferences are editable and revocable; legacy profile stays compatible', async t => {
  const { studio } = await setup(t)
  await studio.change({ op: 'profile', revision: 0, name: '老傅', audience: '档案观众', style: '档案风格' })
  let revision = (await studio.read()).revision
  // Editing the general layer writes the legacy profile fields plus the extras.
  await studio.change({ op: 'preference', revision, scope: 'general', values: {
    audience: '通用观众', style: '通用风格', tone: '冷静', avoid: '标题党', platforms: ['douyin', 'bilibili'],
  } })
  let current = await studio.read()
  assert.equal(current.profile.audience, '通用观众')
  assert.equal(current.profile.style, '通用风格')
  assert.equal(current.profile.name, '老傅')
  assert.equal(current.preferences.general.tone, '冷静')
  assert.equal(current.preferences.general.audience, undefined, 'profile owns audience/style in the general layer')
  let view = (await studio.overview()).preferenceView
  assert.equal(view.general.audience, '通用观众')
  assert.equal(view.general.avoid, '标题党')

  revision = current.revision
  await studio.change({ op: 'preference', revision, scope: 'platform', key: 'douyin', values: { audience: '抖音观众', tone: '直接' } })
  revision = (await studio.read()).revision
  await studio.change({ op: 'preference', revision, scope: 'series', key: '咖啡', values: { style: '系列风格' } })
  view = (await studio.overview()).preferenceView
  assert.deepEqual(view.platformLayers, [{ key: 'douyin', label: '抖音', values: { audience: '抖音观众', tone: '直接' } }])
  assert.deepEqual(view.seriesLayers, [{ key: '咖啡', label: '咖啡', values: { style: '系列风格' } }])
  assert.equal(view.layerOrder[0].label, '本次指令')

  // Legacy profile edit still feeds the bottom layer immediately.
  revision = (await studio.read()).revision
  await studio.change({ op: 'profile', revision, name: '老傅', audience: '新档案观众', style: '档案风格' })
  let merged = await studio.resolvePreferences({})
  assert.equal(merged.values.audience, '新档案观众')
  assert.equal(merged.sources.audience.label, '通用偏好')

  // Revoke layers.
  revision = (await studio.read()).revision
  await studio.change({ op: 'preference', revision, scope: 'platform', key: 'douyin', remove: true })
  revision = (await studio.read()).revision
  await studio.change({ op: 'preference', revision, scope: 'series', key: '咖啡', remove: true })
  merged = await studio.resolvePreferences({ platform: 'douyin', series: '咖啡' })
  assert.equal(merged.values.audience, '新档案观众')
  assert.equal(merged.values.tone, '冷静')
  view = (await studio.overview()).preferenceView
  assert.equal(view.platformLayers.length, 0)
  assert.equal(view.seriesLayers.length, 0)

  revision = (await studio.read()).revision
  await studio.change({ op: 'preference', revision, scope: 'general', remove: true })
  current = await studio.read()
  assert.equal(current.profile.name, '老傅')
  assert.equal(current.profile.audience, '')
  assert.equal(current.profile.style, '')
  assert.deepEqual(current.preferences.general, {})
  merged = await studio.resolvePreferences({})
  assert.deepEqual(merged.values, {})

  await assert.rejects(studio.change({ op: 'preference', revision: (await studio.read()).revision, scope: 'nope' }), /偏好范围/)
  await assert.rejects(studio.change({ op: 'preference', revision: (await studio.read()).revision, scope: 'series', key: '', values: { tone: 'x' } }), /系列名称/)
  await assert.rejects(studio.change({ op: 'preference', revision: (await studio.read()).revision, scope: 'platform', values: { tone: 'x' } }), /平台/)
})

test('a studio brief handoff uses the series preference as the audience/style the target pack already reads', async t => {
  const { studio, root } = await setup(t)
  const artifacts = []
  studio.register({ id: 'write', name: '写稿' }, {
    signal: new AbortController().signal, request: fn => fn({ workspacePath: root }),
  }, {
    actions: {
      write: {
        accepts: ['idea'], label: '加入待写稿', handoffIdempotent: true,
        async receive(_ctx, artifact, _instruction, handoff) {
          artifacts.push({ artifact, handoff })
          return { id: 'proj-' + artifacts.length, title: artifact.title, menu: 'scripts' }
        },
      },
    },
    async list() { return [] },
  })
  await studio.change({ op: 'profile', revision: 0, name: '老傅', audience: '通用观众', style: '通用风格' })
  let revision = (await studio.read()).revision
  await studio.change({ op: 'preference', revision, scope: 'series', key: '咖啡', values: { audience: '咖啡观众', style: '口语实验开头' } })
  revision = (await studio.read()).revision
  await studio.change({ op: 'brief', revision, title: '咖啡萃取', series: '咖啡', note: '用一杯咖啡解释萃取' })
  revision = (await studio.read()).revision
  await studio.change({ op: 'brief', revision, title: '普通内容', series: '', note: '' })
  const { briefs } = await studio.read()
  const coffee = briefs.find(row => row.title === '咖啡萃取')
  const plain = briefs.find(row => row.title === '普通内容')
  revision = (await studio.read()).revision
  await studio.change({ op: 'handoff', revision, from: 'studio', id: coffee.id, version: 1, to: 'write', action: 'write' })
  revision = (await studio.read()).revision
  await studio.change({ op: 'handoff', revision, from: 'studio', id: plain.id, version: 1, to: 'write', action: 'write' })
  assert.equal(artifacts.length, 2)
  assert.equal(artifacts[0].artifact.profile.audience, '咖啡观众')
  assert.equal(artifacts[0].artifact.profile.style, '口语实验开头')
  assert.equal(artifacts[1].artifact.profile.audience, '通用观众')
  assert.equal(artifacts[1].artifact.profile.style, '通用风格')
  assert.equal((await studio.read()).profile.audience, '通用观众', 'the saved general layer is not rewritten by a handoff')
})

test('studioSuggest receives the merged values and their sources; profile remains for compatibility', async t => {
  const { studio, root } = await setup(t)
  let handler
  const payloads = []
  const ctx = { on(_, fn) { handler = fn; return () => {} } }
  studio.register({ id: 'test', name: 'test' }, {
    signal: new AbortController().signal, request: fn => fn({ workspacePath: root }),
    withAgent: async fn => fn({ id: 'planner', followup(message) { payloads.push(JSON.parse(message.content[0].text)) }, whenIdle() {
      handler({ id: 'planner' }, { type: 'assistant/message', data: { message: { content: '{"ideas":[{"title":"一条"}]}' } } })
      handler({ id: 'planner' }, { type: 'turn/end', data: { reason: { kind: 'completed' } } })
    } }),
  }, { planner: true, list: () => [] })
  await studio.change({ op: 'profile', revision: 0, name: '老傅', audience: '通用观众', style: '通用风格' })
  let revision = (await studio.read()).revision
  await studio.change({ op: 'preference', revision, scope: 'platform', key: 'douyin', values: { tone: '抖音语气' } })
  revision = (await studio.read()).revision
  await studio.change({ op: 'preference', revision, scope: 'series', key: '咖啡', values: { style: '系列风格' } })
  revision = (await studio.read()).revision
  await studio.change({ op: 'preference', revision, scope: 'general', values: { avoid: '通用避免' } })

  const quoted = await studio.change({ op: 'cost-quote', revision: (await studio.read()).revision, prompt: '准备一期', includeTitles: false, series: '咖啡', platform: 'douyin', once: { tone: '本次语气' } })
  const authorized = await studio.change({ op: 'cost-authorize', revision: (await studio.read()).revision, planId: quoted.quote.id, cap: quoted.quote.estimate.creditsMax })
  await studio.suggest(ctx, {
    prompt: '准备一期', includeTitles: false, series: '咖啡', platform: 'douyin', once: { tone: '本次语气' },
    planId: quoted.quote.id, authorizationId: authorized.authorization.id,
  })
  assert.equal(payloads.length, 1)
  const prefs = payloads[0].preferences
  assert.equal(prefs.values.style, '系列风格')
  assert.equal(prefs.sources.style.label, '系列设置')
  assert.equal(prefs.values.tone, '本次语气')
  assert.equal(prefs.sources.tone.label, '本次指令')
  assert.equal(prefs.values.avoid, '通用避免')
  assert.equal(prefs.sources.avoid.label, '通用偏好')
  assert.equal(prefs.values.audience, '通用观众')
  assert.deepEqual(prefs.context, { series: '咖啡', platform: 'douyin' })
  assert.equal(payloads[0].profile.audience, '通用观众')
  assert.ok(prefs.used.some(layer => layer.id === 'series'))
  assert.equal(normalizePreferences((await studio.read()).preferences).series['咖啡'].style, '系列风格')
})
