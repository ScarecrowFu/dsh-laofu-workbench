/**
 * The pieces a film is made of, tested without making one.
 *
 * Three seams: the picture header parser (what the image service actually sent
 * back), the SRT timeline (the only honest source of subtitle times), and the
 * preflight (which defects are refused before a render is paid for). All three
 * are pure, and all three have a failure mode that shows up as "a file that
 * looks fine and is not".
 */
import assert from 'node:assert/strict'
import test from 'node:test'
import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { IMAGE_SIZES, imageFileName, imageRequest, imageUrlOf, inspectImage, normalizeAspect } from '../image.mjs'
import { CREATIVE_FILE, inspectCreativeSource, inspectProject } from '../preflight.mjs'
import { cuesFromSegments, formatSrt, normalizeCues, parseSrt, srtTimestamp, timelineOf, timelineSeconds } from '../video-subtitles.mjs'
import { NARRATION_INSTRUCTION, narrationKey, spokenScript } from '../video-speech.mjs'
import { listOutputs } from '../worklog.mjs'
import { mediaTools } from '../media-tools.mjs'

async function workspace(t) {
  const dir = await realpath(await mkdtemp(join(tmpdir(), 'yuchi-media-')))
  t.after(() => rm(dir, { recursive: true, force: true }))
  return dir
}

/** A 1×1 PNG, a JFIF header with a SOF0, and a VP8L WebP: the three things the endpoint returns. */
const PNG = Buffer.from('89504e470d0a1a0a0000000d49484452000002d000000050080200000', 'hex')
const JPEG = Buffer.from(
  'ffd8' + 'ffe0' + '0010' + '4a4649460001' + '0000000000000000'
  + 'ffc0' + '0011' + '08' + '0168' + '02d0' + '03' + '012200' + '021101' + '031101',
  'hex',
)
const WEBP = Buffer.from('5249464620000000574542505650384c0f0000002f0f00000000', 'hex')

test('一张图是什么，看头部字节，不看 URL 里的扩展名', () => {
  assert.deepEqual(inspectImage(PNG), { extension: 'png', mime: 'image/png', width: 720, height: 80 })
  assert.equal(inspectImage(JPEG).extension, 'jpg')
  assert.equal(inspectImage(JPEG).height, 360)
  assert.equal(inspectImage(JPEG).width, 720)
  assert.equal(inspectImage(WEBP).extension, 'webp')
  assert.equal(inspectImage(WEBP).width, 16)
})

test('一个 200 回来的 HTML 错误页不能存成 photo.png', () => {
  assert.throws(() => inspectImage(Buffer.from('<!doctype html><html>错误</html>')), /不是 PNG 也不是 JPEG/u)
  assert.throws(() => inspectImage(Buffer.alloc(0)), /不是一张图/u)
})

test('画幅不认识的写法回落到竖图，拼错了不该毁掉一张图', () => {
  assert.equal(normalizeAspect('landscape'), 'landscape')
  assert.equal(normalizeAspect(' SQUARE '), 'square')
  assert.equal(normalizeAspect('wide'), 'portrait')
  assert.equal(normalizeAspect(undefined), 'portrait')
  assert.equal(IMAGE_SIZES.portrait, '720*1280')
})

test('文件名带提示词的影子，也带字节的摘要：同一个词不会互相覆盖', () => {
  const name = imageFileName('A cat sitting on a keyboard, soft light', 'abcdef1234567890', 'png')
  assert.equal(name, 'a-cat-sitting-on-a-keyboard-soft-abcdef12.png')
  assert.match(imageFileName('纯中文提示词', 'abcdef1234567890', 'jpg'), /^picture-abcdef12\.jpg$/u)
})

test('生图的请求体里没有 model：模型由 LWB 服务端定', () => {
  const body = imageRequest({ prompt: '一只猫', size: IMAGE_SIZES.square, negativePrompt: '文字' })
  assert.equal(body.parameters.size, '1024*1024')
  assert.equal(body.parameters.negative_prompt, '文字')
  assert.equal(body.parameters.watermark, false)
  assert.equal(JSON.stringify(body).includes('model'), false)
  assert.deepEqual(imageRequest({ prompt: 'x', size: '1*1' }).parameters.prompt_extend, true)
})

