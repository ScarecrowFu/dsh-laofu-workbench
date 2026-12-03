/**
 * Character Card V3 as the yuchi persona container.
 *
 * The community format is the standard, so this module only moves bytes and
 * normalizes versions — it never invents a field. A card is either a bare JSON
 * file or a PNG whose `ccv3` (V3) and `chara` (V2) tEXt chunks carry base64
 * JSON. Writers must keep both chunks so older readers still import the card,
 * and must preserve every unknown key: the spec requires passthrough of
 * `data.extensions`, which is exactly where the fish keeps its own settings.
 *
 * @module yuchi/card
 */

import { Buffer } from 'node:buffer'
import { deflateSync } from 'node:zlib'

const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
const V3_KEYWORD = 'ccv3'
const V2_KEYWORD = 'chara'
export const SPEC_V3 = 'chara_card_v3'
export const SPEC_V2 = 'chara_card_v2'

/** The fish's private namespace inside `data.extensions`; every other key is left untouched. */
export const FISH_EXTENSION = 'yuchi'

const CRC_TABLE = (() => {
  const table = new Int32Array(256)
  for (let n = 0; n < 256; n += 1) {
    let c = n
    for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
    table[n] = c
  }
  return table
})()

function crc32(bytes) {
  let c = 0xffffffff
  for (const byte of bytes) c = CRC_TABLE[(c ^ byte) & 0xff] ^ (c >>> 8)
  return (c ^ 0xffffffff) >>> 0
}

/**
 * Walk the chunk list of a PNG without decompressing anything.
 * @param {Buffer} bytes - candidate PNG file.
 * @returns {{ type: string, data: Buffer }[]} chunks in file order.
 */
export function readChunks(bytes) {
  if (!Buffer.isBuffer(bytes) || bytes.length < 8 || !bytes.subarray(0, 8).equals(PNG_SIGNATURE)) {
    throw new Error('不是有效的 PNG 文件。')
  }
  const chunks = []
  let offset = 8
  while (offset + 8 <= bytes.length) {
    const length = bytes.readUInt32BE(offset)
    const type = bytes.toString('latin1', offset + 4, offset + 8)
    const start = offset + 8
    const end = start + length
    if (end + 4 > bytes.length) break
    chunks.push({ type, data: bytes.subarray(start, end) })
    offset = end + 4
    if (type === 'IEND') break
  }
  return chunks
}

/**
 * Decode a tEXt chunk (`keyword\0text`) into its keyword and the raw payload.
 *
 * The payload stays a Buffer because the two conventions disagree on encoding:
 * base64 (what SillyTavern writes) is pure ASCII, but a few tools drop plain
 * JSON in as-is, and that must be read as UTF-8 or CJK names come out mangled.
 */
function decodeTextChunk(data) {
  const split = data.indexOf(0)
  if (split < 0) return null
  return { keyword: data.toString('latin1', 0, split), payload: data.subarray(split + 1) }
}

function encodeTextChunk(keyword, text) {
  return Buffer.concat([Buffer.from(`${keyword}\0`, 'latin1'), Buffer.from(text, 'latin1')])
}

function encodeChunk(type, data) {
  const length = Buffer.alloc(4)
  length.writeUInt32BE(data.length, 0)
  const body = Buffer.concat([Buffer.from(type, 'latin1'), data])
  const crc = Buffer.alloc(4)
  crc.writeUInt32BE(crc32(body), 0)
  return Buffer.concat([length, body, crc])
}

function decodeCardJSON(payload) {
  if (!payload || payload.length === 0) return null
  const candidates = [
    payload.toString('utf8').trim(),                          // plain JSON, UTF-8
    Buffer.from(payload.toString('latin1').trim(), 'base64').toString('utf8'), // base64 JSON
  ]
  for (const candidate of candidates) {
    if (!candidate.startsWith('{')) continue
    try {
      const parsed = JSON.parse(candidate)
      if (parsed && typeof parsed === 'object') return parsed
    } catch { /* try the next shape */ }
  }
  return null
}

/**
 * Pull the card out of a PNG, preferring the V3 block.
 * @param {Buffer} bytes - card PNG.
 * @returns {object} the card object exactly as stored.
 */
export function readCardFromPng(bytes) {
  const byKeyword = new Map()
  for (const chunk of readChunks(bytes)) {
    if (chunk.type !== 'tEXt') continue
    const text = decodeTextChunk(chunk.data)
    if (text) byKeyword.set(text.keyword, text.payload)
  }
  const card = decodeCardJSON(byKeyword.get(V3_KEYWORD)) || decodeCardJSON(byKeyword.get(V2_KEYWORD))
  if (!card) throw new Error('这张 PNG 里没有角色卡数据（缺少 ccv3 / chara 文本块）。')
  return card
}

/** True when the PNG carries any recognisable card payload. */
export function hasCard(bytes) {
  try {
    readCardFromPng(bytes)
    return true
  } catch {
    return false
  }
}

/**
 * Rewrite the card chunks of a PNG, leaving every pixel untouched.
 *
 * Both the V3 and the V2 block are written: V3-aware readers take `ccv3`, while
 * V2-only tools still find `chara` and import the core fields. Existing card
 * chunks are dropped first so a file never accumulates duplicates.
 * @param {Buffer} bytes - source PNG.
 * @param {object} card - card object (V3 or V2 shape).
 * @returns {Buffer} a new PNG.
 */
