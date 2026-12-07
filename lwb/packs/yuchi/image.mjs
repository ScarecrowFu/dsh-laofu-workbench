/**
 * Drawing a picture through the LWB account.
 *
 * The only image route a capability pack is allowed to call is the cover-image
 * endpoint (`POST /api/v2/lwb/cover-images`), where the model is chosen by the
 * server and the client cannot name one. It is called "cover" because that is
 * what the first pack needed it for; nothing about the request is cover-specific
 * — prompt in, one picture out — so the fish uses it for whatever she needs a
 * picture of.
 *
 * The same three rules as speech: never throw for "not now", never pay twice for
 * the same prompt, and check the bytes you got back rather than trusting the
 * extension in a URL. A 200 with an HTML error page saved as `photo.png` is the
 * kind of file that only fails later, in front of the person who asked for it.
 *
 * @module yuchi/image
 */

import { createHash } from 'node:crypto'
import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'

import { MediaError, callJson, downloadBytes, firstString, labelOf, openService, payloadOf, pollJob, readable } from './media-services.mjs'
import { ATS_V2 } from '../../pack-sdk/ats-endpoints.mjs'

/** Where generated pictures live, below the pack workspace. */
export const IMAGE_DIR = 'media/images'

/**
 * The sizes the endpoint has been seen to accept.
 *
 * `portrait` and `landscape` match the two shapes a video and its cover need;
 * `square` exists because a picture in a chat is often neither.
 */
export const IMAGE_SIZES = Object.freeze({
  portrait: '720*1280',
  landscape: '1280*720',
  square: '1024*1024',
})

export const DEFAULT_IMAGE_ASPECT = 'portrait'

/** A generated picture is not a photo library: 20 MB is already generous. */
const MAX_IMAGE_BYTES = 20 * 1024 * 1024

/** Anything unknown is portrait: a typo must not fail a picture. */
export function normalizeAspect(value) {
  const key = String(value ?? '').trim().toLowerCase()
  return Object.hasOwn(IMAGE_SIZES, key) ? key : DEFAULT_IMAGE_ASPECT
}

/** A file name a person can recognise, with the hash kept so two prompts never collide. */
export function imageFileName(prompt, digest, extension) {
  const slug = String(prompt ?? '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/gu, '-')
    .replace(/^-+|-+$/gu, '')
    .slice(0, 32)
  return `${slug || 'picture'}-${digest.slice(0, 8)}.${extension}`
}

/**
 * What these bytes actually are.
 *
 * Only the three containers the endpoint returns are recognised, and the answer
 * is read off the header rather than guessed from the URL. `width`/`height` are
 * `null` when the header is one we do not parse — the file is still usable.
 * @param {Buffer} bytes
 * @returns {{ extension: string, mime: string, width: number|null, height: number|null }}
 */
export function inspectImage(bytes) {
  if (!Buffer.isBuffer(bytes) || bytes.length < 24) throw new MediaError('生图服务返回的不是一张图。', 'yuchi-image-invalid')
  if (bytes[0] === 0x89 && bytes.toString('latin1', 1, 4) === 'PNG') {
    const isIhdr = bytes.toString('latin1', 12, 16) === 'IHDR'
    return {
      extension: 'png',
      mime: 'image/png',
      width: isIhdr ? bytes.readUInt32BE(16) : null,
      height: isIhdr ? bytes.readUInt32BE(20) : null,
    }
  }
  if (bytes[0] === 0xff && bytes[1] === 0xd8) {
    return { extension: 'jpg', mime: 'image/jpeg', ...jpegSize(bytes) }
  }
  if (bytes.toString('latin1', 0, 4) === 'RIFF' && bytes.toString('latin1', 8, 12) === 'WEBP') {
    return { extension: 'webp', mime: 'image/webp', ...webpSize(bytes) }
  }
  throw new MediaError('生图服务返回的文件既不是 PNG 也不是 JPEG，存下来也打不开。', 'yuchi-image-invalid')
}

/** Walk the JPEG marker chain to the frame header; `SOF` carries the dimensions. */
function jpegSize(bytes) {
  let offset = 2
  while (offset + 9 < bytes.length) {
    if (bytes[offset] !== 0xff) { offset += 1; continue }
    const marker = bytes[offset + 1]
    // Padding bytes and the standalone markers carry no length.
    if (marker === 0xff) { offset += 1; continue }
    if (marker === 0xd8 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) { offset += 2; continue }
    const length = bytes.readUInt16BE(offset + 2)
    const isFrameHeader = marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker)
    if (isFrameHeader) return { width: bytes.readUInt16BE(offset + 7), height: bytes.readUInt16BE(offset + 5) }
    if (length < 2) break
    offset += 2 + length
  }
  return { width: null, height: null }
}

