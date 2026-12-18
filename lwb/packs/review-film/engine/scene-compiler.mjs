/**
 * The compiler: storyboard + timeline → per-chapter HyperFrames projects.
 *
 * Ported from the source engine's `scenes.py` + `build.py`. It keeps the
 * editorial decisions of the original: shots are windowed by sentence/word
 * timing, each chapter is its own project so a change only re-renders that
 * chapter, and captions are rebuilt from the same word table.
 *
 * The HTML it writes assumes the shared `kit.js` / `kit.css` / `scene.html`
 * shipped beside this pack — those are the visual vocabulary.
 */

import { createHash } from 'node:crypto'
import { execFile } from 'node:child_process'
import { copyFile, cp, mkdir, readFile, rm, writeFile, stat } from 'node:fs/promises'
import { dirname, extname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { buildCaptions } from './captions.mjs'
import { keyOf } from './script.mjs'
import { BOX } from './storyboard.mjs'
import { computeFacts, fill } from './facts.mjs'
import { parseScript } from './script.mjs'
import { validateStoryboard } from './storyboard.mjs'
import { buildVoiceTimeline } from './timeline.mjs'
import { cutCacheKey, fileSha256, publishCut, reuseCut } from './preview-cut-cache.mjs'

const execFileAsync = promisify(execFile)
const PACK_ROOT = dirname(dirname(fileURLToPath(import.meta.url)))
const FPS = 30

export class SceneError extends Error {
  constructor(message, code = 'SCENE') {
    super(message)
    this.name = 'SceneError'
    this.code = code
  }
}

function round(value, digits = 3) {
  const factor = 10 ** digits
  return Math.round(value * factor) / factor
}

function escapeHtml(value) {
  return String(value).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#x27;')
}

function ffmpegCommand() {
  return process.env.LWB_FFMPEG?.trim() || 'ffmpeg'
}

/** Run a command and reject with the tail of stderr, never with a bare exit code. */
export async function runCommand(command, args, { cwd, signal, timeout = 600_000, maxBuffer = 32 * 1024 * 1024 } = {}) {
  try {
    return await execFileAsync(command, args, { cwd, signal, timeout, maxBuffer, windowsHide: true })
  } catch (error) {
    const detail = String(error?.stderr || error?.stdout || error?.message || error).trim().split('\n').slice(-4).join(' ')
    throw new SceneError(`${command} 失败：${detail || error?.code || '未知错误'}`, 'COMMAND')
  }
}

export function hyperframesEntry() {
  return resolve(PACK_ROOT, '../../..', 'node_modules/hyperframes/bin/hyperframes.mjs')
}

/** Run the local HyperFrames CLI with the workspace's node. */
export async function hyperframes(args, { cwd, signal, timeout = 900_000 } = {}) {
  return runCommand(process.execPath, [hyperframesEntry(), ...args], { cwd, signal, timeout })
}

/**
 * The time a shot begins inside its chapter.
 * `word` picks the moment that word starts; `off` nudges it. Rounded to a frame.
 */
export function shotStart(row, shot) {
  let time = row.start
  if (shot.word !== undefined) {
    const words = row.words ?? []
    const text = words.map((word) => word.w).join('')
    let position = text.indexOf(String(shot.word))
    if (position < 0) throw new SceneError(`未找到关键词 ${shot.word}`, 'SCENE_WORD')
    for (const word of words) {
      if (position < word.w.length) {
        time = word.t
        break
      }
      position -= word.w.length
    }
  }
  const off = Number(shot.off ?? 0)
  if (!Number.isFinite(off) || Math.abs(off) > 60) {
    throw new SceneError('镜头偏移 off 需要 -60–60 秒', 'SCENE_OFFSET')
  }
  return round((time + off) * FPS) / FPS
}

/**
 * Build the chapter's annotation markup, GSAP calls and sound cue list.
 * `boxes` are the layout slots; `segments` are the window elements their ids.
 *
 * Exported for tests: number validation (delay, effect, decimals) is editorial
 * input from the storyboard and must fail before anything is rendered.
 */
export function art(shot, index, startTime, endTime, boxes, segments, accent) {
  const tags = []
  const js = []
  const sounds = []

  const element = (content, style, action = 'pop', sound = 'pop', delay = 0.09, cls = '') => {
    const id = `b${index}k${tags.length}`
    tags.push(`<div id="${id}" class="abs tsh ${cls}" style="z-index:20;opacity:0;${style}">${content}</div>`)
    const at = round(startTime + delay, 3)
    if (!(endTime - at > 0.32)) throw new SceneError('批注时间过短', 'SCENE_ANNOTATION')
    js.push(`K.${action}("#${id}",${at});tl.set("#${id}",{opacity:0},${endTime});`)
    if (sound) sounds.push([at, sound])
    return id
  }

  if (index) sounds.push([startTime, 'cut'])

  for (let i = 0; i < shot.sources.length; i += 1) {
    const source = shot.sources[i]
    const [x, y, w] = boxes[i] ?? [0, 0, 1920]
    if (source && typeof source === 'object' && source.label) {
      const label = String(source.label)
      const size = Math.min(40, Math.floor((w - 86) / Math.max(1, label.length)))
      if (size < 22) throw new SceneError('模型标签过长', 'SCENE_LABEL')
      let left = x + Math.max(32, Math.min(96, Math.floor(w / 12)))
      if ((shot.layout ?? '全屏') === '擦除' && i === 1) left = 1824 - size * label.length - 48
      const background = source.primary === false ? '#F3EFE6' : (source.primary === true ? accent : i === 0 ? accent : '#F3EFE6')
      element(
        escapeHtml(label),
        `left:${left}px;top:${y + 58}px;padding:10px 22px;background:${background};color:#101014;text-shadow:none;font-size:${size}px;white-space:nowrap;font-weight:800`,
      )
    }
  }

  if (shot.title) {
    const title = String(shot.title)
    const size = Math.min(215, Math.floor(1640 / Math.max(1, title.length)))
    if (size < 54) throw new SceneError('画面标题过长', 'SCENE_TITLE')
    element(escapeHtml(title), `left:96px;top:225px;font-size:${size}px;color:#fff6e8`, 'slam', 'slam', 0.12, 'h0')
  }

  if (shot.stamp) {
    const label = String(shot.stamp)
    if (label.length > 9) throw new SceneError('印章过长', 'SCENE_STAMP')
    element(escapeHtml(label), 'right:126px;bottom:255px;font-size:106px', 'stamp', 'stamp', 0.23, 'stamp')
  }

  if (shot.number !== undefined) {
    const value = String(shot.number)
    if (!/^\d{1,9}(?:\.\d+)?$/u.test(value)) throw new SceneError('number 需要正数', 'SCENE_NUMBER')
    const delay = shot.numberDelay === undefined ? 0.18 : Number(shot.numberDelay)
    if (!Number.isFinite(delay) || delay < 0 || delay > 30) {
      throw new SceneError('numberDelay 需要 0–30 秒', 'SCENE_NUMBER_DELAY')
    }
    const effect = shot.numberEffect ?? 'roll'
    if (effect !== 'roll' && effect !== 'pop') {
      throw new SceneError('numberEffect 只能是 roll 或 pop', 'SCENE_NUMBER_EFFECT')
    }
    // A number that arrives with no room left is not a stylistic choice: the
    // viewer never gets to read it. Block it before the frame is rendered.
    const at = round(startTime + delay, 3)
    if (!(endTime - at > 0.32)) {
      throw new SceneError(
        `数字出现太迟：镜头只剩 ${round(Math.max(0, endTime - at), 2)} 秒，至少需要 0.33 秒`,
        'SCENE_NUMBER_LATE',
      )
    }
    // `12.64` is integer 12 plus a literal `.64`; the old destructuring skipped
    // the fractional part, so every decimal number rendered as a whole number.
    const [integer, decimal = ''] = value.split('.')
    const unit = escapeHtml(shot.unit ?? '')
    const style = `left:96px;top:535px;font-size:${Math.min(200, Math.floor(1280 / value.length))}px;color:#fff`
    if (effect === 'pop') {
      // Direct final value, no odometer: the action says "the number is here".
      element(escapeHtml(`${value}${unit ? ` ${shot.unit}` : ''}`), style, 'pop', 'pop', delay, 'h1')
    } else {
      const tag = element(
        `<span class="odo"></span>${decimal ? `.${decimal}` : ''}<small> ${unit}</small>`,
        style,
        'slam',
        'roll',
        delay,
        'h1',
      )
      const roll = Math.min(0.7, Math.max(0.12, (endTime - at) * 0.45))
      js.push(`K.odo("#${tag} .odo",${Number(integer)},${at},${roll});`)
    }
  }

  if (shot.bars) {
    const entries = Object.entries(shot.bars)
    const maximum = Math.max(...entries.map(([, value]) => Number(value)))
    if (!(maximum > 0) || entries.length > 4) throw new SceneError('比例条需要 1–4 项正值', 'SCENE_BARS')
    entries.forEach(([name, raw], i) => {
      const value = Number(raw)
      if (!(value >= 0)) throw new SceneError('数据小于零', 'SCENE_BARS')
      const width = Math.round(990 * value / maximum)
      const content = `<span style="display:inline-block;width:350px">${escapeHtml(name)}</span><b style="display:inline-block;background:${i === 0 ? accent : '#F3EFE6'};height:40px;width:${width}px"></b>　${escapeHtml(raw)} ${escapeHtml(shot.unit ?? '')}`
      element(content, `left:105px;top:${405 + i * 114}px;font-size:53px`, 'in', 'swipe', 0.16 + i * 0.09)
    })
  }

  if (shot.pin) {
    const [x, y, label] = shot.pin
    if (!(x > 80 && x < 1770 && y > 170 && y < 880)) throw new SceneError('钉标越界', 'SCENE_PIN')
    element(
      `<span style="display:inline-block;border-left:10px solid ${accent};background:#101014ee;padding:8px 20px">${escapeHtml(label)}</span>`,
      `left:${x < 960 ? x : x - 350}px;top:${y}px;font-size:45px`,
    )
  }

  if (shot.source) {
    element(escapeHtml(shot.source), 'right:110px;bottom:190px;font-size:32px;color:white')
  }

  for (let i = 0; i < segments.length; i += 1) {
    const zoom = Number(shot.zoom ?? 1.035)
    if (!(zoom >= 1 && zoom <= 2)) throw new SceneError('zoom 超限', 'SCENE_ZOOM')
    js.push(`tl.fromTo("#${segments[i].id}-in",{scale:1},{scale:${zoom},duration:${endTime - startTime},ease:"none"},${startTime});`)
    if (shot.layout === '擦除' && i > 0) {
      js.push(`tl.fromTo("#${segments[i].id}-in",{clipPath:"inset(0 0 0 100%)"},{clipPath:"inset(0 0 0 0%)",duration:${endTime - startTime},ease:"power2.inOut"},${startTime});`)
    }
  }

  return { tags, js, sounds }
}

/** Build the shot markup from a segment (`shots/h1.json`), as build.py does. */
function shotHtml(segment, index) {
  const start = Number(segment.start)
  const end = Number(segment.end)
  if (!(end - start > 0.05)) throw new SceneError(`${segment.id}：时长 ${round(end - start, 3)}s 太短`, 'SCENE_SHOT')
  const [x, y, w, h] = segment.box
  const [ix, iy, iw, ih] = segment.inner ?? [0, 0, w, h]
  let style = `left:${x}px;top:${y}px;width:${w}px;height:${h}px`
  if (!segment.full && segment.radius) style += `;border-radius:${segment.radius}px`
  if (Array.isArray(segment.clip)) {
    const [top, right, bottom, left] = segment.clip
    style += `;clip-path:inset(${top}px ${right}px ${bottom}px ${left}px)`
  }
  if (segment.z !== undefined) style += `;z-index:${segment.z}`
  const rate = segment.rate ?? 1
  const mediaStart = segment.mediaStart ?? 0
  const fit = segment.fit ?? 'cover'
  const video = `<video class="clip" id="${segment.id}-v" src="${segment.src}" muted playsinline data-start="${start.toFixed(3)}" data-duration="${(end - start).toFixed(3)}" data-media-start="${mediaStart}" data-playback-rate="${rate}" data-track-index="${3 + index}" style="object-fit:${fit}"></video>`
  const inner = `<div id="${segment.id}-in" class="shot-in" style="left:${ix}px;top:${iy}px;width:${iw}px;height:${ih}px">${video}</div>`
  let attrs = ''
  for (const [key, value] of Object.entries(segment.attrs ?? {})) attrs += ` ${key}="${value}"`
  const html = `<div id="${segment.id}" class="${segment.full ? 'shot full' : 'shot'}" style="${style}"${attrs}>${inner}</div>`
  const meta = {
    id: segment.id,
    start: round(start, 3),
    end: round(end, 3),
    src: segment.src,
    mediaStart,
    rate,
    box: segment.box,
    inner: [ix, iy, iw, ih],
    sourceIn: 0,
  }
  return { html, meta }
}

/** Resolve a named in-point: an explicit mark wins over an automatic candidate. */
export function resolveMark(info, mark) {
  if (typeof mark !== 'string') return mark ?? 0
  const marks = { ...(info?.autoMarks ?? {}), ...(info?.marks ?? {}) }
  return marks[mark]
}

/**
 * Create one trimmed clip for a shot segment; skip when the fingerprint is
 * unchanged. With a `cutCacheDir` (preview only) an unchanged shot can come
 * from the episode's verified cut cache instead of running FFmpeg again; the
 * chapter fingerprint, source verification and `hyperframes check` are not
 * affected by that cache.
 */
export async function cutClip({ sourcePath, info, src, duration, dest, size, signal, auto = false, cutCacheDir = null }) {
  let start = resolveMark(info, src.in)
  if (start === undefined) throw new SceneError(`素材标记不存在：${src.in}`, 'SCENE_MARK')
  const rate = Number(src.rate ?? 1)
  if (!(start >= 0 && rate >= 0.1 && rate <= 12)) throw new SceneError('入点或倍速错误', 'SCENE_CUT')
  let freeze = src.freeze === true
  const image = info.kind === 'image'
  const need = duration * rate
  if (!image) {
    if (!(start < info.duration)) {
      if (!auto) throw new SceneError(`入点超出 ${src.id ?? ''}`, 'SCENE_CUT')
      start = 0
    }
    if (!freeze && start + need > info.duration + 0.06) {
      if (!auto) throw new SceneError(`素材不足 ${src.id ?? ''}，需至 ${round(start + need, 2)} 秒，请换入点或显式 freeze`, 'SCENE_CUT')
      start = Math.max(0, info.duration - need - 0.05)
      if (start + need > info.duration + 0.06) {
        start = 0
        freeze = true
      }
    }
  }
  const filters = []
  if (src.crop) {
    const [x, y, w, h] = src.crop.map(Number)
    if (!(x >= 0 && y >= 0 && w > 1 && h > 1 && x + w <= info.width && y + h <= info.height)) throw new SceneError('裁切越界', 'SCENE_CROP')
    filters.push(`crop=${w}:${h}:${x}:${y}`)
  }
  const [w, h] = size
  if (src.fit === 'contain' || image) {
    filters.push(`scale=${w}:${h}:force_original_aspect_ratio=decrease`, `pad=${w}:${h}:(ow-iw)/2:(oh-ih)/2:color=0x0e0e0c`)
  } else {
    filters.push(`scale=${w}:${h}:force_original_aspect_ratio=increase`, `crop=${w}:${h}`)
  }
  filters.push('setsar=1', `setpts=(PTS-STARTPTS)/${rate}`, 'fps=30', `tpad=stop_mode=clone:stop_duration=${duration + 1}`)
  const input = image ? [] : ['-ss', String(start), '-t', String(need + 0.3)]
  const args = [
    '-nostdin', '-v', 'error', '-y',
    ...input, '-i', sourcePath, '-an',
    '-vf', filters.join(','), '-t', String(duration + 0.12),
    '-c:v', 'libx264', '-crf', '17', '-preset', 'veryfast', '-g', '15', '-pix_fmt', 'yuv420p',
    dest,
  ]
  // The signature is the real argv with paths replaced: resolved in-point,
  // original-precision durations, crop, fit, size and rate are all in there.
  const signature = args.map((arg) => (arg === sourcePath ? '<source>' : arg === dest ? '<dest>' : arg))
  const cacheKey = cutCacheDir ? cutCacheKey(info.sha256, signature) : null
  // The digest was verified before planning, but an asset can be replaced
  // while a preview is being built. A changed source is never allowed to
  // receive the old cut (cache hit) or to publish its cut under the old key.
  const sourceIntact = async () => cacheKey
    && await fileSha256(sourcePath, signal).catch(() => null) === info.sha256
  if (cacheKey && await sourceIntact() && await reuseCut({ cacheDir: cutCacheDir, key: cacheKey, dest, signal })) return
  await runCommand(ffmpegCommand(), args, { signal })
  if (cacheKey && await sourceIntact()) await publishCut({ cacheDir: cutCacheDir, key: cacheKey, source: dest, signal })
}

function engineVersion() {
  return 'review-film-scene/1'
}

/**
 * Work out one chapter's timeline, shots, annotations and cache fingerprint
 * without writing anything. The edit preview calls this to prove that an
 * untouched chapter still hashes to the master already on disk; the production
 * compiler calls it and then writes the result.
 *
 * The fingerprint intentionally includes chapter-relative rows, the rendered
 * markup and every cut plan key. A previous chapter's length change moves this
 * chapter's absolute start, but not these relative facts, so a real reuse is
 * distinguishable from "we skipped the check".
 */
export async function planChapter({
  episodeDir, index, rows, frames, shots, accent, cuts, assetInfo,
}) {
  const name = `h${index}`
  if (!rows.length) throw new SceneError(`${name} 没有口播`, 'SCENE_LINE')
  if (!shots.length || shots[0].line !== rows[0].stable_id) {
    throw new SceneError(`${name} 必须有从首句开始的镜头`, 'SCENE_START')
  }
  const total = round(frames / FPS, 6)
  const timeline = { total, lines: rows }
  const rowById = new Map(rows.map((row) => [row.stable_id, row]))
  const times = [...shots.map((shot) => shotStart(rowById.get(shot.line) ?? die(shot.line), shot)), total]
  times[0] = 0
  const segments = []
  const tags = []
  const animations = []
  const sounds = []
  const cutPlan = new Map()

  for (let n = 0; n < shots.length; n += 1) {
    const shot = shots[n]
    const t = round(times[n], 5)
    const e = round(times[n + 1], 5)
    if (!(e - t >= 0.55)) throw new SceneError(`${name} 第 ${n + 1} 镜时长 ${round(e - t, 2)}s，不足 0.55 秒`, 'SCENE_DURATION')
    const layout = shot.layout ?? '全屏'
    let boxes = BOX[layout]
    if (!boxes) throw new SceneError(`未知版式「${layout}」`, 'SCENE_LAYOUT')
    const sources = shot.sources.map((source) => (typeof source === 'string' ? { id: source } : { ...source }))
    if (boxes.length !== sources.length && !shot.loupe) {
      throw new SceneError(`${layout} 需要 ${boxes.length} 个素材`, 'SCENE_SOURCES')
    }
    if (shot.loupe) {
      if (layout !== '全屏') throw new SceneError('放大镜需要全屏', 'SCENE_LOUPE')
      boxes = [...boxes, [1260, 230, 514, 514]]
      sources.push({ ...sources[0], crop: shot.loupe })
    }
    if (boxes.length !== sources.length) throw new SceneError(`${layout} 需要 ${boxes.length} 个素材`, 'SCENE_SOURCES')
    const seg = []
    for (let i = 0; i < sources.length; i += 1) {
      const src = sources[i]
      const info = assetInfo[src.id]
      if (!info) throw new SceneError(`素材「${src.id}」没有登记或尚未分析`, 'SCENE_ASSET')
      const [w, h] = boxes[i].slice(2)
      const size = [w + (w % 2), h + (h % 2)]
      const sid = `h1s${n}v${i}`
      const assetKey = keyOf([info.sha256, info.marks ?? {}, src, round(e - t, 5), size, 1])
      cutPlan.set(sid, {
        src,
        info,
        size,
        duration: e - t,
        assetKey,
        file: info.file,
        // Draft-generated shots may start near the end of a clip. They were
        // proposed without voice timing, so the compiler clamps them instead
        // of failing production; hand-authored shots keep the hard error.
        auto: shot.auto === true || typeof shot.rationale === 'string',
      })
      seg.push({ id: sid, start: t, end: e, box: boxes[i], src: `assets/rec/${sid}.mp4`, radius: i && shot.loupe ? 257 : 0 })
    }
    segments.push(...seg)
    const opacity = shot.dim ?? ((shot.bars || shot.number !== undefined) ? 0.52 : shot.title ? 0.25 : 0)
    if (opacity) {
      if (!(opacity >= 0 && opacity <= 0.65)) throw new SceneError('压暗范围 0–0.65', 'SCENE_DIM')
      tags.push(`<div id="shade${n}" style="position:absolute;inset:0;z-index:6;background:rgba(0,0,0,${opacity})"></div>`)
      animations.push(`K.gate("#shade${n}",${t},${e});`)
    }
    const built = art(shot, n, t, e, boxes, seg, accent)
    tags.push(...built.tags)
    animations.push(...built.js)
    sounds.push(...built.sounds)
  }

  const customPath = join(episodeDir, 'custom', `${name}.html`)
  let template
  try {
    template = await readFile(customPath, 'utf8')
  } catch {
    template = await readFile(join(PACK_ROOT, 'components', 'scene.html'), 'utf8')
  }
  if (/(?:https?:\/\/|file:\/\/|\.\.\/|\/Users\/)/iu.test(template)) {
    throw new SceneError('特殊场景不能引用外部地址', 'SCENE_TEMPLATE')
  }
  const source = template.replace('<!--markup-->', tags.join('\n')).replace('/*motion*/', animations.join('\n'))
  const assetKeys = [...cutPlan.values()].map((item) => item.assetKey)
  const version = keyOf([timeline, source, segments, assetKeys, accent, cuts, engineVersion()])
  return { name, total, timeline, segments, tags, animations, sounds, cutPlan, source, version, title: rows[0].name }
}

/**
 * Compile one chapter into `build/<name>` (or `buildRoot/<name>` for an
 * isolated edit preview). Returns `{name, id, frames, start, sounds, reused}`.
 */
export async function buildChapter({
  episodeDir, index, rows, frames, shots, accent, cuts, assetInfo, signal, buildRoot, cutCacheDir = null,
}) {
  const plan = await planChapter({ episodeDir, index, rows, frames, shots, accent, cuts, assetInfo })
  const { name, timeline, segments, source, cutPlan, version, sounds, title } = plan
  const work = join(buildRoot ?? join(episodeDir, 'build'), name)
  const film = join(work, 'film')

  let old = {}
  try {
    old = JSON.parse(await readFile(join(work, 'cache.json'), 'utf8'))
  } catch { /* no cache yet */ }

  const encoded = await readFile(join(film, 'index.html')).then(() => true, () => false)
  const cached = old.id === version && encoded
    && await Promise.all([...cutPlan.keys()].map((sid) => stat(join(film, 'assets', 'rec', `${sid}.mp4`)).then(() => true, () => false))).then((all) => all.every(Boolean))
  if (cached) {
    return { name, id: version, frames, start: null, sounds, reused: true }
  }

  await mkdir(work, { recursive: true })
  await writeFile(join(work, 'cache.json'), '{}')
  for (const dir of ['kit', 'compositions', 'shots', 'assets/rec']) {
    await mkdir(join(film, dir), { recursive: true })
  }
  await cp(join(PACK_ROOT, 'resources'), join(film, 'assets'), {
    recursive: true,
    filter: (path) => !/\/(?:music\.mp3|sfx(?:\/|$)|[^/]+\.ttf)$/u.test(path),
  })
  for (const file of ['kit.js', 'kit.css']) {
    const text = await readFile(join(PACK_ROOT, 'components', file), 'utf8')
    await writeFile(join(film, 'kit', file), text.split('#5B7CFA').join(accent))
  }
  await copyFile(join(PACK_ROOT, 'templates', 'hyperframes.json'), join(film, 'hyperframes.json'))
  await writeFile(join(film, 'compositions', 'h1.html'), source)
  await writeFile(join(film, 'film.json'), JSON.stringify({ scenes: [{ id: 'h1', title }], fps: 30 }))
  await writeFile(join(film, 'cuts.json'), JSON.stringify(cuts))
  await writeFile(join(film, 'shots', 'h1.json'), JSON.stringify(segments, null, 1))
  await mkdir(join(work, 'voice', 'build'), { recursive: true })
  await writeFile(join(work, 'voice', 'build', 'timeline.json'), JSON.stringify(timeline, null, 1))

  const oldCuts = old.cuts ?? {}
  for (const [sid, item] of cutPlan) {
    const dest = join(film, 'assets', 'rec', `${sid}.mp4`)
    const present = await stat(dest).then(() => true, () => false)
    if (!present || oldCuts[sid] !== item.assetKey) {
      await cutClip({
        sourcePath: join(episodeDir, item.info.file),
        info: item.info,
        src: { ...item.src, id: item.src.id, crop: item.src.crop, in: item.src.in },
        duration: item.duration,
        dest,
        size: item.size,
        signal,
        auto: item.auto,
        cutCacheDir,
      })
    }
  }

  await buildFilmHtml(work)
  await checkFilm(work, signal)
  await writeFile(join(work, 'cache.json'), JSON.stringify({ id: version, cuts: Object.fromEntries([...cutPlan].map(([sid, item]) => [sid, item.assetKey])) }))
  return { name, id: version, frames, start: null, sounds, reused: false }
}

function die(line) {
  throw new SceneError(`未找到口播 ${line}`, 'SCENE_LINE')
}

function canonical(value) {
  if (Array.isArray(value)) return value.map(canonical)
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.keys(value).sort().map((key) => [key, canonical(value[key])]))
  }
  return value
}

