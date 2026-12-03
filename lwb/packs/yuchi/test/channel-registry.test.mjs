/**
 * The registry is now the only place a channel is named, so it is what these
 * tests watch. Two kinds of failure are worth a test each:
 *
 * 1. **A channel the host will refuse.** `sessions.inbound` validates the channel
 *    name against `PACK_CHANNELS` in the host repo, and a mismatch is not caught
 *    until a turn has already started — the symptom is "connected but she never
 *    answers", and every unit test stays green. So the registry and the copy in
 *    `index.mjs` are compared here, and `apply()` refuses to load on a mismatch.
 *
 * 2. **The split quietly undoing itself.** The point of the base class is that no
 *    platform's vocabulary lives in it; a `if (this.key === 'feishu')` added later
 *    would pass every behavioural test in `channel.test.mjs` and still make the
 *    second channel impossible. That is asserted by reading the file.
 */

import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import test from 'node:test'

import { CHANNELS, allKeys, byKey, defaultKey, entryFor, keys, publicEntry, setHostChannels } from '../channel/registry.mjs'
import { HOST_CHANNELS, hostChannels } from '../index.mjs'

const read = (name) => readFileSync(new URL(`../channel/${name}`, import.meta.url), 'utf8')

/**
 * The host's real whitelist, read from this repository's own host module.
 * Importing it is not an option — it pulls the whole DSH dependency graph — so
 * the declaration is parsed.
 *
 * It is a source read, not a contract read: if the host starts building that
 * array some other way, this returns `null` and the test below skips rather than
 * silently passing. The point is to catch "the pack ships a channel the host
 * never added" before it reaches a machine with the pack installed.
 */
function hostPackChannels() {
  const path = new URL('../../../dsh-bundle/pack-services.mjs', import.meta.url)
  if (!existsSync(path)) return null
  const match = /PACK_CHANNELS\s*=\s*Object\.freeze\(\[([^\]]*)\]/u.exec(readFileSync(path, 'utf8'))
  if (!match) return null
  return [...match[1].matchAll(/'([^']+)'/gu)].map(([, name]) => name)
}

/* ------------------------------------------------------------ what is shipped */

test('every shipped channel names itself once, with a usable record', () => {
  assert.ok(CHANNELS.length > 0, '至少要有飞书')
  const seen = new Set()
  for (const entry of CHANNELS) {
    assert.match(entry.key, /^[a-z][a-z0-9-]*$/u, `渠道 key 要能进白名单：${entry.key}`)
    assert.equal(seen.has(entry.key), false, `渠道 key 重复：${entry.key}`)
    seen.add(entry.key)
    assert.ok(entry.label, `${entry.key} 缺 label`)
    assert.ok(Array.isArray(entry.fields), `${entry.key} 缺 fields`)
    assert.ok(Array.isArray(entry.secrets), `${entry.key} 缺 secrets`)
    assert.ok(Array.isArray(entry.setup) && entry.setup.length, `${entry.key} 缺引导步骤`)
    assert.equal(typeof entry.create, 'function', `${entry.key} 缺 create`)
    assert.equal(typeof entry.speak, 'function', `${entry.key} 缺 speak`)
    // `supports.audio` is a container name, never `true`: the pack does not
    // transcode, so "can send voice" without saying which container is a lie.
    const audio = entry.supports?.audio
    assert.ok(audio === null || audio === undefined || typeof audio === 'string', `${entry.key} 的 supports.audio 要写容器名`)
    if (audio) assert.notEqual(audio, true)
  }
})

/**
 * The host refuses a channel name it does not know, and the refusal lands after
 * a turn has already started, so loading is the only place it can fail cheaply.
 *
 * The list is read from `scope.channels` rather than copied: a host that
 * publishes its list is authoritative, and one that does not is by definition
 * old enough to accept only the baseline. Neither case needs a human to keep two
 * files in step, which is what the previous copy required.
 *
 * Two groups, because one assertion for both would be a lie now that the
 * catalogue outgrew the oldest host: a **baseline** channel must be accepted by
 * every host the pack still runs on, and a channel that needs a newer host must
 * say so — otherwise the first person to add one adds it without the host half.
 */