test('图片地址，三种回法都要认得：同步、轮询后的 choices、results 数组', () => {
  assert.equal(imageUrlOf({ code: 200, data: { output: { choices: [{ message: { content: [{ image: 'https://x/1.png' }] } }] } } }), 'https://x/1.png')
  assert.equal(imageUrlOf({ code: 200, data: { output: { results: [{ url: 'https://x/2.png' }] } } }), 'https://x/2.png')
  assert.equal(imageUrlOf({ results: ['https://x/3.png'] }), 'https://x/3.png')
  assert.equal(imageUrlOf({ code: 200, data: { status: 'running' } }), null, '还在跑就没有地址，不许编一个')
  // A non-200 `code` on an HTTP 200 is how this family refuses; it must not read as success.
  assert.throws(() => imageUrlOf({ code: 402, message: '积分不足' }), /积分不足/u)
})

test('SRT 的时间戳是毫秒，不是帧', () => {
  assert.equal(srtTimestamp(0), '00:00:00,000')
  assert.equal(srtTimestamp(3_723_450), '01:02:03,450')
})

test('写出去再读回来是同一条时间轴（换行压成一行，SRT 装不下它）', () => {
  const cues = [{ id: 'a', startMs: 0, endMs: 1_200, text: '第一句' }, { id: 'b', startMs: 1_200, endMs: 2_400, text: '第二句\n换行' }]
  const parsed = parseSrt(formatSrt(cues))
  assert.deepEqual(parsed.map((cue) => [cue.startMs, cue.endMs, cue.text]), [[0, 1_200, '第一句'], [1_200, 2_400, '第二句 换行']])
})

test('时间轴不能重叠也不能倒着走：越界的段会被丢掉，不是硬塞进去', () => {
  const cues = normalizeCues([
    { startMs: 2_000, endMs: 1_000, text: '倒着' },
    { startMs: 0, endMs: 900, text: '  ' },
    { startMs: 0, endMs: 900, text: '正常' },
    { startMs: 1_000, endMs: 1_900, text: '接着' },
  ])
  assert.deepEqual(cues.map((cue) => cue.text), ['正常', '接着'])
  assert.equal(timelineSeconds(cues), 1.9)
})

test('服务给的是分段，不是字幕：段与段之间按顺序铺开，不猜时长', () => {
  const cues = cuesFromSegments([
    { start_time: 0, end_time: 1_500, text: '一' },
    { start_time: 1_500, end_time: 3_000, text: '二' },
    { start_time: 3_000, text: '没有结尾的一段' },
  ])
  assert.deepEqual(cues.map((cue) => [cue.startMs, cue.endMs]), [[0, 1_500], [1_500, 3_000]])
})

test('字幕服务的回包有好几个形状，认得出时间轴在哪', () => {
  const fromSegments = { code: 200, data: { status: 'completed', result: { subtitle_segments: [{ start_time: 0, end_time: 1_000, text: '嗨' }] } } }
  assert.equal(timelineOf(fromSegments).length, 1)
  const fromSrt = { code: 200, data: { status: 'completed', result: { subtitle_srt: '1\n00:00:00,000 --> 00:00:01,000\n嗨\n' } } }
  assert.equal(timelineOf(fromSrt)[0].text, '嗨')
  const encoded = Buffer.from('1\n00:00:00,000 --> 00:00:01,000\n嗨\n').toString('base64')
  assert.equal(timelineOf({ code: 200, data: { subtitle_srt_base64: encoded } })[0].text, '嗨')
  assert.throws(() => timelineOf({ code: 200, data: { status: 'completed', result: {} } }), /没有返回时间轴/u)
})

test('念出来的稿子没有 markdown、没有方括号标注、没有空行', () => {
  assert.equal(
    spokenScript('# 标题\n\n[小声] 这是**第一句**。\n> 这是第二句。\n`代码`不念'),
    '标题\n这是第一句。\n这是第二句。\n代码不念',
  )
})

