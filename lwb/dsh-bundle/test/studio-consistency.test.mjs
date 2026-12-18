// Cross-feature consistency for the studio: manuscript records are never
// mistaken for ideas, account ownership survives switching, duplicate history
// copies are one piece of evidence, platform accounts are not merged, and a
// saved series preference outranks the account-level general values.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Studio } from '../studio.mjs'
import { analyzeHistory, normalizeChannels, prepareHistorySources } from '../studio-library.mjs'

const T0 = Date.parse('2026-12-18T10:00:00+08:00')
const ROUTE = { provider: 'lwb', model: 'deepseek-v4.1-flash', state: 'ready' }

const MANUSCRIPT = '  第一段：开场的完整原话。\n\n第二段：这段正文不能被当成普通灵感，也不能被自动外发。  '

const DOC_A = '想象你早上第一杯咖啡。UNIQUE_RAW_MARKER_7c1\n\n水温太高，苦味就出来了。水温低一点，酸味更清楚。我常用 85 度。你也可以试试。关注我，一起把咖啡冲好。'
const DOC_B = '你有没有发现，咖啡的味道其实取决于水温？\n\n我做过一次简单的实验。90 度的水，酸味更明显。80 度的水，苦味更重。\n\n所以下次冲咖啡，先试试降低水温。你更喜欢哪一种？如果觉得有用，记得收藏。'
const DOC_C = '咖啡实验第三期。\n\n很多人问，咖啡为什么苦？其实和水温有关。\n\n我用两支温度计做了对比。结果很清楚。\n\n收藏这条，下次冲咖啡前看一眼。'

