// Studio → publish handoff: the host freezes a bounded, per-platform copy of
// the writing preferences with the source of every field. The snapshot follows
// the work's own creator and explicit series, survives pending retries and
// ordinary saves, and never lets a source pack or the active account rewrite
// it. Local providers, synthetic media and a temporary product root only.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Studio } from '../studio.mjs'
import { AutoPublishStore } from '../../packs/auto-publish/auto-publish-store.mjs'
import { publishingStudio } from '../../packs/auto-publish/studio.mjs'

const T0 = Date.parse('2026-12-18T20:00:00+08:00')

async function setup(t) {
  const root = await mkdtemp(join(tmpdir(), 'studio-publish-pref-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const clock = { ms: T0 }
  const studio = new Studio(root, { now: () => clock.ms })
  const store = await new AutoPublishStore(join(root, 'publish')).init()
  return { root, studio, store, clock }
}

const act = async (studio, input) => studio.change({ ...input, revision: (await studio.read()).revision })

function mount(studio, id, provider) {
  studio.register({ id, name: id }, {
    signal: new AbortController().signal, request: operation => operation({ workspacePath: studio.root }),
  }, provider)
}

/** A local film target: it claims to offer a video and may try to smuggle prefs. */
function filmProvider(videoPath) {
  const received = []
  return {
    received,
    provider: {
      async list() { return [] },
      async export(_context, id, version) {
        return {
          id, type: 'video', version, title: '一条咖啡成片', description: '正文', tags: [],
          path: videoPath, covers: {},
          preferences: { schema: 1, platforms: { douyin: [{ key: 'style', value: '源包伪造的风格', source: 'general' }] } },
        }
      },
      actions: {
        take: {
          accepts: ['idea', 'script'], label: '创建制片项目', handoffIdempotent: true,
          async receive(_context, artifact) {
            received.push(artifact)
            return { id: 'film-1', menu: 'studio', title: artifact.title }
          },
        },
      },
    },
  }
}

function fieldsOf(task, platform) {
  return Object.fromEntries((task.preferences?.platforms?.[platform] || []).map(field => [field.key, field]))
}

async function seed(t) {
  const context = await setup(t)
  const { root, studio } = context
  const video = join(root, '成片.mp4')
  await writeFile(video, 'synthetic-film-bytes')

  const first = await act(studio, {
    op: 'creator-create', name: '甲账号', audience: '甲账号观众', style: '甲账号风格',
    channels: [{ platform: 'douyin', expected: '甲抖音' }, { platform: 'bilibili', expected: '甲B站' }],
  })
  await act(studio, {
    op: 'creator-create', name: '乙账号', audience: '乙账号观众', style: '乙账号风格',
    channels: [{ platform: 'douyin', expected: '乙抖音' }, { platform: 'xiaohongshu', expected: '乙红书' }],
  })
  await act(studio, { op: 'profile', name: '老傅', audience: '通用观众', style: '通用风格' })
  await act(studio, { op: 'preference', scope: 'general', values: { tone: '通用语气', avoid: '通用避免', notes: '通用补充' } })
  await act(studio, { op: 'preference', scope: 'platform', key: 'douyin', values: { audience: '抖音观众', tone: '首次语气' } })
  await act(studio, { op: 'preference', scope: 'platform', key: 'bilibili', values: { tone: 'B站语气' } })
  await act(studio, { op: 'preference', scope: 'series', key: '咖啡', values: { style: '系列风格', avoid: '系列避免' } })
  return { ...context, video, first }
}

test('publish handoff freezes per-platform preferences with provenance and no cross-account leak', async t => {
  const { studio, store, video, first } = await seed(t)
  const film = filmProvider(video)
  mount(studio, 'film', film.provider)
  mount(studio, 'publish', publishingStudio(store, { list: async () => [] }))

  const brief = (await act(studio, {
    op: 'brief', title: '咖啡萃取', series: '咖啡', note: '', creatorId: first.creator.id,
  })).brief
  await act(studio, { op: 'handoff', from: 'studio', id: brief.id, version: 1, to: 'film', action: 'take' })
  // Another account is active now. The publish snapshot must still follow the
  // work's frozen creator and its explicit series.
  await act(studio, { op: 'creator-switch', id: (await studio.read()).creators.find(row => row.name === '乙账号').id })
  const published = await act(studio, {
    op: 'handoff', from: 'film', id: 'film-1', version: 4, to: 'publish', action: 'prepare', instruction: '发到抖音',
  })
  const task = await store.getTask(published.id)

  assert.equal(task.preferences.schema, 1)
  assert.deepEqual(task.preferences.work, { from: 'studio', id: brief.id, version: 1 })
  assert.deepEqual(task.preferences.account, { id: first.creator.id, name: '甲账号' })
  assert.equal(task.preferences.series, '咖啡')
  assert.equal(task.preferences.capturedAt, new Date(T0).toISOString())
  assert.deepEqual(Object.keys(task.preferences.platforms).sort(), ['bilibili', 'douyin'],
    'only the platforms of the work target are resolved, never another account channel')

  const douyin = fieldsOf(task, 'douyin')
  assert.deepEqual(
    { value: douyin.audience.value, source: douyin.audience.source },
    { value: '抖音观众', source: 'platform' },
  )
  assert.deepEqual({ value: douyin.style.value, source: douyin.style.source }, { value: '系列风格', source: 'series' })
  assert.deepEqual({ value: douyin.tone.value, source: douyin.tone.source }, { value: '首次语气', source: 'platform' })
  assert.deepEqual({ value: douyin.avoid.value, source: douyin.avoid.source }, { value: '系列避免', source: 'series' })
  assert.deepEqual({ value: douyin.notes.value, source: douyin.notes.source }, { value: '通用补充', source: 'general' })

  const bilibili = fieldsOf(task, 'bilibili')
  assert.deepEqual(
    { value: bilibili.audience.value, source: bilibili.audience.source },
    { value: '甲账号观众', source: 'account' },
    'the work creator fills a field the saved layers did not set',
  )
  assert.deepEqual({ value: bilibili.tone.value, source: bilibili.tone.source }, { value: 'B站语气', source: 'platform' })

  const serialized = JSON.stringify(task.preferences)
  assert.equal(serialized.includes('源包伪造'), false, 'the source pack cannot supply the snapshot')
  assert.equal(serialized.includes('乙账号'), false, 'switching the active account does not leak into the work')
  assert.equal(serialized.includes('乙账号观众'), false)
  assert.equal('xiaohongshu' in task.preferences.platforms, false)

  // A normal save can change the draft wording but never the frozen snapshot.
  const saved = await store.saveTask(task.id, {
    ...task,
    copy: { ...task.copy, title: '只改标题' },
    preferences: { schema: 1, platforms: { douyin: [{ key: 'style', value: '普通保存伪造', source: 'general' }] } },
  }, task.revision)
  assert.equal(saved.copy.title, '只改标题')
  assert.deepEqual(saved.preferences, task.preferences)

  // A later handoff of the same film still validates the source; it replays the
  // recorded result instead of creating a second task.
  assert.deepEqual(await act(studio, {
    op: 'handoff', from: 'film', id: 'film-1', version: 4, to: 'publish', action: 'prepare', instruction: '发到抖音',
  }), published)
  assert.equal((await store.listTasks()).length, 1)
})

test('an empty series stays empty instead of being guessed from the title', async t => {
  const { studio, store, video, first } = await seed(t)
  mount(studio, 'film', filmProvider(video).provider)
  mount(studio, 'publish', publishingStudio(store, { list: async () => [] }))
  const brief = (await act(studio, {
    op: 'brief', title: '咖啡萃取', series: '', note: '', creatorId: first.creator.id,
  })).brief
  await act(studio, { op: 'handoff', from: 'studio', id: brief.id, version: 1, to: 'film', action: 'take' })
  const published = await act(studio, {
    op: 'handoff', from: 'film', id: 'film-1', version: 4, to: 'publish', action: 'prepare',
  })
  const task = await store.getTask(published.id)
  assert.equal(task.preferences.series, '')
  const douyin = fieldsOf(task, 'douyin')
  assert.equal(douyin.style.value, '甲账号风格', 'style falls through the general layer to the work creator')
  assert.equal(douyin.style.source, 'account')
  assert.equal(JSON.stringify(task.preferences).includes('系列风格'), false,
    'a saved series named 咖啡 is not applied to a work whose own series is empty')
})

test('archiving the origin work keeps its series in the publish snapshot', async t => {
  const { studio, store, video, first } = await seed(t)
  mount(studio, 'film', filmProvider(video).provider)
  mount(studio, 'publish', publishingStudio(store, { list: async () => [] }))
  const brief = (await act(studio, {
    op: 'brief', title: '咖啡萃取', series: '咖啡', note: '', creatorId: first.creator.id,
  })).brief
  await act(studio, { op: 'handoff', from: 'studio', id: brief.id, version: 1, to: 'film', action: 'take' })
  await act(studio, { op: 'archive', id: brief.id })
  const published = await act(studio, {
    op: 'handoff', from: 'film', id: 'film-1', version: 4, to: 'publish', action: 'prepare',
  })
  const task = await store.getTask(published.id)
  assert.equal(task.preferences.series, '咖啡')
  const douyin = fieldsOf(task, 'douyin')
  assert.deepEqual({ value: douyin.style.value, source: douyin.style.source },
    { value: '系列风格', source: 'series' },
    'an archived work still owns the series it explicitly saved')
})

test('a pending publish retry reuses the snapshot taken on the first attempt', async t => {
  const { root, studio, store, video, first } = await seed(t)
  mount(studio, 'film', filmProvider(video).provider)
  const brief = (await act(studio, {
    op: 'brief', title: '咖啡萃取', series: '咖啡', note: '', creatorId: first.creator.id,
  })).brief
  await act(studio, { op: 'handoff', from: 'studio', id: brief.id, version: 1, to: 'film', action: 'take' })

  // Fail before the target creates anything, so the retry must create the
  // draft from the pending record rather than from today's settings.
  const publishing = publishingStudio(store, { list: async () => [] })
  let failOnce = true
  mount(studio, 'publish', {
    async list() { return [] },
    actions: {
      prepare: {
        accepts: ['video'], label: '准备发布', handoffIdempotent: true,
        async receive(context, videoInput, instruction, handoff) {
          if (failOnce) { failOnce = false; throw new Error('模拟发布目标暂时不可用') }
          return publishing.actions.prepare.receive(context, videoInput, instruction, handoff)
        },
      },
    },
  })
  const request = {
    op: 'handoff', from: 'film', id: 'film-1', version: 4, to: 'publish', action: 'prepare', instruction: '发到抖音',
  }
  await assert.rejects(act(studio, request), /暂时不可用/)
  const failed = await studio.read()
  assert.equal(failed.links.filter(link => link.to === 'publish').length, 0)
  assert.equal(failed.pendingHandoffs.length, 1)
  const frozen = failed.pendingHandoffs[0].preferences
  assert.equal(fieldsOf({ preferences: frozen }, 'douyin').tone.value, '首次语气')

  // The settings change after the failure; the retry must not drift.
  await act(studio, { op: 'preference', scope: 'platform', key: 'douyin', values: { audience: '抖音观众', tone: '重试后语气' } })
  const restarted = new Studio(root, { now: () => T0 })
  mount(restarted, 'film', filmProvider(video).provider)
  mount(restarted, 'publish', publishingStudio(store, { list: async () => [] }))
  const published = await act(restarted, request)
  const task = await store.getTask(published.id)
  assert.deepEqual(task.preferences, frozen)
  assert.equal(fieldsOf(task, 'douyin').tone.value, '首次语气')
  assert.equal((await restarted.read()).pendingHandoffs.length, 0)
})