test('a baseline channel is one the oldest supported host will admit', () => {
  for (const entry of CHANNELS.filter((candidate) => !candidate.requiresNewerHost)) {
    assert.ok(
      hostChannels(undefined).includes(entry.key),
      `${entry.key} 连最老的宿主都不认（基线 = ${HOST_CHANNELS.join(', ')}）却没标 requiresNewerHost`,
    )
  }
})

test('a channel that needs a newer host is marked, and never counted as baseline', () => {
  const newer = CHANNELS.filter((entry) => entry.requiresNewerHost)
  assert.ok(newer.length > 0, '企业微信就该落在这里：它比最老宿主的白名单晚')
  for (const entry of newer) {
    assert.equal(
      HOST_CHANNELS.includes(entry.key), false,
      `${entry.key} 在基线里，就不该标 requiresNewerHost`,
    )
    // The marker is what makes the disabled card say "升级工作台" instead of
    // looking like a bug, so it has to reach the wire.
    setHostChannels(HOST_CHANNELS)
    try {
      assert.deepEqual(keys().includes(entry.key), false, '老宿主上它不能出现在可用清单里')
      assert.equal(publicEntry(entry).available, false)
      assert.match(publicEntry(entry).reason, /升级工作台/u)
    } finally {
      setHostChannels(null)
    }
  }
})

/**
 * The check the whole of C2 was for: a channel in the registry that the host
 * does not list. Without it the symptom is "企微连上了，她从来不回"，and only on a
 * machine that already has the new pack installed.
 */
test('every shipped channel is in the host whitelist of this repository', (t) => {
  const admitted = hostPackChannels()
  if (!admitted) return t.skip('宿主白名单不是字面量数组')
  for (const key of keys()) {
    assert.ok(
      admitted.includes(key),
      `${key} 不在宿主 PACK_CHANNELS 里（=${admitted.join(', ')}）：先在 dsh-bundle/pack-services.mjs 加上`,
    )
  }
})

test('the host list comes from the scope; only a silent host falls back to the baseline', () => {
  assert.deepEqual(hostChannels({ channels: ['feishu', 'wecom', 'qq'] }), ['feishu', 'wecom', 'qq'])
  // A host that predates the publication cannot describe itself, so the frozen
  // baseline is the most accurate answer available — not a guess.
  assert.deepEqual(hostChannels({}), [...HOST_CHANNELS])
  assert.deepEqual(hostChannels(undefined), [...HOST_CHANNELS])
  assert.deepEqual(hostChannels({ channels: [] }), [...HOST_CHANNELS])
})

/**
 * The host refuses a channel name it does not know, and the refusal lands after
 * a turn has already started. That used to stop the whole pack from loading;
 * now it takes one channel out of service and leaves the rest working, because
 * the owner may never have configured that channel at all.
 *
 * These tests move the module-level admission, so each one puts it back.
 */
test('a channel this host does not carry is kept in the catalogue but out of service', (t) => {
  t.after(() => setHostChannels(null))
  // A host that admits only a channel this build does not ship yet: the worst
  // case, and the one that used to take the whole pack down.
  setHostChannels(['qq'])

  assert.deepEqual(allKeys(), CHANNELS.map((entry) => entry.key), '卡片还得画，只是置灰')
  assert.ok(allKeys().includes('feishu'), '飞书那张卡不该跟着消失')
  assert.deepEqual(keys(), [], '枚举可用的地方一个都看不到它')
})

test('an unadmitted channel says why it is unavailable, in one sentence the owner can act on', (t) => {
  t.after(() => setHostChannels(null))
  setHostChannels([])

  // Nothing works: every loop that enumerates usable channels sees nothing.
  assert.deepEqual(keys(), [])
  assert.equal(defaultKey({ feishu: { enabled: true } }), undefined, '心跳不能挑一个只能失败的渠道')
  // Naming one is not a page bug — it is a host that is behind — so the error is
  // the upgrade reason, not "这个渠道不可用".
  assert.throws(() => entryFor(allKeys()[0]), /还不支持.*渠道.*升级工作台/u)
  const card = publicEntry(CHANNELS[0])
  assert.equal(card.available, false)
  assert.match(card.reason, /升级工作台/u)
  assert.deepEqual(card.fields, publicEntry(CHANNELS[0]).fields, '字段照给，页面才能画出同样的表单骨架')
})

