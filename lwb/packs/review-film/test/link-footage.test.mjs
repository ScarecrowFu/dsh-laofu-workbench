// "补画面" is an explicit, additive manual link between one question/model run
// and a video that already belongs to this episode. The browser only supplies
// opaque ids; the gateway resolves the path from this episode's assets, proves
// the file is a normal video under media/ and records its measured hash.
import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { mkdir, mkdtemp, readFile, rm, stat, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import test from 'node:test'
import ReviewFilmStore from '../store.mjs'
import { ReviewFilmGateway } from '../gateway.mjs'
import {
  FootageLinkError,
  linkManualFootage,
  relativeMediaFile,
  unlinkManualFootage,
} from '../engine/link-footage.mjs'

const execFileAsync = promisify(execFile)
const FFMPEG = process.env.LWB_FFMPEG?.trim() || 'ffmpeg'

const EXPERIMENTS = [
  {
    id: 'task-a',
    version: 'v1',
    title: '第一题：速度',
    runs: [{ id: 'run-a', model: { model: '模型甲' }, status: 'succeeded' }],
  },
  {
    id: 'task-b',
    version: 'v1',
    title: '第二题：准确率',
    runs: [{ id: 'run-b', model: { model: '模型乙' }, status: 'succeeded' }],
  },
]

function digest(bytes) {
  return createHash('sha256').update(bytes).digest('hex')
}

function baseFacts(media = []) {
  return {
    values: {},
    prices: [0, 0, 0],
    runs: {},
    expect: {},
    evidence: { experiments: EXPERIMENTS, media },
  }
}

const AUTO = {
  taskId: 'task-a',
  runId: 'run-a',
  path: 'runs/task-a/run-a.mp4',
  bytes: 10,
  sha256: 'a'.repeat(64),
  alias: 'auto-a',
}

async function makeMp4(directory, name) {
  const path = join(directory, name)
  await execFileAsync(FFMPEG, [
    '-nostdin', '-v', 'error', '-y',
    '-f', 'lavfi', '-i', 'color=c=navy:s=96x54:d=0.4:r=5',
    '-pix_fmt', 'yuv420p', '-c:v', 'libx264', '-preset', 'ultrafast',
    '-movflags', '+faststart', path,
  ], { timeout: 30_000 })
  return { path, bytes: await readFile(path) }
}

async function makePng(directory, name) {
  const path = join(directory, name)
  await execFileAsync(FFMPEG, [
    '-nostdin', '-v', 'error', '-y',
    '-f', 'lavfi', '-i', 'color=c=green:s=32x32:d=0.1:r=1',
    '-frames:v', '1', path,
  ], { timeout: 30_000 })
  return path
}

function gatewayFor(store, root) {
  const gateway = Object.create(ReviewFilmGateway.prototype)
  gateway.ctx = {
    reviewFilmScope: {
      request: (operation) => operation({ workspacePath: root }),
      signal: undefined,
    },
    reviewFilmStore: store,
    reviewFilmRuns: { active: () => false },
    reviewFilmDoctor: async () => ({}),
  }
  return gateway
}

async function seed(t, { withVideo = true } = {}) {
  const root = await mkdtemp(join(tmpdir(), 'lwb-link-footage-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const store = await new ReviewFilmStore(root).init()
  const created = await store.create('多题手动补画面')
  const dir = store.episodeDir(created.id)
  await mkdir(join(dir, 'media'), { recursive: true })
  const clip = withVideo ? await makeMp4(join(dir, 'media'), 'record.mp4') : null
  const sha = clip ? digest(clip.bytes) : 'a'.repeat(64)
  const assets = {
    rec: {
      file: 'media/record.mp4',
      title: '本期录屏',
      marks: {},
      origin: { kind: 'page-recording', sha256: sha },
    },
    // A second alias for the same file, used to prove an automatic entry is
    // never duplicated by a manual link.
    'auto-a': {
      file: 'media/record.mp4',
      title: '自动录屏',
      marks: {},
      origin: { kind: 'experiment-video', sha256: sha },
    },
  }
  await store.saveAssets(created.id, JSON.stringify(assets), created.revision)
  let project = await store.readProject(created.id)
  await store.saveFacts(created.id, JSON.stringify(baseFacts([AUTO])), project.episode.revision)
  project = await store.readProject(created.id)
  return {
    root,
    store,
    id: created.id,
    dir,
    clip,
    sha,
    assets,
    facts: project.facts,
    revision: project.episode.revision,
    gateway: gatewayFor(store, root),
  }
}

function pendingRuns(facts) {
  const media = Array.isArray(facts?.evidence?.media) ? facts.evidence.media : []
  return EXPERIMENTS.flatMap((exp) => (exp.runs ?? []).map((run) => ({ exp, run })))
    .filter(({ exp, run }) => !media.some((item) => (
      String(item?.taskId) === String(exp.id) && String(item?.runId) === String(run.id)
    ))).length
}

async function rejectsWith(promise, code) {
  await assert.rejects(promise, (error) => {
    assert.ok(error instanceof FootageLinkError, `expected FootageLinkError, got ${error?.name}: ${error?.message}`)
    assert.equal(error.code, code)
    return true
  })
}

test('manual linking uses the episode asset, lowers pending footage, and unlink keeps everything else', async (t) => {
  const seeded = await seed(t)
  const { gateway, id, dir, root, revision } = seeded
  assert.equal(pendingRuns(seeded.facts), 1, 'the second question starts without footage')

  const linked = await gateway.linkFootage({
    id,
    taskId: 'task-b',
    runId: 'run-b',
    alias: 'rec',
    expectedRevision: revision,
  })
  assert.equal(linked.changed, true)
  assert.equal(linked.media.length, 2)
  const manual = linked.media.find((item) => item.manual === true)
  assert.deepEqual({
    taskId: manual.taskId,
    runId: manual.runId,
    path: manual.path,
    bytes: manual.bytes,
    sha256: manual.sha256,
    alias: manual.alias,
    manual: manual.manual,
  }, {
    taskId: 'task-b',
    runId: 'run-b',
    path: 'media/record.mp4',
    bytes: seeded.clip.bytes.length,
    sha256: seeded.sha,
    alias: 'rec',
    manual: true,
  })
  assert.equal(JSON.stringify(linked).includes(root), false, 'no absolute path leaks into the response')

  const afterLink = await seeded.store.readProject(id)
  assert.deepEqual(afterLink.facts.evidence.experiments, EXPERIMENTS, 'the source experiments are untouched')
  assert.deepEqual(afterLink.facts.evidence.media[0], AUTO, 'the automatic entry is preserved')
  assert.equal(pendingRuns(afterLink.facts), 0, 'a manual reference satisfies the pending run')
  assert.equal(afterLink.episode.revision, revision + 1)
  assert.equal((await stat(join(dir, 'media/record.mp4'))).isFile(), true)

  // Linking the same triple again is an idempotent read: no revision bump.
  const replay = await gateway.linkFootage({
    id,
    taskId: 'task-b',
    runId: 'run-b',
    alias: 'rec',
    expectedRevision: afterLink.episode.revision,
  })
  assert.equal(replay.changed, false)
  assert.equal((await seeded.store.readProject(id)).episode.revision, afterLink.episode.revision)

  const unlinked = await gateway.unlinkFootage({
    id,
    taskId: 'task-b',
    runId: 'run-b',
    alias: 'rec',
    expectedRevision: afterLink.episode.revision,
  })
  assert.equal(unlinked.changed, true)
  assert.deepEqual(unlinked.media, [AUTO], 'only the manual item is removed')
  const afterUnlink = await seeded.store.readProject(id)
  assert.deepEqual(afterUnlink.facts.evidence.media, [AUTO])
  assert.equal(afterUnlink.episode.revision, afterLink.episode.revision + 1)
  assert.equal(digest(await readFile(join(dir, 'media/record.mp4'))), seeded.sha, 'the asset file survives unlink')
})

test('linking is restricted to this episode multi-question evidence and known aliases', async (t) => {
  const seeded = await seed(t)
  const { gateway, id, dir, assets, facts, revision } = seeded
  const selection = { taskId: 'task-b', runId: 'run-b', alias: 'rec' }

  await rejectsWith(gateway.linkFootage({ id, ...selection, expectedRevision: revision, taskId: 'other-task' }), 'LINK_TASK')
  await rejectsWith(gateway.linkFootage({ id, ...selection, expectedRevision: revision, runId: 'other-run' }), 'LINK_RUN')
  await rejectsWith(gateway.linkFootage({ id, ...selection, expectedRevision: revision, alias: 'missing' }), 'LINK_ALIAS')
  await rejectsWith(gateway.linkFootage({ id, ...selection, expectedRevision: revision, alias: '' }), 'LINK_SELECTION')

  await rejectsWith(linkManualFootage({
    episodeDir: dir,
    facts: { evidence: { task: 'task-a', runs: [] } },
    assets,
    selection,
  }), 'LINK_NOT_MULTI')
  await rejectsWith(linkManualFootage({
    episodeDir: dir,
    facts: { evidence: { experiments: EXPERIMENTS } },
    assets,
    selection,
  }), 'LINK_MEDIA_MISSING')

  // Automatic evidence can be named but never duplicated/removed by this path.
  await rejectsWith(linkManualFootage({
    episodeDir: dir,
    facts,
    assets,
    selection: { taskId: 'task-a', runId: 'run-a', alias: 'auto-a' },
  }), 'LINK_DUPLICATE')
  await rejectsWith(Promise.resolve().then(() => unlinkManualFootage({
    facts,
    selection: { taskId: 'task-a', runId: 'run-a', alias: 'auto-a' },
  })), 'LINK_AUTOMATIC')
  await rejectsWith(Promise.resolve().then(() => unlinkManualFootage({
    facts,
    selection,
  })), 'LINK_MISSING')
})

test('an uploaded asset without a recorded hash is measured, not rejected', async (t) => {
  const seeded = await seed(t)
  const upload = await makeMp4(join(seeded.dir, 'media'), 'upload.mp4')
  const project = await seeded.store.readProject(seeded.id)
  const outcome = await linkManualFootage({
    episodeDir: seeded.dir,
    facts: project.facts,
    assets: {
      ...seeded.assets,
      upload: { file: 'media/upload.mp4', title: '本期上传', marks: {} },
    },
    selection: { taskId: 'task-b', runId: 'run-b', alias: 'upload' },
  })
  assert.equal(outcome.changed, true)
  assert.equal(outcome.item.manual, true)
  assert.equal(outcome.item.bytes, upload.bytes.length)
  assert.equal(outcome.item.sha256, digest(upload.bytes), 'the actual file hash is stored')
})

test('aliases from a different episode never resolve into this one', async (t) => {
  const seeded = await seed(t)
  const foreign = await seeded.store.create('另一期')
  const foreignDir = seeded.store.episodeDir(foreign.id)
  await mkdir(join(foreignDir, 'media'), { recursive: true })
  const clip = await makeMp4(join(foreignDir, 'media'), 'foreign.mp4')
  await seeded.store.saveAssets(foreign.id, JSON.stringify({
    foreign: { file: 'media/foreign.mp4', title: '别期录屏', origin: { kind: 'page-recording', sha256: digest(clip.bytes) } },
  }), foreign.revision)
  const project = await seeded.store.readProject(seeded.id)

  await rejectsWith(seeded.gateway.linkFootage({
    id: seeded.id,
    taskId: 'task-b',
    runId: 'run-b',
    alias: 'foreign',
    expectedRevision: project.episode.revision,
  }), 'LINK_ALIAS')
})

test('path, type and hash are verified before any manual evidence is written', async (t) => {
  const seeded = await seed(t)
  const { dir, assets, facts, root } = seeded
  const selection = { taskId: 'task-b', runId: 'run-b', alias: 'rec' }

  assert.equal(relativeMediaFile('media/record.mp4'), 'media/record.mp4')
  for (const bad of [
    '/tmp/record.mp4',
    'C:\\record.mp4',
    'media\\record.mp4',
    '../media/record.mp4',
    'media/../record.mp4',
    'media/./record.mp4',
    'media//record.mp4',
    'other/record.mp4',
  ]) {
    assert.throws(() => relativeMediaFile(bad), (error) => error instanceof FootageLinkError && error.code === 'LINK_PATH', bad)
  }

  // A symlink inside media/ that points outside the episode's media folder.
  const outside = await makeMp4(root, 'outside.mp4')
  await symlink(outside.path, join(dir, 'media/link.mp4'))
  await rejectsWith(linkManualFootage({
    episodeDir: dir,
    facts,
    selection: { ...selection, alias: 'escape' },
    assets: { ...assets, escape: { file: 'media/link.mp4', title: '越界' } },
  }), 'LINK_PATH')

  // A directory symlink cannot be used to smuggle a video in.
  const outsideDir = join(root, 'outside-dir')
  await mkdir(outsideDir, { recursive: true })
  await makeMp4(outsideDir, 'evil.mp4')
  await symlink(outsideDir, join(dir, 'media/linked'), 'dir')
  await rejectsWith(linkManualFootage({
    episodeDir: dir,
    facts,
    selection: { ...selection, alias: 'nested' },
    assets: { ...assets, nested: { file: 'media/linked/evil.mp4', title: '越界目录' } },
  }), 'LINK_PATH')

  await rejectsWith(linkManualFootage({
    episodeDir: dir,
    facts,
    selection: { ...selection, alias: 'absolute' },
    assets: { ...assets, absolute: { file: join(dir, 'media/record.mp4'), title: '绝对路径' } },
  }), 'LINK_PATH')

  await makePng(join(dir, 'media'), 'cover.png')
  await rejectsWith(linkManualFootage({
    episodeDir: dir,
    facts,
    selection: { ...selection, alias: 'image' },
    assets: { ...assets, image: { file: 'media/cover.png', title: '图片' } },
  }), 'LINK_NOT_VIDEO')

  await writeFile(join(dir, 'media/fake.mp4'), 'not a video')
  await rejectsWith(linkManualFootage({
    episodeDir: dir,
    facts,
    selection: { ...selection, alias: 'fake' },
    assets: { ...assets, fake: { file: 'media/fake.mp4', title: '假视频' } },
  }), 'LINK_NOT_VIDEO')

  await rejectsWith(linkManualFootage({
    episodeDir: dir,
    facts,
    selection,
    assets: {
      ...assets,
      rec: { ...assets.rec, origin: { ...assets.rec.origin, sha256: '0'.repeat(64) } },
    },
  }), 'LINK_HASH')
  await rejectsWith(linkManualFootage({
    episodeDir: dir,
    facts,
    selection,
    assets: {
      ...assets,
      rec: { ...assets.rec, origin: { ...assets.rec.origin, sha256: 'not-a-hash' } },
    },
  }), 'LINK_HASH')

  const project = await seeded.store.readProject(seeded.id)
  assert.deepEqual(project.facts.evidence.media, [AUTO], 'failed verification writes no manual evidence')
})

test('a stale revision loses cleanly without changing facts', async (t) => {
  const seeded = await seed(t)
  const { gateway, id, revision } = seeded

  await assert.rejects(gateway.linkFootage({
    id,
    taskId: 'task-b',
    runId: 'run-b',
    alias: 'rec',
    expectedRevision: revision - 1,
  }), (error) => error?.code === 'REVISION_CONFLICT')

  const project = await seeded.store.readProject(id)
  assert.equal(project.episode.revision, revision)
  assert.deepEqual(project.facts.evidence.media, [AUTO])
})

test('the client offers a separate manual-link card and marks manual references', async () => {
  const source = await readFile(new URL('../client.js', import.meta.url), 'utf8')
  const start = source.indexOf('    /* multi-evidence helpers: pure, no React or DOM. */')
  const end = source.indexOf('    function MultiEvidencePanel(')
  assert.ok(start >= 0 && end > start)
  const helpers = new Function(`${source.slice(start, end)}
    return { footageLinkView, multiEvidenceView };`)()
  const manual = {
    taskId: 'task-a', runId: 'run-a', path: 'media/record.mp4',
    bytes: 12, sha256: 'c'.repeat(64), alias: 'rec', manual: true,
  }
  const detail = {
    facts: JSON.stringify(baseFacts([
      { taskId: 'task-a', runId: 'run-a', path: 'runs/a.mp4', bytes: 1, sha256: 'a'.repeat(64), alias: 'auto-a' },
      manual,
    ])),
    assets: JSON.stringify({
      rec: { file: 'media/record.mp4', title: '本期录屏' },
      image: { file: 'media/cover.png', title: '封面' },
      escape: { file: '../outside.mp4', title: '越界' },
      absolute: { file: '/tmp/outside.mp4', title: '绝对路径' },
      artifact: { file: 'runs/a.mp4', title: '任务产物' },
    }),
  }
  const footage = helpers.footageLinkView(detail)
  assert.ok(footage)
  assert.deepEqual(footage.videos.map((item) => item.alias), ['rec'], 'only media/ videos are offered')
  assert.deepEqual(footage.questions.map((item) => item.id), ['task-a', 'task-b'])
  assert.deepEqual(footage.questions[0].runs.map((item) => item.id), ['run-a'])
  assert.deepEqual(footage.manualLinks, [{
    taskId: 'task-a', runId: 'run-a', alias: 'rec',
    file: 'media/record.mp4', videoLabel: '本期录屏',
    title: '第一题：速度', model: '模型甲',
  }])
  assert.equal(footage.videos[0].title, '本期录屏', 'the creator sees the asset title or file name first')

  const view = helpers.multiEvidenceView(detail)
  assert.equal(view.pending, 1, 'the manual item only satisfies its own run')
  assert.equal(view.experiments[0].runs[0].media.find((item) => item.alias === 'rec').manual, true)
  assert.equal(view.experiments[0].runs[0].media.find((item) => item.alias === 'auto-a').manual, false)

  for (const needle of [
    "data-footage-link",
    "'linkFootage'",
    "'unlinkFootage'",
    '补画面 · 选题目与视频',
    '选哪道题，哪个模型，用哪段视频',
    '手动参考',
    'expectedRevision: detail.episode.revision',
    '撤销关联',
    "data-footage-toggle",
    "'aria-expanded': manualOpen",
    'manualOpen ? \'收起选择\' : \'手动选画面\'',
  ]) {
    assert.ok(source.includes(needle), `client should contain ${needle}`)
  }
  assert.match(source, /const \[footageOpen, setFootageOpen\] = React\.useState\(false\)/u,
    'the manual picker starts folded')
  assert.match(source, /evidenceView && footageOpen \? h\(FootageLinkPanel/u,
    'the manual card only renders after the folded entry is opened')
  assert.doesNotMatch(source.slice(start, source.indexOf('function RecordingPanel(')), /自动证据|落地/u,
    'the multi-evidence copy avoids technical proof terms')
})

test('the picker names videos by title or file name, never by internal alias alone', () => {
  const source = readFileSync(new URL('../client.js', import.meta.url), 'utf8')
  const start = source.indexOf('    /* multi-evidence helpers: pure, no React or DOM. */')
  const end = source.indexOf('    function MultiEvidencePanel(')
  const helpers = new Function(`${source.slice(start, end)}
    return { footageLinkView };`)()
  const facts = JSON.stringify({
    values: {}, prices: [0, 0, 0], runs: {}, expect: {},
    evidence: {
      experiments: [{ id: 'task-a', title: '第一题', runs: [{ id: 'run-a', model: '模型甲', status: 'succeeded' }] }],
      media: [],
    },
  })
  const footage = helpers.footageLinkView({
    facts,
    assets: JSON.stringify({
      '内部别名': { file: 'media/interview-clip.mp4' },
      '既有标题': { file: 'media/second-clip.mp4', title: '封面采访' },
    }),
  })
  assert.deepEqual(footage.videos.map((item) => item.title), ['interview-clip.mp4', '封面采访'])
  assert.deepEqual(footage.videos.map((item) => item.alias), ['内部别名', '既有标题'],
    'the alias is kept only for the detail line and matching')
})