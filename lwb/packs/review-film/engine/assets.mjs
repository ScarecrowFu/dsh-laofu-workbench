/**
 * Media intake: probe, fingerprint, thumbnails.
 *
 * A review film is only as trustworthy as its footage: every source is stored
 * by content hash so a swapped or re-encoded file is detected instead of being
 * silently used. Contact sheets are what makes "which footage proves this
 * sentence" answerable without opening a video player.
 */

import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdir, open, readFile } from 'node:fs/promises'
import { dirname, extname } from 'node:path'
import { promisify } from 'node:util'

const execFileAsync = promisify(execFile)

export const IMAGE_EXT = new Set(['.png', '.jpg', '.jpeg', '.webp'])
export const MEDIA_EXT = new Set([...IMAGE_EXT, '.mov', '.mp4', '.m4v', '.webm', '.mkv'])

export class AssetError extends Error {
  constructor(message, code = 'ASSET') {
    super(message)
    this.name = 'AssetError'
    this.code = code
  }
}

function ffmpegCommand() {
  return process.env.LWB_FFMPEG?.trim() || 'ffmpeg'
}

function ffprobeCommand() {
  return process.env.LWB_FFPROBE?.trim() || 'ffprobe'
}

/** Hash a file without reading it into memory. */
export async function sha256File(path) {
  const hash = createHash('sha256')
  const handle = await open(path, 'r')
  try {
    for await (const chunk of handle.createReadStream()) hash.update(chunk)
  } finally {
    await handle.close()
  }
  return hash.digest('hex')
}

function run(command, args, { signal, timeout = 120_000 } = {}) {
  return execFileAsync(command, args, { signal, timeout, maxBuffer: 4 * 1024 * 1024 })
}

/** `kind`, size, fps and duration of one image or video file. */
export async function probeMedia(path, { signal } = {}) {
  const kind = IMAGE_EXT.has(extname(path).toLowerCase()) ? 'image' : 'video'
  let stdout
  try {
    ({ stdout } = await run(ffprobeCommand(), [
      '-v', 'error',
      '-select_streams', 'v:0',
      '-show_entries', 'stream=codec_type,codec_name,width,height,avg_frame_rate,r_frame_rate,duration:format=duration',
      '-of', 'json',
      path,
    ], { signal, timeout: 30_000 }))
  } catch (error) {
    throw new AssetError(`无法读取媒体参数：${String(error?.stderr || error?.message || error).split('\n')[0]}`, 'MEDIA_INVALID')
  }
  const parsed = JSON.parse(stdout)
  const stream = parsed.streams?.[0]
  if (!stream || !stream.width || !stream.height) {
    throw new AssetError('文件里没有可用的画面轨道。', 'MEDIA_INVALID')
  }
  if (kind === 'image') {
    return { kind, width: stream.width, height: stream.height }
  }
  const rate = stream.avg_frame_rate || stream.r_frame_rate || '0/1'
  const [num, den] = rate.split('/').map(Number)
  const fps = den ? Math.round((num / den) * 1000) / 1000 : 0
  const duration = Number(stream.duration ?? parsed.format?.duration)
  if (!Number.isFinite(duration) || duration <= 0) {
    throw new AssetError('视频时长无效。', 'MEDIA_INVALID')
  }
  return { kind, width: stream.width, height: stream.height, fps, duration }
}

/**
 * Contact sheet, same geometry as the source engine: a 4×3 tile at 12/duration
 * fps for video, a ≤960×640 thumbnail for an image.
 */
export async function contactSheet(path, info, dest, { signal } = {}) {
  await mkdir(dirname(dest), { recursive: true })
  const filters = info.kind === 'image'
    ? 'scale=960:640:force_original_aspect_ratio=decrease'
    : `fps=${12 / info.duration},scale=320:180:force_original_aspect_ratio=decrease,pad=320:180:(ow-iw)/2:(oh-ih)/2,tile=4x3`
  try {
    await run(ffmpegCommand(), [
      '-nostdin', '-v', 'error', '-y',
      '-i', path,
      '-an', '-vf', filters,
      '-frames:v', '1', '-q:v', '4', dest,
    ], { signal, timeout: 120_000 })
  } catch (error) {
    throw new AssetError(`无法生成缩略图：${String(error?.stderr || error?.message || error).split('\n')[0]}`, 'MEDIA_THUMB')
  }
}

/** The alias the source engine would derive from a relative path. */
export function aliasForPath(relativePath, taken = new Set()) {
  const base = 'a' + createHash('sha256').update(JSON.stringify(relativePath), 'utf8').digest('hex').slice(0, 8)
  if (!taken.has(base)) return base
  for (let index = 2; index < 1000; index += 1) {
    const candidate = `${base}-${index}`
    if (!taken.has(candidate)) return candidate
  }
  throw new AssetError('素材别名用尽。', 'ASSET_ALIAS')
}

/** Decode a base64 payload and refuse anything above `limit`. */
export function decodeBase64Strict(value, limit) {
  const text = String(value ?? '')
  if (!/^[A-Za-z0-9+/]*={0,2}$/u.test(text)) throw new AssetError('上传数据不是有效的 base64。', 'UPLOAD_INVALID')
  const bytes = Buffer.from(text, 'base64')
  if (bytes.length > limit) throw new AssetError('上传数据超过限制。', 'UPLOAD_TOO_LARGE')
  return bytes
}

export async function readJsonFile(path, fallback = null) {
  try {
    return JSON.parse(await readFile(path, 'utf8'))
  } catch (error) {
    if (error?.code === 'ENOENT') return fallback
    throw error
  }
}