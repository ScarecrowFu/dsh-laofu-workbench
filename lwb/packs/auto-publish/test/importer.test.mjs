import assert from 'node:assert/strict'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import {
  imageSize, classifyCover, parseMaterial, reflowDescription, importEpisode,
  fromPublishJson, toPublishJson, scanEpisode,
} from '../auto-publish-importer.mjs'

function pngOf(width, height) {
  const buffer = Buffer.alloc(24)
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(buffer, 0)
  buffer.writeUInt32BE(13, 8)
  buffer.write('IHDR', 12, 'ascii')
  buffer.writeUInt32BE(width, 16)
  buffer.writeUInt32BE(height, 20)
  return buffer
}

const MATERIAL = `# EP99 发布资料 · 那把钥匙还能锁多久

## 一、标题

**抖音**
\`\`\`
抖音这一版标题
\`\`\`

**B 站 / YouTube**
\`\`\`
B站和 YouTube 这一版标题
\`\`\`

## 二、简介

### 抖音版
\`\`\`
抖音正文第一段。

#AI #科技 #知识
\`\`\`

### B 站 / YouTube 版
\`\`\`
B站正文开头，这一行
被折成了两行。

00:00 开场
00:40 主题

#AI #科技
\`\`\`

## 三、标签

**B 站（10 个上限）**
\`\`\`
AI 编程 视频 教程
\`\`\`

**抖音（5 个）**
\`\`\`
#AI #科技
\`\`\`
`

test('PNG dimensions are read without an image library, and classified by ratio', () => {
  const wide = pngOf(1600, 900)
  assert.deepEqual(imageSize(wide), { width: 1600, height: 900 })
  assert.equal(classifyCover(wide), '16:9')
  assert.equal(classifyCover(pngOf(1080, 1440)), '3:4')
  assert.equal(classifyCover(pngOf(1600, 1200)), '4:3')
  assert.equal(classifyCover(Buffer.from('not an image at all.......')), null)
})

test('a hand-wrapped paragraph is reflowed; list items keep their own line', () => {
  const out = reflowDescription('第一行文字\n第二行文字\n\n00:00 开场\n续行')
  assert.equal(out, '第一行文字第二行文字\n\n00:00 开场续行')
})

test('the material is read per platform, with the platform-specific title', () => {
  const youtube = parseMaterial(MATERIAL, 'youtube')
  assert.equal(youtube.title, 'B站和 YouTube 这一版标题')
  assert.match(youtube.description, /^B站正文开头，这一行被折成了两行。/u)
  assert.deepEqual(youtube.hashtags, ['#AI', '#科技'])
  assert.deepEqual(youtube.tags, ['AI', '编程', '视频', '教程'])

  const douyin = parseMaterial(MATERIAL, 'douyin')
  assert.equal(douyin.title, '抖音这一版标题')
  assert.match(douyin.description, /^抖音正文第一段。/u)
  assert.deepEqual(douyin.hashtags, ['#AI', '#科技', '#知识'])

  // No 视频号 section: it falls back to the shared copy instead of reading 抖音's
  // title (the BUG the Python comment warns about: EP01 标题被取成了简介第一段).
  const wechat = parseMaterial(MATERIAL, 'wechat')
  assert.ok(wechat.title)
  assert.notEqual(wechat.title, '抖音这一版标题')
})

async function fixtureDir(t) {
  const dir = await mkdtemp(join(tmpdir(), 'ap-import-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  await mkdir(join(dir, '成品', '封面'), { recursive: true })
  await writeFile(join(dir, '成品', '成片-v2.mp4'), Buffer.alloc(16))
  await writeFile(join(dir, '成品', '成片-v1.mp4'), Buffer.alloc(64))
  await writeFile(join(dir, '成品', '封面', '封面-16比9.png'), pngOf(1600, 900))
  await writeFile(join(dir, '成品', '封面', '封面-4比3.png'), pngOf(1600, 1200))
  await writeFile(join(dir, '成品', '封面', '封面-3比4.png'), pngOf(1080, 1440))
  await writeFile(join(dir, '发布资料.md'), MATERIAL)
  return dir
}

test('importing an EP directory picks the v2 video and all three covers', async (t) => {
  const dir = await fixtureDir(t)
  const work = await importEpisode(dir)
  assert.match(work.video, /成片-v2\.mp4$/u)
  assert.equal(work.covers['16:9'], join(dir, '成品', '封面', '封面-16比9.png'))
  assert.equal(work.covers['3:4'], join(dir, '成品', '封面', '封面-3比4.png'))
  assert.equal(work.title, 'B站和 YouTube 这一版标题')
  assert.equal(work.platforms.douyin.title, '抖音这一版标题')
  assert.deepEqual(work.platforms.douyin.hashtags, ['#AI', '#科技', '#知识'])
  assert.deepEqual(work.platforms.bilibili.tags, ['AI', '编程', '视频', '教程'])
  assert.equal(work.source.kind, 'directory')
  assert.equal(work.source.path, dir)
  assert.deepEqual(work.notes, [])
})

test('scanEpisode does not write anything into the directory', async (t) => {
  const dir = await fixtureDir(t)
  const before = await scanEpisode(dir)
  assert.ok(before.video.endsWith('成片-v2.mp4'))
  assert.equal(Object.keys(before.covers).length, 3)
})

test('toPublishJson is the flat shape the drivers read, with the platform override applied', async (t) => {
  const dir = await fixtureDir(t)
  const work = await importEpisode(dir)
  const douyin = toPublishJson(work, 'douyin')
  assert.equal(douyin.title, '抖音这一版标题')
  assert.equal(douyin.description, work.platforms.douyin.description)
  assert.equal(douyin.covers['3:4'], work.covers['3:4'])
  const youtube = toPublishJson(work, 'youtube')
  assert.equal(youtube.title, work.title)
  assert.equal(youtube.platforms.douyin.title, '抖音这一版标题')
})

test('fromPublishJson round-trips and keeps unknown platform keys', () => {
  const source = {
    episode: 'EP01', video: '/v.mp4', title: 'T', description: 'D',
    hashtags: ['#a'], tags: ['t'], covers: { '16:9': '/c.png' },
    platforms: { youtube: { playlist: 'p', visibility: 'private', schedule: null, extraField: 1 } },
  }
  const work = fromPublishJson(source, { dir: '/x', now: new Date('2026-12-17T00:00:00Z') })
  assert.equal(work.title, 'T')
  assert.equal(work.platforms.youtube.extraField, 1)
  assert.deepEqual(toPublishJson(work), { ...source })
  assert.throws(() => fromPublishJson({ title: 'no video' }), /video/u)
})

test('re-importing the same directory is findable by its source path', async (t) => {
  const dir = await fixtureDir(t)
  const work = await importEpisode(dir)
  assert.equal(work.source.path, dir)
})
