import assert from 'node:assert/strict'
import test from 'node:test'

import {
  ffmpegConcatEntry,
  portableRelative,
  repairUnboundedWavHeader,
  reviewTimestamps,
  wavContainerError,
} from '../spoken-video-media-audio.mjs'

/** A 44-byte PCM WAV header plus `data`, with optional deliberately bad sizes. */
function wav(bytes = Buffer.alloc(8), { riffSize, dataSize } = {}) {
  const file = Buffer.alloc(44 + bytes.length)
  file.write('RIFF', 0, 'ascii')
  file.writeUInt32LE(riffSize ?? 36 + bytes.length, 4)
  file.write('WAVE', 8, 'ascii')
  file.write('fmt ', 12, 'ascii')
  file.writeUInt32LE(16, 16)
  file.writeUInt16LE(1, 20)
  file.writeUInt16LE(1, 22)
  file.writeUInt32LE(24_000, 24)
  file.writeUInt32LE(48_000, 28)
  file.writeUInt16LE(2, 32)
  file.writeUInt16LE(16, 34)
  file.write('data', 36, 'ascii')
  file.writeUInt32LE(dataSize ?? bytes.length, 40)
  bytes.copy(file, 44)
  return file
}

test('a complete WAV is accepted and a truncated one names what is missing', () => {
  assert.equal(wavContainerError(wav()), null)
  assert.match(wavContainerError(Buffer.from('not a wav')), /不是有效 WAV/u)
  assert.match(wavContainerError(wav(Buffer.alloc(8), { riffSize: 1_000 })), /RIFF 声明/u)
  assert.match(wavContainerError(wav(Buffer.alloc(8), { dataSize: 99 })), /data 块声明/u)
})

test('an unbounded Bailian WAV header is repaired before validation', () => {
  const unbounded = wav(Buffer.alloc(16), { riffSize: 0xffffffff, dataSize: 0xffffffff })
  assert.match(wavContainerError(unbounded), /data 块声明/u)
  const repaired = repairUnboundedWavHeader(unbounded)
  assert.equal(repaired.readUInt32LE(4), repaired.length - 8)
  assert.equal(repaired.readUInt32LE(40), 16)
  assert.equal(wavContainerError(repaired), null)
  // The source buffer is not mutated in place.
  assert.equal(unbounded.readUInt32LE(4), 0xffffffff)
})

test('review timestamps stay inside the clip and get more samples as it gets longer', () => {
  const short = reviewTimestamps(1)
  const long = reviewTimestamps(20)
  assert.equal(short.length, 4)
  assert.equal(long.length, 6)
  for (const value of [...short, ...long]) {
    assert.ok(Number.isFinite(value) && value >= 0, `timestamp ${value} is a number`)
  }
  assert.ok(short.every((value) => value < 1), 'no frame is sampled after a one-second clip ends')
  assert.deepEqual([...long].sort((left, right) => left - right), long, 'timestamps are ordered')
})

test('ffmpeg helpers escape a path instead of ending the argument', () => {
  assert.equal(ffmpegConcatEntry("/tmp/a'b.wav"), "file '/tmp/a'\\''b.wav'")
  assert.equal(portableRelative('/root', '/root/audio/take.wav'), 'audio/take.wav')
})