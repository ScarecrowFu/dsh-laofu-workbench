import test from 'node:test'
import assert from 'node:assert/strict'

import {
  MAX_SECONDS,
  MIN_SECONDS,
  digestOf,
  normalizeLoudness,
  parseWav,
  prepareCustomVoice,
} from '../custom-voice.mjs'
import { PERSONAS, PERSONA_VOICE_IDS, VOICES, auditCatalog, defaultVoiceId, voicesFor } from '../voices.mjs'
import { PERSONA_IDS, PERSONA_LIST, personaOf } from '../personas.mjs'

/**
 * A 16-bit mono PCM WAV whose samples all sit at `amplitude`.
 * `leadSilence` puts that many seconds of digital silence at the head.
 */
function makeWav({ seconds = 10, sampleRate = 16000, amplitude = 3000, leadSilence = 0 } = {}) {
  const samples = Math.round(seconds * sampleRate)
  const silent = Math.round(leadSilence * sampleRate)
  const data = Buffer.alloc(samples * 2)
  for (let i = silent; i < samples; i += 1) data.writeInt16LE(amplitude, i * 2)
  const header = Buffer.alloc(44)
  header.write('RIFF', 0, 'ascii')
  header.writeUInt32LE(36 + data.length, 4)
  header.write('WAVE', 8, 'ascii')
  header.write('fmt ', 12, 'ascii')
  header.writeUInt32LE(16, 16)
  header.writeUInt16LE(1, 20) // PCM
  header.writeUInt16LE(1, 22) // mono
  header.writeUInt32LE(sampleRate, 24)
  header.writeUInt32LE(sampleRate * 2, 28)
  header.writeUInt16LE(2, 32)
  header.writeUInt16LE(16, 34)
  header.write('data', 36, 'ascii')
  header.writeUInt32LE(data.length, 40)
  return Buffer.concat([header, data])
}

test('WAV 头能读出时长与参数', () => {
  const header = parseWav(makeWav({ seconds: 12, sampleRate: 24000 }))
  assert.equal(header.sampleRate, 24000)
  assert.equal(header.channels, 1)
  assert.equal(header.bitsPerSample, 16)
  assert.ok(Math.abs(header.duration - 12) < 0.01)
})

test('不是 WAV 就不收', () => {
  assert.throws(() => parseWav(Buffer.from('ID3 this is an mp3 pretending')), /WAV/u)
  assert.throws(() => parseWav(Buffer.alloc(8)), /读不出来/u)
})

test('多位深与浮点格式会被挡下，而不是偷偷转', () => {
  const wav = makeWav()
  wav.writeUInt16LE(3, 20) // IEEE float
  assert.throws(() => parseWav(wav), /16 位未压缩 PCM/u)
  const deep = makeWav()
  deep.writeUInt16LE(24, 34)
  assert.throws(() => parseWav(deep), /16 位未压缩 PCM/u)
})

test('太短的拒掉，理由写明秒数', () => {
  assert.throws(() => prepareCustomVoice(makeWav({ seconds: 3 })), new RegExp(`至少要 ${MIN_SECONDS}`, 'u'))
})

test('太长的不再拒绝，直接裁到上限并说明裁了多少', () => {
  const prepared = prepareCustomVoice(makeWav({ seconds: 20.5 }))
  assert.equal(prepared.trimmed, true)
  assert.equal(prepared.sourceSeconds, 20.5)
  assert.ok(Math.abs(prepared.seconds - MAX_SECONDS) < 0.02, `裁完应当是 ${MAX_SECONDS} 秒，实际 ${prepared.seconds}`)
  assert.ok(prepared.bytes.length < makeWav({ seconds: 20.5 }).length, '裁完的文件确实更小')

  // 裁过的音频仍然是合法 WAV，而且时长就是上限
  const header = parseWav(prepared.bytes)
  assert.ok(Math.abs(header.duration - MAX_SECONDS) < 0.02)
  assert.equal(header.sampleRate, 16000)
  assert.equal(header.channels, 1)
})

test('刚好在上限以内的不动，避免「我传的明明没超」', () => {
  const prepared = prepareCustomVoice(makeWav({ seconds: 19.5 }))
  assert.equal(prepared.trimmed, false)
  assert.equal(prepared.seconds, 19.5)
  assert.equal(prepared.droppedSilence, 0)
})

test('裁的时候先跳过开头的静音，留下的是人声', () => {
  /* 3 秒静音 + 20 秒人声 = 23 秒，裁完应当是整整 20 秒的人声。 */
  const prepared = prepareCustomVoice(makeWav({ seconds: 23, leadSilence: 3, amplitude: 6000 }))
  assert.equal(prepared.trimmed, true)
  assert.ok(prepared.droppedSilence > 2.5, `开头 3 秒静音应当被跳过，实际只跳了 ${prepared.droppedSilence}`)

  const header = parseWav(prepared.bytes)
  const first = Math.abs(prepared.bytes.readInt16LE(header.dataOffset))
  assert.ok(first > 0, '裁出来的第一帧应当是人声，不是静音')
})