export function writeCardToPng(bytes, card) {
  const chunks = readChunks(bytes)
  const kept = chunks.filter((chunk) => {
    if (chunk.type !== 'tEXt') return true
    const text = decodeTextChunk(chunk.data)
    return !text || (text.keyword !== V3_KEYWORD && text.keyword !== V2_KEYWORD)
  })
  const v3 = toV3(card)
  const v2 = toV2(v3)
  const insertAt = kept.findIndex((chunk) => chunk.type === 'IHDR') + 1
  const cardChunks = [
    { type: 'tEXt', data: encodeTextChunk(V3_KEYWORD, Buffer.from(JSON.stringify(v3), 'utf8').toString('base64')) },
    { type: 'tEXt', data: encodeTextChunk(V2_KEYWORD, Buffer.from(JSON.stringify(v2), 'utf8').toString('base64')) },
  ]
  const ordered = [...kept.slice(0, insertAt), ...cardChunks, ...kept.slice(insertAt)]
  return Buffer.concat([PNG_SIGNATURE, ...ordered.map((chunk) => encodeChunk(chunk.type, chunk.data))])
}

/** Fields that only exist inside V3 `data`; used to decide whether a card is V3-native. */
const V3_ONLY_FIELDS = [
  'nickname', 'creator_notes_multilingual', 'source', 'group_only_greetings',
  'assets', 'creation_date', 'modification_date',
]

/**
 * Normalize any card version into the V3 shape.
 *
 * V1 is a flat object, V2 wraps fields in `data`, V3 adds more keys inside the
 * same wrapper. Unknown keys survive in both directions.
 * @param {object} card - card of any version.
 * @returns {object} a V3 card.
 */
export function toV3(card) {
  if (!card || typeof card !== 'object') throw new Error('角色卡内容无效。')
  const source = card.data && typeof card.data === 'object' ? card.data : card
  const data = {}
  for (const [key, value] of Object.entries(source)) {
    if (key === 'spec' || key === 'spec_version' || key === 'data') continue
    data[key] = value
  }
  data.name = typeof data.name === 'string' && data.name.trim() ? data.name.trim() : '未命名'
  data.extensions = data.extensions && typeof data.extensions === 'object' ? data.extensions : {}
  return { spec: SPEC_V3, spec_version: '3.0', data }
}

/** Project a V3 card down to the V2 superset older tools read. */
export function toV2(card) {
  const { data } = toV3(card)
  const legacy = {}
  for (const [key, value] of Object.entries(data)) {
    if (V3_ONLY_FIELDS.includes(key)) continue
    legacy[key] = value
  }
  return { spec: SPEC_V2, spec_version: '2.0', data: legacy }
}

/** Read the fish's own settings from `data.extensions.yuchi`. */
export function getFishExtension(card) {
  const { data } = toV3(card)
  const value = data.extensions?.[FISH_EXTENSION]
  return value && typeof value === 'object' ? value : {}
}

/**
 * Merge fish settings into the card without touching anyone else's keys.
 * @returns {object} a new V3 card.
 */
export function setFishExtension(card, patch) {
  const v3 = toV3(card)
  const current = getFishExtension(v3)
  v3.data.extensions = {
    ...v3.data.extensions,
    [FISH_EXTENSION]: { ...current, ...patch },
  }
  return v3
}

/** Build a minimal card for a brand-new fish, before the birth ritual runs. */
export function blankCard({ name = '大肥鱼', description = '', firstMes = '' } = {}) {  return {
    spec: SPEC_V3,
    spec_version: '3.0',
    data: {
      name,
      nickname: '',
      description,
      personality: '',
      scenario: '',
      first_mes: firstMes,
      alternate_greetings: [],
      mes_example: '',
      creator_notes: '',
      system_prompt: '',
      post_history_instructions: '',
      tags: [],
      creator: '',
      character_version: '1.0',
      extensions: { [FISH_EXTENSION]: {} },
    },
  }
}

/**
 * A flat single-colour PNG, used as the card's avatar until real artwork exists.
 *
 * A card *is* a PNG, so a new fish needs some image to write into. Generating one
 * here keeps the file format honest — the moment P3 drops in a portrait, nothing
 * else about the card has to change.
 * @param {number} width - pixel width.
 * @param {number} height - pixel height.
 * @param {[number, number, number]} rgb - fill colour.
 * @returns {Buffer} a valid PNG.
 */
export function solidPng(width = 320, height = 320, rgb = [230, 241, 251]) {
  const [r, g, b] = rgb
  const stride = 1 + width * 3
  const raw = Buffer.alloc(height * stride)
  for (let y = 0; y < height; y += 1) {
    const row = y * stride
    raw[row] = 0
    for (let x = 0; x < width; x += 1) {
      const pixel = row + 1 + x * 3
      raw[pixel] = r
      raw[pixel + 1] = g
      raw[pixel + 2] = b
    }
  }
  const header = Buffer.alloc(13)
  header.writeUInt32BE(width, 0)
  header.writeUInt32BE(height, 4)
  header[8] = 8
  header[9] = 2
  return Buffer.concat([
    PNG_SIGNATURE,
    encodeChunk('IHDR', header),
    encodeChunk('IDAT', deflateSync(raw)),
    encodeChunk('IEND', Buffer.alloc(0)),
  ])
}