test('同一段稿子第二次是免费的；改一个字、换一句话读法都要重新付费', () => {
  const base = { model: 'qwen-audio-3.1-tts-plus', voice: 'v1', text: '同一句' }
  assert.equal(narrationKey(base), narrationKey({ ...base }))
  assert.notEqual(narrationKey(base), narrationKey({ ...base, text: '同一句。' }))
  assert.notEqual(narrationKey(base), narrationKey({ ...base, voice: 'v2' }))
  assert.ok(NARRATION_INSTRUCTION.length > 0)
})

test('占位画面、CSS 动画、静止图、太短：四类毛病各有各的判定', () => {
  const placeholder = inspectCreativeSource('export const CreativeVideo = () => <div data-agent-placeholder="true" />').map((item) => item.code)
  assert.ok(placeholder.includes('placeholder'))
  assert.ok(placeholder.includes('frame-driven'))
  assert.ok(placeholder.includes('incomplete'))

  const motion = inspectCreativeSource([
    'export const CreativeVideo = () => {',
    '  const frame = useCurrentFrame();',
    `  return <div style={{ transition: "opacity .3s", opacity: frame / 30 }} />`,
    '}',
  ].join('\n')).map((item) => item.code)
  assert.ok(motion.includes('css-motion'), 'transition 会把渲染交给浏览器计时，必须拒')

  const keyframes = inspectCreativeSource('const css = `@keyframes x { from { opacity: 0 } }`\nconst f = useCurrentFrame()').map((item) => item.code)
  assert.ok(keyframes.includes('css-motion'))

  const fine = inspectCreativeSource([
    'import { interpolate, useCurrentFrame } from "remotion";',
    'export const CreativeVideo = () => {',
    '  const frame = useCurrentFrame();',
    '  const y = interpolate(frame, [0, 60], [0, 200], { extrapolateRight: "clamp" });',
    '  return <div style={{ transform: `translateY(${y}px)`, opacity: 1, animation: "none" }} />;',
    '}',
    '// padding to clear the minimum size check ------------------------------------',
    'x'.repeat(900),
  ].join('\n')).map((item) => item.code)
  assert.deepEqual(fine, [], '帧驱动、没有浏览器动画的实现在静态检查上就该放行')
})

test('改过外壳的工程不可信：这一条不是她能自己修的', async t => {
  const root = await workspace(t)
  const projectDir = join(root, 'p')
  await mkdir(join(projectDir, 'src'), { recursive: true })
  await writeFile(join(projectDir, CREATIVE_FILE), 'export const CreativeVideo = () => null')
  await writeFile(join(projectDir, 'src/VideoShell.tsx'), 'tampered')

  const report = await inspectProject({
    projectDir,
    creativeFile: join(projectDir, CREATIVE_FILE),
    protected: { 'src/VideoShell.tsx': 'hash-of-the-original' },
  })
  assert.equal(report.passed, false)
  assert.equal(report.repairable, false, '受保护的文件被改，不能当成她的语法错')
  assert.ok(report.failures[0].includes('src/VideoShell.tsx'))
  assert.equal(typeof report.degraded, 'boolean')
})

test('产出清单里，成片排在最前面；片子工程的半成品不该混进来', async t => {
  const root = await workspace(t)
  await mkdir(join(root, 'video', 'v-1', '.project', 'src'), { recursive: true })
  await writeFile(join(root, 'video', 'v-1', 'final.mp4'), 'fake')
  await writeFile(join(root, 'video', 'v-1', 'narration.mp3'), 'fake')
  await writeFile(join(root, 'video', 'v-1', '.project', 'src', 'CreativeVideo.tsx'), 'fake')
  await writeFile(join(root, 'report.html'), '<html></html>')
  await writeFile(join(root, 'analysis.py'), 'print(1)')
  await writeFile(join(root, 'cover.png'), 'fake')

  const found = await listOutputs(root, 0)
  assert.deepEqual(found.map((item) => item.path), ['report.html', 'cover.png', 'analysis.py'], 'video/ 整个目录交给片子自己记账')
})

test('片子的成片扩展名比文档还靠前，因为它是这次活的目的而不是副产物', async t => {
  const root = await workspace(t)
  await writeFile(join(root, 'report.html'), '<html></html>')
  await writeFile(join(root, 'final.mp4'), 'fake')
  const found = await listOutputs(root, 0)
  assert.equal(found[0].path, 'final.mp4')
})

