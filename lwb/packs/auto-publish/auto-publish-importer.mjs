/**
 * Turning an EP directory (or an existing publish.json) into a work.
 *
 * This is a port of the heuristic half of the Python `prepare.py`: it picks the
 * video and covers, reads `发布资料.md` per platform, and keeps every manual
 * field the previous `publish.json` already had. `prepare.py` overwrote those on
 * every run (iron rule 9) — here a field the user filled stays filled.
 *
 * Heuristics are just guesses. The importer returns what it found plus notes;
 * the 体检 page is where a person confirms it.
 */
import { readFile, readdir, stat } from 'node:fs/promises'
import { basename, extname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import { homedir } from 'node:os'

export const VIDEO_EXT = new Set(['.mp4', '.mov', '.m4v', '.mkv', '.webm'])
export const COVER_EXT = new Set(['.png', '.jpg', '.jpeg', '.webp'])
export const MATERIAL_NAMES = ['发布资料.md', '发布信息.md', 'publish.md', '发布草稿.md']

/** Ratios keyed the way publish.json names them. */
const RATIOS = { '16:9': 16 / 9, '4:3': 4 / 3, '3:4': 3 / 4, '9:16': 9 / 16, '1:1': 1 }

/** Directories whose images are render intermediates, not covers. */
const COVER_SKIP_DIRS = new Set(['样片', 'still', 'stills', 'frames', 'assets', 'rec', 'dsh', '官方实现效果', '测试题实现', '三道测试录频', 'node_modules', '.git'])

const PLATFORM_ALIASES = {
  youtube: ['YouTube', 'B 站 / YouTube', 'B站/YouTube', 'B站 / YouTube'],
  douyin: ['抖音', '抖音版'],
  bilibili: ['B 站', 'B站'],
  wechat: ['微信视频号', '视频号', '视频号版'],
  xiaohongshu: ['小红书', '小红书版', 'RED'],
  kuaishou: ['快手', '快手版'],
}

function count(value) {
  return [...String(value ?? '')].length
}

function platformAliases(platform) {
  return PLATFORM_ALIASES[platform] || [platform]
}

function firstCodeBlock(text, afterPattern) {
  const m = text.match(afterPattern)
  if (!m) return null
  const tail = text.slice(m.index + m[0].length)
  const m2 = tail.match(/```[a-zA-Z]*\n([\s\S]*?)\n```/)
  return m2 ? m2[1].trim() : null
}

function platformBlock(text, platform, kind) {
  const key = kind === 'title' ? '标题' : kind === 'desc' ? '简介' : '.'
  const sec = text.match(new RegExp(`##[^\\n]*${key}[^\\n]*\\n([\\s\\S]*?)(?=\\n## |$)`, 'u'))
  const body = sec ? sec[1] : ''
  const names = platformAliases(platform)
  for (const pat of ['###\\s*', '####\\s*', '\\*\\*']) {
    for (const name of names) {
      let m
      if (pat === '\\*\\*') {
        m = body.match(new RegExp(`${escapeRe(name)}[^\\n*]*\\*\\*\\s*\\n`, 'u'))
      } else {
        m = body.match(new RegExp(`${pat}${escapeRe(name)}[^\\n]*\\n`, 'u'))
      }
      if (!m) continue
      const tail = body.slice(m.index + m[0].length)
      const m2 = tail.match(/```[a-zA-Z]*\n([\s\S]*?)\n```/)
      if (m2) return m2[1].trim()
    }
  }
  return null
}

function escapeRe(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

/**
 * Join a hand-wrapped paragraph back into one line.
 *
 * Publishing copy is often wrapped at screen width; pasting that as-is into a
 * platform turns every wrap into a broken sentence. Blank lines stay paragraph
 * breaks, and lines that are list items (·, —, 00:00, 1.) keep their own line.
 */
export function reflowDescription(description) {
  const out = []
  let cur = []
  const flush = () => { if (cur.length) { out.push(cur.join('')); cur = [] } }
  for (const raw of String(description ?? '').split('\n')) {
    const s = raw.trim()
    if (!s) {
      flush()
      out.push('')
      continue
    }
    if (/^(·|—|\d{2}:\d{2}\s|\d+[.、]\s)/u.test(s)) {
      flush()
      cur = [s]
    } else {
      cur.push(s)
    }
  }
  flush()
  return out.join('\n').replace(/\n{3,}/g, '\n\n').trim()
}

/**
 * Read one `发布资料.md` for one platform.
 *
 * Three layouts seen in the wild (A: 主推 + 引用, B: bold subtitle + code block,
 * C: per-platform ### sections). `platform` chooses the matching section; when
 * the file is not split by platform, every platform gets the same copy.
 */
export function parseMaterial(text, platform = 'youtube') {
  const names = platformAliases(platform)

  let title = platformBlock(text, platform, 'title')
  if (!title) {
    const m = text.match(/主推[^\n]*\n+\s*>\s*(.+)/u)
    if (m) title = m[1].trim()
  }
  if (!title) title = firstCodeBlock(text, /\*\*B\s*站\s*\/\s*YouTube[^\n]*\*\*/u)
  if (!title) title = firstCodeBlock(text, /##[^\n]*标题[^\n]*\n/u)
  if (!title) {
    const m = text.match(/^#\s+(.+)$/mu)
    title = m ? m[1].trim() : ''
  }

  let desc = platformBlock(text, platform, 'desc')
  if (!desc) desc = firstCodeBlock(text, /###\s*B\s*站\s*\/\s*YouTube[^\n]*\n/u)
  if (!desc) desc = firstCodeBlock(text, /##[^\n]*简介[^\n]*\n/u)
  if (!desc) {
    const m = text.match(/##[^\n]*简介[^\n]*\n+([\s\S]*?)(?=\n##|$)/u)
    if (m) desc = m[1].trim()
  }
  desc = (desc || '').replace(/^>\s?/gmu, '')
  desc = reflowDescription(desc)

  const hashtags = [...new Set(desc.match(/#[^\s#`]+/gu) || [])]

  let tags = []
  const tagSection = text.match(/##[^\n]*标签[^\n]*\n([\s\S]*?)(?=\n##|$)/u)
  if (tagSection) {
    const block = tagSection[1]
    let src = null
    for (const name of names) {
      const hit = block.match(new RegExp(`\\*\\*${escapeRe(name)}[^\\n*]*\\*\\*\\s*\\n+\`\`\`[a-zA-Z]*\\n([\\s\\S]*?)\\n\`\`\``, 'u'))
      if (hit) { src = hit[1]; break }
    }
    if (src === null) {
      const ytBlock = block.match(/\*\*YouTube[^\n]*\*\*\s*\n+```[a-zA-Z]*\n([\s\S]*?)\n```/u)
      src = ytBlock ? ytBlock[1] : null
    }
    if (src === null) {
      const first = block.match(/```[a-zA-Z]*\n([\s\S]*?)\n```/u)
      src = first ? first[1] : block
    }
    src = src.replace(/\*\*[^\n]*\*\*/g, '').replace(/`/g, '')
    src = src.split('\n').filter((line) => !/^\s*(\||-{3,}|=+)/u.test(line)).join('\n')
    if (/[,，、]/u.test(src)) tags = src.split(/[,，、]+/u).map((item) => item.trim()).filter(Boolean)
    else tags = src.split(/\s+/u).map((item) => item.trim()).filter(Boolean)
    tags = tags.filter((tag) => !tag.startsWith('#') && count(tag) > 0 && count(tag) < 40 && !/^[-=*·•|]+$/u.test(tag))
  }

  // "平台话题位" line
  const topicLine = text.match(/平台话题位[^\n]*\n?([^\n]*)/u)
  if (topicLine) {
    for (const h of topicLine[1].match(/#[^\s#`]+/gu) || []) if (!hashtags.includes(h)) hashtags.push(h)
  }

  // No #hashtags in the description: borrow from the tag section (抖音 / 小红书 style).
  if (hashtags.length === 0 && tagSection) {
    for (const h of tagSection[1].match(/#[^\s#`）)]+/gu) || []) if (!hashtags.includes(h)) hashtags.push(h)
    hashtags.splice(5)
  }

  return { title, description: desc, tags, hashtags }
}

/** Width and height from PNG / JPEG bytes, without an image library. */
export function imageSize(buffer) {
  if (!buffer || buffer.length < 24) return { width: 0, height: 0 }
  // PNG: signature + IHDR
  if (buffer.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) {
    return { width: buffer.readUInt32BE(16), height: buffer.readUInt32BE(20) }
  }
  // JPEG: scan for a SOF marker
  if (buffer[0] === 0xff && buffer[1] === 0xd8) {
    let offset = 2
    while (offset + 4 < buffer.length) {
      if (buffer[offset] !== 0xff) { offset += 1; continue }
      const marker = buffer[offset + 1]
      if (marker === 0xd9 || marker === 0xda) break
      if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
        const height = buffer.readUInt16BE(offset + 5)
        const width = buffer.readUInt16BE(offset + 7)
        return { width, height }
      }
      const segLength = buffer.readUInt16BE(offset + 2)
      if (segLength < 2) break
      offset += 2 + segLength
    }
  }
  return { width: 0, height: 0 }
}

/** Which covers map key a picture belongs to, or null if it is near no known ratio. */
export function classifyCover(buffer) {
  const { width, height } = imageSize(buffer)
  if (!width || !height) return null
  const ratio = width / height
  let best = null
  for (const [key, value] of Object.entries(RATIOS)) {
    const diff = Math.abs(value - ratio) / value
    if (!best || diff < best.diff) best = { key, diff }
  }
  return best && best.diff <= 0.06 ? best.key : null
}

async function walk(dir, root = dir, depth = 0, out = []) {
  let entries
  try { entries = await readdir(dir, { withFileTypes: true }) } catch { return out }
  for (const entry of entries) {
    if (COVER_SKIP_DIRS.has(entry.name) || entry.name.startsWith('.')) continue
    const path = join(dir, entry.name)
    if (entry.isDirectory()) {
      if (depth < 6) await walk(path, root, depth + 1, out)
    } else if (entry.isFile()) {
      const info = await stat(path).catch(() => null)
      if (info) out.push({ path, rel: relative(root, path), name: entry.name, size: info.size, mtimeMs: info.mtimeMs })
    }
  }
  return out
}

function isInside(root, candidate) {
  const rel = relative(root, candidate)
  return rel !== '' && !rel.startsWith('..') && !isAbsolute(rel)
}

/** Pick the finished cut: 成品/ first, then the highest version number, then newest. */
export function chooseVideo(files, root) {
  const candidates = files.filter((file) => VIDEO_EXT.has(extname(file.name).toLowerCase()))
  if (candidates.length === 0) return null
  const key = (file) => {
    const parts = file.rel.split(sep)
    const inOutput = parts.slice(0, -1).some((part) => part === '成品' || part === 'output' || part === 'final') ? 1 : 0
    const m = file.name.match(/[vV](\d+)/u)
    return [inOutput, m ? Number(m[1]) : 0, file.mtimeMs]
  }
  let best = candidates[0]
  for (const file of candidates) {
    const a = key(file); const b = key(best)
    if (a[0] !== b[0] ? a[0] > b[0] : a[1] !== b[1] ? a[1] > b[1] : a[2] > b[2]) best = file
  }
  return best
}

function coverPriority(file, root) {
  const parts = file.rel.split(sep)
  const inCoverDir = parts.slice(0, -1).some((part) => part.includes('封面') || part.toLowerCase().includes('cover'))
  const named = /封面|cover|thumb/iu.test(file.name)
  return [named ? 1 : 0, inCoverDir ? 1 : 0, file.size]
}

function comparePriority(a, b) {
  for (let i = 0; i < a.length; i += 1) if (a[i] !== b[i]) return a[i] - b[i]
  return 0
}

/**
 * Scan an EP directory: video, covers, the material markdown. No writes.
 * @returns {{video?:string, covers:Record<string,string>, material?:string, notes:string[]}}
 */
export async function scanEpisode(dir, { readBytes = readFile } = {}) {
  const root = resolve(String(dir || '').replace(/^~(?=$|\/)/u, homedir()))
  const files = await walk(root)
  const notes = []

  let material = null
  for (const name of MATERIAL_NAMES) {
    const hit = files.find((file) => file.name === name)
    if (hit) { material = hit.path; break }
  }

  const video = chooseVideo(files, root)
  if (!video) notes.push('没有找到视频文件（mp4 / mov / m4v / mkv / webm）。')

  const covers = {}
  for (const file of files) {
    if (!COVER_EXT.has(extname(file.name).toLowerCase())) continue
    const bytes = await readBytes(file.path)
    const key = classifyCover(bytes)
    if (!key) continue
    file.ratio = key
    const current = covers[key] ? files.find((f) => f.path === covers[key]) : null
    if (!current || comparePriority(coverPriority(file, root), coverPriority(current, root)) > 0) covers[key] = file.path
  }

  return { video: video?.path ?? null, covers, material, notes }
}

/**
 * Create a work from an EP directory.
 *
 * The base fields (title / description / tags / hashtags) come from the YouTube
 * copy, because that is the shape publish.json always had. Where the markdown
 * has a platform-specific title or description, it goes on that platform as an
 * override — the 体检 then checks each platform against its own text.
 */
export async function importEpisode(dir, { now = new Date(), readBytes = readFile } = {}) {
  const scan = await scanEpisode(dir, { readBytes })
  const notes = [...scan.notes]
  let material = null
  if (scan.material) material = await readFile(scan.material, 'utf8')
  else notes.push('没有找到 发布资料.md，标题和文案要自己填。')

  const parsed = {}
  if (material) {
    for (const platform of ['youtube', 'douyin', 'bilibili', 'wechat', 'xiaohongshu', 'kuaishou']) {
      parsed[platform] = parseMaterial(material, platform)
      if (basename(scan.material) === '发布草稿.md') parsed[platform].description = material.split('\n').slice(1).join('\n').trim()
    }
  }

  const from = (name) => parsed[name] || { title: '', description: '', tags: [], hashtags: [] }
  const base = from('youtube')
  const nowIso = now.toISOString()

  const platforms = {}
  for (const name of ['douyin', 'bilibili', 'wechat', 'xiaohongshu', 'kuaishou']) {
    const own = from(name)
    const entry = {}
    if (own.title && own.title !== base.title) entry.title = own.title
    if (own.description && own.description !== base.description) entry.description = own.description
    if (name === 'bilibili') {
      entry.tags = own.tags?.length ? own.tags : base.tags
    } else {
      entry.hashtags = own.hashtags?.length ? own.hashtags : base.hashtags
    }
    platforms[name] = entry
  }
  platforms.youtube = { hashtags: base.hashtags, tags: base.tags }

  return {
    schemaVersion: 1,
    episode: basename(resolve(String(dir))),
    title: base.title,
    description: base.description,
    hashtags: base.hashtags,
    tags: base.tags,
    covers: scan.covers,
    video: scan.video || '',
    platforms,
    source: { kind: 'directory', path: resolve(String(dir)), importedAt: nowIso },
    notes,
  }
}

/**
 * Turn an existing publish.json into a work. Unknown top-level keys are kept.
 *
 * The caller assigns id/revision/timestamps; this only normalises shape.
 */
export function fromPublishJson(data, { dir = '', now = new Date() } = {}) {
  if (!data || typeof data !== 'object' || Array.isArray(data)) throw new Error('publish.json 不是对象。')
  if (typeof data.video !== 'string' || !data.video) throw new Error('publish.json 缺 video。')
  const platforms = { ...(data.platforms && typeof data.platforms === 'object' ? data.platforms : {}) }
  return {
    schemaVersion: 1,
    episode: typeof data.episode === 'string' ? data.episode : basename(String(dir)),
    title: String(data.title ?? ''),
    description: String(data.description ?? ''),
    hashtags: Array.isArray(data.hashtags) ? data.hashtags.filter((x) => typeof x === 'string') : [],
    tags: Array.isArray(data.tags) ? data.tags.filter((x) => typeof x === 'string') : [],
    covers: data.covers && typeof data.covers === 'object' ? { ...data.covers } : {},
    video: data.video,
    platforms,
    source: { kind: 'publish-json', path: dir ? join(resolve(dir), 'publish.json') : '', importedAt: now.toISOString() },
    notes: [],
  }
}

/**
 * The reverse: a work in the flat shape the six drivers (and the old CLI) read.
 *
 * A per-platform title / description override is applied here, because a driver
 * only ever sees one platform at a time.
 */
export function toPublishJson(work, platform = null) {
  const out = {
    episode: work.episode,
    video: work.video,
    title: work.title,
    description: work.description,
    hashtags: work.hashtags || [],
    tags: work.tags || [],
    covers: work.covers || {},
    platforms: work.platforms || {},
  }
  if (platform && work.platforms?.[platform]) {
    const own = work.platforms[platform]
    if (typeof own.title === 'string' && own.title.trim()) out.title = own.title
    if (typeof own.description === 'string' && own.description.trim()) out.description = own.description
  }
  return out
}

/** A human list of fields the import could not fill (shown once, at import). */
export function importNotes(work) {
  return Array.isArray(work?.notes) ? work.notes : []
}
