import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import {
  MAX_SPEECH_CHARS,
  cacheKeyOf, lineFor, looksLikeOpus, normalizeFormat, opusDurationMs, resolveVoice, speak, speechReadiness,
} from '../speech.mjs'

/**
 * 语音这条链路上真正会出错的地方不在「怎么合」，而在三件边界事：
 *
 *   1. 句子拼错——标签重复、空句、超长句；
 *   2. 语音服务说「不行」时把整页拖死；
 *   3. 同一句话重复计费。
 *
 * 所以下面测的是这三件事，而不是去连真实的 ATS。
 */

/* --------------------------------------------------------------- 假宿主 */

/** 一份够用的 store：只实现 speech 用到的两个方法。 */
function fakeStore(root, seed = {}) {
  let state = {
    profile: { template: 'pet' },
    voice: { model: 'qwen-audio-3.1-tts-plus', voiceId: null },
    quota: { voiceUsedToday: 0, voiceDate: '' },
    mood: { emotion: 'neutral', lastReply: '', lastProactive: null },
    birth: { firstLine: '' },
    ...seed,
  }
  return {
    root,
    stateOf: () => state,
    save: async (patch) => { state = { ...state, ...patch }; return state },
  }
}

const AUDIO = Buffer.from('ID3fake-mp3-bytes')

/** A minimal Ogg/Opus stream, so "the service really gave us opus" can be true. */
function opusBytes(granule = 48_000 * 3) {
  const header = Buffer.alloc(27)
  header.write('OggS', 0, 'latin1')
  header.writeUInt32LE(granule % 2 ** 32, 6)
  header[26] = 8
  return Buffer.concat([header, Buffer.alloc(8, 1), Buffer.from('OpusHead', 'latin1'), Buffer.alloc(16)])
}

/** 上传接口回的东西：一个当天有效的资产 id。 */
const UPLOADED = { assetId: 'asset_test_1', expiresAt: new Date(Date.now() + 24 * 60 * 60_000).toISOString() }

/** 一个回放脚本式的假服务：记录它收到的每一个请求。 */
function fakeScope({ status = {}, points = 100000, response, fail = null, audio = AUDIO, upload = UPLOADED, uploadFail = null } = {}) {
  const calls = []
  const scope = {
    calls,
    account: {
      status: async () => ({
        configured: true, authenticated: true, minimumPoints: 10000, reason: null, ...status,
      }),
      points: async () => ({ availablePoints: points }),
      open: async () => ({
        request: async (path, init) => {
          calls.push({ path, init })
          if (fail) throw fail
          if (path === '/api/v2/media/audio-uploads') {
            if (uploadFail) throw uploadFail
            return upload
          }
          return typeof response === 'function' ? response(path, init) : response
        },
      }),
    },
    fetch: async (url) => {
      calls.push({ url })
      return { ok: true, arrayBuffer: async () => audio }
    },
  }
  return scope
}

const uploads = (scope) => scope.calls.filter((call) => call.path === '/api/v2/media/audio-uploads')
const jobs = (scope) => scope.calls.filter((call) => call.path === '/api/v2/audio/speech')

/** 目录里真正的音频文件（资产缓存那份 json 不算）。 */
async function audioFiles(dir) {
  const files = await readdir(dir)
  return files.filter((name) => !name.endsWith('.json'))
}

// ATS v2 job resource, already unwrapped by the host transport — exactly what a
// pack receives from `service.request`.
const COMPLETED = {
  jobId: 'tts_abc',
  kind: 'tts',
  status: 'succeeded',
  stage: 'completed',
  result: { audio_url: 'https://example.test/a.mp3', characters: 17 },
  error: null,
}

/* ------------------------------------------------------------------ 句子 */

test('空句不送去合成', () => {
  assert.equal(lineFor('', 'happy'), null)
  assert.equal(lineFor('   ', 'happy'), null)
  assert.equal(lineFor(null), null)
})

