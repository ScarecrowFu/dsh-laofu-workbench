import assert from 'node:assert/strict'
import { test } from 'node:test'
import { Buffer } from 'node:buffer'

import {
  blankCard, getFishExtension, hasCard, readCardFromPng, readChunks,
  setFishExtension, toV2, toV3, writeCardToPng,
} from '../card.mjs'

// A real 1x1 transparent PNG: enough to exercise chunk rewriting without pixels changing.
const ONE_PIXEL_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  'base64',
)

const CARD = {
  spec: 'chara_card_v3',
  spec_version: '3.0',
  data: {
    name: '大肥鱼',
    nickname: '鱼',
    description: '一条会记仇的鱼。',
    personality: '嘴硬',
    scenario: '鱼缸',
    first_mes: '你又来了。',
    alternate_greetings: ['哼。'],
    mes_example: '',
    creator_notes: '内部测试卡',
    system_prompt: '不要自称 AI。',
    post_history_instructions: '保持短句。',
    tags: ['养成'],
    creator: 'laofu',
    character_version: '1.2',
    extensions: { depth_prompt: { prompt: '记得称呼。', depth: 4 } },
  },
}

test('一张没有卡的 PNG 会被明确拒绝', () => {
  assert.throws(() => readCardFromPng(ONE_PIXEL_PNG), /没有角色卡数据/u)
  assert.equal(hasCard(ONE_PIXEL_PNG), false)
})

test('写回再读出得到同一张卡', () => {
  const png = writeCardToPng(ONE_PIXEL_PNG, CARD)
  assert.deepEqual(readCardFromPng(png), CARD)
  assert.equal(hasCard(png), true)
})

test('写卡不改动图像数据', () => {
  const before = readChunks(ONE_PIXEL_PNG)
  const after = readChunks(writeCardToPng(ONE_PIXEL_PNG, CARD))
  const idatOf = (chunks) => Buffer.concat(chunks.filter((chunk) => chunk.type === 'IDAT').map((chunk) => chunk.data))
  assert.deepEqual(idatOf(after), idatOf(before))
  assert.equal(after[0].type, 'IHDR')
})

test('同时写入 ccv3 与 chara，且重复写不会堆积', () => {
  const once = writeCardToPng(ONE_PIXEL_PNG, CARD)
  const twice = writeCardToPng(once, CARD)
  const counts = (png) => {
    const keywords = readChunks(png)
      .filter((chunk) => chunk.type === 'tEXt')
      .map((chunk) => chunk.data.toString('latin1', 0, chunk.data.indexOf(0)))
    return { ccv3: keywords.filter((key) => key === 'ccv3').length, chara: keywords.filter((key) => key === 'chara').length }
  }
  assert.deepEqual(counts(once), { ccv3: 1, chara: 1 })
  assert.deepEqual(counts(twice), { ccv3: 1, chara: 1 })
})

test('chunk 里存明文 JSON 也能读', () => {
  const json = JSON.stringify(CARD)
  const chunk = Buffer.concat([
    Buffer.from('ccv3\0', 'latin1'),
    Buffer.from(json, 'utf8'),
  ])
  const length = Buffer.alloc(4)
  length.writeUInt32BE(chunk.length, 0)
  const body = Buffer.concat([Buffer.from('tEXt', 'latin1'), chunk])
  const crc = Buffer.alloc(4)
  const encoded = Buffer.concat([
    ONE_PIXEL_PNG.subarray(0, 33),
    length, body, crc,
    ONE_PIXEL_PNG.subarray(33),
  ])
  assert.equal(readCardFromPng(encoded).data.name, '大肥鱼')
})

test('V1 扁平结构升到 V3', () => {
  const v3 = toV3({ name: '旧卡', description: '扁平字段', personality: '安静' })
  assert.equal(v3.spec, 'chara_card_v3')
  assert.equal(v3.data.name, '旧卡')
  assert.deepEqual(v3.data.extensions, {})
})

test('规范化不丢未知字段', () => {
  const withUnknown = {
    ...CARD,
    data: { ...CARD.data, someone_elses_field: { keep: true }, extensions: { other_app: { a: 1 } } },
  }
  assert.deepEqual(toV3(withUnknown).data.someone_elses_field, { keep: true })
  assert.deepEqual(toV3(withUnknown).data.extensions.other_app, { a: 1 })
})

test('缺少名字时给一个可用的默认名', () => {
  assert.equal(toV3({ data: { name: '   ' } }).data.name, '未命名')
})

test('降到 V2 去掉 V3 独有字段但保留核心', () => {
  const v2 = toV2(CARD)
  assert.equal(v2.spec, 'chara_card_v2')
  assert.equal(v2.data.name, '大肥鱼')
  assert.equal(v2.data.first_mes, '你又来了。')
  assert.equal('nickname' in v2.data, false)
  assert.equal('assets' in v2.data, false)
})

test('鱼池扩展只碰自己的命名空间', () => {
  const patched = setFishExtension(CARD, { template: 'daughter' })
  assert.deepEqual(getFishExtension(patched), { template: 'daughter' })
  assert.deepEqual(patched.data.extensions.depth_prompt, { prompt: '记得称呼。', depth: 4 })
  assert.deepEqual(patched.data.extensions.yuchi, { template: 'daughter' })
})

test('鱼池扩展是增量合并而非覆盖', () => {
  const first = setFishExtension(CARD, { template: 'daughter', voiceId: 'v1' })
  const second = setFishExtension(first, { voiceId: 'v2' })
  assert.deepEqual(getFishExtension(second), { template: 'daughter', voiceId: 'v2' })
})

test('空卡带齐 V3 必需字段', () => {
  const card = blankCard({ name: '小鱼' })
  assert.equal(card.data.name, '小鱼')
  assert.deepEqual(card.data.alternate_greetings, [])
  assert.deepEqual(card.data.extensions, { yuchi: {} })
})

test('非 PNG 输入直接报错', () => {
  assert.throws(() => readChunks(Buffer.from('not a png at all')), /不是有效的 PNG/u)
})