/**
 * A chapter's editorial content on the frame grid the renderer uses, measured
 * from its own first sentence. Absolute voice times are stored to the
 * millisecond and a new frame-aligned boundary may not sit on that grid, so an
 * untouched word can move by 1 ms. Comparing frames keeps that residue out.
 */
export function relativeRowsKey(rows) {
  const first = Number(rows[0]?.start)
  if (!rows.length || !Number.isFinite(first)) return null
  const atFrame = (time) => Math.round((Number(time) - first) * FPS)
  return JSON.stringify(canonical(rows.map((row) => ({
    stable_id: row.stable_id,
    sec: row.sec,
    name: row.name,
    sub: row.sub,
    dur: row.dur,
    file: row.file,
    cues: row.cues,
    start: atFrame(row.start),
    words: (row.words ?? []).map((word) => [word.w, atFrame(word.t)]),
  }))))
}

/**
 * Decide whether a saved chapter timeline can stand in for the current one.
 *
 * Only the frame-aligned chapter boundary may move (±1 frame). Content,
 * subtitles, durations, word timing and the first-sentence offset must match
 * on the chapter-relative frame grid; anything else is an editorial change and
 * must compile. Returns the saved rows/frames a full fingerprint check should
 * use, or null when the chapter really changed.
 */
export function reusableChapterTiming({ current, saved }) {
  if (!Array.isArray(current?.rows) || !current.rows.length) return null
  if (!Array.isArray(saved?.rows) || !saved.rows.length) return null
  const currentFrames = Math.round(Number(current.frames))
  const savedFrames = Math.round(Number(saved.frames))
  if (!(currentFrames > 0) || !(savedFrames > 0)) return null
  const drift = Math.abs(Number(current.rows[0]?.start ?? 0) - Number(saved.rows[0]?.start ?? 0))
  const currentKey = relativeRowsKey(current.rows)
  if (currentKey === null || currentKey !== relativeRowsKey(saved.rows)) return null
  if (Math.abs(currentFrames - savedFrames) > 1 || drift > 1 / FPS + 1e-9) return null
  return { rows: saved.rows, frames: savedFrames }
}