test('情绪标签只留一份：模型自己写的标签被换成情绪键的标签', () => {
  const line = lineFor('[excited]跑完了！', 'sad')
  assert.equal(line.text, '[sad]跑完了！')
  assert.equal(line.key, 'sad')
  // 两个控制标签叠在一起就是两个人格在说话，这里必须只有情绪键的那一个。
  assert.equal((line.text.match(/\[/gu) || []).length, 1)
})

test('白名单外的标签被丢掉，不会变成一声「嗯」', () => {
  const line = lineFor('[smug]我早就知道了', 'neutral')
  assert.equal(line.text, '我早就知道了')
})

test('情绪键决定 rate / pitch，且在服务允许的区间内', () => {
  const angry = lineFor('你才胖！', 'angry')
  const tired = lineFor('唔……知道了……', 'tired')
  assert.ok(angry.rate > tired.rate)
  for (const line of [angry, tired]) {
    assert.ok(line.rate >= 0.5 && line.rate <= 2)
    assert.ok(line.pitch >= 0.5 && line.pitch <= 2)
  }
})

test('超过上限的句子直接拒绝，而不是切成半句偷偷合成', async () => {
  const root = await mkdtemp(join(tmpdir(), 'yuchi-speech-'))
  try {
    const scope = fakeScope({ response: COMPLETED })
    const result = await speak({ scope, store: fakeStore(root), text: '啊'.repeat(MAX_SPEECH_CHARS + 1) })
    assert.equal(result.ok, false)
    assert.match(result.reason, new RegExp(String(MAX_SPEECH_CHARS), 'u'))
    assert.equal(scope.calls.length, 0, '超长句不该打到服务上')
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

/* ------------------------------------------------------------------ 额度 */

/**
 * 日额度已经取消，账户积分是唯一的预算——由语音服务自己扣，包这边不另记一本账。
 *
 * 这条用例盯的是「别再加回来」：老状态文件里的计数不管多大都不该拦住合成，
 * 也不该再被写回去。谁把闸门加回来，就会在第 13 句上看到第一个失败。
 */
test('老状态里的日计数不再拦截，也不再被写回去', async () => {
  const root = await mkdtemp(join(tmpdir(), 'yuchi-speech-'))
  try {
    const scope = fakeScope({ response: COMPLETED })
    const store = fakeStore(root, { quota: { voiceUsedToday: 999, voiceDate: '2026-10-01' } })
    for (let index = 1; index <= 13; index += 1) {
      const result = await speak({ scope, store, text: `第 ${index} 句。` })
      assert.equal(result.ok, true, `第 ${index} 句不该被拦`)
    }
    assert.equal(jobs(scope).length, 13)
    assert.deepEqual(store.stateOf().quota, { voiceUsedToday: 999, voiceDate: '2026-10-01' }, '不该再写计数')
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

/* -------------------------------------------------------------- 服务状态 */

test('没登录 / 服务没配 / 积分不够，各自给出自己的那句话', async () => {
  const notLogged = await speechReadiness(fakeScope({ status: { authenticated: false, reason: '请先登录 LWB 账号。' } }))
  assert.equal(notLogged.ok, false)
  assert.match(notLogged.reason, /登录/u)

  const off = await speechReadiness(fakeScope({ status: { configured: false, reason: '语音服务暂不可用。' } }))
  assert.equal(off.ok, false)
  assert.match(off.reason, /不可用/u)

  const poor = await speechReadiness(fakeScope({ points: 10 }))
  assert.equal(poor.ok, false)
  assert.match(poor.reason, /积分/u)

  const fine = await speechReadiness(fakeScope())
  assert.equal(fine.ok, true)
})

test('服务报错时返回一句话，不把异常抛给页面', async () => {
  const root = await mkdtemp(join(tmpdir(), 'yuchi-speech-'))
  try {
    const scope = fakeScope({ fail: Object.assign(new Error('LWB 积分不足，请购买积分后重试。'), { status: 402 }) })
    const result = await speak({ scope, store: fakeStore(root), text: '在的。' })
    assert.equal(result.ok, false)
    assert.match(result.reason, /积分/u)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

/* ---------------------------------------------------------------- 请求体 */

test('提交体带上标签文本、模型与语速音调，音色靠参考音频而不是注册 id', async () => {
  const root = await mkdtemp(join(tmpdir(), 'yuchi-speech-'))
  try {
    const scope = fakeScope({ response: COMPLETED })
    const result = await speak({ scope, store: fakeStore(root), text: '你才胖！', emotion: 'angry' })
    assert.equal(result.ok, true)
    const post = jobs(scope)[0]
    assert.ok(post, '应该提交了一次合成')
    const body = JSON.parse(post.init.body)
    assert.equal(body.text, '[angry]你才胖！')
    assert.equal(body.model, 'qwen-audio-3.1-tts-plus')
    assert.equal(body.output_format, 'mp3')
    assert.ok(body.instruction)
    assert.ok(body.voice_settings.rate >= 1)

    // 十九条音色都没有 atsVoiceId，所以走的是「随请求带参考音频」这条路。
    assert.equal(result.voiceMode, 'reference')
    assert.equal(body.reference_audio_asset_id, UPLOADED.assetId)
    assert.equal(body.consent_accepted, true)
    // 两个字段在服务端互斥，同时出现会被 400 掉。
    assert.equal('voice_id' in body, false, '带参考音频时不能再带 voice_id')

    const upload = uploads(scope)[0]
    assert.ok(upload, '参考音频必须先上传成资产')
    assert.ok(upload.init.body instanceof FormData, '上传接口只认 multipart，JSON 会被 400')
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('参考录音只上传一次，后面的句子复用同一个资产 id', async () => {
  const root = await mkdtemp(join(tmpdir(), 'yuchi-speech-'))
  try {
    const store = fakeStore(root)
    const scope = fakeScope({ response: COMPLETED })
    await speak({ scope, store, text: '我在这儿。' })
    await speak({ scope, store, text: '外面下雨了。' })
    assert.equal(uploads(scope).length, 1, '每句话都重传 500KB 是没必要的')
    assert.equal(jobs(scope).length, 2, '两句不同的话，仍然各付一次')
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('资产快过期时重新上传，而不是拿一个失效的 id 去撞 400', async () => {
  const root = await mkdtemp(join(tmpdir(), 'yuchi-speech-'))
  try {
    const store = fakeStore(root)
    const nearExpiry = new Date(Date.now() + 60_000).toISOString() // 比 10 分钟安全线还近
    await speak({ scope: fakeScope({ response: COMPLETED, upload: { ...UPLOADED, expiresAt: nearExpiry } }), store, text: '在的。' })
    const second = fakeScope({ response: COMPLETED })
    await speak({ scope: second, store, text: '还在。' })
    assert.equal(uploads(second).length, 1, '过期的资产要重传')
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('参考音频传不上去时给一句话，也不留下半条缓存', async () => {
  const root = await mkdtemp(join(tmpdir(), 'yuchi-speech-'))
  try {
    const store = fakeStore(root)
    const scope = fakeScope({ response: COMPLETED, uploadFail: new Error('上传参考录音失败了。') })
    const result = await speak({ scope, store, text: '在的。' })
    assert.equal(result.ok, false)
    assert.match(result.reason, /上传/u)
    assert.equal(jobs(scope).length, 0, '资产没上去就别提交合成')
    assert.deepEqual(await audioFiles(join(root, 'speech')).catch(() => []), [], '没合成成功就别留缓存')
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('异步任务也会等到音频地址再收尾', async () => {
  const root = await mkdtemp(join(tmpdir(), 'yuchi-speech-'))
  try {
    const queued = { jobId: 'tts_abc', kind: 'tts', status: 'queued', stage: 'synthesizing' }
    const scope = fakeScope({
      response: (path) => (path === '/api/v2/audio/speech' ? queued : COMPLETED),
    })
    const result = await speak({ scope, store: fakeStore(root), text: '在的。' })
    assert.equal(result.ok, true)
    assert.ok(scope.calls.some((call) => String(call.path).startsWith('/api/v2/jobs/tts_abc')))
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

/* ------------------------------------------------------------------ 缓存 */

test('同一句话只付一次钱，第二次从磁盘读', async () => {
  const root = await mkdtemp(join(tmpdir(), 'yuchi-speech-'))
  try {
    const scope = fakeScope({ response: COMPLETED })
    const store = fakeStore(root)
    const first = await speak({ scope, store, text: '我在这儿。' })
    assert.equal(first.ok, true)
    assert.equal(first.cached, false)
    const billed = scope.calls.filter((call) => call.path === '/api/v2/audio/speech').length
    assert.equal(billed, 1)

    const second = await speak({ scope, store, text: '我在这儿。' })
    assert.equal(second.ok, true)
    assert.equal(second.cached, true)
    assert.equal(scope.calls.filter((call) => call.path === '/api/v2/audio/speech').length, 1, '第二次不该再提交')
    assert.equal(second.dataUrl, first.dataUrl)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('情绪不同就是不同的缓存键——同一句话委屈地说不该复用平常的那条', async () => {
  const base = { model: 'm', voice: 'v', instruction: 'i', rate: 1, pitch: 1, text: '[sad]在。' }
  const other = { ...base, instruction: 'i2' }
  assert.notEqual(cacheKeyOf(base), cacheKeyOf(other))
  assert.equal(cacheKeyOf(base), cacheKeyOf({ ...base }))
})

test('离线也能听到已经付过钱的那句', async () => {
  const root = await mkdtemp(join(tmpdir(), 'yuchi-speech-'))
  try {
    const online = fakeScope({ response: COMPLETED })
    const store = fakeStore(root)
    await speak({ scope: online, store, text: '我在这儿。' })

    const offline = fakeScope({ status: { authenticated: false, reason: '请先登录 LWB 账号。' } })
    const result = await speak({ scope: offline, store, text: '我在这儿。' })
    assert.equal(result.ok, true, '缓存命中不该受登录状态影响')
    assert.equal(result.cached, true)
    assert.equal(offline.calls.length, 0)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

/* ---------------------------------------------------------------- 音色解析 */

test('包里的音色不需要注册，靠随包录音就能合成', async () => {
  const voice = await resolveVoice('ex-pet')
  assert.equal(voice.kind, 'reference')
  assert.equal(voice.packVoiceId, 'ex-pet')
  assert.equal(voice.voiceId, null, '没注册过就没有 voice_id 可报')
  assert.ok(voice.referenceFile, '得指出用哪段录音')
  // 缓存键不能只是 `ref:ex-pet` 就完事——换一条嗓子必须换一个键。
  assert.equal(voice.cacheVoice, 'ref:ex-pet')
})

test('清单里没有的音色退回服务默认音色，而不是报错', async () => {
  const voice = await resolveVoice('ex-nope')
  assert.equal(voice.kind, 'service')
  assert.ok(voice.voiceId.length > 0, '总要有一个能用的音色，哪怕不是她的')
})

test('用户自己上传的音色：有录音就走内联，录音没了才退回默认', async () => {
  const root = await mkdtemp(join(tmpdir(), 'yuchi-speech-'))
  try {
    const store = { root }
    // 还没上传过：退回系统音色，而不是拿一个不存在的文件去合成。
    assert.equal((await resolveVoice('my-abcdef1234', { store })).kind, 'service')

    await mkdir(join(root, 'voice'), { recursive: true })
    await writeFile(join(root, 'voice', 'my-abcdef1234.wav'), 'RIFFfake')
    const voice = await resolveVoice('my-abcdef1234', { store })
    assert.equal(voice.kind, 'reference')
    assert.equal(voice.packVoiceId, 'my-abcdef1234')

    // 名字不合规的一律不落到文件路径上。
    assert.equal((await resolveVoice('my-../../../etc/passwd', { store })).kind, 'service')
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('缓存写到了工作区里，不是包目录里', async () => {
  const root = await mkdtemp(join(tmpdir(), 'yuchi-speech-'))
  try {
    const scope = fakeScope({ response: COMPLETED })
    await speak({ scope, store: fakeStore(root), text: '我在这儿。' })
    const files = await audioFiles(join(root, 'speech'))
    assert.equal(files.length, 1)
    assert.match(files[0], /^[0-9a-f]{64}\.mp3$/u)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('包声明了它真正会打开的 LWB 服务，宿主才不会拒签', async () => {
  // 宿主在 `services.account.open(service)` 上有一道门：manifest 的
  // `requiredServices` 没写这个服务，就抛「能力包未声明此 LWB 服务。」。
  // 少了这一行，设置页显示「语音服务就绪」，一说就报错——所以按源码里的
  // 真实调用点核对，而不是按名字猜。
  const [manifest, source] = await Promise.all([
    readFile(new URL('../lwb-pack.json', import.meta.url), 'utf8').then(JSON.parse),
    readFile(new URL('../speech.mjs', import.meta.url), 'utf8'),
  ])
  const opened = new Set([...source.matchAll(/account\.open\('([a-z-]+)'/gu)].map(match => match[1]))
  assert.ok(opened.size, '语音模块至少要打开一个服务')
  for (const service of opened) {
    assert.ok(manifest.requiredServices?.includes(service), `manifest.requiredServices 缺少 "${service}"`)
  }
})

/* ------------------------------------------------------------ 两个容器 */

test('要 opus 就要到 opus：请求体、文件后缀、返回的 MIME 一起变', async () => {
  const root = await mkdtemp(join(tmpdir(), 'yuchi-speech-'))
  try {
    const scope = fakeScope({ response: COMPLETED, audio: opusBytes() })
    const result = await speak({ scope, store: fakeStore(root), text: '在的。', format: 'opus' })
    assert.equal(result.ok, true)
    assert.equal(result.format, 'opus')
    const post = scope.calls.find((call) => call.path === '/api/v2/audio/speech')
    assert.equal(JSON.parse(post.init.body).output_format, 'opus', '飞书只吃 opus，请求就不能偷懒发 mp3')
    assert.ok(looksLikeOpus(result.bytes))
    assert.match(result.dataUrl, /^data:audio\/ogg;base64,/u)
    const files = await audioFiles(join(root, 'speech'))
    assert.match(files[0], /^[0-9a-f]{64}\.opus$/u)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

/**
 * The service is allowed to ignore `output_format`. Uploading the wrong bytes
 * gives a bubble that plays silence and shows a broken duration — a bug the
 * user cannot report usefully. Refusing the line is the honest outcome.
 */
test('服务忽略了 opus 要求、回了 mp3 字节时，宁可不说也不发一个播不了的语音条', async () => {
  const root = await mkdtemp(join(tmpdir(), 'yuchi-speech-'))
  try {
    const store = fakeStore(root)
    const scope = fakeScope({ response: COMPLETED, audio: AUDIO })
    const result = await speak({ scope, store, text: '在的。', format: 'opus' })
    assert.equal(result.ok, false)
    assert.match(result.reason, /opus/u)
    // 错字节不进缓存：下一次还要能重试。
    assert.deepEqual(await audioFiles(join(root, 'speech')), [])
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('同一句话的 mp3 与 opus 是两份文件，不会互相顶替', async () => {
  const root = await mkdtemp(join(tmpdir(), 'yuchi-speech-'))
  try {
    const store = fakeStore(root)
    await speak({ scope: fakeScope({ response: COMPLETED }), store, text: '在的。' })

    const opusScope = fakeScope({ response: COMPLETED, audio: opusBytes() })
    const second = await speak({ scope: opusScope, store, text: '在的。', format: 'opus' })
    assert.equal(second.ok, true)
    assert.equal(second.cached, false, '不能拿 mp3 冒充 opus')
    assert.equal(opusScope.calls.filter((call) => call.path === '/api/v2/audio/speech').length, 1)

    const files = await audioFiles(join(root, 'speech'))
    assert.equal(files.length, 2)
    // 而 mp3 那一份照旧命中，不因为多了一个容器就重新计费。
    const again = await speak({ scope: fakeScope({ response: COMPLETED }), store, text: '在的。' })
    assert.equal(again.cached, true)
    assert.equal(again.format, 'mp3')
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('时长从 Ogg 的 granule 算出来，不是数文件大小', () => {
  assert.equal(opusDurationMs(opusBytes(48_000 * 3)), 3000)
  assert.equal(opusDurationMs(opusBytes(48_000 * 7)), 7000)
  assert.equal(opusDurationMs(AUDIO), null, 'mp3 算不出 opus 时长，就别编一个')
})

test('认不出的格式退回 mp3，而不是让她哑掉', () => {
  assert.equal(normalizeFormat('wav'), 'mp3')
  assert.equal(normalizeFormat(undefined), 'mp3')
  assert.equal(normalizeFormat('opus'), 'opus')
})
