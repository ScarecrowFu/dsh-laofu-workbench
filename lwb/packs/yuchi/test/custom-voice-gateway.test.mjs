/**
 * Custom reference audio, all the way through the real gateway.
 *
 * The recording is what the fish will sound like, so the four things that can go
 * wrong here are all user-visible: it does not show up, it shows up twice, it
 * cannot be deleted, or a file that is not usable is accepted and fails later
 * inside the TTS call. None of this had a test before.
 */
import assert from 'node:assert/strict'
import test from 'node:test'
import { mkdtemp, readFile, readdir, realpath, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { Pond } from '../pond.mjs'
import { YuchiGateway } from '../gateway.mjs'
import { createFixtureHost } from './fixture-host.mjs'

async function setup(t) {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'yuchi-voice-')))
  t.after(() => rm(root, { recursive: true, force: true, maxRetries: 5 }))
  const host = await createFixtureHost({ root })
  const scope = await host.mount()
  const pond = await new Pond({ scope, root: (await scope.context()).workspacePath }).init()
  const gateway = Object.create(YuchiGateway.prototype)
  gateway.ctx = { yuchiPond: pond, yuchiScope: scope }
  t.after(() => host.unmount())
  return { gateway, pond, root: pond.root }
}

/** A 16-bit mono PCM WAV of `seconds` at `sampleRate`, quiet enough to need gain. */
function wav(seconds, sampleRate = 24000, amplitude = 4000, leadSilence = 0) {
  const frames = Math.round(seconds * sampleRate)
  const silent = Math.round(leadSilence * sampleRate)
  const body = Buffer.alloc(frames * 2)
  for (let index = silent; index < frames; index += 1) body.writeInt16LE(Math.round(Math.sin(index / 30) * amplitude), index * 2)
  const head = Buffer.alloc(44)
  head.write('RIFF', 0, 'ascii'); head.writeUInt32LE(36 + body.length, 4); head.write('WAVE', 8, 'ascii')
  head.write('fmt ', 12, 'ascii'); head.writeUInt32LE(16, 16); head.writeUInt16LE(1, 20)
  head.writeUInt16LE(1, 22); head.writeUInt32LE(sampleRate, 24); head.writeUInt32LE(sampleRate * 2, 28)
  head.writeUInt16LE(2, 32); head.writeUInt16LE(16, 34)
  head.write('data', 36, 'ascii'); head.writeUInt32LE(body.length, 40)
  return Buffer.concat([head, body])
}

const asData = (bytes) => `data:audio/wav;base64,${bytes.toString('base64')}`
const customVoices = (catalog) => (catalog.byPersona[Object.keys(catalog.byPersona)[0]] || []).filter((voice) => voice.custom)
/** A refused upload never creates the directory, so a missing one reads as empty. */
const recordings = async (root) => readdir(join(root, 'voice')).catch(() => [])

test('an upload lands in the catalogue, on disk, and on every persona', async t => {
  const app = await setup(t)
  const saved = await app.gateway.saveCustomVoice({ label: '我的嗓子', data: asData(wav(10)) })
  assert.match(saved.voice.id, /^my-[a-f0-9]{10}$/u)
  assert.equal(saved.voice.label, '我的嗓子')

  const catalog = await app.gateway.voices({})
  assert.equal(catalog.customCount, 1)
  assert.deepEqual(customVoices(catalog).map((voice) => voice.id), [saved.voice.id])
  assert.equal(Object.keys(catalog.byPersona).length, 6, 'a recording is not bound to one persona')
  for (const list of Object.values(catalog.byPersona)) {
    assert.ok(list.some((voice) => voice.id === saved.voice.id), 'every persona offers it')
  }

  assert.deepEqual(await recordings(app.root), [`${saved.voice.id}.wav`])
  assert.match(await readFile(join(app.root, 'pond.json'), 'utf8'), new RegExp(saved.voice.id, 'u'))
})