/**
 * The timeline a finished chapter build saved. Only a chapter with a cache id
 * has a timeline worth reusing; a half-written cache must compile normally.
 */
export async function readSavedChapter(episodeDir, sec) {
  const work = join(episodeDir, 'build', `h${sec}`)
  let cache
  try { cache = JSON.parse(await readFile(join(work, 'cache.json'), 'utf8')) } catch { return null }
  if (!cache || typeof cache.id !== 'string' || !cache.id) return null
  let saved
  try {
    saved = JSON.parse(await readFile(join(work, 'voice', 'build', 'timeline.json'), 'utf8'))
  } catch { return null }
  if (!saved || !Array.isArray(saved.lines) || !saved.lines.length) return null
  const frames = Math.round(Number(saved.total) * FPS)
  if (!Number.isFinite(frames) || frames <= 0) return null
  return { rows: saved.lines, frames }
}

/**
 * Compile the whole episode: every chapter gets its own project folder under
 * `build/hN` and a scene id derived from its cache fingerprint.
 */
export async function buildEpisodeScenes({
  episodeDir, episode, scriptText, factsSource, assets, storyboard, assetInfo, signal, onProgress,
}) {
  const facts = computeFacts(factsSource ?? {})
  const parsed = parseScript(scriptText ?? '', {
    facts,
    pronounce: episode.pronounce ?? {},
    knownIds: episode.lineIds ?? {},
  })
  const filled = fill(storyboard ?? { shots: [] }, facts)
  const validation = validateStoryboard(filled, { rows: parsed.rows, assets: assets ?? {} })
  const errors = validation.diagnostics.filter((item) => item.level === 'error')
  if (errors.length) throw new SceneError(errors.map((item) => item.message).join('；'), 'SCENE_INVALID')

  const timeline = await buildVoiceTimeline({ episodeDir, rows: parsed.rows, episode, signal })
  const chapters = [...new Set(timeline.lines.map((line) => line.sec))].sort((a, b) => a - b)
  const scenes = []
  const cues = []
  let startFrames = 0

  for (const sec of chapters) {
    signal?.throwIfAborted?.()
    const nextLine = timeline.lines.find((line) => line.sec === sec + 1)
    const endFrames = Math.round((nextLine ? nextLine.start : timeline.total) * FPS)
    const chapterStart = startFrames / FPS
    const rows = timeline.lines.filter((line) => line.sec === sec).map((line) => ({
      ...line,
      start: round(line.start - chapterStart, 3),
      words: line.words.map((word) => ({ w: word.w, t: round(word.t - chapterStart, 3) })),
    }))
    const rowIds = new Set(rows.map((row) => row.stable_id))
    const chapterShots = validation.shots.filter((shot) => rowIds.has(shot.line))
    const frames = endFrames - startFrames
    let buildRows = rows
    let buildFrames = frames
    // A sentence-length change that is not a whole number of frames moves the
    // next chapter's boundary by a few milliseconds. Its rows are rebuilt from
    // absolute voice times minus the frame-aligned boundary, so that residue
    // lands in the chapter fingerprint even when the chapter itself is
    // untouched. Reuse the saved relative timing when only the boundary moved;
    // the full fingerprint check in buildChapter still decides.
    const previous = await readSavedChapter(episodeDir, sec)
    const reusable = previous && reusableChapterTiming({ current: { rows, frames }, saved: previous })
    if (reusable) {
      // Shots, assets, cuts, accent and templates come from the current episode
      // either way, so a real change still misses the cache and recompiles.
      buildRows = reusable.rows
      buildFrames = reusable.frames
    }
    const built = await buildChapter({
      episodeDir,
      index: sec,
      rows: buildRows,
      frames: buildFrames,
      shots: chapterShots,
      accent: episode.accent,
      cuts: episode.cuts ?? {},
      assetInfo,
      signal,
    })
    // The new frame count is authoritative for the finished film; when the
    // chapter master was reused at a different length, renderEpisode fits the
    // one-frame tail instead of re-rendering the chapter.
    scenes.push({ name: `h${sec}`, id: built.id, frames, start: startFrames })
    for (const [time, sound] of built.sounds) cues.push([round(startFrames / FPS + time, 3), sound])
    onProgress?.({ chapter: `h${sec}`, reused: built.reused, scenes: scenes.length, chapters: chapters.length })
    startFrames = endFrames
  }
  await mkdir(join(episodeDir, 'build'), { recursive: true })
  await writeFile(join(episodeDir, 'build', 'scenes.json'), JSON.stringify(scenes, null, 2))
  await writeFile(join(episodeDir, 'build', 'sounds.json'), JSON.stringify(cues))
  return { timeline, scenes, cues, timelinePath: join(episodeDir, 'voice', 'build', 'timeline.json') }
}

