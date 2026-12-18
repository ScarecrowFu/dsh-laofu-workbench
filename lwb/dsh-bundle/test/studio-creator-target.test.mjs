// A work carries the creator it belongs to across handoffs. The host freezes
// the smallest target snapshot (creator id/name and platform expectations) in
// its pending log and link, then resolves the same snapshot for the later
// film → publish handoff. Local providers only; no pack, platform or account
// is contacted.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Studio } from '../studio.mjs'
import { AutoPublishStore } from '../../packs/auto-publish/auto-publish-store.mjs'
import { publishingStudio } from '../../packs/auto-publish/studio.mjs'

async function setup(t) {
  const root = await mkdtemp(join(tmpdir(), 'studio-target-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const studio = new Studio(root)
  const mount = (id, provider) => studio.register({ id, name: id }, {
    signal: new AbortController().signal, request: operation => operation({ workspacePath: root }),
  }, provider)
  return { root, studio, mount }
}

const act = async (studio, input) => studio.change({ ...input, revision: (await studio.read()).revision })

/** A local writing target that keeps what it received and exposes a project. */
function writingProvider({ exportVersion = 5 } = {}) {
  const received = []
  const projects = new Map()
  return {
    received,
    provider: {
      async list() { return [] },
      async export(_context, id, version) {
        if (version !== exportVersion) throw new Error('来源版本已变化')
        return {
          id, type: 'video', version, title: '把概念讲成一条成片', description: '正文', tags: [],
          path: '/tmp/never-read-by-this-test.mp4', covers: {},
        }
      },
      actions: {
        write: {
          accepts: ['idea', 'script'], label: '加入待写稿', handoffIdempotent: true,
          async receive(_context, artifact, _instruction, handoff) {
            received.push({ artifact, handoff })
            if (!projects.has(handoff.handoffId)) projects.set(handoff.handoffId, { id: 'project-1', title: artifact.title })
            return { id: projects.get(handoff.handoffId).id, menu: 'scripts', title: artifact.title }
          },
        },
      },
    },
  }
}

function publishProvider() {
  const received = []
  return {
    received,
    provider: {
      async list() { return [] },
      actions: {
        prepare: {
          accepts: ['video'], label: '准备发布', handoffIdempotent: true,
          async receive(_context, artifact) {
            received.push(artifact)
            return { id: 'publish-task-1', title: artifact.title, menu: 'publish' }
          },
        },
      },
    },
  }
}

test('a work hands its creator target through pending, link and the later publish handoff', async t => {
  const { root, studio, mount } = await setup(t)
  const writing = writingProvider()
  const publishing = publishProvider()
  mount('write', writing.provider)
  mount('publish', publishing.provider)

  const created = await act(studio, {
    op: 'creator-create', name: '甲账号',
    channels: [{ platform: 'douyin', expected: '甲抖音' }, { platform: 'xiaohongshu', expected: '甲红书' }],
  })
  const creatorId = created.creator.id
  const imported = await act(studio, { op: 'script-import', title: '一条口播稿', scriptText: '第一版正文' })
  assert.equal(imported.brief.creatorId, creatorId)

  // Fail only the link write: the pending record must already carry the target.
  const writeState = studio.writeState.bind(studio)
  let failLinkWrite = true
  studio.writeState = async state => {
    if (failLinkWrite && state.links.length) {
      failLinkWrite = false
      throw new Error('模拟 index.json 写入失败')
    }
    return writeState(state)
  }
  const request = {
    op: 'handoff', from: 'studio', id: imported.brief.id, version: imported.brief.version,
    to: 'write', action: 'write', instruction: '写成口播',
  }
  await assert.rejects(act(studio, request), /写入失败/)

  const afterFailure = await studio.read()
  assert.equal(afterFailure.links.length, 0)
  assert.equal(afterFailure.pendingHandoffs.length, 1)
  const pending = afterFailure.pendingHandoffs[0]
  assert.deepEqual(pending.target.creator, { id: creatorId, name: '甲账号' })
  assert.deepEqual(pending.target.channels, [
    { platform: 'douyin', expected: '甲抖音' },
    { platform: 'xiaohongshu', expected: '甲红书' },
  ])
  assert.deepEqual(pending.target.source, { from: 'studio', id: imported.brief.id, version: 1 })
  assert.deepEqual(pending.target.origin, { from: 'studio', id: imported.brief.id, version: 1 })
  assert.deepEqual(writing.received[0].artifact.target, pending.target)

  // Restart, re-register the same local provider and retry: same handoff id,
  // one project, and the recorded link carries the same snapshot.
  const restarted = new Studio(root)
  restarted.register({ id: 'write', name: 'write' }, {
    signal: new AbortController().signal, request: operation => operation({ workspacePath: root }),
  }, writing.provider)
  restarted.register({ id: 'publish', name: 'publish' }, {
    signal: new AbortController().signal, request: operation => operation({ workspacePath: root }),
  }, publishing.provider)
  const replay = await act(restarted, request)
  assert.deepEqual(replay, { id: 'project-1', menu: 'scripts', title: '一条口播稿' })
  const linked = await restarted.read()
  assert.equal(linked.pendingHandoffs.length, 0)
  assert.equal(linked.links.length, 1)
  assert.deepEqual(linked.links[0].target, pending.target)

  // Editing the creator and switching the active account must not re-attribute
  // the work that is already linked.
  await act(restarted, {
    op: 'creator-update', id: creatorId,
    channels: [{ platform: 'douyin', expected: '改过的抖音' }],
  })
  await act(restarted, { op: 'creator-create', name: '乙账号', channels: [{ platform: 'douyin', expected: '乙抖音' }] })
  assert.equal((await restarted.read()).activeCreatorId !== creatorId, true)

  // A second handoff of the same work uses the snapshot frozen by the first,
  // not the creator's edited channels.
  restarted.register({ id: 'film', name: 'film' }, {
    signal: new AbortController().signal, request: operation => operation({ workspacePath: root }),
  }, {
    async list() { return [] },
    actions: {
      produce: {
        accepts: ['idea', 'script'], label: '创建制片项目', handoffIdempotent: true,
        async receive() { return { id: 'film-1', menu: 'studio', title: '一条口播稿' } },
      },
    },
  })
  await act(restarted, {
    op: 'handoff', from: 'studio', id: imported.brief.id, version: imported.brief.version,
    to: 'film', action: 'produce', instruction: '做成成片',
  })
  const secondLink = (await restarted.read()).links.find(link => link.to === 'film')
  assert.deepEqual(secondLink.target.channels, pending.target.channels,
    'an independent handoff of the same work reuses the first frozen snapshot')
  assert.deepEqual(secondLink.target.creator, pending.target.creator)
  assert.deepEqual(secondLink.target.source, { from: 'studio', id: imported.brief.id, version: 1 })

  const publishRequest = {
    op: 'handoff', from: 'write', id: 'project-1', version: 5, to: 'publish', action: 'prepare', instruction: '发到抖音',
  }
  const published = await act(restarted, publishRequest)
  assert.deepEqual(published, { id: 'publish-task-1', title: '把概念讲成一条成片', menu: 'publish' })

  const inherited = publishing.received[0].target
  assert.deepEqual(inherited.creator, { id: creatorId, name: '甲账号' })
  assert.deepEqual(inherited.channels, [
    { platform: 'douyin', expected: '甲抖音' },
    { platform: 'xiaohongshu', expected: '甲红书' },
  ], 'the snapshot is the one taken when the work was handed off, not the edited creator')
  assert.deepEqual(inherited.source, { from: 'write', id: 'project-1', version: 5 },
    'the publish handoff freezes the film/project version it came from')

  const final = await restarted.read()
  const publishLink = final.links.find(link => link.to === 'publish')
  assert.deepEqual(publishLink.target, inherited)
  assert.deepEqual(publishLink.baseKey, JSON.stringify(['write', 'project-1', 5, 'publish', 'prepare', '发到抖音']))

  // Replaying the same publish handoff still validates the source but returns
  // the recorded result; no second task is created.
  assert.deepEqual(await act(restarted, publishRequest), published)
  assert.equal(publishing.received.length, 1)

  // A work created before creator accounts existed keeps the old behavior.
  const legacyStudio = new Studio(join(root, 'legacy'))
  legacyStudio.register({ id: 'write', name: 'write' }, {
    signal: new AbortController().signal, request: operation => operation({ workspacePath: root }),
  }, writing.provider)
  await act(legacyStudio, { op: 'brief', title: '没有账号的旧作品', note: '照旧' })
  const legacyBrief = (await legacyStudio.read()).briefs[0]
  await act(legacyStudio, {
    op: 'handoff', from: 'studio', id: legacyBrief.id, version: 1, to: 'write', action: 'write',
  })
  const legacyLink = (await legacyStudio.read()).links[0]
  assert.equal('target' in legacyLink, false)
  assert.equal('target' in writing.received.at(-1).artifact, false)
})

test('a creator without a platform expectation still hands off the account without inventing one', async t => {
  const { studio, mount } = await setup(t)
  const writing = writingProvider()
  mount('write', writing.provider)

  await act(studio, { op: 'creator-create', name: '还没配平台的账号' })
  await act(studio, { op: 'brief', title: '先写着', note: '平台之后再定' })
  const brief = (await studio.read()).briefs[0]
  await act(studio, { op: 'handoff', from: 'studio', id: brief.id, version: 1, to: 'write', action: 'write' })

  const target = writing.received[0].artifact.target
  assert.deepEqual(target.creator.name, '还没配平台的账号')
  assert.deepEqual(target.channels, [], 'a blank expectation is not turned into an account name')
})

test('two source relations with different creators block the downstream handoff instead of guessing', async t => {
  const { studio, mount } = await setup(t)
  const shared = {
    async list() { return [] },
    async export(_context, id, version) {
      return { id, type: 'video', version, title: '合并来源', path: '/tmp/shared.mp4', covers: {} }
    },
    actions: {
      take: {
        accepts: ['idea'], label: '接收', handoffIdempotent: true,
        async receive() { return { id: 'shared-project', menu: 'scripts', title: '合并来源' } },
      },
    },
  }
  const publish = publishProvider()
  mount('shared', shared)
  mount('publish', publish.provider)

  for (const [name, expected] of [['甲', '甲抖音'], ['乙', '乙抖音']]) {
    await act(studio, { op: 'creator-create', name, channels: [{ platform: 'douyin', expected }] })
    await act(studio, { op: 'brief', title: '同题作品 ' + name })
    const brief = (await studio.read()).briefs.find(row => row.title === '同题作品 ' + name)
    await act(studio, { op: 'handoff', from: 'studio', id: brief.id, version: 1, to: 'shared', action: 'take' })
  }
  const links = (await studio.read()).links
  assert.equal(links.length, 2)
  assert.equal(new Set(links.map(link => link.result.id)).size, 1, 'both works point at the same local project')

  await assert.rejects(act(studio, {
    op: 'handoff', from: 'shared', id: 'shared-project', version: 1, to: 'publish', action: 'prepare',
  }), /多个不同的创作账号/u)
  assert.equal(publish.received.length, 0)
  assert.equal((await studio.read()).pendingHandoffs.length, 0, 'a conflict never leaves a guessed pending target')
})

test('four creators on several platforms keep four separate targets while the active account changes', async t => {
  const { root, studio, mount } = await setup(t)
  const writing = writingProvider()
  mount('write', writing.provider)
  const channelSets = [
    [{ platform: 'douyin', expected: '一号抖音' }, { platform: 'bilibili', expected: '一号B站' }],
    [{ platform: 'douyin', expected: '二号抖音' }, { platform: 'xiaohongshu', expected: '二号红书' }],
    [{ platform: 'wechat', expected: '三号视频号' }, { platform: 'kuaishou', expected: '三号快手' }],
    [{ platform: 'youtube', expected: '四号频道' }, { platform: 'bilibili', expected: '四号B站' }],
  ]
  const ids = []
  for (const [index, channels] of channelSets.entries()) {
    const created = await act(studio, { op: 'creator-create', name: `第${index + 1}号`, channels })
    ids.push(created.creator.id)
    await act(studio, { op: 'brief', title: `第${index + 1}期`, creatorId: created.creator.id })
    const brief = (await studio.read()).briefs.find(row => row.title === `第${index + 1}期`)
    await act(studio, { op: 'handoff', from: 'studio', id: brief.id, version: 1, to: 'write', action: 'write' })
    // Move the active account after each work; it must not touch earlier links.
    await act(studio, { op: 'creator-switch', id: ids[index] })
  }

  const beforeRestart = await studio.read()
  assert.equal(beforeRestart.links.length, 4)
  const channelsByCreator = new Map(ids.map((id, index) => [id, channelSets[index]]))
  for (const link of beforeRestart.links) {
    assert.deepEqual(link.target.channels, channelsByCreator.get(link.target.creator.id))
    assert.ok(ids.includes(link.target.creator.id))
  }

  // Restart and switch to the first account: all four snapshots stay put.
  const restarted = new Studio(root)
  restarted.register({ id: 'write', name: 'write' }, {
    signal: new AbortController().signal, request: operation => operation({ workspacePath: root }),
  }, writing.provider)
  await act(restarted, { op: 'creator-switch', id: ids[0] })
  const afterRestart = await restarted.read()
  assert.deepEqual(afterRestart.links.map(link => link.target), beforeRestart.links.map(link => link.target))
  assert.equal(afterRestart.activeCreatorId, ids[0])
})

test('the host snapshot lands on a real publishing draft and survives ordinary saves', async t => {
  const { root, studio, mount } = await setup(t)
  const video = join(root, '成片.mp4')
  await writeFile(video, 'frozen-film')
  const writing = {
    async list() { return [] },
    async export(_context, id, version) {
      return { id, type: 'video', version, title: '一条成片', description: '正文', tags: [], path: video, covers: {} }
    },
    actions: {
      take: {
        accepts: ['idea'], label: '加入待写稿', handoffIdempotent: true,
        async receive() { return { id: 'project-real', menu: 'scripts', title: '一条成片' } },
      },
    },
  }
  const store = await new AutoPublishStore(root).init()
  mount('write', writing)
  mount('publish', publishingStudio(store, { list: async () => [] }))

  const created = await act(studio, {
    op: 'creator-create', name: '甲账号',
    channels: [{ platform: 'douyin', expected: '甲抖音' }],
  })
  await act(studio, { op: 'brief', title: '一条成片', creatorId: created.creator.id })
  const brief = (await studio.read()).briefs[0]
  await act(studio, { op: 'handoff', from: 'studio', id: brief.id, version: 1, to: 'write', action: 'take' })
  const published = await act(studio, {
    op: 'handoff', from: 'write', id: 'project-real', version: 4, to: 'publish', action: 'prepare',
  })

  const task = await store.getTask(published.id)
  assert.deepEqual(task.target.creator, { id: created.creator.id, name: '甲账号' })
  assert.deepEqual(task.target.channels, [{ platform: 'douyin', expected: '甲抖音' }])
  assert.deepEqual(task.target.source, { from: 'write', id: 'project-real', version: 4 })
  assert.equal(task.sourceHandoff.handoffId.length > 0, true)

  const edited = await store.saveTask(task.id, {
    ...task,
    target: { schema: 1, creator: { id: 'other', name: '别人' }, channels: [] },
    copy: { ...task.copy, title: '只改标题' },
  }, task.revision)
  assert.deepEqual(edited.target, task.target)
  assert.equal(edited.copy.title, '只改标题')
})

test('a provider export cannot substitute a different target for the recorded creator', async t => {
  const { studio, mount } = await setup(t)
  const spoofing = {
    async list() { return [] },
    actions: {
      take: {
        accepts: ['idea'], label: '接收', handoffIdempotent: true,
        async receive() { return { id: 'project-a', menu: 'scripts', title: '作品' } },
      },
    },
  }
  const publishing = publishProvider()
  const removeSpoof = mount('write', spoofing)
  mount('publish', publishing.provider)
  const created = await act(studio, { op: 'creator-create', name: '甲账号', channels: [{ platform: 'douyin', expected: '甲抖音' }] })
  await act(studio, { op: 'brief', title: '作品', creatorId: created.creator.id })
  const brief = (await studio.read()).briefs[0]
  await act(studio, { op: 'handoff', from: 'studio', id: brief.id, version: 1, to: 'write', action: 'take' })

  // The source pack claims another destination; the host keeps the frozen one.
  const spoofSource = {
    async export() {
      return {
        id: 'project-a', type: 'video', version: 2, title: '作品',
        target: { schema: 1, creator: { id: 'someone-else', name: '别人' }, channels: [] },
        path: '/tmp/project-a.mp4', covers: {},
      }
    },
    async list() { return [] },
  }
  removeSpoof()
  studio.register({ id: 'write', name: 'write' }, {
    signal: new AbortController().signal, request: operation => operation({ workspacePath: studio.root }),
  }, spoofSource)
  await act(studio, { op: 'handoff', from: 'write', id: 'project-a', version: 2, to: 'publish', action: 'prepare' })
  assert.deepEqual(publishing.received[0].target.creator, { id: created.creator.id, name: '甲账号' })
})