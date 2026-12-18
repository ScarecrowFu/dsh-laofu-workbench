// End-to-end upload intake against the real on-disk store.
//
// Reproduces the creator path: an episode already has one video from a
// multi-question experiment handoff, one run still says "待补画面", and the
// creator uploads a second, unrelated MP4 from the evidence page. The browser
// only exists as the same three gateway calls (beginUpload / putUpload /
// finishUpload) it makes; no UI, no network, no host paths.
import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdir, mkdtemp, readFile, readdir, rm, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, join } from 'node:path'
import { Readable } from 'node:stream'
import { promisify } from 'node:util'
import test from 'node:test'
import ReviewFilmStore from '../store.mjs'
import { ReviewFilmGateway } from '../gateway.mjs'
import { applyExperimentSet } from '../engine/experiment-set.mjs'

const execFileAsync = promisify(execFile)
const FFMPEG = process.env.LWB_FFMPEG?.trim() || 'ffmpeg'
const CHUNK = 8 * 1024 * 1024

const SCRIPT = `### 第一题
[a] 先看第一题的运行结果。
### 第二题
[b] 再看第二题的运行结果。
`

const EXPERIMENTS = [
  {
    id: 'task-a',
    version: 'v1',
    title: '第一题：速度',
    runs: [{
      id: 'run-a',
      model: { model: '模型甲' },
      status: 'succeeded',
      artifacts: ['runs/task-a/run.mp4'],
    }],
  },
  {
    id: 'task-b',
    version: 'v1',
    title: '第二题：准确率',
    runs: [{
      id: 'run-b',
      model: { model: '模型乙' },
      status: 'succeeded',
      artifacts: ['runs/task-b/run.mp4'],
    }],
  },
]

const AUTO = {
  taskId: 'task-a',
  runId: 'run-a',
  path: 'runs/task-a/run.mp4',
  alias: null,
  bytes: 0,
  sha256: '',
}

function digest(bytes) {
  return createHash('sha256').update(bytes).digest('hex')
}

async function makeMp4(directory, name, { seconds = 0.4, rate = 5, color = 'navy', size = '96x54' } = {}) {
  const path = join(directory, name)
  await execFileAsync(FFMPEG, [
    '-nostdin', '-v', 'error', '-y',
    '-f', 'lavfi', '-i', `color=c=${color}:s=${size}:d=${seconds}:r=${rate}`,
    '-pix_fmt', 'yuv420p', '-c:v', 'libx264', '-preset', 'ultrafast',
    '-movflags', '+faststart', path,
  ], { timeout: 60_000 })
  return { path, bytes: await readFile(path) }
}