test('an admitted host changes nothing: everything ships as before', (t) => {
  t.after(() => setHostChannels(null))
  setHostChannels(['feishu', 'wecom', 'qq'])

  assert.deepEqual(keys(), allKeys())
  assert.equal(publicEntry(CHANNELS[0]).available, true)
  assert.equal('reason' in publicEntry(CHANNELS[0]), false, '可用时不该带 reason，否则页面到处都要判空')
})

/** A caller that names a channel is a page bug, so it should say what exists. */
test('an unknown channel is refused by name, listing what is available', () => {
  assert.equal(byKey('nope'), undefined)
  assert.throws(() => entryFor('nope'), /这个渠道不可用.*nope/su)
  assert.throws(() => entryFor(''), /这个渠道不可用/u)
})

/**
 * The idle clock and the old single-channel callers name no channel. First
 * enabled wins, because that is the one the owner actually connected.
 */
test('the channel to act on when none is named is the first enabled one', () => {
  assert.equal(defaultKey({}), keys()[0])
  assert.equal(defaultKey({ qq: { enabled: true } }), keys()[0], '不认识的渠道不参与挑选')
  assert.equal(defaultKey({ [keys()[0]]: { enabled: false } }), keys()[0], '没开就用第一个')
})

/** With more than one channel, "switched on" has to beat "first in the list". */
test('a switched-on second channel wins over the first one switched off', (t) => {
  t.after(() => setHostChannels(null))
  setHostChannels(['feishu', 'wecom', 'qq'])
  assert.equal(defaultKey({ feishu: { enabled: false }, wecom: { enabled: true } }), 'wecom')
})

/** The page must not receive `create`/`speak`: they are not serialisable and not its business. */
test('what crosses the wire carries no functions', () => {
  for (const entry of CHANNELS) {
    const wire = publicEntry(entry)
    assert.equal('create' in wire, false, `${entry.key} 的 create 不该过网`)
    assert.equal('speak' in wire, false, `${entry.key} 的 speak 不该过网`)
    assert.equal('requiresNewerHost' in wire, false, `${entry.key}：可用性已经由 available 表达，宿主版本是实现细节`)
    assert.deepEqual(
      Object.keys(wire).sort(),
      ['available', 'fields', 'glyph', 'key', 'label', 'secrets', 'setup', 'setupNote', 'supports'],
    )
    assert.doesNotThrow(() => JSON.stringify(wire))
  }
})

/* ------------------------------------------------------- the split stays split */

/**
 * The base class is the reason a second channel is a file rather than a fork. A
 * platform name in it would not fail any behavioural test — it would just mean the
 * next channel has to edit shared code, which is exactly what this refactor
 * removed. So it is checked by reading the file.
 *
 * Comments are stripped first: prose is allowed to name a platform as an example
 * (a reader needs one), and a rule that banned the word outright would make the
 * file worse at its job. What must not appear is platform vocabulary in the code.
 */
test('the base class branches on no platform', () => {
  const code = stripComments(read('base.mjs'))
  for (const word of ['feishu', 'lark', 'open_id', 'openid', 'wecom', 'qq', 'weixin']) {
    const pattern = new RegExp(`\\b${word}\\b`, 'iu')
    assert.equal(pattern.test(code), false, `base.mjs 的代码里不该出现平台字样：${word}`)
  }
})

/** Remove `//` and block comments so prose is not mistaken for a dependency. */
function stripComments(source) {
  return source
    .replace(/\/\*[\s\S]*?\*\//gu, '')
    .replace(/(^|[^:])\/\/.*$/gmu, '$1')
}

/** The registry decides who is in the catalogue; it should not decide how they work. */
test('the registry imports adapters but holds no transport', () => {
  const registry = read('registry.mjs')
  for (const word of ['WebSocket', 'fetch(', 'Client(']) {
    assert.equal(registry.includes(word), false, `registry.mjs 里不该有传输代码：${word}`)
  }
})