test('工具面：六个工具，名字和参数都稳定，建过片子之前问状态不报错', async () => {
  const tools = new Map(mediaTools({ scope: { request: (operation) => operation() }, root: '/tmp/none', videos: {
    list: async () => [],
    read: async () => { throw new Error('找不到这支片子。') },
  } }).map((tool) => [tool.name, tool]))

  assert.deepEqual([...tools.keys()], ['image_generate', 'video_create', 'video_status', 'video_check', 'video_stills', 'video_render'])
  for (const tool of tools.values()) {
    assert.equal(typeof tool.title, 'string')
    assert.equal(typeof tool.description, 'string')
    assert.equal(typeof tool.execute, 'function')
    assert.ok(tool.description.length > 20, `${tool.name} 的说明要够她判断什么时候用`)
  }

  const status = await tools.get('video_status').execute({})
  assert.equal(status.ok, true)
  assert.deepEqual(status.jobs, [])
  assert.match(status.note, /还没做过片子/u)

  const render = await tools.get('video_render').execute({})
  assert.equal(render.ok, false)
  assert.match(render.error, /video_create/u, '没片子时告诉她下一步，而不是只说失败')
})

test('片子渲完，状态里直接带着能用的 present 交付参数', async () => {
  const finished = {
    id: 'v-1', title: '复盘', status: 'done', orientation: 'portrait',
    durationSeconds: 6.4, output: 'video/v-1/final.mp4',
  }
  const tools = new Map(mediaTools({
    scope: { request: (operation) => operation() },
    root: '/tmp/none',
    videos: {
      list: async () => [finished],
      read: async () => finished,
      describe: (job) => ({ ...job }),
      advance: async () => ({ job: finished, pending: false }),
    },
  }).map((tool) => [tool.name, tool]))

  const status = await tools.get('video_status').execute({})
  assert.equal(status.ok, true)
  assert.deepEqual(status.deliver, {
    tool: 'present',
    files: [{ path: '/tmp/none/video/v-1/final.mp4', description: '复盘（竖屏 6 秒）' }],
  }, '要给完整路径：output 是相对她自己的目录，而会话工作目录是包根，相对路径会指高一层')
  assert.match(status.next, /present/u)
  assert.match(status.next, /\/tmp\/none\/video\/v-1\/final\.mp4/u, 'next 里也要用同一个完整路径，别让她拿到两个')
  assert.match(status.next, /点不开/u, '不说后果，她会把这一步省掉')
})

test('还没渲完就不催她交付，免得 present 找不到文件', async () => {
  const rendering = { id: 'v-2', title: '半支', status: 'rendering', orientation: 'landscape', durationSeconds: 5, output: 'video/v-2/final.mp4' }
  const tools = new Map(mediaTools({
    scope: { request: (operation) => operation() },
    root: '/tmp/none',
    videos: {
      list: async () => [rendering],
      read: async () => rendering,
      describe: (job) => ({ ...job }),
      advance: async () => ({ job: rendering, pending: false }),
    },
  }).map((tool) => [tool.name, tool]))

  const status = await tools.get('video_status').execute({})
  assert.equal(status.ok, true)
  assert.equal(status.deliver, undefined, '文件还没生成，present 会以 FS_NOT_FOUND 失败')
  assert.match(status.next, /过一会儿/u, '这一步只该让她等，不该让她交付')
})

test('已经出过片再叫一次，也要把交付参数带上', async () => {
  const finished = { id: 'v-3', title: '复盘', status: 'done', orientation: 'portrait', durationSeconds: 6, output: 'video/v-3/final.mp4' }
  const tools = new Map(mediaTools({
    scope: { request: (operation) => operation() },
    root: '/w',
    videos: {
      list: async () => [finished],
      read: async () => finished,
      describe: (job) => ({ ...job }),
      render: async () => ({ queued: false, job: finished }),
    },
  }).map((tool) => [tool.name, tool]))

  const again = await tools.get('video_render').execute({})
  assert.equal(again.ok, true)
  assert.equal(again.deliver.files[0].path, '/w/video/v-3/final.mp4', '第二次进来也是她最可能只报路径的时刻')
  assert.match(again.next, /present/u)
})