async function makeLargeMp4(directory, name) {
  const path = join(directory, name)
  await execFileAsync(FFMPEG, [
    '-nostdin', '-v', 'error', '-y',
    '-f', 'lavfi', '-i', 'testsrc2=size=1280x720:rate=30:duration=5',
    '-pix_fmt', 'yuv420p', '-c:v', 'libx264', '-preset', 'ultrafast',
    '-b:v', '80M', '-movflags', '+faststart', path,
  ], { timeout: 60_000 })
  return { path, bytes: await readFile(path) }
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

/** Create one episode exactly through the merged two-question handoff. */
async function seed(t) {
  const root = await mkdtemp(join(tmpdir(), 'lwb-rf-upload-evidence-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const store = await new ReviewFilmStore(root).init()

  const sourceDir = join(root, 'source')
  await mkdir(sourceDir, { recursive: true })
  const first = await makeMp4(sourceDir, 'run.mp4')
  const firstSha = digest(first.bytes)

  // One selected MP4 answers the first question; the second run has no footage.
  const handed = await applyExperimentSet(store, {
    type: 'experiment-set',
    title: '两项任务补画面',
    experiments: EXPERIMENTS,
    media: [{
      taskId: 'task-a',
      runId: 'run-a',
      path: 'runs/task-a/run.mp4',
      bytes: first.bytes.length,
      sha256: firstSha,
      open: () => Readable.from([first.bytes]),
    }],
  }, { handoffId: 'upload-evidence-handoff' })
  const id = handed.id

  const project = await store.readProject(id)
  await store.saveScript(id, SCRIPT, project.episode.revision)
  return { root, store, id }
}

/** The browser's upload loop, byte-for-byte: 8 MiB slices, base64 per slice. */
async function browserUpload(gateway, id, source, name = basename(source.path)) {
  const bytes = await readFile(source.path)
  const begin = await gateway.beginUpload({ id, name, size: bytes.length })
  assert.equal(begin.chunkLimit, CHUNK)
  for (let offset = 0; offset < bytes.length; offset += begin.chunkLimit) {
    const slice = bytes.subarray(offset, Math.min(bytes.length, offset + begin.chunkLimit))
    await gateway.putUpload({ id, uploadId: begin.uploadId, data: slice.toString('base64') })
  }
  return gateway.finishUpload({ id, uploadId: begin.uploadId })
}

test('uploading a second MP4 through the page path adds an analyzable asset that survives reopen', async (t) => {
  const seeded = await seed(t)
  const { root, id } = seeded
  const gateway = gatewayFor(seeded.store, root)

  const before = await gateway.getEpisode({ id })
  assert.equal(Object.keys(JSON.parse(before.assets)).length, 1, 'the handoff starts with one video')
  assert.equal(before.facts.includes('"manual"'), false)
  const automatic = JSON.parse(before.facts).evidence.media[0]
  assert.equal(automatic.taskId, AUTO.taskId)
  assert.equal(automatic.runId, AUTO.runId)
  assert.equal(automatic.path, AUTO.path)

  const externalDir = join(root, 'external')
  await mkdir(externalDir, { recursive: true })
  const second = await makeMp4(externalDir, 'second-cut.mp4', {
    seconds: 0.8, rate: 8, color: 'teal', size: '128x72',
  })
  const secondSha = digest(second.bytes)

  const finished = await browserUpload(gateway, id, second)
  assert.equal(finished.added, 1, 'finishUpload must register exactly the new file')
  assert.equal(finished.file, 'media/second-cut.mp4')

  const storedAssets = finished.assets
  assert.equal(Object.keys(storedAssets).length, 2, 'assets table now holds both videos')
  const addedAlias = Object.keys(storedAssets).find((alias) => storedAssets[alias].file === 'media/second-cut.mp4')
  assert.ok(addedAlias, 'the uploaded file has an asset entry')

  const addedMedia = finished.media[addedAlias]
  assert.equal(addedMedia.error, undefined, `analysis must succeed: ${addedMedia.error}`)
  assert.equal(addedMedia.kind, 'video')
  assert.ok(addedMedia.duration > 0, 'duration is probed')
  assert.equal(addedMedia.sha256, secondSha, 'the stored digest matches the uploaded bytes')
  assert.equal(addedMedia.size, second.bytes.length)
  assert.match(addedMedia.thumb, /^data:image\/jpeg;base64,/u, 'a contact sheet is generated')

  // The on-disk table, not just the response, has both entries.
  const onDisk = JSON.parse(await readFile(join(seeded.store.episodeDir(id), 'assets.json'), 'utf8'))
  assert.equal(Object.keys(onDisk).length, 2)
  assert.equal((await stat(join(seeded.store.episodeDir(id), 'media/second-cut.mp4'))).isFile(), true)
  assert.deepEqual(await readdir(join(seeded.store.episodeDir(id), 'uploads')), [],
    'the temporary upload directory is removed')

  // A refresh is a brand-new store + gateway over the same directory.
  const reopenedStore = await new ReviewFilmStore(root).init()
  const reopened = gatewayFor(reopenedStore, root)
  const afterReload = await reopened.getEpisode({ id })
  const reloadedAssets = JSON.parse(afterReload.assets)
  assert.equal(Object.keys(reloadedAssets).length, 2, 'reopening keeps the uploaded asset')
  assert.equal(reloadedAssets[addedAlias].file, 'media/second-cut.mp4')
  assert.equal((await reopened.episodeMedia({ id })).media[addedAlias].error, undefined,
    'the uploaded video re-analyzes after reopen')

  // The missing run can name the uploaded asset with no path from the browser.
  const revision = afterReload.episode.revision
  const linked = await reopened.linkFootage({
    id,
    taskId: 'task-b',
    runId: 'run-b',
    alias: addedAlias,
    expectedRevision: revision,
  })
  assert.equal(linked.changed, true)
  assert.equal(linked.media.length, 2, 'the automatic entry stays alongside the manual one')
  const manual = linked.media.find((item) => item.manual === true)
  assert.deepEqual(manual, {
    taskId: 'task-b',
    runId: 'run-b',
    path: 'media/second-cut.mp4',
    bytes: second.bytes.length,
    sha256: secondSha,
    alias: addedAlias,
    manual: true,
  })
  assert.equal(JSON.stringify(linked).includes(root), false, 'no absolute path leaks')

  // The linked run is visible again after another reopen.
  const finalStore = await new ReviewFilmStore(root).init()
  const finalGateway = gatewayFor(finalStore, root)
  const afterLinkReload = await finalGateway.getEpisode({ id })
  assert.deepEqual(JSON.parse(afterLinkReload.facts).evidence.media, linked.media,
    'the manual link persists in facts.json')
  assert.match(afterLinkReload.plan.stages.find((stage) => stage.id === 'evidence').detail, /2 个素材/u)

  // Unlink removes only the manual record; the uploaded file and asset survive.
  const unlinked = await finalGateway.unlinkFootage({
    id,
    taskId: 'task-b',
    runId: 'run-b',
    alias: addedAlias,
    expectedRevision: afterLinkReload.episode.revision,
  })
  assert.equal(unlinked.changed, true)
  assert.deepEqual(unlinked.media, [automatic])

  const reopenedAgain = gatewayFor(await new ReviewFilmStore(root).init(), root)
  const afterUnlink = await reopenedAgain.getEpisode({ id })
  assert.deepEqual(JSON.parse(afterUnlink.facts).evidence.media.map((item) => item.manual === true), [false])
  assert.deepEqual(Object.keys(JSON.parse(afterUnlink.assets)).sort(), Object.keys(onDisk).sort(),
    'unlink never removes the uploaded asset')
  assert.equal((await stat(join(finalStore.episodeDir(id), 'media/second-cut.mp4'))).isFile(), true)
})

test('a multi-chunk upload is assembled byte-for-byte into one new asset', async (t) => {
  const seeded = await seed(t)
  const gateway = gatewayFor(seeded.store, seeded.root)
  const externalDir = join(seeded.root, 'external')
  await mkdir(externalDir, { recursive: true })
  const large = await makeLargeMp4(externalDir, 'long-demo.mp4')
  assert.ok(large.bytes.length > CHUNK, 'fixture must need more than one 8 MiB chunk')

  const finished = await browserUpload(gateway, seeded.id, large)
  assert.equal(finished.added, 1)
  const alias = Object.keys(finished.assets).find((key) => finished.assets[key].file === finished.file)
  assert.ok(alias)
  assert.equal(finished.media[alias].sha256, digest(large.bytes), 'all chunks arrive in order')
  assert.equal(finished.media[alias].size, large.bytes.length)
  assert.equal(finished.media[alias].error, undefined)
  assert.equal(Object.keys(JSON.parse(await readFile(join(seeded.store.episodeDir(seeded.id), 'assets.json'), 'utf8'))).length, 2)
})

test('an upload is refused when its declared size and the sent bytes disagree', async (t) => {
  const seeded = await seed(t)
  const gateway = gatewayFor(seeded.store, seeded.root)
  const begin = await gateway.beginUpload({
    id: seeded.id,
    name: 'bad.mp4',
    size: 64,
  })
  await assert.rejects(
    gateway.putUpload({ id: seeded.id, uploadId: begin.uploadId, data: Buffer.alloc(65).toString('base64') }),
    (error) => error?.code === 'UPLOAD_INVALID',
  )
  await assert.rejects(
    gateway.finishUpload({ id: seeded.id, uploadId: begin.uploadId }),
    (error) => error?.code === 'UPLOAD_INCOMPLETE',
  )
  const project = await seeded.store.readProject(seeded.id)
  assert.equal(Object.keys(project.assets).length, 1, 'a failed upload never enters the asset table')
})