/**
 * The adopt page's voice choice.
 *
 * Three rules, and the first two pull against each other:
 *
 *   1. Picking a different egg has to change the sound — the first thing you
 *      hear should be that persona's voice, not the previous one's.
 *   2. Uploading a reference recording has to keep the sound you just uploaded —
 *      the upload answers with a fresh catalog, and a page that treats every
 *      catalog arrival as "a new persona" silently puts the default back.
 *   3. What you uploaded has to be visible and removable here. It used to sit at
 *      the bottom of a six-item list and could only be deleted from another page.
 *
 * The second was a real bug: the upload succeeded, the new voice appeared in the
 * list, and the fish still hatched on the old one.
 */
import assert from 'node:assert/strict'
import test from 'node:test'

import { loadPack, find, textOf } from './render-harness.mjs'
import { PERSONA_LIST } from '../personas.mjs'

const IDS = PERSONA_LIST.map((persona) => persona.id)
const MINE = { id: 'mine-1', label: '我的录音', kind: 'custom', exclusive: false, custom: true }

/** What the host answers: one exclusive voice per persona, plus anything uploaded. */
function catalog(uploaded) {
  return {
    byPersona: Object.fromEntries(IDS.map((id) => [id, [
      { id: `${id}-default`, label: `${id} 的专属`, kind: 'exclusive', exclusive: true, custom: false },
      { id: `${id}-shared`, label: `${id} 的共享`, kind: 'shared', exclusive: false, custom: false },
      ...(uploaded ? [MINE] : []),
    ]])),
    defaultOf: Object.fromEntries(IDS.map((id) => [id, `${id}-default`])),
  }
}

function stubHost({ trim = false } = {}) {
  let uploaded = false
  return {
    async call(method, request) {
      if (method === 'pondView') return { fish: [], selected: null, heartbeatMinutes: 30, quietHours: { from: 23, to: 8 } }
      if (method === 'personas') return { list: PERSONA_LIST.map(({ id, name, hint }) => ({ id, name, hint })) }
      if (method === 'voices') return catalog(uploaded)
      if (method === 'saveCustomVoice') {
        assert.match(String(request?.data), /^data:audio\/wav;base64,/u, 'the recording is handed over as a WAV data URL')
        const already = uploaded
        uploaded = true
        /* 被裁过的那次：宿主把原始秒数与最终秒数一起回给页面。 */
        const voice = trim
          ? { id: MINE.id, label: MINE.label, seconds: 20, sourceSeconds: 20.5, trimmed: true }
          : { id: MINE.id, label: MINE.label, seconds: 12 }
        return { voice, already, trimmed: trim, droppedSilence: 0.4, gainApplied: false }
      }
      if (method === 'removeCustomVoice') {
        assert.equal(request?.voiceId, MINE.id)
        uploaded = false
        return { removed: MINE.id }
      }
      return {}
    },
  }
}

/** The label of the voice card the page is showing as chosen. */
const chosenVoice = (tree) => find(tree, { className: 'yc-voice' })
  .filter((node) => node.props['data-active'] === 'true')
  .map((node) => textOf(find(node, { tag: 'b' })[0]).trim())

/** Every voice card label, in the order the page draws them. */
const cards = (tree) => find(tree, { className: 'yc-voice' }).map((node) => textOf(find(node, { tag: 'b' })[0]).trim())

/** Which egg is selected right now. */
const chosenEgg = (tree) => find(tree, { className: 'yc-egg-pick' })
  .find((node) => node.props['data-active'] === 'true')?.props.key

const fileInput = (tree) => find(tree, { tag: 'input', hasChange: true }).find((node) => node.props.type === 'file')
const recording = () => ({ name: '客厅.wav', type: 'audio/wav', arrayBuffer: async () => new ArrayBuffer(8) })

async function hatchery(options) {
  const host = stubHost(options)
  const page = await (await loadPack({ api: (...args) => host.call(...args) }).render('tank')).settle()
  assert.doesNotMatch(textOf(page.tree), /领养你的第一条鱼/, 'an empty tank does not force the hatchery open')
  assert.match(textOf(page.tree), /缸里还没有鱼/)
  await page.click({ tag: 'button', text: '领养一条' })
  assert.match(textOf(page.tree), /领养你的第一条鱼/, 'the empty tank offers the hatchery')
  return page
}

async function upload(page) {
  fileInput(page.tree).props.onChange({ target: { files: [recording()], value: '' } })
  for (let tries = 0; tries < 10 && !cards(page.tree).includes(MINE.label); tries += 1) await page.settle(30)
}