async function setup(t) {
  const root = await mkdtemp(join(tmpdir(), 'studio-consistency-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const clock = { ms: T0 }
  const studio = new Studio(root, { now: () => clock.ms, bootId: 'boot-consistency', route: async () => ROUTE })
  const revision = async () => (await studio.read()).revision
  const mount = (id, provider) => studio.register({ id, name: id }, {
    signal: new AbortController().signal, request: fn => fn({ workspacePath: root }),
  }, provider)
  return { root, studio, clock, revision, mount }
}

function mountPlanner(studio, root) {
  let handler
  const payloads = []
  const received = []
  const provider = {
    planner: true,
    async list() { return [] },
    actions: {
      write: {
        accepts: ['idea'], label: '加入待写稿', handoffIdempotent: true,
        async receive(_ctx, artifact) { received.push(artifact); return { id: 'idea-project', title: artifact.title } },
      },
      voiceover: {
        accepts: ['script'], label: '进入口播配音', handoffIdempotent: true,
        async receive(_ctx, artifact) { received.push(artifact); return { id: 'voice-project', title: artifact.title } },
      },
    },
  }
  studio.register({ id: 'spoken-video', name: '口播' }, {
    signal: new AbortController().signal,
    request: fn => fn({ workspacePath: root }),
    withAgent: async fn => fn({
      id: 'planner',
      followup(message) { payloads.push(JSON.parse(message.content[0].text)) },
      whenIdle() {
        handler({ id: 'planner' }, { type: 'assistant/message', data: { message: { content: '{"choice":0}' } } })
        handler({ id: 'planner' }, { type: 'turn/end', data: { reason: { kind: 'completed' } } })
      },
    }),
  }, provider)
  const ctx = { on(_, fn) { handler = fn; return () => {} } }
  return { ctx, payloads, received }
}

test('a manuscript body is offered only to script actions, never planned as an idea or sent by the background runner', async t => {
  const { root, studio, revision } = await setup(t)
  const { ctx, payloads, received } = mountPlanner(studio, root)
  await studio.change({ op: 'creator-create', revision: await revision(), name: '作者' })
  await studio.change({ op: 'script-import', revision: await revision(), title: '定稿', scriptText: MANUSCRIPT })
  const script = (await studio.read()).briefs[0]
  assert.equal(script.scriptText, MANUSCRIPT)

  // The planner sees a script candidate and may only offer the script action.
  const quote = await studio.change({ op: 'cost-quote', revision: await revision(), prompt: '给这篇定稿配音', includeTitles: true })
  const auth = await studio.change({ op: 'cost-authorize', revision: await revision(), planId: quote.quote.id, cap: quote.quote.estimate.creditsMax })
  const suggestion = await studio.suggest(ctx, {
    prompt: '给这篇定稿配音', includeTitles: true,
    planId: quote.quote.id, authorizationId: auth.authorization.id,
  })
  assert.equal(payloads.length, 1)
  assert.equal(suggestion.choice?.to, 'spoken-video')
  assert.equal(suggestion.choice?.action, 'voiceover', 'the body is not offered to the idea action')

  // The background allowlist cannot expose a manuscript action at all.
  const safe = (await studio.overview()).automation.safeHandoffActions
  assert.equal(safe.some(action => action.accepts.includes('script')), false)

  // A handoff step for a script must not pass the idea-only action.
  await assert.rejects(studio.change({
    op: 'plan-create', revision: await revision(), title: '稿件误交接',
    steps: [{
      title: '交给写稿', action: 'handoff', dueAt: new Date(T0 + 60_000).toISOString(),
      input: { from: 'studio', id: script.id, version: script.version, to: 'spoken-video', action: 'write' },
    }],
  }), /不接受稿件型/)

  // A direct attempt is refused before the target is called or a link exists.
  await assert.rejects(studio.change({
    op: 'handoff', revision: await revision(), from: 'studio', id: script.id, version: script.version,
    to: 'spoken-video', action: 'write',
  }), /来源已变更或不适用/)
  let state = await studio.read()
  assert.equal(state.links.length, 0)
  assert.equal(state.pendingHandoffs.length, 0)
  assert.equal(received.length, 0, 'nothing was sent out automatically')

  // An explicit manual confirmation still carries the complete body.
  await studio.change({
    op: 'handoff', revision: await revision(), from: 'studio', id: script.id, version: script.version,
    to: 'spoken-video', action: 'voiceover',
  })
  assert.equal(received.length, 1)
  assert.equal(received[0].type, 'script')
  assert.equal(received[0].scriptText, MANUSCRIPT)
})

test('a hand-edited plan still cannot let the background runner send a manuscript body', async t => {
  const { root, studio, revision } = await setup(t)
  let sent = 0
  studio.register({ id: 'spoken-video', name: '口播' }, {
    signal: new AbortController().signal, request: fn => fn({ workspacePath: root }),
  }, {
    actions: {
      write: {
        accepts: ['idea', 'script'], label: '写稿', handoffIdempotent: true,
        async receive() { sent += 1; return { id: 'sent' } },
      },
    },
    async list() { return [] },
  })
  await studio.change({ op: 'script-import', revision: await revision(), title: '定稿', scriptText: MANUSCRIPT })
  const script = (await studio.read()).briefs[0]

  // Even an allowlisted action key is dropped from the background list when
  // its definition would accept a manuscript.
  assert.deepEqual((await studio.overview()).automation.safeHandoffActions, [])

  // Simulate a state file edited by hand with a plan that names that action.
  const state = await studio.read()
  state.plans.unshift({
    id: 'tampered-plan', kind: 'cross-stage', title: '手改计划', revision: 1,
    status: 'active', armedForBoot: studio.bootId,
    createdAt: new Date(T0).toISOString(), updatedAt: new Date(T0).toISOString(),
    lastTickAt: null, stopReason: '', events: [],
    steps: [{
      id: 'tampered-step', title: '把稿件交出去', action: 'handoff',
      dueAt: new Date(T0 - 1000).toISOString(), requires: [], input: {
        from: 'studio', id: script.id, version: script.version, to: 'spoken-video', action: 'write',
      },
      status: 'pending', attempts: 0, startedAt: null, finishedAt: null, error: null,
      blockCode: null, blockedBy: null, result: null,
    }],
  })
  await studio.writeState(state)

  const tick = await studio.tick()
  assert.equal(tick.results[0]?.outcome, 'failed')
  const after = await studio.read()
  assert.match(after.plans[0].steps[0].error, /不能由后台计划自动外发/)
  assert.equal(sent, 0, 'the runner never called the target')
  assert.equal(after.links.length, 0)
})

test('switching accounts never rewrites an existing work; new work only binds an explicit or active account', async t => {
  const { studio, revision } = await setup(t)
  const createdA = await studio.change({ op: 'creator-create', revision: await revision(), name: '老傅' })
  const a = createdA.creator
  const createdBrief = await studio.change({ op: 'brief', revision: await revision(), title: '旧灵感', series: '咖啡' })
  const createdScript = await studio.change({ op: 'script-import', revision: await revision(), title: '旧稿件', scriptText: MANUSCRIPT })
  assert.equal(createdBrief.brief.creatorId, a.id)
  assert.equal(createdScript.brief.creatorId, a.id)

  const createdB = await studio.change({ op: 'creator-create', revision: await revision(), name: '小号' })
  const b = createdB.creator
  assert.equal((await studio.read()).activeCreatorId, b.id)

  // Editing either kind of old work keeps its original owner.
  await studio.change({ op: 'brief', revision: await revision(), id: createdBrief.brief.id, title: '旧灵感（改）' })
  await studio.change({
    op: 'script-import', revision: await revision(), id: createdScript.brief.id,
    title: '旧稿件（改）', scriptText: '改过的正文\n第二行',
  })
  let state = await studio.read()
  assert.equal(state.briefs.find(row => row.id === createdBrief.brief.id).creatorId, a.id)
  assert.equal(state.briefs.find(row => row.id === createdScript.brief.id).creatorId, a.id)

  // A failed switch leaves the active account unchanged.
  await assert.rejects(studio.change({ op: 'creator-switch', revision: await revision(), id: 'missing' }), /找不到这个创作账号/)
  assert.equal((await studio.read()).activeCreatorId, b.id)

  // New work can name its account explicitly even while another is active.
  await studio.change({ op: 'brief', revision: await revision(), title: '指定账号', creatorId: a.id })
  await studio.change({ op: 'script-import', revision: await revision(), title: '指定稿件', scriptText: MANUSCRIPT, creatorId: a.id })
  await studio.change({ op: 'brief', revision: await revision(), title: '跟随当前账号' })
  state = await studio.read()
  assert.equal(state.briefs.find(row => row.title === '指定账号').creatorId, a.id)
  assert.equal(state.briefs.find(row => row.title === '指定稿件').creatorId, a.id)
  assert.equal(state.briefs.find(row => row.title === '跟随当前账号').creatorId, b.id)

  // A stale account id is refused instead of silently binding the active one.
  await assert.rejects(studio.change({ op: 'brief', revision: await revision(), title: '失效账号', creatorId: 'gone' }), /找不到这个创作账号/)
  await assert.rejects(studio.change({
    op: 'script-import', revision: await revision(), title: '失效账号稿', scriptText: MANUSCRIPT, creatorId: 'gone',
  }), /找不到这个创作账号/)
})

test('duplicate history copies count once and raw text is never persisted', async t => {
  const crlfCopy = { text: DOC_A.replace(/\n/gu, '\r\n') }

  // Two copies of one manuscript cannot satisfy the two-document rule.
  assert.throws(() => prepareHistorySources([{ text: DOC_A }, { text: DOC_A }]), /至少需要两篇/)
  assert.throws(() => analyzeHistory([{ text: DOC_A }, { text: DOC_A }]), /至少需要两篇/)

  const prepared = prepareHistorySources([{ text: DOC_A }, crlfCopy, { text: DOC_B }])
  assert.equal(prepared.sources.length, 2)
  assert.equal(prepared.skipped.length, 1)
  assert.equal(prepared.skipped[0].reason, '重复稿')
  assert.equal(prepared.chars, DOC_A.trim().length + DOC_B.trim().length)

  const analysis = analyzeHistory([{ text: DOC_A }, crlfCopy, { text: DOC_B }])
  assert.equal(analysis.metrics.documents, 2)
  assert.ok(analysis.suggestions.length > 0)
  assert.ok(analysis.suggestions.every(item => item.sourceCount === 2), 'evidence counts unique documents only')

  const { studio, revision } = await setup(t)
  await studio.change({ op: 'creator-create', revision: await revision(), name: '作者' })
  const ingested = await studio.change({
    op: 'library-ingest', revision: await revision(),
    sources: [{ text: DOC_A }, crlfCopy, { text: DOC_B }],
  })
  assert.equal(ingested.accepted, 2)
  assert.equal(ingested.skipped, 1)
  const state = await studio.read()
  assert.equal(JSON.stringify(state).includes('UNIQUE_RAW_MARKER_7c1'), false, 'the manuscript body is not written to disk')
  assert.ok(state.library.suggestions.every(item => item.sourceCount === 2))
})

test('adopt, ignore, delete and undo never discard a later manual account setting', async t => {
  const { studio, revision } = await setup(t)
  await studio.change({ op: 'creator-create', revision: await revision(), name: '作者', style: '原始风格' })
  const creator = (await studio.read()).creators[0]
  await studio.change({
    op: 'library-ingest', revision: await revision(),
    sources: [{ text: DOC_A }, { text: DOC_B }, { text: DOC_C }],
  })
  let state = await studio.read()
  const styles = state.library.suggestions.filter(item => item.kind === 'style' && item.status === 'suggested')
  assert.ok(styles.length >= 2, 'two independent style habits are derived')

  await studio.change({ op: 'library-adopt', revision: await revision(), id: styles[0].id })
  state = await studio.read()
  const adoptedOnce = state.creators.find(item => item.id === creator.id).style
  assert.ok(adoptedOnce.startsWith('原始风格；'))

  // The creator edits the account style after adopting.
  const manual = `${adoptedOnce}；我后来手动补的一句`
  await studio.change({ op: 'creator-update', revision: await revision(), id: creator.id, style: manual })

  // Adopting another habit appends to, rather than replaces, the manual edit.
  await studio.change({ op: 'library-adopt', revision: await revision(), id: styles[1].id })
  assert.ok((await studio.read()).creators.find(item => item.id === creator.id).style.includes('我后来手动补的一句'))

  // Ignoring and deleting another observation leaves the account style alone.
  const other = (await studio.read()).library.suggestions.find(item => item.status === 'suggested')
  assert.ok(other)
  await studio.change({ op: 'library-ignore', revision: await revision(), id: other.id })
  assert.equal((await studio.read()).creators.find(item => item.id === creator.id).style.includes('我后来手动补的一句'), true)
  await studio.change({ op: 'library-delete', revision: await revision(), id: other.id })
  assert.equal((await studio.read()).creators.find(item => item.id === creator.id).style.includes('我后来手动补的一句'), true)

  // Undoing the second adoption restores the manually edited value exactly.
  await studio.change({ op: 'library-undo', revision: await revision(), id: styles[1].id })
  assert.equal((await studio.read()).creators.find(item => item.id === creator.id).style, manual)
  // Undoing the first adoption would overwrite that manual edit, so it is refused.
  await assert.rejects(studio.change({ op: 'library-undo', revision: await revision(), id: styles[0].id }), /手动修改/)
  assert.equal((await studio.read()).creators.find(item => item.id === creator.id).style, manual)
})

test('stored platform accounts keep same-platform identities apart; an explicit series preference beats account defaults', async t => {
  // Same platform, different expected accounts: both are stored. Only an
  // identical platform+expected pair is collapsed.
  assert.deepEqual(normalizeChannels([
    { platform: 'douyin', expected: '主号' },
    { platform: 'douyin', expected: '小号' },
    { platform: 'Douyin', expected: '主号' },
  ]), [
    { platform: 'douyin', expected: '主号' },
    { platform: 'douyin', expected: '小号' },
  ])

  const { root, studio, revision, mount } = await setup(t)
  const artifacts = []
  mount('write', {
    actions: {
      write: {
        accepts: ['idea'], label: '加入待写稿', handoffIdempotent: true,
        async receive(_ctx, artifact) { artifacts.push(artifact); return { id: 'p-' + artifacts.length, title: artifact.title } },
      },
    },
    async list() { return [] },
  })

  await studio.change({
    op: 'creator-create', revision: await revision(), name: '老傅', audience: '账号受众', style: '账号风格',
    channels: [
      { platform: 'douyin', expected: '主号' },
      { platform: 'douyin', expected: '小号' },
      { platform: 'douyin', expected: '主号' },
    ],
  })
  await studio.change({ op: 'preference', revision: await revision(), scope: 'series', key: '咖啡', values: { audience: '系列受众', style: '系列风格' } })
  await studio.change({ op: 'brief', revision: await revision(), title: '咖啡系列稿', series: '咖啡' })
  await studio.change({ op: 'brief', revision: await revision(), title: '普通稿' })
  let state = await studio.read()
  const creator = state.creators[0]
  assert.deepEqual(creator.channels, [
    { platform: 'douyin', expected: '主号' },
    { platform: 'douyin', expected: '小号' },
  ], 'same-platform accounts are not silently merged')
  // A restart normalises without losing the second identity.
  const restarted = await new Studio(root, { now: () => T0 + 1000, bootId: 'boot-consistency-2' }).read()
  assert.deepEqual(restarted.creators[0].channels, creator.channels)

  const seriesWork = state.briefs.find(row => row.title === '咖啡系列稿')
  const plainWork = state.briefs.find(row => row.title === '普通稿')
  await studio.change({ op: 'handoff', revision: await revision(), from: 'studio', id: seriesWork.id, version: seriesWork.version, to: 'write', action: 'write' })
  await studio.change({ op: 'handoff', revision: await revision(), from: 'studio', id: plainWork.id, version: plainWork.version, to: 'write', action: 'write' })
  const bound = artifacts.find(item => item.title === '咖啡系列稿')
  const plain = artifacts.find(item => item.title === '普通稿')
  assert.equal(bound.profile.audience, '系列受众')
  assert.equal(bound.profile.style, '系列风格', 'the explicit series layer outranks the account-level general values')
  assert.equal(plain.profile.audience, '账号受众')
  assert.equal(plain.profile.style, '账号风格')
})