// Several finished evaluations + their checked recordings become one episode.
// These checks drive the generic studio host only: the source pack supplies an
// ordered `exportMany`, the target action says it accepts `experiment-set`, and
// the host re-validates the selection, the versions and every recording before
// the target ever sees it.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { join } from 'node:path'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { createHash } from 'node:crypto'
import { Readable } from 'node:stream'
import { Studio } from '../studio.mjs'

const sha256 = value => createHash('sha256').update(value).digest('hex')
const bytesOf = value => Buffer.byteLength(value)

async function setup(t) {
  const root = await mkdtemp(join(tmpdir(), 'studio-multi-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const studio = new Studio(root)
  const mount = (id, provider) => studio.register({ id, name: id }, {
    signal: new AbortController().signal,
    request: operation => operation({ workspacePath: root, signal: new AbortController().signal }),
  }, provider)
  return { root, studio, mount }
}

/** The source's visible rows; `type: 'running'` is an unfinished evaluation. */
function rowsOf(ids, { type = 'experiment', version = () => 'v1' } = {}) {
  return ids.map(id => ({ id, version: version(id), type, title: `问题 ${id}`, menu: 'history' }))
}

function recording(taskId, runId, path, content) {
  return {
    taskId, runId, path,
    bytes: bytesOf(content),
    sha256: sha256(content),
    open: () => Readable.from([Buffer.from(content)]),
  }
}

/**
 * A minimal source pack. `overrides` can reshape the exported set so the host's
 * independent checks can be exercised without a real filesystem.
 */
function sourcePack({ rows, media = () => ({}), exportSet, exportCalls = [], exportManyCalls = [] }) {
  return {
    list: async () => rows,
    export: async (ctx, id, version) => ({ id, version, type: 'experiment', title: `问题 ${id}`, runs: [] }),
    async exportMany(ctx, items) {
      exportManyCalls.push(structuredClone(items))
      if (exportSet) return exportSet(items)
      const experiments = items.map(item => {
        const row = rows.find(entry => entry.id === item.id)
        return {
          id: item.id,
          version: item.version,
          title: row.title,
          question: { title: row.title, prompt: `请回答 ${item.id}` },
          runs: [{
            id: `run-${item.id}`,
            model: { provider: 'test', model: 'm', displayName: '测试模型' },
            status: 'succeeded',
            first: { tokens: { uncachedInput: 10, output: 2, cacheRead: 3, cacheWrite: 1 } },
            cumulative: null,
            artifacts: [...(item.media || []).map(media => media.path), `${item.id}.html`],
            answer: `答案 ${item.id}`,
          }],
        }
      })
      return {
        type: 'experiment-set',
        title: `合并 ${items.length} 道测评`,
        experiments,
        media: items.flatMap(item => (item.media || []).map(entry => recording(item.id, entry.runId, entry.path, `视频 ${item.id}/${entry.runId}`))),
      }
    },
  }
}

function targetPack({ accepts = ['experiment-set'], receive, rows = [] } = {}) {
  const byHandoff = new Map()
  const calls = []
  return {
    calls,
    list: () => rows,
    actions: {
      produce: {
        accepts,
        label: '创建制片项目',
        handoffIdempotent: true,
        async receive(ctx, material, instruction, handoff) {
          calls.push({ material, instruction, handoff })
          if (receive) return receive(material, handoff)
          const existing = byHandoff.get(handoff.handoffId)
          if (existing) return existing
          const contents = []
          for (const media of material.media) {
            const chunks = []
            for await (const chunk of media.open()) chunks.push(Buffer.from(chunk))
            contents.push(Buffer.concat(chunks).toString())
          }
          const result = { id: `film-${byHandoff.size + 1}`, title: material.title, menu: 'studio', contents }
          byHandoff.set(handoff.handoffId, result)
          return result
        },
      },
    },
  }
}

function request(items, extra = {}) {
  return {
    op: 'handoff', revision: 0,
    from: 'model-review', id: items[0].id, version: items[0].version,
    to: 'review-film', action: 'produce', items,
    ...extra,
  }
}

test('several evaluations in the chosen order become one film handoff with only checked recordings', async t => {
  const { root, studio, mount } = await setup(t)
  const rows = rowsOf(['t1', 't2', 't3'], { version: id => `v-${id}` })
  const exportManyCalls = []
  mount('model-review', sourcePack({ rows, exportManyCalls }))
  const target = targetPack()
  mount('review-film', target)

  const items = [
    { id: 't3', version: 'v-t3', media: [{ runId: 'run-t3', path: 't3.mp4' }] },
    { id: 't1', version: 'v-t1', media: [] },
    { id: 't2', version: 'v-t2', media: [{ runId: 'run-t2', path: 't2.webm' }] },
  ]
  const result = await studio.change(request(items))

  // The source only ever receives the page's relative selection.
  assert.deepEqual(exportManyCalls, [items])
  assert.deepEqual(target.calls.length, 1)
  const [{ material, handoff }] = target.calls
  assert.equal(material.type, 'experiment-set')
  assert.equal(material.title, '合并 3 道测评')
  assert.deepEqual(material.items, items)
  assert.deepEqual(material.experiments.map(experiment => experiment.id), ['t3', 't1', 't2'], 'question order is preserved')
  assert.deepEqual(material.media.map(media => `${media.taskId}:${media.runId}:${media.path}`), [
    't3:run-t3:t3.mp4', 't2:run-t2:t2.webm',
  ])
  assert.deepEqual(result.contents, ['视频 t3/run-t3', '视频 t2/run-t2'], 'streams are readable inside the receive call')
  assert.equal(result.id, 'film-1')
  assert.ok(handoff.handoffId)

  const state = await new Studio(root).read()
  assert.equal(state.revision, 1)
  assert.equal(state.pendingHandoffs.length, 0)
  assert.equal(state.links.length, 1, 'one project is recorded once')
  const [link] = state.links
  assert.equal(link.to, 'review-film')
  assert.deepEqual(link.sources.map(source => [source.from, source.id, source.version]), [
    ['model-review', 't3', 'v-t3'],
    ['model-review', 't1', 'v-t1'],
    ['model-review', 't2', 'v-t2'],
  ], 'every source id and version stays on the link')
  assert.deepEqual(link.media.map(media => media.path), ['t3.mp4', 't2.webm'])
  assert.equal(link.media[0].sha256, sha256('视频 t3/run-t3'))

  // Nothing durable may contain an answer, a stream or an absolute path.
  const raw = await readFile(join(root, 'studio', 'index.json'), 'utf8')
  assert.doesNotMatch(raw, /答案 t3/u)
  assert.doesNotMatch(raw, /"open"/u)
  assert.ok(!raw.includes(root), 'the studio file must not leak the workspace root')
  assert.match(link.key, new RegExp(sha256('视频 t3/run-t3')))

  // Replaying the same handoff answers with the recorded result and does not
  // call the target again.
  const replay = await studio.change({ ...request(items), revision: 1 })
  assert.deepEqual(replay, result)
  assert.equal(target.calls.length, 1)
  assert.equal((await studio.read()).revision, 1)
  assert.equal((await studio.read()).links.length, 1)
})

test('two evaluations with the same title stay two questions in the chosen order', async t => {
  const { studio, mount } = await setup(t)
  const rows = [
    { id: 'a', version: 'va', type: 'experiment', title: '同一个问题' },
    { id: 'b', version: 'vb', type: 'experiment', title: '同一个问题' },
  ]
  mount('model-review', sourcePack({ rows }))
  const target = targetPack()
  mount('review-film', target)
  const items = [
    { id: 'b', version: 'vb', media: [] },
    { id: 'a', version: 'va', media: [] },
  ]
  await studio.change(request(items))
  assert.deepEqual(target.calls[0].material.experiments.map(experiment => experiment.id), ['b', 'a'])
  assert.deepEqual(target.calls[0].material.experiments.map(experiment => experiment.title), ['同一个问题', '同一个问题'])
  const [link] = (await studio.read()).links
  assert.deepEqual(link.sources.map(source => source.id), ['b', 'a'], 'ids, not titles, identify the sources')
})

test('the host refuses incompatible sources, targets and outdated selections', async t => {
  const { studio, mount } = await setup(t)
  const rows = rowsOf(['t1', 't2'], { version: id => `v-${id}` })
  const items = [
    { id: 't1', version: 'v-t1', media: [] },
    { id: 't2', version: 'v-t2', media: [] },
  ]

  mount('model-review', sourcePack({ rows }))
  mount('review-film', targetPack({ accepts: ['experiment', 'idea'] }))
  await assert.rejects(studio.change(request(items)), /不接受合并测评/u)

  // The target is loaded now but the source cannot merge several evaluations.
  const { studio: onlyExport, mount: mountOnlyExport } = await setup(t)
  mountOnlyExport('model-review', { list: async () => rows, export: async () => ({}) })
  mountOnlyExport('review-film', targetPack())
  await assert.rejects(onlyExport.change(request(items)), /不支持合并测评/u)

  const fresh = async () => {
    const { studio: s, mount: m } = await setup(t)
    m('model-review', sourcePack({ rows }))
    m('review-film', targetPack())
    return s
  }

  await assert.rejects((await fresh()).change(request([...items, items[0]])), /不能重复/u)
  await assert.rejects((await fresh()).change(request(Array.from({ length: 21 }, (_, index) => (
    { id: `t${index}`, version: `v-t${index}`, media: [] }
  )))), /1 至 20/u)
  await assert.rejects((await fresh()).change({
    ...request(items), id: 't2', version: 'v-t2',
  }), /第一道测评不一致/u)

  const stale = await fresh()
  await assert.rejects(stale.change(request([
    { id: 't1', version: 'old', media: [] },
    { id: 't2', version: 'v-t2', media: [] },
  ])), /已有更新/u)

  const missing = await fresh()
  await assert.rejects(missing.change(request([
    { id: 't1', version: 'v-t1', media: [] },
    { id: 'gone', version: 'v-gone', media: [] },
  ])), /不在来源能力中/u)

  const { studio: runningStudio, mount: mountRunning } = await setup(t)
  mountRunning('model-review', sourcePack({
    rows: [...rowsOf(['t1'], { version: () => 'v-t1' }), { id: 't2', version: 'v-t2', type: 'running' }],
  }))
  mountRunning('review-film', targetPack())
  await assert.rejects(runningStudio.change(request(items)), /还没有结束/u)

  const { studio: noAction, mount: mountNoAction } = await setup(t)
  mountNoAction('model-review', sourcePack({ rows }))
  mountNoAction('review-film', { list: () => [], actions: {} })
  await assert.rejects(noAction.change(request(items)), /加载目标能力/u)
})

test('the exported set must match the selection exactly', async t => {
  const rows = rowsOf(['t1', 't2'], { version: id => `v-${id}` })
  const items = [
    { id: 't1', version: 'v-t1', media: [{ runId: 'run-t1', path: 't1.mp4' }] },
    { id: 't2', version: 'v-t2', media: [] },
  ]
  const base = exported => (selected) => {
    const set = {
      type: 'experiment-set',
      title: '合并',
      experiments: selected.map(item => ({
        id: item.id, version: item.version, title: item.id,
        runs: [{
          id: `run-${item.id}`, status: 'succeeded', artifacts: [`${item.id}.mp4`],
          answer: '', first: null, cumulative: null,
          model: { provider: 'test', model: 'm', displayName: '模型' },
        }],
      })),
      media: selected.flatMap(item => item.media.map(entry => recording(item.id, entry.runId, entry.path, 'video'))),
    }
    exported(set)
    return set
  }
  const rejects = async (mutate, pattern) => {
    const { studio, mount } = await setup(t)
    mount('model-review', sourcePack({ rows, exportSet: selected => {
      const set = base(set => mutate(set))(selected)
      return set
    } }))
    mount('review-film', targetPack())
    await assert.rejects(studio.change(request(items)), pattern)
  }

  await rejects(set => { set.experiments.reverse() }, /顺序不一致/u)
  await rejects(set => { set.experiments[1].version = 'v-old' }, /已有更新/u)
  await rejects(set => { set.experiments[1].id = 't9' }, /顺序不一致/u)
  await rejects(set => { set.experiments[0].runs[0].status = 'queued' }, /还没有结束/u)
  await rejects(set => { set.experiments[0].runs[0].artifacts = ['/Users/someone/t1.mp4'] }, /绝对路径/u)
  await rejects(set => { set.experiments[0].runs[0].artifacts = [] }, /登记过的产物/u)
  await rejects(set => { set.media.push(recording('t2', 'run-t2', 'extra.mp4', 'x')) }, /不一致/u)
  await rejects(set => { set.media[0].path = '../escape.mp4' }, /未勾选|不一致/u)
  await rejects(set => { set.media[0].sha256 = 'not-a-hash' }, /摘要无效/u)
  await rejects(set => { set.media[0].open = null }, /只读视频流/u)
  await rejects(set => { set.media = [] }, /不一致/u)
  await rejects(set => { set.type = 'experiment' }, /不是合并测评/u)
  await rejects(set => { set.title = '' }, /标题/u)
})

test('a failed link write replays the same handoff id without a second episode', async t => {
  const { root, studio, mount } = await setup(t)
  const rows = rowsOf(['t1'], { version: () => 'v-t1' })
  mount('model-review', sourcePack({ rows }))
  const target = targetPack()
  mount('review-film', target)
  const items = [{ id: 't1', version: 'v-t1', media: [{ runId: 'run-t1', path: 't1.mp4' }] }]

  const writeState = studio.writeState.bind(studio)
  let failLinkWrite = true
  studio.writeState = async state => {
    if (failLinkWrite && state.links.length) {
      failLinkWrite = false
      throw new Error('模拟 index.json 写入失败')
    }
    return writeState(state)
  }

  await assert.rejects(studio.change(request(items)), /写入失败/u)
  assert.equal(target.calls.length, 1, 'the target was already asked once')
  const pendingState = await new Studio(root).read()
  assert.equal(pendingState.revision, 0)
  assert.equal(pendingState.links.length, 0)
  assert.equal(pendingState.pendingHandoffs.length, 1)
  const [pending] = pendingState.pendingHandoffs
  assert.deepEqual(pending.items, items)
  assert.match(pending.key, new RegExp(sha256('视频 t1/run-t1')), 'the key carries the recording fingerprint')
  assert.equal(pending.key.includes('/Users'), false)

  const result = await studio.change(request(items))
  assert.equal(result.id, 'film-1')
  assert.equal(target.calls.length, 2, 'the interrupted attempt is resumed once')
  assert.equal(new Set(target.calls.map(call => call.handoff.handoffId)).size, 1, 'the retry reuses the target handoff id')
  assert.equal(target.calls[1].handoff.handoffId, pending.handoffId)
  const after = await new Studio(root).read()
  assert.equal(after.revision, 1)
  assert.equal(after.pendingHandoffs.length, 0)
  assert.equal(after.links.length, 1)
})

test('a target failure keeps the pending record and a retry recovers it', async t => {
  const { root, studio, mount } = await setup(t)
  const rows = rowsOf(['t1'], { version: () => 'v-t1' })
  mount('model-review', sourcePack({ rows }))
  let fail = true
  const target = targetPack({
    receive: (material, handoff) => {
      if (fail) { fail = false; throw new Error('目标暂时失败') }
      return { id: 'film-1', title: material.title, menu: 'studio', handoff }
    },
  })
  mount('review-film', target)
  const items = [{ id: 't1', version: 'v-t1', media: [] }]

  await assert.rejects(studio.change(request(items)), /目标暂时失败/u)
  const failed = await new Studio(root).read()
  assert.equal(failed.links.length, 0)
  assert.equal(failed.pendingHandoffs.length, 1)
  assert.equal(failed.pendingHandoffs[0].attempts, 1)
  assert.match(failed.pendingHandoffs[0].lastError, /目标暂时失败/u)

  const result = await studio.change(request(items))
  assert.equal(result.id, 'film-1')
  const after = await new Studio(root).read()
  assert.equal(after.pendingHandoffs.length, 0)
  assert.equal(after.links.length, 1)
  assert.equal(after.links[0].sources.length, 1)
})

test('a single-item handoff keeps using the original export path', async t => {
  const { studio, mount } = await setup(t)
  const rows = rowsOf(['t1'], { version: () => 'v-t1' })
  let exported = 0
  let merged = 0
  mount('model-review', {
    list: async () => rows,
    export: async (ctx, id, version) => {
      exported += 1
      return { id, version, type: 'experiment', title: `问题 ${id}`, runs: [] }
    },
    exportMany: async () => { merged += 1; return {} },
  })
  mount('review-film', targetPack({ accepts: ['experiment', 'experiment-set'], receive: material => (
    { id: 'film-single', title: material.title, menu: 'studio' }
  ) }))
  const result = await studio.change({
    op: 'handoff', revision: 0, from: 'model-review', id: 't1', version: 'v-t1',
    to: 'review-film', action: 'produce',
  })
  assert.deepEqual(result, { id: 'film-single', title: '问题 t1', menu: 'studio' })
  assert.equal(exported, 1)
  assert.equal(merged, 0)
  assert.equal((await studio.read()).links.length, 1)
})