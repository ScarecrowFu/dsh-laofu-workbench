// Creator accounts and local history learning: account switching, per-work
// binding, isolated evidence-based suggestions, adoption/undo, restart and the
// browser-side file gate. No model, network or Skill is involved.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import vm from 'node:vm'
import { Studio } from '../studio.mjs'
import { analyzeHistory, prepareHistorySources } from '../studio-library.mjs'

const T0 = Date.parse('2026-12-18T09:00:00+08:00')

async function setup(t) {
  const root = await mkdtemp(join(tmpdir(), 'studio-library-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const clock = { ms: T0 }
  const studio = new Studio(root, { now: () => clock.ms, bootId: 'boot-library' })
  const revision = async () => (await studio.read()).revision
  const mount = (id, provider) => studio.register({ id, name: id }, {
    signal: new AbortController().signal, request: fn => fn({ workspacePath: root }),
  }, provider)
  return { root, studio, clock, revision, mount }
}

const HISTORY = [
  '你有没有发现，咖啡的味道其实取决于水温？\n\n我做过一次简单的实验。90 度的水，酸味更明显。80 度的水，苦味更重。\n\n所以下次冲咖啡，先试试降低水温。你更喜欢哪一种？如果觉得有用，记得收藏。UNIQUE_RAW_MARKER_9f3',
  '想象你早上第一杯咖啡。\n\n水温太高，苦味就出来了。水温低一点，酸味更清楚。\n\n我常用 85 度。你也可以试试。关注我，一起把咖啡冲好。',
  '咖啡实验第三期。\n\n很多人问，咖啡为什么苦？其实和水温有关。\n\n我用两支温度计做了对比。结果很清楚。\n\n收藏这条，下次冲咖啡前看一眼。',
]

test('creator accounts persist across restart; new briefs bind at creation and edits keep the old binding', async t => {
  const { root, studio, revision } = await setup(t)
  await studio.change({ op: 'creator-create', revision: await revision(), name: '老傅', audience: '咖啡爱好者', style: '短句直接', channels: [{ platform: 'douyin', expected: '老傅咖啡' }] })
  let state = await studio.read()
  const a = state.creators[0]
  assert.equal(state.activeCreatorId, a.id)
  assert.equal(a.name, '老傅')
  assert.deepEqual(a.channels, [{ platform: 'douyin', expected: '老傅咖啡' }])

  await studio.change({ op: 'brief', revision: await revision(), title: '第一篇', series: '咖啡', note: '' })
  state = await studio.read()
  const first = state.briefs[0]
  assert.equal(first.creatorId, a.id)

  await studio.change({ op: 'creator-create', revision: await revision(), name: '小号', audience: '新手', style: '轻松', channels: [] })
  state = await studio.read()
  const b = state.creators.find(item => item.name === '小号')
  assert.equal(state.activeCreatorId, b.id)
  await studio.change({ op: 'brief', revision: await revision(), title: '第二篇', note: '' })
  state = await studio.read()
  const second = state.briefs.find(item => item.title === '第二篇')
  assert.equal(second.creatorId, b.id)

  // Editing an old work keeps its original account even though another is active.
  await studio.change({ op: 'brief', revision: await revision(), id: first.id, title: '第一篇（改名）' })
  state = await studio.read()
  assert.equal(state.briefs.find(item => item.id === first.id).creatorId, a.id)

  // Restart sees the same accounts, active selection and bindings.
  const restarted = await new Studio(root, { now: () => T0 + 1000, bootId: 'boot-library-2' }).read()
  assert.equal(restarted.creators.length, 2)
  assert.equal(restarted.activeCreatorId, b.id)
  assert.equal(restarted.briefs.find(item => item.id === first.id).creatorId, a.id)

  await studio.change({ op: 'creator-switch', revision: await revision(), id: a.id })
  assert.equal((await studio.read()).activeCreatorId, a.id)
  await assert.rejects(studio.change({ op: 'creator-switch', revision: await revision(), id: 'missing' }), /找不到这个创作账号/)
  await studio.change({ op: 'creator-remove', revision: await revision(), id: b.id })
  state = await studio.read()
  assert.equal(state.creators.length, 1)
  assert.equal(state.activeCreatorId, a.id)
  assert.equal(state.briefs.find(item => item.id === second.id).creatorId, b.id, 'removing an account does not rewrite old works')
})

test('history learning is per account, keeps no raw text, and supports adopt, undo, ignore and delete', async t => {
  const { root, studio, revision } = await setup(t)
  await studio.change({ op: 'creator-create', revision: await revision(), name: '老傅', audience: '咖啡爱好者', style: '原始风格', channels: [] })
  let state = await studio.read()
  const a = state.creators[0]

  const ingested = await studio.change({
    op: 'library-ingest', revision: await revision(),
    sources: HISTORY.map(text => ({ text })),
  })
  assert.equal(ingested.accepted, 3)
  assert.ok(ingested.suggestions > 0)
  state = await studio.read()
  assert.equal(state.library.suggestions.length, ingested.suggestions)
  assert.ok(state.library.suggestions.every(item => item.creatorId === a.id))
  assert.ok(state.library.suggestions.every(item => item.sourceCount === 3))
  assert.ok(state.library.suggestions.every(item => item.evidence.length > 0))
  assert.equal(JSON.stringify(state).includes('UNIQUE_RAW_MARKER_9f3'), false, 'raw source text is never persisted')
  assert.equal(state.library.imports[0].accepted, 3)
  assert.equal(state.library.imports[0].chars, ingested.chars)

  const styleSuggestion = state.library.suggestions.find(item => item.kind === 'style' && item.status === 'suggested')
  assert.ok(styleSuggestion, 'a style habit is derived from multiple documents')
  assert.ok(styleSuggestion.detail.length > 0)
  for (const suggestion of state.library.suggestions) {
    assert.equal(HISTORY.some(text => suggestion.detail.includes(text)), false, 'suggestions are derived, not raw sentences')
  }

  // A second account sees no learned suggestions and cannot adopt account A's.
  await studio.change({ op: 'creator-create', revision: await revision(), name: '小号', audience: '新手', style: '轻松', channels: [] })
  state = await studio.read()
  const b = state.creators.find(item => item.name === '小号')
  assert.equal(state.library.suggestions.filter(item => item.creatorId === b.id).length, 0)
  await assert.rejects(studio.change({
    op: 'library-ingest', revision: await revision(), creatorId: a.id,
    sources: HISTORY.map(text => ({ text })),
  }), /切换到/)
  await assert.rejects(studio.change({ op: 'library-adopt', revision: await revision(), id: styleSuggestion.id }), /切换到/)
  assert.equal((await studio.read()).creators.find(item => item.id === a.id).style, '原始风格')

  await studio.change({ op: 'creator-switch', revision: await revision(), id: a.id })
  const adopted = await studio.change({ op: 'library-adopt', revision: await revision(), id: styleSuggestion.id })
  assert.equal(adopted.adopted, true)
  state = await studio.read()
  const creatorA = state.creators.find(item => item.id === a.id)
  assert.ok(creatorA.style.startsWith('原始风格；'))
  assert.ok(creatorA.style.includes(styleSuggestion.title))
  assert.equal(state.library.suggestions.find(item => item.id === styleSuggestion.id).status, 'adopted')

  // Undo restores the exact previous style.
  const undone = await studio.change({ op: 'library-undo', revision: await revision(), id: styleSuggestion.id })
  assert.equal(undone.undone, true)
  state = await studio.read()
  assert.equal(state.creators.find(item => item.id === a.id).style, '原始风格')
  assert.equal(state.library.suggestions.find(item => item.id === styleSuggestion.id).status, 'suggested')

  // Re-adopt, then a manual style edit must block undo rather than overwrite it.
  await studio.change({ op: 'library-adopt', revision: await revision(), id: styleSuggestion.id })
  state = await studio.read()
  const applied = state.creators.find(item => item.id === a.id).style
  await assert.rejects(studio.change({ op: 'library-delete', revision: await revision(), id: styleSuggestion.id }), /先撤销/)
  await studio.change({ op: 'creator-update', revision: await revision(), id: a.id, style: '我手动改过' })
  await assert.rejects(studio.change({ op: 'library-undo', revision: await revision(), id: styleSuggestion.id }), /手动修改/)
  assert.equal((await studio.read()).creators.find(item => item.id === a.id).style, '我手动改过')
  await studio.change({ op: 'creator-update', revision: await revision(), id: a.id, style: applied })

  const other = state.library.suggestions.find(item => item.id !== styleSuggestion.id && item.status === 'suggested')
  assert.ok(other)
  await studio.change({ op: 'library-ignore', revision: await revision(), id: other.id })
  assert.equal((await studio.read()).library.suggestions.find(item => item.id === other.id).status, 'ignored')
  await studio.change({ op: 'library-delete', revision: await revision(), id: other.id })
  assert.equal((await studio.read()).library.suggestions.some(item => item.id === other.id), false)

  // Restart keeps the learned suggestions, adopted state and imports.
  const restarted = await new Studio(root, { now: () => T0 + 2000, bootId: 'boot-library-2' }).read()
  assert.equal(restarted.activeCreatorId, a.id)
  assert.ok(restarted.library.suggestions.some(item => item.id === styleSuggestion.id && item.status === 'adopted'))
  assert.equal(restarted.library.suggestions.some(item => item.creatorId === b.id), false)
  assert.equal(restarted.library.imports.length, 1)
  assert.equal(JSON.stringify(restarted).includes('UNIQUE_RAW_MARKER_9f3'), false)
})

test('history learning validates source count, text shape and account ownership', async t => {
  const { studio, revision } = await setup(t)
  await assert.rejects(studio.change({ op: 'library-ingest', revision: await revision(), sources: HISTORY.map(text => ({ text })) }), /创作账号/)
  await studio.change({ op: 'creator-create', revision: await revision(), name: '老傅', audience: '', style: '', channels: [] })
  await assert.rejects(studio.change({ op: 'library-ingest', revision: await revision(), sources: [{ text: HISTORY[0] }] }), /至少需要两篇/)
  await assert.rejects(studio.change({
    op: 'library-ingest', revision: await revision(),
    sources: Array.from({ length: 21 }, () => ({ text: HISTORY[0] })),
  }), /最多.*20 篇/)
  await assert.rejects(studio.change({
    op: 'library-ingest', revision: await revision(),
    sources: [{ text: HISTORY[0] }, { path: '/etc/passwd' }],
  }), /至少需要两篇/, 'the host only accepts text, never a path')
  await assert.rejects(studio.change({ op: 'library-adopt', revision: await revision(), id: 'missing' }), /找不到/)
  await assert.rejects(studio.change({ op: 'library-ignore', revision: await revision(), id: 'missing' }), /找不到/)
  await assert.rejects(studio.change({ op: 'creator-create', revision: await revision(), name: '   ' }), /名称/)
  const [creator] = (await studio.read()).creators
  await assert.rejects(studio.change({ op: 'creator-update', revision: await revision(), id: creator.id, name: '' }), /名称/)
  // One valid source plus one too-short source is still one effective source.
  await assert.rejects(studio.change({
    op: 'library-ingest', revision: await revision(),
    sources: [{ text: HISTORY[0] }, { text: '太短' }],
  }), /至少需要两篇/)
  assert.equal((await studio.read()).library.suggestions.length, 0)

  // A full 500-character style cannot silently swallow an adopted line.
  await studio.change({ op: 'creator-update', revision: await revision(), id: creator.id, style: '长'.repeat(500) })
  const full = await studio.change({ op: 'library-ingest', revision: await revision(), sources: HISTORY.map(text => ({ text })) })
  assert.ok(full.suggestions > 0)
  const firstSuggestion = (await studio.read()).library.suggestions[0]
  await assert.rejects(studio.change({ op: 'library-adopt', revision: await revision(), id: firstSuggestion.id }), /500 字上限/)
})

test('a bound creator carries name, audience and style into a handoff; old unbound works stay unbound', async t => {
  const { studio, revision, mount } = await setup(t)
  const artifacts = []
  mount('write', {
    actions: {
      write: {
        accepts: ['idea'], label: '加入待写稿', handoffIdempotent: true,
        async receive(_ctx, artifact) {
          artifacts.push(artifact)
          return { id: 'proj-' + artifacts.length, title: artifact.title, menu: 'scripts' }
        },
      },
    },
    async list() { return [] },
  })

  // Created before any account exists: it must not be silently attributed later.
  await studio.change({ op: 'brief', revision: await revision(), title: '旧作品', series: '咖啡' })
  let state = await studio.read()
  const oldWork = state.briefs.find(item => item.title === '旧作品')
  assert.equal(oldWork.creatorId, undefined)

  await studio.change({
    op: 'creator-create', revision: await revision(), name: '老傅', audience: '咖啡爱好者', style: '短句与实验',
    channels: [{ platform: 'douyin', expected: '老傅咖啡' }, { platform: 'bilibili', expected: '老傅实验室' }],
  })
  state = await studio.read()
  const creator = state.creators[0]
  await studio.change({ op: 'preference', revision: await revision(), scope: 'series', key: '咖啡', values: { style: '系列风格' } })
  await studio.change({ op: 'brief', revision: await revision(), title: '新作品', series: '咖啡' })
  await studio.change({ op: 'brief', revision: await revision(), title: '无系列作品', series: '' })
  state = await studio.read()
  const newWork = state.briefs.find(item => item.title === '新作品')
  const plainWork = state.briefs.find(item => item.title === '无系列作品')
  assert.equal(newWork.creatorId, creator.id)
  assert.equal(plainWork.creatorId, creator.id)

  // The work's own binding wins over whichever account is active at handoff.
  await studio.change({ op: 'creator-create', revision: await revision(), name: '小号', audience: '新手', style: '轻松', channels: [] })
  assert.notEqual((await studio.read()).activeCreatorId, creator.id)
  await studio.change({ op: 'handoff', revision: await revision(), from: 'studio', id: newWork.id, version: 1, to: 'write', action: 'write' })
  await studio.change({ op: 'handoff', revision: await revision(), from: 'studio', id: plainWork.id, version: 1, to: 'write', action: 'write' })
  await studio.change({ op: 'handoff', revision: await revision(), from: 'studio', id: oldWork.id, version: 1, to: 'write', action: 'write' })
  assert.equal(artifacts.length, 3)
  const bound = artifacts.find(item => item.title === '新作品')
  const plainBound = artifacts.find(item => item.title === '无系列作品')
  const unbound = artifacts.find(item => item.title === '旧作品')
  assert.equal(bound.profile.name, '老傅')
  assert.equal(bound.profile.audience, '咖啡爱好者', 'the account fills a field the series layer leaves unset')
  assert.equal(bound.profile.style, '系列风格', 'an explicit series preference is more specific than the account default')
  assert.equal(plainBound.profile.name, '老傅')
  assert.equal(plainBound.profile.audience, '咖啡爱好者')
  assert.equal(plainBound.profile.style, '短句与实验')
  assert.deepEqual(bound.creator.channels, [{ platform: 'douyin', expected: '老傅咖啡' }, { platform: 'bilibili', expected: '老傅实验室' }])
  assert.equal(unbound.creator, undefined)
  assert.notEqual(unbound.profile.name, '老傅', 'an old unbound work is never silently attributed to the active account')
})

test('the client library panel is collapsible, local-only and gates history files before reading', async () => {
  const source = await readFile(new URL('../client.js', import.meta.url), 'utf8')
  const libraryStart = source.indexOf('function StudioLibrary({ data, mutate, open, change }) {')
  const homeStart = source.indexOf('function StudioHome() {')
  assert.ok(libraryStart > 0 && homeStart > libraryStart, 'StudioLibrary is defined before StudioHome')
  const component = source.slice(libraryStart, homeStart)
  for (const label of ['创作账号', '从历史稿学习', '采纳为当前账号风格', '撤销采纳', '忽略', '删除', '来源篇数', '篇支持']) {
    assert.ok(component.includes(label), label)
  }
  for (const op of ['creator-create', 'creator-update', 'creator-switch', 'creator-remove',
    'library-ingest', 'library-adopt', 'library-undo', 'library-ignore', 'library-delete']) {
    assert.ok(component.includes(`'${op}'`), op)
  }
  assert.match(component, /webkitdirectory/)
  assert.match(component, /multiple: true/)
  assert.match(component, /accept: '\.txt,\.md/)
  assert.match(component, /不保存登录凭据/)
  assert.match(component, /不代表已经通过平台身份验证/)
  assert.match(component, /不外发、不保存/)
  assert.match(component, /不执行 Skill/)
  assert.match(component, /不读取服务器任意路径/)
  assert.doesNotMatch(component, /\bfetch\(|XMLHttpRequest|https?:\/\//, 'the panel talks only to the local studio operation')

  const helpersStart = source.indexOf('    const STUDIO_HISTORY_EXTENSIONS = ')
  const helpersEnd = source.indexOf('    function StudioLibrary(', helpersStart)
  assert.ok(helpersStart > 0 && helpersEnd > helpersStart)
  const helpers = vm.runInNewContext(
    `${source.slice(helpersStart, helpersEnd)}\n;({ studioHistoryFileCheck, studioHistorySkipSummary })`, {})
  const textFile = (name, patch = {}) => ({ name, size: 100, type: 'text/plain', ...patch })
  assert.equal(helpers.studioHistoryFileCheck(textFile('notes.md', { type: 'text/markdown' })).ok, true)
  assert.equal(helpers.studioHistoryFileCheck(textFile('notes.txt')).ok, true)
  assert.equal(helpers.studioHistoryFileCheck(textFile('.hidden.md')).ok, false)
  assert.equal(helpers.studioHistoryFileCheck(textFile('notes.md', { webkitRelativePath: '.personal/notes.md' })).ok, false)
  assert.equal(helpers.studioHistoryFileCheck(textFile('id_rsa.txt')).ok, false)
  assert.equal(helpers.studioHistoryFileCheck(textFile('secret-notes.md')).ok, false)
  assert.equal(helpers.studioHistoryFileCheck(textFile('photo.png')).ok, false)
  assert.equal(helpers.studioHistoryFileCheck(textFile('huge.md', { size: 257 * 1024 })).ok, false)
  assert.equal(helpers.studioHistoryFileCheck(textFile('empty.md', { size: 0 })).ok, false)
  assert.equal(helpers.studioHistoryFileCheck(textFile('notes.md', { type: 'application/pdf' })).ok, false)
  assert.equal(helpers.studioHistorySkipSummary([{ reason: '隐藏文件或目录' }, { reason: '隐藏文件或目录' }, { reason: '不是纯文本' }]), '隐藏文件或目录 2 个、不是纯文本 1 个')
})

test('the analyzer refuses one document and only derives habits supported by at least two', () => {
  assert.throws(() => analyzeHistory([{ text: HISTORY[0] }]), /至少需要两篇/)
  const prepared = prepareHistorySources(HISTORY.map(text => ({ text })))
  const result = analyzeHistory(prepared.sources, { now: '2026-12-18T00:00:00.000Z' })
  assert.ok(result.suggestions.length >= 4)
  assert.ok(result.suggestions.every(item => item.sourceCount === 3))
  assert.ok(result.suggestions.every(item => item.evidence.length > 0))
  assert.ok(result.suggestions.some(item => item.title.includes('咖啡') || item.detail.includes('咖啡')))
  assert.equal(result.suggestions.every(item => HISTORY.every(text => !item.detail.includes(text))), true)
})