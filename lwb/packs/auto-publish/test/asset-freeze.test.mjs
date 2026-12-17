import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { access, mkdir, mkdtemp, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import sharp from 'sharp'
import { AutoPublishStore, defaultAccounts } from '../auto-publish-store.mjs'
import { publishingStudio } from '../studio.mjs'
import { preparePlan } from '../auto-publish-plan.mjs'
import { checkWork, blockingIssues } from '../auto-publish-constraints.mjs'
import { contractOf, normalizeTask } from '../auto-publish-task.mjs'
import { fileDigest } from '../auto-publish-content.mjs'
import { COVER_EXT } from '../auto-publish-importer.mjs'

function sha256(buffer) {
  return createHash('sha256').update(buffer).digest('hex')
}

const EGO = { available: true, profiles: [{ id: 'work', isDefault: true }] }

async function workspace(t) {
  const root = await mkdtemp(join(tmpdir(), 'ap-assets-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const store = await new AutoPublishStore(root).init()
  const studio = publishingStudio(store, { list: async () => [] })
  return { root, store, studio }
}

/** Real small JPEG/PNG covers so sharp has something honest to crop. */
async function fixture(root, { landscape = true, portrait = true } = {}) {
  const source = join(root, 'source')
  await mkdir(source, { recursive: true })
  const video = join(source, 'film.mp4')
  await writeFile(video, 'source-video-bytes')
  const covers = {}
  if (landscape) {
    covers['16:9'] = join(source, 'cover-land.png')
    await sharp({ create: { width: 160, height: 90, channels: 3, background: { r: 200, g: 40, b: 30 } } }).png().toFile(covers['16:9'])
  }
  if (portrait) {
    covers['9:16'] = join(source, 'cover-port.jpg')
    await sharp({ create: { width: 90, height: 160, channels: 3, background: { r: 30, g: 40, b: 200 } } }).jpeg().toFile(covers['9:16'])
  }
  return { video, covers, landscape: covers['16:9'], portrait: covers['9:16'] }
}

function delivery(video, covers) {
  return {
    type: 'video', version: 1, title: '如何用一杯咖啡解释萃取', description: '正文内容',
    path: video, covers, tags: ['咖啡'],
  }
}

function coverMissing(task) {
  return blockingIssues(checkWork(contractOf(task))).filter(issue => issue.code === 'COVER_MISSING')
}

test('handoff freezes video and supplied covers, then derives the missing 4:3 and 3:4 covers', async t => {
  const { root, store, studio } = await workspace(t)
  const { video, covers, landscape, portrait } = await fixture(root)
  const before = await readFile(video)
  const { id } = await studio.actions.prepare.receive({}, delivery(video, covers), '发到抖音和B站')
  const task = await store.getTask(id)
  const assets = join(root, 'data', 'assets', id)

  // The task points at its own frozen copies, not the studio's mutable files.
  assert.equal(dirname(task.video.path), assets)
  assert.notEqual(task.video.path, video)
  assert.equal(task.video.name, 'film.mp4')
  assert.equal(task.video.bytes, before.length)
  assert.equal(await readFile(task.video.path, 'utf8'), 'source-video-bytes')
  assert.equal(task.covers['16:9'], join(assets, 'cover-16x9.png'))
  assert.equal(task.covers['9:16'], join(assets, 'cover-9x16.jpg'))
  assert.notEqual(task.covers['16:9'], landscape)
  assert.notEqual(task.covers['9:16'], portrait)

  // Original path + digest are kept for audit.
  assert.equal(task.sourceAssets.schema, 1)
  assert.equal(task.sourceAssets.video.sourcePath, video)
  assert.equal(task.sourceAssets.video.frozenPath, task.video.path)
  assert.equal(task.sourceAssets.video.sha256, sha256(before))
  assert.equal(task.sourceAssets.covers['16:9'].sourcePath, landscape)
  assert.equal(task.sourceAssets.covers['16:9'].sha256, sha256(await readFile(landscape)))
  assert.equal(task.sourceAssets.covers['9:16'].sourcePath, portrait)
  assert.equal(task.sourceAssets.covers['9:16'].frozenPath, task.covers['9:16'])

  // Both platform-required ratios are derived from the same-orientation cover.
  assert.equal(task.covers['4:3'], join(assets, 'derived-4x3.jpg'))
  assert.equal(task.covers['3:4'], join(assets, 'derived-3x4.jpg'))
  const wide = task.coversDerived['4:3']
  const tall = task.coversDerived['3:4']
  assert.equal(wide.sourceRatio, '16:9')
  assert.equal(wide.sourcePath, task.covers['16:9'])
  assert.equal(wide.sourceOriginalPath, landscape)
  assert.equal(wide.sourceSha256, task.sourceAssets.covers['16:9'].sha256)
  assert.equal(tall.sourceRatio, '9:16')
  assert.equal(tall.sourcePath, task.covers['9:16'])
  assert.equal(tall.sourceOriginalPath, portrait)
  assert.equal(tall.sourceSha256, task.sourceAssets.covers['9:16'].sha256)

  for (const [ratio, entry] of Object.entries({ '4:3': wide, '3:4': tall })) {
    const meta = await sharp(task.covers[ratio]).metadata()
    assert.equal(meta.format, 'jpeg')
    assert.equal(meta.width, entry.width)
    assert.equal(meta.height, entry.height)
    assert.equal(entry.sha256, sha256(await readFile(entry.path)))
    assert.equal(entry.path, task.covers[ratio])
    assert.equal(entry.format, 'jpeg')
    assert.equal(entry.method, 'sharp-cover-centre')
    const [rw, rh] = ratio.split(':').map(Number)
    assert.equal(meta.width * rh, meta.height * rw, `${ratio} must be exactly ${ratio}`)
    const digest = await fileDigest(task.covers[ratio], COVER_EXT)
    assert.equal(digest.sha256, entry.sha256)
  }
  // Cropping not copying: the derived file has different bytes from the source cover.
  assert.notEqual(wide.sha256, task.sourceAssets.covers['16:9'].sha256)
  assert.notEqual(tall.sha256, task.sourceAssets.covers['9:16'].sha256)

  // The handoff needs no manual cover pick: every platform's ratio is covered.
  assert.deepEqual(coverMissing(task), [])

  const stored = JSON.parse(await readFile(join(root, 'data', 'tasks', `${id}.json`), 'utf8'))
  assert.deepEqual(stored.sourceAssets, task.sourceAssets)
  assert.deepEqual(stored.coversDerived, task.coversDerived)
})

test('editing or deleting the source files after handoff leaves the bound plan unchanged', async t => {
  const { root, store, studio } = await workspace(t)
  const { video, covers, landscape, portrait } = await fixture(root)
  const { id } = await studio.actions.prepare.receive({}, delivery(video, covers), '发到抖音和B站')
  const task = await store.getTask(id)
  const accounts = defaultAccounts()
  const before = await preparePlan(task, accounts, { ego: EGO }, 'now')

  // Mutate or remove every original; the frozen task copy is untouched.
  await writeFile(video, 'DIFFERENT BYTES ENTIRELY')
  await writeFile(landscape, 'no longer an image')
  await rm(portrait)
  const after = await preparePlan(task, accounts, { ego: EGO }, 'now')

  assert.equal(after.contentSha256, task.sourceAssets.video.sha256)
  assert.equal(after.video.path, task.video.path)
  assert.equal(after.digest, before.digest)
  assert.deepEqual(after.items.map(item => item.fingerprint), before.items.map(item => item.fingerprint))
  assert.deepEqual(after.items.map(item => item.id).sort(), ['bilibili', 'douyin'])
  for (const item of after.items) {
    const paths = item.covers.map(row => row[0])
    assert.ok(paths.includes(task.covers['4:3']))
    if (item.id === 'douyin') assert.ok(paths.includes(task.covers['3:4']))
  }
  assert.equal(await readFile(task.video.path, 'utf8'), 'source-video-bytes')
})

test('a same-orientation source fills one missing ratio and leaves the other gap visible', async t => {
  const { root, store, studio } = await workspace(t)
  const { video, landscape } = await fixture(root, { portrait: false })
  const { id } = await studio.actions.prepare.receive({}, delivery(video, { '16:9': landscape }), '发到小红书和B站')
  const task = await store.getTask(id)

  assert.ok(task.covers['4:3'], '16:9 can honestly become 4:3')
  assert.equal(task.coversDerived['4:3'].sourceRatio, '16:9')
  assert.equal(task.covers['3:4'], '', 'a landscape cover must not be cropped into a portrait cover')
  assert.equal(task.coversDerived['3:4'], undefined)
  assert.ok(coverMissing(task).some(issue => issue.platform === 'xiaohongshu' && issue.message.includes('3:4')))
  assert.ok(!coverMissing(task).some(issue => issue.platform === 'bilibili'))
})

test('a portrait source only fills 3:4, and supplied covers are frozen without re-deriving them', async t => {
  const { root, store, studio } = await workspace(t)
  const portraitOnly = join(root, 'portrait-src')
  await mkdir(portraitOnly, { recursive: true })
  const { video, covers } = await fixture(portraitOnly, { landscape: false })
  const first = await studio.actions.prepare.receive({}, delivery(video, covers), '发到小红书和B站')
  const firstTask = await store.getTask(first.id)
  assert.ok(firstTask.covers['3:4'])
  assert.equal(firstTask.coversDerived['3:4'].sourceRatio, '9:16')
  assert.equal(firstTask.covers['4:3'], '', 'a portrait cover must not be cropped into a landscape cover')
  assert.ok(coverMissing(firstTask).some(issue => issue.platform === 'bilibili' && issue.message.includes('4:3')))

  const supplied = await fixture(join(root, 'supplied-src'))
  const { id } = await studio.actions.prepare.receive({}, delivery(supplied.video, {
    '16:9': supplied.covers['16:9'], '4:3': supplied.covers['16:9'], '3:4': supplied.covers['9:16'], '9:16': supplied.covers['9:16'],
  }), '发到抖音和B站')
  const task = await store.getTask(id)
  assert.deepEqual(task.coversDerived, {})
  assert.equal(task.covers['4:3'], join(root, 'data', 'assets', id, 'cover-4x3.png'))
  assert.equal(task.covers['3:4'], join(root, 'data', 'assets', id, 'cover-3x4.jpg'))
  assert.equal(task.sourceAssets.covers['4:3'].sourcePath, supplied.covers['16:9'])
})

test('an unreadable source leaves the cover gap instead of inventing a derived cover', async t => {
  const { root, store, studio } = await workspace(t)
  const { video } = await fixture(root, { portrait: false })
  const bad = join(root, 'not-an-image.png')
  await writeFile(bad, 'definitely not a png')
  const { id } = await studio.actions.prepare.receive({}, delivery(video, { '16:9': bad }), '只发B站')
  const task = await store.getTask(id)

  assert.equal(task.covers['4:3'], '')
  assert.equal(task.coversDerived['4:3'], undefined)
  assert.ok(coverMissing(task).some(issue => issue.platform === 'bilibili' && issue.message.includes('4:3')))
  // Only the finished task directory remains; no temporary freeze directory leaked.
  assert.deepEqual(await readdir(join(root, 'data', 'assets')), [id])
})

test('missing, empty and failed freezes leave no task and no partial copies', async t => {
  const { root, store, studio } = await workspace(t)
  const { video, covers, landscape } = await fixture(root)
  const assetsRoot = join(root, 'data', 'assets')

  await assert.rejects(
    studio.actions.prepare.receive({}, delivery(video, { ...covers, '9:16': join(root, 'missing.jpg') }), '发到抖音'),
    /封面 9:16 已丢失或为空/,
  )
  assert.equal((await store.listTasks()).length, 0)
  assert.deepEqual(await readdir(assetsRoot), [], 'a failure after copying the video must clean the temp directory')

  await assert.rejects(studio.actions.prepare.receive({}, delivery(join(root, 'missing.mp4'), covers), '发到抖音'), /成片已丢失/)
  const empty = join(root, 'empty.mp4')
  await writeFile(empty, '')
  await assert.rejects(studio.actions.prepare.receive({}, delivery(empty, covers), '发到抖音'), /成片已丢失/)
  const emptyCover = join(root, 'empty-cover.jpg')
  await writeFile(emptyCover, '')
  await assert.rejects(
    studio.actions.prepare.receive({}, delivery(video, { '4:3': emptyCover, '3:4': landscape }), '发到抖音'),
    /封面 4:3 已丢失或为空/,
  )
  assert.equal((await store.listTasks()).length, 0)
  assert.deepEqual(await readdir(assetsRoot), [])

  // A destination that cannot be created fails closed too.
  const brokenRoot = await mkdtemp(join(tmpdir(), 'ap-assets-broken-'))
  t.after(() => rm(brokenRoot, { recursive: true, force: true }))
  const brokenStore = await new AutoPublishStore(brokenRoot).init()
  await writeFile(join(brokenRoot, 'data', 'assets'), 'not a directory')
  const brokenStudio = publishingStudio(brokenStore, { list: async () => [] })
  await assert.rejects(brokenStudio.actions.prepare.receive({}, delivery(video, covers), '发到抖音'))
  assert.equal((await brokenStore.listTasks()).length, 0)
})

test('deleting a task removes its frozen copies and legacy tasks still normalise', async t => {
  const { root, store, studio } = await workspace(t)
  const { video, covers } = await fixture(root)
  const { id } = await studio.actions.prepare.receive({}, delivery(video, covers), '发到抖音和B站')
  const task = await store.getTask(id)
  const assets = dirname(task.video.path)

  assert.equal((await stat(assets)).isDirectory(), true)
  await store.deleteTask(id)
  await assert.rejects(access(task.video.path))
  await assert.rejects(stat(assets))
  assert.deepEqual(await store.listTasks(), [])

  const legacy = normalizeTask({
    video: { path: '/tmp/v.mp4', bytes: 3, name: 'v.mp4' },
    copy: { title: '旧任务' },
    covers: { '3:4': '/tmp/c.png' },
  })
  assert.equal(legacy.sourceAssets, null)
  assert.deepEqual(legacy.coversDerived, {})
  assert.equal(legacy.covers['3:4'], '/tmp/c.png')
})

test('source provenance survives a normal edit and stale claims are dropped when paths change', async t => {
  const { root, store, studio } = await workspace(t)
  const { video, covers } = await fixture(root)
  const { id } = await studio.actions.prepare.receive({}, delivery(video, covers), '发到抖音和B站')
  const task = await store.getTask(id)

  const edited = await store.saveTask(id, { ...task, copy: { ...task.copy, title: '改过的标题' } }, task.revision)
  assert.deepEqual(edited.sourceAssets, task.sourceAssets)
  assert.deepEqual(edited.coversDerived, task.coversDerived)

  // Replacing a cover in the form drops only that derived claim.
  const replacement = join(root, 'other-cover.jpg')
  await sharp({ create: { width: 30, height: 40, channels: 3, background: { r: 1, g: 2, b: 3 } } }).jpeg().toFile(replacement)
  const changedCover = await store.saveTask(id, { ...edited, covers: { ...edited.covers, '3:4': replacement } }, edited.revision)
  assert.equal(changedCover.covers['3:4'], replacement)
  assert.equal(changedCover.coversDerived['3:4'], undefined)
  assert.ok(changedCover.coversDerived['4:3'])
  assert.equal(changedCover.sourceAssets.covers['16:9'].frozenPath, task.covers['16:9'])

  // Replacing the video path drops the old frozen-video claim, keeping cover provenance.
  const changedVideo = await store.saveTask(id, {
    ...changedCover, video: { ...changedCover.video, path: join(root, 'another.mp4') },
  }, changedCover.revision)
  assert.equal(changedVideo.sourceAssets.video, null)
  assert.equal(changedVideo.sourceAssets.covers['16:9'].frozenPath, task.covers['16:9'])
})
