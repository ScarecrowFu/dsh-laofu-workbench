import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { Studio } from '../studio.mjs'
import { spokenStudio } from '../../packs/spoken-video/studio.mjs'
import { SpokenVideoProjectStore } from '../../packs/spoken-video/spoken-video-store.mjs'
import { spokenVideoDataPath } from '../../packs/spoken-video/spoken-video-paths.mjs'

async function setup(t) {
  const root = await mkdtemp(join(tmpdir(), 'studio-script-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const studio = new Studio(root)
  const mount = (id, provider) => studio.register({ id, name: id }, {
    signal: new AbortController().signal, request: op => op({ workspacePath: root }),
  }, provider)
  return { root, studio, mount }
}

async function setActiveCreator(studio) {
  const created = await studio.change({ op: 'creator-create', revision: 0, name: '本地作者' })
  return created.creator.id
}

const manuscript = '  第一段：开场的完整原话。\n\n第二段：不能因为保存而丢掉首尾空格。  '

test('script import is a local editable work record and rejects an over-limit body without truncating it', async t => {
  const { studio } = await setup(t)
  const creatorId = await setActiveCreator(studio)
  const created = await studio.change({ op: 'script-import', revision: 1, title: '已有口播稿', scriptText: manuscript })
  assert.equal(created.revision, 2)
  assert.equal(created.brief.version, 1)
  assert.equal(created.brief.creatorId, creatorId)
  let state = await studio.read()
  assert.equal(state.briefs.length, 1)
  assert.equal(state.briefs[0].scriptText, manuscript, 'the complete manuscript is stored verbatim')
  assert.equal(state.briefs[0].creatorId, creatorId)
  assert.deepEqual(state.links, [], 'saving locally never hands off by itself')

  const repeated = await studio.change({ op: 'script-import', revision: 2, id: created.brief.id, title: '已有口播稿', scriptText: manuscript })
  assert.equal(repeated.brief.version, 1, 'an unchanged local save reuses the same handoff version')
  assert.equal((await studio.read()).briefs.length, 1)

  await assert.rejects(
    studio.change({ op: 'script-import', revision: 3, id: created.brief.id, title: '已有口播稿', scriptText: 'x'.repeat(30001) }),
    /30000.*未保存.*不会截断/u,
  )
  state = await studio.read()
  assert.equal(state.revision, 3)
  assert.equal(state.briefs.length, 1)
  assert.equal(state.briefs[0].scriptText, manuscript)
  assert.equal(state.briefs[0].version, 1)

  const edited = await studio.change({ op: 'script-import', revision: 3, id: created.brief.id, title: '已有口播稿（改）', scriptText: '改过的全文\n第二行' })
  assert.equal(edited.brief.id, created.brief.id)
  assert.equal(edited.brief.version, 2)
  assert.equal(edited.brief.creatorId, creatorId)
  state = await studio.read()
  assert.equal(state.briefs.length, 1)
  assert.equal(state.briefs[0].scriptText, '改过的全文\n第二行')
})

test('a normal idea still crosses the same handoff as an idea', async t => {
  const { studio, mount } = await setup(t)
  const seen = []
  mount('capture', {
    list: async () => [],
    actions: {
      take: {
        accepts: ['idea'], label: '接收', handoffIdempotent: true,
        async receive(ctx, artifact) { seen.push(artifact); return { id: 'idea-target', title: artifact.title, menu: 'topics' } },
      },
    },
  })
  await studio.change({ op: 'brief', revision: 0, title: '一个想法', note: '先记下来' })
  const { briefs: [brief] } = await studio.read()
  const result = await studio.change({
    op: 'handoff', revision: 1, from: 'studio', id: brief.id, version: brief.version,
    to: 'capture', action: 'take',
  })
  assert.deepEqual(result, { id: 'idea-target', title: '一个想法', menu: 'topics' })
  assert.equal(seen.length, 1)
  assert.equal(seen[0].type, 'idea')
  assert.equal('scriptText' in seen[0], false)
})

test('a locally saved script becomes a real approved spoken-video project at the dubbing page', async t => {
  const { root, studio, mount } = await setup(t)
  mount('spoken-video', spokenStudio(new SpokenVideoProjectStore()))
  const imported = await studio.change({ op: 'script-import', revision: 0, title: '直入口播', scriptText: manuscript })
  const source = (await studio.overview()).sources.find(item => item.id === 'spoken-video')
  const action = source.actions.find(item => item.accepts.includes('script'))
  assert.equal(action.key, 'voiceover')
  const request = {
    op: 'handoff', revision: imported.revision, from: 'studio', to: 'spoken-video',
    id: imported.brief.id, version: imported.brief.version, action: action.key,
  }
  const result = await studio.change(request)
  assert.deepEqual(result, { id: result.id, menu: 'audio-captions', title: '直入口播' })

  const projects = new SpokenVideoProjectStore()
  const ctx = { workspacePath: root }
  const rows = await projects.list(ctx)
  assert.equal(rows.length, 1)
  const detail = await projects.get(ctx, { projectId: result.id })
  assert.equal(detail.title, '直入口播')
  assert.equal(detail.completedStages.join(','), 'topic,script')
  assert.equal(detail.artifacts.script.data.body, manuscript, 'the handoff keeps the complete manuscript')
  assert.equal(detail.scriptApproval?.current, true)
  assert.equal(detail.scriptApproval?.source, 'manual')
  assert.equal(detail.artifacts.topic.data.title, '直入口播')
  assert.equal(JSON.stringify(detail.artifacts.topic.data).includes('第二段'), false, 'the manuscript is not copied into topic metadata')
  assert.equal(detail.artifacts.signals, undefined, 'the manuscript is not copied into a signal')

  const records = JSON.parse(await readFile(join(spokenVideoDataPath(root), 'projects', result.id, 'project.json'), 'utf8'))
  assert.deepEqual(records.receipts.map(receipt => receipt.operation), ['topic:studio-script-topic', 'script:studio-script-body'])
  assert.deepEqual(await studio.change({ ...request, revision: imported.revision + 1 }), result)
  assert.equal((await projects.list(ctx)).length, 1)
})

test('a retry after the project was created reuses it and fills only the missing stages', async t => {
  const { root, studio, mount } = await setup(t)
  const projects = new SpokenVideoProjectStore()
  mount('spoken-video', spokenStudio(projects))
  const imported = await studio.change({ op: 'script-import', revision: 0, title: '断点口播', scriptText: manuscript })
  const request = {
    op: 'handoff', revision: 1, from: 'studio', to: 'spoken-video',
    id: imported.brief.id, version: imported.brief.version, action: 'voiceover',
  }

  const writeState = studio.writeState.bind(studio)
  let failLinkWrite = true
  studio.writeState = async state => {
    if (failLinkWrite && state.links.length) {
      failLinkWrite = false
      throw new Error('模拟 index.json 写入失败')
    }
    return writeState(state)
  }
  await assert.rejects(studio.change(request), /写入失败/u)
  const pending = (await studio.read()).pendingHandoffs
  assert.equal(pending.length, 1)
  const ctx = { workspacePath: root }
  const [created] = await projects.list(ctx)
  assert.deepEqual(created.sourceHandoff, { handoffId: pending[0].handoffId, key: pending[0].key })
  assert.equal((await projects.get(ctx, { projectId: created.id })).revision, 3)

  const result = await studio.change(request)
  assert.deepEqual(result, { id: created.id, menu: 'audio-captions', title: '断点口播' })
  const after = await studio.read()
  assert.equal(after.pendingHandoffs.length, 0)
  assert.equal(after.links.length, 1)
  assert.equal((await projects.list(ctx)).length, 1)
  const detail = await projects.get(ctx, { projectId: created.id })
  assert.equal(detail.revision, 3, 'a completed retry does not commit the topic or script twice')
  assert.equal(detail.artifacts.script.data.body, manuscript)
  assert.equal(detail.scriptApproval?.current, true)
  assert.deepEqual(await studio.change({ ...request, revision: after.revision }), result)
})

test('the UI retry path saves unchanged content without changing the handoff version', async t => {
  const { root, studio, mount } = await setup(t)
  const projects = new SpokenVideoProjectStore()
  mount('spoken-video', spokenStudio(projects))
  const imported = await studio.change({ op: 'script-import', revision: 0, title: '重试不重号', scriptText: manuscript })
  const request = {
    op: 'handoff', revision: imported.revision, from: 'studio', to: 'spoken-video',
    id: imported.brief.id, version: imported.brief.version, action: 'voiceover',
  }
  const writeState = studio.writeState.bind(studio)
  let failLinkWrite = true
  studio.writeState = async state => {
    if (failLinkWrite && state.links.length) {
      failLinkWrite = false
      throw new Error('模拟 index.json 写入失败')
    }
    return writeState(state)
  }
  await assert.rejects(studio.change(request), /写入失败/u)
  const ctx = { workspacePath: root }
  const [created] = await projects.list(ctx)

  // The visible "保存并进入口播配音" button saves again before retrying. The
  // unchanged save must keep the version that the pending handoff key carries.
  const resaved = await studio.change({
    op: 'script-import', revision: imported.revision, id: imported.brief.id,
    title: imported.brief.title, scriptText: manuscript,
  })
  assert.equal(resaved.brief.version, 1)
  const retried = await studio.change({ ...request, revision: resaved.revision, version: resaved.brief.version })
  assert.deepEqual(retried, { id: created.id, menu: 'audio-captions', title: '重试不重号' })
  assert.equal((await projects.list(ctx)).length, 1, 'the UI retry does not create a second project')
  assert.equal((await projects.get(ctx, { projectId: created.id })).revision, 3)
})