test('an uploaded recording stays chosen, and is shown first', async () => {
  const page = await hatchery()
  const template = chosenEgg(page.tree)
  assert.ok(template, 'a persona is chosen by default')
  assert.deepEqual(chosenVoice(page.tree), [`${template} 的专属`], 'the persona voice is the first thing you hear')

  await upload(page)

  assert.deepEqual(chosenVoice(page.tree), [MINE.label], 'the uploaded voice is the one that gets used')
  assert.equal(cards(page.tree)[0], MINE.label, 'the upload is not buried at the bottom of the list')
  assert.match(textOf(page.tree), /已经加上「我的录音」/u, 'the page says what it just did')
  assert.equal(page.warnings.length, 0, page.warnings.join('\n'))
})

test('the recording uploaded here can be deleted here', async () => {
  const page = await hatchery()
  await upload(page)

  assert.equal(find(page.tree, { className: 'yc-voice-remove' }).length, 1, 'only the uploaded voice offers a delete')

  await page.click({ className: 'yc-voice-remove' })
  assert.match(textOf(page.tree), /确定删除/u, 'deleting a recording is a two-step action')
  await page.click({ className: 'yc-voice-remove' })

  for (let tries = 0; tries < 10 && cards(page.tree).includes(MINE.label); tries += 1) await page.settle(30)
  assert.ok(!cards(page.tree).includes(MINE.label), 'the recording is gone')
  assert.equal(chosenVoice(page.tree).length, 1, 'the persona voice takes over again')
})

test('a file too big to send is refused before the upload', async () => {
  const page = await hatchery()
  const huge = { name: '现场.wav', type: 'audio/wav', size: 30 * 1024 * 1024, arrayBuffer: async () => new ArrayBuffer(8) }
  fileInput(page.tree).props.onChange({ target: { files: [huge], value: '' } })
  await page.settle(60)

  assert.match(textOf(page.tree), /30\.0 MB/u, 'the reason names the actual size')
  assert.ok(!page.calls.some((call) => call.method === 'saveCustomVoice'), 'nothing is sent when it cannot arrive')
})

test('re-uploading the same take says so instead of looking ignored', async () => {
  const page = await hatchery()
  await upload(page)
  fileInput(page.tree).props.onChange({ target: { files: [recording()], value: '' } })
  await page.settle(60)
  assert.match(textOf(page.tree), /已经在里面了/u, 'a duplicate upload is named, not silently dropped')
})

test('an over-long recording is cut and the page says so instead of refusing', async () => {
  const page = await hatchery({ trim: true })
  await upload(page)

  const said = textOf(page.tree)
  assert.match(said, /20\.5 秒/u, 'the length that was handed in is named')
  assert.match(said, /已经裁到 20 秒/u, 'and what was kept, so the cut is not a mystery')
  assert.match(said, /0\.4 秒静音/u, 'the dropped silence is mentioned only when it is worth mentioning')
  assert.deepEqual(chosenVoice(page.tree), [MINE.label], 'a cut recording is used, not thrown away')
})

test('switching the egg still moves the voice to that persona', async () => {
  const page = await hatchery()
  const first = chosenEgg(page.tree)
  const other = PERSONA_LIST.find((persona) => persona.id !== first)

  await upload(page)
  assert.deepEqual(chosenVoice(page.tree), [MINE.label])

  await page.click({ tag: 'button', text: other.name })
  assert.equal(chosenEgg(page.tree), other.id)
  assert.deepEqual(chosenVoice(page.tree), [`${other.id} 的专属`], 'a different persona does not inherit the previous one\'s voice')
})

/* The hatchery used to be a trap: an empty list forced it open and only a
   pond that already had fish got a ×. Every way out must work now. */
test('the hatchery closes from its ×, from the water around it, and never forces itself open', async () => {
  const page = await hatchery()
  await page.click({ tag: 'button', className: 'yc-icon', text: '×' })
  assert.doesNotMatch(textOf(page.tree), /领养你的第一条鱼/, 'the × closes it')
  assert.match(textOf(page.tree), /缸里还没有鱼/, 'closing lands on the empty tank, not on a blank page')

  await page.click({ tag: 'button', text: '领养一条' })
  const [overlay] = find(page.tree, { className: 'yc-overlay' })
  const inside = {}
  overlay.props.onClick({ target: inside, currentTarget: overlay, stopPropagation() {} })
  await page.settle()
  assert.match(textOf(page.tree), /领养你的第一条鱼/, 'a click inside the sheet keeps it open')
  overlay.props.onClick({ target: overlay, currentTarget: overlay, stopPropagation() {} })
  await page.settle()
  assert.doesNotMatch(textOf(page.tree), /领养你的第一条鱼/, 'a click on the water closes it')
})