test('开头静音太长时，宁可短一点也不把静音垫回来', () => {
  /* 12 秒静音 + 13 秒人声 = 25 秒。裁完应当是 13 秒纯人声，而不是 20 秒里一半是空气。 */
  const prepared = prepareCustomVoice(makeWav({ seconds: 25, leadSilence: 12, amplitude: 6000 }))
  assert.equal(prepared.trimmed, true)
  assert.ok(Math.abs(prepared.droppedSilence - 12) < 0.1, `应当跳过 12 秒静音，实际 ${prepared.droppedSilence}`)
  assert.ok(Math.abs(prepared.seconds - 13) < 0.05, `应当留下 13 秒人声，实际 ${prepared.seconds}`)

  const header = parseWav(prepared.bytes)
  assert.ok(Math.abs(prepared.bytes.readInt16LE(header.dataOffset)) > 0, '第一帧就是人声')
})

test('静音多到只剩不到下限时，不裁成空气', () => {
  /* 21 秒里前 18 秒是静音：再往下裁就低于 8 秒了，只能停在 8 秒上。 */
  const prepared = prepareCustomVoice(makeWav({ seconds: 21, leadSilence: 18, amplitude: 6000 }))
  assert.equal(prepared.trimmed, true)
  assert.ok(prepared.seconds >= MIN_SECONDS - 0.05, `不能低于下限，实际 ${prepared.seconds}`)
  assert.ok(prepared.droppedSilence <= 13.1, `最多让到「还剩 8 秒」，实际跳了 ${prepared.droppedSilence}`)
})

test('响度归一：安静的被抬起来，且不削顶', () => {
  const quiet = makeWav({ seconds: 10, amplitude: 600 })
  const prepared = prepareCustomVoice(quiet)
  assert.equal(prepared.gainApplied, true)

  const header = parseWav(prepared.bytes)
  let peak = 0
  let sum = 0
  const count = header.dataLength / 2
  for (let i = 0; i < count; i += 1) {
    const value = Math.abs(prepared.bytes.readInt16LE(header.dataOffset + i * 2))
    peak = Math.max(peak, value)
    sum += value * value
  }
  assert.ok(peak <= 32767, '不能削顶')
  const rms = Math.sqrt(sum / count) / 32768
  assert.ok(rms > 0.05, `归一后应当明显更响，实际 ${rms.toFixed(3)}`)
})

test('已经很响的不会被推到削顶', () => {
  const loud = makeWav({ seconds: 10, amplitude: 30000 })
  const prepared = prepareCustomVoice(loud)
  const header = parseWav(prepared.bytes)
  let peak = 0
  for (let i = 0; i < header.dataLength / 2; i += 1) {
    peak = Math.max(peak, Math.abs(prepared.bytes.readInt16LE(header.dataOffset + i * 2)))
  }
  assert.ok(peak <= 32767)
})

test('归一化不改原 buffer，调用方还能拿原字节算摘要', () => {
  const original = makeWav({ seconds: 10, amplitude: 600 })
  const copy = Buffer.from(original)
  const header = parseWav(original)
  normalizeLoudness(original, header)
  assert.deepEqual(original, copy)
})

test('同一段音频摘要相同，改名也去重', () => {
  const a = makeWav({ seconds: 10, amplitude: 1200 })
  const b = makeWav({ seconds: 10, amplitude: 1200 })
  assert.equal(digestOf(a), digestOf(b))
  assert.equal(
    prepareCustomVoice(a).digest,
    prepareCustomVoice(b).digest,
  )
})

test('音色目录自检通过，且每人设整 5 条、第一条是自己的专属', () => {
  assert.deepEqual(auditCatalog(), [])
  for (const persona of PERSONAS) {
    const list = voicesFor(persona)
    assert.equal(list.length, 5, `${persona} 应当有 5 个候选`)
    assert.equal(list[0].kind, 'exclusive')
    assert.equal(list[0].persona, persona)
    assert.equal(defaultVoiceId(persona), list[0].id)
  }
})

test('共享库每条至少被一个人设用到，没有孤儿', () => {
  const used = new Set(Object.values(PERSONA_VOICE_IDS).flat())
  const orphans = VOICES.filter((voice) => !used.has(voice.id)).map((voice) => voice.id)
  assert.deepEqual(orphans, [])
})

test('声线描述里不许出现情绪词', () => {
  const banned = ['活泼', '撒娇', '可爱', '好奇', '惊讶', '明快', '温柔', '冷淡', '暴躁', '开心', '难过', '笑意']
  for (const voice of VOICES) {
    for (const word of banned) {
      assert.ok(!voice.prompt.includes(word), `${voice.id} 的 prompt 里出现了情绪词「${word}」`)
    }
  }
})

test('人设与音色两边的名单一致，不多不少', () => {
  assert.deepEqual([...PERSONAS], [...PERSONA_IDS])
  for (const persona of PERSONA_LIST) {
    assert.ok(PERSONA_VOICE_IDS[persona.id], `${persona.id} 没有音色映射`)
    assert.ok(persona.brief.length > 40, `${persona.id} 的行为规则太短，约束不住`)
    assert.ok(persona.who.length > 4)
  }
})

test('人设查询对未知 id 返回 null，不抛也不兜底成别人', () => {
  assert.equal(personaOf('nope'), null)
  assert.equal(personaOf(undefined), null)
  assert.equal(personaOf('sister').name, '姐姐')
})
