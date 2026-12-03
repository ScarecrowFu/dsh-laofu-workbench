import test from 'node:test'
import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'

import {
  CHIBI_ACTIONS,
  SPRITE_KEYS,
  chibiActionDataUrl,
  chibiDataUrl,
  chibiSpriteDataUrl,
  portraitDataUrl,
  spriteDataUrl,
} from '../assets.mjs'

/**
 * 人设参数是这个模块唯一一处「浏览器传值进来、可能落到文件路径上」的地方。
 * 所以这里测两件事：非法值必须退回共享素材（不许拼路径），合法值要真的换个文件。
 */

const looksLikeImage = (value) => value === null || /^data:image\/webp;base64,/u.test(value)

test('人设 id 白名单：陌生值退回共享素材，不当成路径', async () => {
  const shared = await portraitDataUrl()
  for (const evil of ['../../etc/passwd', 'PET', '__proto__', 'constructor', '']) {
    assert.equal(await portraitDataUrl(evil), shared, `${JSON.stringify(evil)} 不该拼出别的路径`)
  }
  const sharedSprite = await spriteDataUrl('happy')
  assert.equal(await spriteDataUrl('happy', '../evil'), sharedSprite)
})

test('前后空格容忍，大小写不容忍（id 是机器值，不做模糊匹配）', async () => {
  const installed = existsSync(new URL('../assets/persona/pet/portrait.webp', import.meta.url))
  if (!installed) return
  assert.equal(await portraitDataUrl(' pet '), await portraitDataUrl('pet'))
  assert.equal(await portraitDataUrl('Pet'), await portraitDataUrl())
})

test('情绪名不认识就退到 neutral，不抛错', async () => {
  const neutral = await spriteDataUrl('neutral')
  assert.equal(await spriteDataUrl('不存在的情绪'), neutral)
})

test('两个人设拿到的立绘不是同一张', async () => {
  const installed = existsSync(new URL('../assets/persona/pet/portrait.webp', import.meta.url))
  if (!installed) {
    // 素材还没装时只能验类型；装上之后这条会变成真正的隔离检查。
    assert.ok(looksLikeImage(await portraitDataUrl('pet')))
    return
  }
  const pet = await portraitDataUrl('pet')
  const sister = await portraitDataUrl('sister')
  assert.ok(pet && sister)
  assert.notEqual(pet, sister, '两个人设必须是两张脸')
  assert.notEqual(pet, await portraitDataUrl(), '有人设图时不该退回共享图')
})

test('十二个情绪键在每个接口上都取得到或明确为空', async () => {
  for (const key of SPRITE_KEYS) {
    assert.ok(looksLikeImage(await spriteDataUrl(key, 'pet')))
    assert.ok(looksLikeImage(await chibiSpriteDataUrl(key, 'pet')))
  }
})

test('Q 版没有共享兜底：没装就是空，不拿别人顶替', async () => {
  assert.equal(await chibiDataUrl('不存在的人设'), null)
  assert.equal(await chibiSpriteDataUrl('happy'), null)
  assert.ok(looksLikeImage(await chibiDataUrl('pet')))
})

test('Q 版动作：只认白名单动作和人设，缺图就是 null，不退回别的图', async () => {
  assert.deepEqual([...CHIBI_ACTIONS], ['sleep', 'knock', 'play', 'eat'])
  for (const [action, persona] of [['../../etc/passwd', 'pet'], ['sleep', '../evil'], ['dance', 'pet'], ['sleep', ''], ['', 'pet']]) {
    assert.equal(await chibiActionDataUrl(action, persona), null, `${action}/${persona}`)
  }
  for (const action of CHIBI_ACTIONS) {
    const installed = existsSync(new URL(`../assets/persona/pet/chibi-action/${action}.webp`, import.meta.url))
    const value = await chibiActionDataUrl(action, 'pet')
    assert.equal(value !== null, installed, `${action}：有图就给图，没图就是 null`)
    assert.ok(looksLikeImage(value))
  }
})