/** WebP stores the two shapes differently; only the common ones are read. */
function webpSize(bytes) {
  const chunk = bytes.toString('latin1', 12, 16)
  if (chunk === 'VP8 ' && bytes.length > 30) {
    return { width: bytes.readUInt16LE(26) & 0x3fff, height: bytes.readUInt16LE(28) & 0x3fff }
  }
  if (chunk === 'VP8L' && bytes.length > 25) {
    const bits = bytes.readUInt32LE(21)
    return { width: (bits & 0x3fff) + 1, height: ((bits >> 14) & 0x3fff) + 1 }
  }
  if (chunk === 'VP8X' && bytes.length > 30) {
    return { width: bytes.readUIntLE(24, 3) + 1, height: bytes.readUIntLE(27, 3) + 1 }
  }
  return { width: null, height: null }
}

/** The picture URL, from either the synchronous or the polled shape. */
export function imageUrlOf(body) {
  const data = payloadOf(body) || {}
  // Two shapes reach here: the synchronous cover answer (the upstream output
  // itself) and, defensively, the v2 job resource (`{ jobId, status, result }`).
  const result = data.result && typeof data.result === 'object' ? data.result : data
  const output = result.output && typeof result.output === 'object' ? result.output : result
  const choices = Array.isArray(output?.choices) ? output.choices : []
  for (const choice of choices) {
    const content = Array.isArray(choice?.message?.content) ? choice.message.content : []
    for (const item of content) {
      const candidate = firstString(item || {}, ['image', 'url'])
      if (candidate && /^https?:\/\//u.test(candidate)) return candidate
    }
  }
  for (const key of ['results', 'images']) {
    const items = Array.isArray(output?.[key]) ? output[key] : []
    for (const item of items) {
      const candidate = typeof item === 'string' ? item : firstString(item || {}, ['url', 'image'])
      if (candidate && /^https?:\/\//u.test(candidate)) return candidate
    }
  }
  return null
}

/** The request body the endpoint wants. `model` is omitted on purpose: LWB picks it. */
export function imageRequest({ prompt, size, negativePrompt = '' }) {
  return {
    input: { messages: [{ role: 'user', content: [{ text: prompt }] }] },
    parameters: {
      size,
      n: 1,
      prompt_extend: true,
      watermark: false,
      ...(negativePrompt ? { negative_prompt: negativePrompt } : {}),
    },
  }
}

/**
 * One picture, on disk, described.
 *
 * @param {object} options
 * @param {object} options.scope - the pack scope.
 * @param {string} options.root - the pack workspace; the file is written below it.
 * @param {string} options.prompt - what to draw.
 * @param {string} [options.aspect] - `portrait`, `landscape` or `square`.
 * @param {string} [options.negativePrompt]
 * @param {AbortSignal} [options.signal]
 * @returns {Promise<{ file: string, bytes: number, mime: string, width: number|null, height: number|null }>}
 *   `file` is workspace-relative so the record stays readable if the workspace moves.
 */
export async function generateImage({ scope, root, prompt, aspect, negativePrompt = '', signal }) {
  const text = String(prompt ?? '').trim()
  if (!text) throw new MediaError('要画什么得说一句。', 'yuchi-image-empty')
  if (text.length > 2_000) throw new MediaError('这句描述太长了，压到 2000 字以内。', 'yuchi-image-too-long')
  const shape = normalizeAspect(aspect)
  const { request } = await openService(scope, 'cover-image', { signal })

  let body = null
  try {
    body = await callJson(request, ATS_V2.coverImages, {
      method: 'POST',
      body: imageRequest({ prompt: text, size: IMAGE_SIZES[shape], negativePrompt: String(negativePrompt || '').trim() }),
      label: labelOf('cover-image'),
      signal,
    })
  } catch (error) {
    throw new MediaError(`生图没成功：${readable(error, '服务拒绝了这次请求')}`, 'yuchi-image-request')
  }

  let url = imageUrlOf(body)
  const taskId = firstString(payloadOf(body) || {}, ['jobId', 'task_id', 'taskId', 'output.task_id', 'output.taskId'])
  if (!url && taskId) {
    const completed = await pollJob(request, () => ATS_V2.job(taskId), {
      label: '生图', signal,
    })
    url = imageUrlOf(completed)
  }
  if (!url) throw new MediaError('生图服务没有返回图片地址。', 'yuchi-image-protocol')

  const bytes = await downloadBytes(scope, url, { maxBytes: MAX_IMAGE_BYTES, label: '生成的图片', signal })
  const inspected = inspectImage(bytes)
  const digest = createHash('sha256').update(bytes).digest('hex')
  const relative = `${IMAGE_DIR}/${imageFileName(text, digest, inspected.extension)}`
  const absolute = join(root, relative)
  await mkdir(join(root, IMAGE_DIR), { recursive: true })
  await writeFile(absolute, bytes, { mode: 0o600 })
  return { file: relative, bytes: bytes.length, ...inspected }
}
