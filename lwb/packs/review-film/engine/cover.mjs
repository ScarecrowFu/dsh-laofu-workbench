/**
 * Covers: three aspect ratios, rendered as HTML so the film's own typography
 * carries over instead of a second drawing stack (the source engine used Pillow).
 *
 * Each cover is a one-second HyperFrames composition over a frame extracted at
 * `coverAt`. Text is measured in display units (CJK=1, Latin=0.55) and shrunk to
 * fit 86% of the width, which is what the source engine did too.
 */

import { cp, mkdir, readFile, readdir, stat, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { hyperframes, runCommand } from './scene-compiler.mjs'

const PACK_ROOT = dirname(dirname(fileURLToPath(import.meta.url)))
const SIZES = [
  { name: '16比9', width: 1920, height: 1080 },
  { name: '4比3', width: 1440, height: 1080 },
  { name: '3比4', width: 1080, height: 1440 },
]

export class CoverError extends Error {
  constructor(message, code = 'COVER') {
    super(message)
    this.name = 'CoverError'
    this.code = code
  }
}

function escapeHtml(value) {
  return String(value).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#x27;')
}

function displayWidth(text, size) {
  let width = 0
  for (const character of String(text)) {
    width += /[\u4e00-\u9fff]/u.test(character) ? size : size * 0.55
  }
  return width
}

function fitFont(text, size, maxWidth, minimum) {
  const width = displayWidth(text, size)
  if (width <= maxWidth) return size
  return Math.max(minimum, Math.floor(size * maxWidth / width))
}

function coverHtml({ episode, size }) {
  const { width, height } = size
  const accent = episode.accent || '#5B7CFA'
  const title = String(episode.title ?? '')
  const subtitle = String(episode.subtitle ?? '')
  const titleSize = fitFont(title, Math.round(0.18 * height), Math.round(0.86 * width), 22)
  const subtitleSize = fitFont(subtitle, Math.round(0.059 * height), Math.round(0.86 * width), 16)
  return `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="UTF-8" />
<style>
@font-face { font-family: "Songti SC"; font-weight: 900; src: url("assets/fonts/SongtiSC-Black.woff2") format("woff2"); }
@font-face { font-family: "Heiti SC"; font-weight: 500; src: url("assets/fonts/HeitiSC-Medium.woff2") format("woff2"); }
* { margin: 0; padding: 0; box-sizing: border-box; }
html, body { width: ${width}px; height: ${height}px; overflow: hidden; background: #060a11; }
#root { position: absolute; inset: 0; overflow: hidden; }
#bg { position: absolute; inset: 0; width: 100%; height: 100%; object-fit: cover; }
#shade { position: absolute; inset: 0; background: linear-gradient(to top, rgba(6,10,17,0.95) 0%, rgba(6,10,17,0.62) 40%, rgba(6,10,17,0) 74%); }
#bar { position: absolute; left: 6.5%; top: 53.8%; width: 14%; height: ${Math.max(2, Math.round(0.016 * height))}px; background: ${accent}; }
#title { position: absolute; left: 6.5%; top: 68%; transform: translateY(-50%); font-family: "Songti SC", serif; font-weight: 900; font-size: ${titleSize}px; line-height: 1; color: #FFFAEE; white-space: nowrap; letter-spacing: -0.01em; }
#sub { position: absolute; left: 6.5%; top: 84.5%; transform: translateY(-50%); font-family: "Heiti SC", sans-serif; font-weight: 500; font-size: ${subtitleSize}px; line-height: 1.2; color: #FFFAEE; white-space: nowrap; }
</style>
</head>
<body>
<div id="root" data-composition-id="main" data-start="0" data-duration="1" data-width="${width}" data-height="${height}">
  <img id="bg" src="frame.jpg" alt="" />
  <div id="shade"></div>
  <div id="bar"></div>
  <div id="title">${escapeHtml(title)}</div>
  <div id="sub">${escapeHtml(subtitle)}</div>
</div>
<script src="assets/lib/gsap.min.js"></script>
<script>window.__timelines = window.__timelines || {}; window.__timelines["main"] = gsap.timeline({ paused: true }).set({}, {}, 1);</script>
</body>
</html>
`
}

/** Extract one still at `coverAt` seconds; retries slightly later if the seek returns nothing. */
async function extractFrame({ film, coverAt, dest, signal }) {
  const tries = [coverAt, Math.max(0, coverAt - 0.5), coverAt + 0.5, 0.1]
  for (const at of tries) {
    try {
      await runCommand(process.env.LWB_FFMPEG?.trim() || 'ffmpeg', [
        '-nostdin', '-v', 'error', '-y', '-ss', String(at), '-i', film,
        '-frames:v', '1', '-q:v', '2', dest,
      ], { signal, timeout: 60_000 })
      const info = await stat(dest)
      if (info.size > 1024) return at
    } catch { /* try the next offset */ }
  }
  throw new CoverError('无法从成片里取封面帧，请检查 coverAt。', 'COVER_FRAME')
}

export async function buildCovers({ episodeDir, episode, signal, onProgress }) {
  const film = join(episodeDir, 'out', '成片.mp4')
  const frame = join(episodeDir, 'build', 'cover-frame.jpg')
  await mkdir(join(episodeDir, 'build'), { recursive: true })
  const usedAt = await extractFrame({ film, coverAt: Math.max(0, Number(episode.coverAt ?? 3)), dest: frame, signal })
  const output = join(episodeDir, 'out', '封面')
  await mkdir(output, { recursive: true })
  const files = []
  for (const size of SIZES) {
    signal?.throwIfAborted?.()
    onProgress?.({ phase: 'cover', size: size.name })
    const project = join(episodeDir, 'build', 'covers', size.name, 'film')
    await mkdir(join(project, 'assets', 'fonts'), { recursive: true })
    await mkdir(join(project, 'assets', 'lib'), { recursive: true })
    await cp(frame, join(project, 'frame.jpg'))
    await cp(join(PACK_ROOT, 'resources', 'fonts', 'SongtiSC-Black.woff2'), join(project, 'assets', 'fonts', 'SongtiSC-Black.woff2'))
    await cp(join(PACK_ROOT, 'resources', 'fonts', 'HeitiSC-Medium.woff2'), join(project, 'assets', 'fonts', 'HeitiSC-Medium.woff2'))
    await cp(join(PACK_ROOT, 'resources', 'lib', 'gsap.min.js'), join(project, 'assets', 'lib', 'gsap.min.js'))
    await writeFile(join(project, 'index.html'), coverHtml({ episode, size }))
    const snapshots = join(episodeDir, 'build', 'covers', size.name, 'snap')
    await hyperframes(['snapshot', '.', '--at', '0', '--frames', '1', '--no-end', '--output', snapshots, '--json'], {
      cwd: project,
      signal,
      timeout: 300_000,
    })
    const entries = await readdir(snapshots)
    const png = entries.find((name) => name.endsWith('.png'))
    if (!png) throw new CoverError('封面快照没有生成图片。', 'COVER_SNAPSHOT')
    const destination = join(output, `${size.name}.png`)
    await cp(join(snapshots, png), destination)
    files.push({ name: size.name, file: `封面/${size.name}.png`, width: size.width, height: size.height })
  }
  const chapters = String(episode.summary ?? '').trim()
  const draft = [
    `# ${episode.title ?? ''}`,
    '',
    String(episode.subtitle ?? ''),
    '',
    chapters,
    '',
  ].join('\n')
  await writeFile(join(episodeDir, 'out', '发布草稿.md'), draft)
  return { at: usedAt, files }
}

/** Read one cover for preview; only the three known names are addressable. */
export async function readCover({ episodeDir, name }) {
  const known = SIZES.find((size) => size.name === name)
  if (!known) throw new CoverError('封面名称无效。', 'COVER_INPUT')
  const path = join(episodeDir, 'out', '封面', `${known.name}.png`)
  const info = await stat(path).catch(() => null)
  if (!info?.isFile()) throw new CoverError('这张封面还没有生成。', 'COVER_MISSING')
  if (info.size > 12 * 1024 * 1024) throw new CoverError('封面文件过大。', 'COVER_LARGE')
  return { mediaType: 'image/png', data: (await readFile(path)).toString('base64') }
}

export { SIZES }