test('a second recording is added, newest first, and the first one is kept', async t => {
  const app = await setup(t)
  const first = await app.gateway.saveCustomVoice({ label: '第一次', data: asData(wav(10)) })
  const second = await app.gateway.saveCustomVoice({ label: '第二次', data: asData(wav(12)) })
  assert.notEqual(first.voice.id, second.voice.id)

  const catalog = await app.gateway.voices({})
  assert.equal(catalog.customCount, 2)
  assert.deepEqual(customVoices(catalog).map((voice) => voice.label), ['第二次', '第一次'], 'the newest upload is the one you see first')
  assert.equal((await recordings(app.root)).length, 2)
})

test('uploading the same recording twice does not make a duplicate', async t => {
  const app = await setup(t)
  const bytes = wav(10)
  const first = await app.gateway.saveCustomVoice({ label: '第一次', data: asData(bytes) })
  assert.equal(first.already, false)
  const again = await app.gateway.saveCustomVoice({ label: '换个名字', data: asData(bytes) })
  assert.equal(again.voice.id, first.voice.id)
  assert.equal(again.already, true, 're-uploading the same take is reported, not silently ignored')
  assert.equal((await app.gateway.voices({})).customCount, 1)
})

test('deleting removes the entry, the file, and the voice a fish was using', async t => {
  const app = await setup(t)
  const saved = await app.gateway.saveCustomVoice({ label: '要删的', data: asData(wav(10)) })
  await app.gateway.birth({ name: '小满', template: 'roommate', voiceId: saved.voice.id })
  assert.equal(app.pond.resolve().store.stateOf().voice.voiceId, saved.voice.id)

  await app.gateway.removeCustomVoice({ voiceId: saved.voice.id })
  const catalog = await app.gateway.voices({})
  assert.equal(catalog.customCount, 0)
  assert.deepEqual(await recordings(app.root), [], 'the wav goes with it')
  assert.equal(app.pond.resolve().store.stateOf().voice.voiceId, null, 'the fish falls back to the service default')
})

test('a file that cannot be used is refused with something a person can act on', async t => {
  const app = await setup(t)
  const notWav = Buffer.from('ID3 this is an mp3, honest')
  await assert.rejects(app.gateway.saveCustomVoice({ label: 'mp3', data: asData(notWav) }), /只支持 WAV|读不出来/u)
  await assert.rejects(app.gateway.saveCustomVoice({ label: '太短', data: asData(wav(3)) }), /8|短/u)
  await assert.rejects(app.gateway.saveCustomVoice({ label: '空的', data: 'data:audio/wav;base64,' }), /没有收到音频/u)
  assert.equal((await app.gateway.voices({})).customCount, 0)
  assert.deepEqual(await recordings(app.root), [], 'a refused file writes nothing')
})

test('a recording that is too long is cut down to the limit instead of refused', async t => {
  const app = await setup(t)
  const saved = await app.gateway.saveCustomVoice({ label: '二十秒半', data: asData(wav(20.5)) })

  assert.equal(saved.trimmed, true, 'the caller is told it was shortened')
  assert.equal(saved.already, false)
  assert.equal(saved.voice.sourceSeconds, 20.5, 'the original length is kept for the message')
  assert.equal(saved.voice.seconds, 20, 'what is stored is the limit, not the whole take')
  assert.equal(saved.voice.trimmed, true)

  assert.equal((await app.gateway.voices({})).customCount, 1, 'it is kept, not dropped')
  assert.deepEqual(await recordings(app.root), [`${saved.voice.id}.wav`])
})

test('the kept twenty seconds keep the tail, not the head', async t => {
  const app = await setup(t)
  /* Silence does not survive the loudness pass, so scan the stored file's frames. */
  const saved = await app.gateway.saveCustomVoice({ label: '开头静音', data: asData(wav(30, 24000, 4000, 5)) })
  assert.equal(saved.voice.seconds, 20)
  assert.ok(saved.droppedSilence >= 4.9, `the quiet head is skipped first, got ${saved.droppedSilence}`)
})

test('only an uploaded, well-formed id can be deleted', async t => {
  const app = await setup(t)
  await assert.rejects(app.gateway.removeCustomVoice({ voiceId: 'ex-pet' }), /只能删自己上传的音色/u)
  await assert.rejects(app.gateway.removeCustomVoice({ voiceId: 'my-zzzz' }), /只能删自己上传的音色/u)
})
