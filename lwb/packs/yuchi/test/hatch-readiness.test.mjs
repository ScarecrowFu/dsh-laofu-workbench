/**
 * What the adopt page says when no model is chosen.
 *
 * The failure this covers shipped as "the hatch button does nothing": a fresh
 * install signed in to LWB has no scene task model picked, `birth` dies inside
 * the ritual while it tries to open her first Session, and the only place that
 * said so was a 13px line at the bottom of a form the user never scrolled to.
 *
 * Three rules:
 *
 *   1. No model chosen → the page says so *before* the press, in the form, and
 *      refuses to start a birth that cannot finish.
 *   2. A chosen model → no banner at all. A warning that shows up when nothing
 *      is wrong is worse than none.
 *   3. A probe that fails is not an answer. An older host without the seam must
 *      still be able to hatch; only an explicit `ready: false` may refuse.
 */
import assert from 'node:assert/strict'
import test from 'node:test'

import { loadPack, find, textOf } from './render-harness.mjs'
import { PERSONA_LIST } from '../personas.mjs'

const IDS = PERSONA_LIST.map((persona) => persona.id)
const REASON = '它要先有一句话才能出生，这句话得由模型来写。'

/**
 * A tank with no fish, and whatever the host answers about the model.
 *
 * `readiness` is an answer, a thrown error (a host without the probe), or
 * undefined (nothing answers).
 */
function stubHost({ readiness, birthError } = {}) {
  const calls = []
  return {
    calls,
    async call(method, request) {
      calls.push(method)
      if (method === 'pondView') return { fish: [], selected: null, heartbeatMinutes: 30, quietHours: { from: 23, to: 8 } }
      if (method === 'personas') return { list: PERSONA_LIST.map(({ id, name, hint }) => ({ id, name, hint })) }
      if (method === 'voices') return { byPersona: Object.fromEntries(IDS.map((id) => [id, []])), defaultOf: {} }
      if (method === 'readiness') {
        if (readiness instanceof Error) throw readiness
        if (readiness === undefined) return {}
        return readiness
      }
      if (method === 'birth') {
        /* A bare object, not an Error: the case that used to render an empty line. */
        if (birthError === 'bare') throw { code: 'PACK_WORKSPACE_INACTIVE' }
        if (birthError) throw new Error(birthError)
        return { fishId: 'fish-1', name: request?.name, firstLine: '这里有我的位置。' }
      }
      return {}
    },
  }
}

const nameInput = (tree) => find(tree, { tag: 'input', hasChange: true }).find((node) => node.props.placeholder === '大肥鱼')

async function openHatchery(host) {
  const page = await (await loadPack({ api: (...args) => host.call(...args) }).render('tank')).settle()
  await page.click({ tag: 'button', text: '领养一条' })
  await page.settle()
  return page
}

async function hatch(page, name = '小满') {
  nameInput(page.tree).props.onChange({ target: { value: name } })
  await page.click({ tag: 'button', text: '孵化它' })
  for (let tries = 0; tries < 40 && !/睁开眼了/.test(textOf(page.tree)); tries += 1) await page.settle(30)
}

test('no model chosen: the form says why, and no birth is attempted', async () => {
  const host = stubHost({ readiness: { ready: false, provider: null, model: null, reason: REASON } })
  const page = await openHatchery(host)
  const text = textOf(page.tree)
  assert.match(text, /还没有可以用的模型/, 'the reason is on screen before anything is pressed')
  assert.match(text, /场景任务模型/, 'and it says where to fix it')
  assert.match(text, /deepseek-v4\.1-flash/, 'the LWB default is named, so a fresh login has a next step')

  await hatch(page)
  assert.equal(host.calls.includes('birth'), false, 'a birth that cannot finish is not started')
  assert.match(textOf(page.tree), /还没有可以用的模型，蛋孵不出来/, 'pressing still answers, in words')
})

test('a chosen model hatches with no banner', async () => {
  const host = stubHost({ readiness: { ready: true, provider: 'lwb', model: 'deepseek-v4.1-flash', reason: null } })
  const page = await openHatchery(host)
  assert.doesNotMatch(textOf(page.tree), /还没有可以用的模型/, 'a working model shows no warning')
  assert.match(textOf(page.tree), /lwb · deepseek-v4\.1-flash/, 'and names the model it will use instead of hiding it')
  await hatch(page)
  assert.match(textOf(page.tree), /小满 睁开眼了/)
})

test('an unanswered probe does not block the hatch', async () => {
  const host = stubHost({ readiness: new Error('this host has no modelSelection seam') })
  const page = await openHatchery(host)
  assert.doesNotMatch(textOf(page.tree), /还没有可以用的模型/, 'not knowing is not a refusal')
  await hatch(page)
  assert.match(textOf(page.tree), /小满 睁开眼了/, 'the birth reports the real reason, not the probe')
})

test('a failure without a message still says something under the button', async () => {
  const host = stubHost({
    readiness: { ready: true, provider: 'lwb', model: 'deepseek-v4.1-flash', reason: null },
    birthError: 'bare',
  })
  const page = await openHatchery(host)
  await hatch(page)
  const text = textOf(page.tree)
  assert.doesNotMatch(text, /睁开眼了/)
  assert.match(text, /鱼池服务/, 'an unnamed rejection cannot leave an empty error line')
})