/** build.py, single-scene edition: cues, shots, captions, index and timeline. */
async function buildFilmHtml(work) {
  const film = join(work, 'film')
  const filmInfo = JSON.parse(await readFile(join(film, 'film.json'), 'utf8'))
  const timeline = JSON.parse(await readFile(join(work, 'voice', 'build', 'timeline.json'), 'utf8'))
  let cuts = {}
  try {
    cuts = JSON.parse(await readFile(join(film, 'cuts.json'), 'utf8'))
  } catch { /* optional */ }
  const order = filmInfo.scenes.map((scene) => scene.id)
  const lines = timeline.lines
  const bounds = {}
  for (let i = 0; i < order.length; i += 1) {
    const id = order[i]
    bounds[id] = [0, timeline.total]
  }
  const cuesByScene = {}
  for (const id of order) {
    const [start, end] = bounds[id]
    const cues = { dur: round(end - start, 3) }
    for (const line of lines) {
      cues[line.stable_id] = {
        start: round(line.start - start, 3),
        end: round(line.start - start + line.dur, 3),
        w: (line.words ?? []).map((word) => [word.w, round(word.t - start, 3)]),
      }
    }
    cuesByScene[id] = cues
  }
  const kitCss = await readFile(join(film, 'kit', 'kit.css'), 'utf8')
  const kitJs = await readFile(join(film, 'kit', 'kit.js'), 'utf8')
  await mkdir(join(work, 'build'), { recursive: true })
  const allShots = {}
  for (const id of order) {
    const [start, end] = bounds[id]
    const cues = cuesByScene[id]
    let shots = []
    try {
      shots = JSON.parse(await readFile(join(film, 'shots', `${id}.json`), 'utf8'))
    } catch { /* none */ }
    const groups = {}
    const metas = []
    for (let i = 0; i < shots.length; i += 1) {
      const built = shotHtml(shots[i], i)
      ;(groups[shots[i].group ?? 'shots'] ??= []).push(built.html)
      metas.push(built.meta)
    }
    allShots[id] = metas
    let src = await readFile(join(film, 'compositions', `${id}.html`), 'utf8')
    const checks = [['CUES', '/*END*/'], ['KIT_CSS', '/*END_KIT_CSS*/'], ['KIT_JS', '/*END_KIT_JS*/'], ['SHOTS_JS', '/*END_SHOTS_JS*/']]
    for (const [name, endToken] of checks) {
      if (!src.includes(`/*${name}*/`) || !src.includes(endToken)) throw new SceneError(`${id}.html：${name} 占位不完整`, 'SCENE_TEMPLATE')
    }
    const replace = (name, endToken, body) => {
      const pattern = new RegExp(`/\\*${name}\\*/[\\s\\S]*?${endToken.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`, 'u')
      if (!pattern.test(src)) throw new SceneError(`${id}.html：${name} 占位缺失`, 'SCENE_TEMPLATE')
      src = src.replace(pattern, `/*${name}*/${body}${endToken}`)
    }
    replace('CUES', '/*END*/', JSON.stringify(cues))
    replace('SHOTS_JS', '/*END_SHOTS_JS*/', `const SHOTS = ${JSON.stringify(metas)};`)
    replace('KIT_CSS', '/*END_KIT_CSS*/', kitCss)
    replace('KIT_JS', '/*END_KIT_JS*/', kitJs)

    let placed = 0
    const seen = new Set()
    src = src.replace(/<!--SHOTS(?::(\w+))?-->[\s\S]*?<!--END_SHOTS(?::\w+)?-->/gu, (_match, group) => {
      const name = group || 'shots'
      seen.add(name)
      const html = groups[name] ?? []
      placed += html.length
      return `<!--SHOTS:${name}-->\n${html.join('\n')}\n<!--END_SHOTS:${name}-->`
    })
    if (placed !== shots.length) throw new SceneError(`${id}.html：镜头表里有 ${shots.length} 个镜头，场景只放了 ${placed} 个`, 'SCENE_TEMPLATE')
    await writeFile(join(film, 'compositions', `${id}.html`), src)

    const summary = [`# ${id}  场景 ${start.toFixed(2)}–${end.toFixed(2)}（${(end - start).toFixed(2)}s）  句子 ${lines.length}  镜头 ${metas.length}`, '', '## 句子（场景内秒）']
    for (const line of lines) {
      const cue = cues[line.stable_id]
      if (!cue) continue
      summary.push(`${line.stable_id}  ${cue.start.toFixed(2)}–${cue.end.toFixed(2)}  ${line.sub}`)
      summary.push('    ' + cue.w.map(([word, time]) => `${word}@${time.toFixed(2)}`).join(' '))
    }
    summary.push('', '## 镜头（场景内秒）')
    for (const meta of metas) summary.push(`${meta.id}  ${meta.start.toFixed(2)}–${meta.end.toFixed(2)}  box=${meta.box}  src=${meta.src}  mediaStart=${meta.mediaStart}  rate=${meta.rate}`)
    await writeFile(join(work, 'build', `${id}.txt`), summary.join('\n') + '\n')
  }

  // Captions across the chapter (single scene, time relative to the chapter).
  const { captions, missed } = buildCaptions(lines, cuts)
  const capHtml = [
    '<template>',
    '  <!-- 由测评制片生成，不要手改。 -->',
    '  <style>',
    '    @font-face { font-family: "Heiti SC"; font-weight: 500; src: url("assets/fonts/HeitiSC-Medium.woff2") format("woff2"); }',
    '    #root { position: absolute; inset: 0; }',
    '    #capband { position: absolute; left: 0; right: 0; bottom: 0; height: 150px; background: linear-gradient(to top, rgba(0, 0, 0, 0.5), rgba(0, 0, 0, 0)); }',
    '    .cap { position: absolute; left: 160px; right: 160px; bottom: 58px; text-align: center; opacity: 0; font-family: "Heiti SC", sans-serif; font-weight: 500; font-size: 46px; line-height: 1.3; letter-spacing: 0.02em; color: #F7F3EA; white-space: nowrap; text-shadow: 0 0 2px #000, 0 0 2px #000, 0 0 3px #000, 0 2px 10px rgba(0, 0, 0, 0.9); }',
    '  </style>',
    '  <div id="root" data-composition-id="captions" data-width="1920" data-height="1080">',
    '    <div id="capband"></div>',
  ]
  for (const caption of captions) capHtml.push(`    <div class="cap" id="${caption.id}">${escapeHtml(caption.text)}</div>`)
  capHtml.push(
    '  </div>',
    '  <script>',
    '    const tl = gsap.timeline({ paused: true });',
    '    function show(sel, a, b) {',
    '      tl.to(sel, { opacity: 1, duration: 0.04, ease: "power2.out" }, a);',
    '      tl.to(sel, { opacity: 0, duration: 0.04, ease: "power2.in" }, b - 0.04);',
    '    }',
  )
  for (const caption of captions) capHtml.push(`    show("#${caption.id}", ${caption.start}, ${caption.end});`)
  capHtml.push(
    `    tl.set({}, {}, ${timeline.total});`,
    '    window.__timelines["captions"] = tl;',
    '  </script>',
    '</template>',
    '',
  )
  await writeFile(join(film, 'compositions', 'captions.html'), capHtml.join('\n'))

  const mix = filmInfo.mix ?? {}
  const index = [
    '<!doctype html>',
    '<!-- 由测评制片生成，不要手改。 -->',
    '<html lang="zh-CN">',
    '  <head>',
    '    <meta charset="UTF-8" />',
    '    <meta name="viewport" content="width=1920, height=1080" />',
    '    <script src="assets/lib/gsap.min.js"></script>',
    '    <style>',
    '      * { margin: 0; padding: 0; box-sizing: border-box; }',
    '      html, body { margin: 0; width: 1920px; height: 1080px; overflow: hidden; background: #0E0E0C; }',
    '    </style>',
    '  </head>',
    '  <body>',
    `    <div id="root" data-composition-id="main" data-start="0" data-duration="${timeline.total}" data-width="1920" data-height="1080">`,
  ]
  for (const id of order) {
    const [start, end] = bounds[id]
    index.push(
      `      <div id="${id}" data-composition-id="${id}" data-composition-src="compositions/${id}.html" data-start="${start}" data-duration="${round(end - start, 3)}" data-track-index="1" data-track-kind="graphics" data-width="1920" data-height="1080" style="z-index:1"></div>`,
    )
  }
  index.push(
    `      <div id="captions" data-composition-id="captions" data-composition-src="compositions/captions.html" data-start="0" data-duration="${timeline.total}" data-track-index="2" data-track-kind="captions" data-width="1920" data-height="1080" style="z-index:50"></div>`,
    '    </div>',
    '    <script>',
    '      window.__timelines = window.__timelines || {};',
    '      window.__timelines["main"] = gsap.timeline({ paused: true });',
    '    </script>',
    '  </body>',
    '</html>',
    '',
  )
  await writeFile(join(film, 'index.html'), index.join('\n'))
  await writeFile(join(film, 'timeline.json'), JSON.stringify({
    total: timeline.total,
    scenes: order.map((id) => ({
      id,
      title: filmInfo.scenes.find((scene) => scene.id === id)?.title ?? '',
      start: bounds[id][0],
      end: bounds[id][1],
    })),
    shots: allShots,
  }, null, 2))
  await writeFile(join(film, 'captions.json'), JSON.stringify({ captions, missed }, null, 2))
  return { captions, missed }
}

/** `hyperframes check` on one chapter; throws with the readable log tail. */
async function checkFilm(work, signal) {
  const film = join(work, 'film')
  let stdout = ''
  let stderr = ''
  try {
    ;({ stdout, stderr } = await hyperframes(['check', '.', '--json'], { cwd: film, signal }))
  } catch (error) {
    stdout = error.stdout ?? ''
    stderr = error.stderr ?? ''
  }
  const log = [stdout, stderr].filter(Boolean).join('\n')
  await mkdir(join(work, 'build'), { recursive: true })
  await writeFile(join(work, 'build', 'check.log'), log)
  let result = null
  try { result = JSON.parse(stdout) } catch { /* logged below */ }
  if (!result || !result.ok || result.browserSkipped) {
    // The CLI exits non-zero for a failed gate; surface its own message.
    if (!result) throw new SceneError(`工程预检失败：${log.trim().split('\n').slice(-4).join(' ').slice(0, 600)}`, 'SCENE_CHECK')
    throw new SceneError(`工程预检失败：${JSON.stringify(result.lint ?? result).slice(0, 600)}`, 'SCENE_CHECK')
  }
  return result
}
