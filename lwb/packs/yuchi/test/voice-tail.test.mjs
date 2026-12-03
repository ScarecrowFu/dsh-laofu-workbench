/**
 * The voice bar, as the host would draw it.
 *
 * Two things can go wrong here and neither is caught by a data test: a bar under
 * the wrong reply (a player that replays yesterday's line is worse than none),
 * and a bar that plays by itself (which is the behaviour this whole change
 * exists to remove). So the source is checked for the guards, and the two
 * formatting helpers are exercised directly.
 */
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import vm from 'node:vm'

const source = readFileSync(new URL('../client.js', import.meta.url), 'utf8')

/** The client's pure helpers, evaluated the way the browser would load them. */
function clientInternals() {
  let exported = null
  const sandbox = { window: { __ModuleLoader__: { load: ({ factory }) => { exported = factory(() => ({ createElement() {} })) } } } }
  vm.runInNewContext(source, sandbox)
  return exported
}

const { internals } = clientInternals()

test('时长按字数估，短句也有下限', () => {
  assert.equal(internals.estimateSeconds(''), 2)
  assert.equal(internals.estimateSeconds('在吗'), 2)
  assert.equal(internals.estimateSeconds('面'.repeat(42)), 10)
  assert.equal(internals.estimateSeconds('面 包 放 这 了'), 2, '空格不算发音')
})

test('秒数写成聊天里的样子', () => {
  assert.equal(internals.clockText(0), '0:00')
  assert.equal(internals.clockText(8), '0:08')
  assert.equal(internals.clockText(65), '1:05')
  assert.equal(internals.clockText(Number.NaN), '0:00')
})

test('注册在宿主会话的回合尾部，而不是包自己的页面', () => {
  assert.match(source, /slots\.inject\('conversation\.chat\.turnTail'/u)
  assert.match(source, /id: '@scitiger-ai\/lwb-yuchi\/voice-tail'/u)
  // A host without this seam must still load the pack and keep the old banner.
  assert.match(source, /catch \(error\) \{[\s\S]{0,160}older hosts: the banner still plays the line/u)
})

test('语音条只在序号对得上那一轮时出现', () => {
  assert.match(source, /said\.seq === Number\(seq\)/u, '按轮次匹配，不按最近一条')
  assert.match(source, /if \(!mine\) return null;/u, '对不上就什么都不画')
})

test('语音条自己不会自动播，也不会替顶部横幅做决定', () => {
  const voiceTail = source.slice(source.indexOf('function VoiceTail'), source.indexOf('function Drawer'))
  assert.ok(!/React\.useEffect\([^)]*play\(/u.test(voiceTail), '挂载即播就是这次要改掉的行为')
  assert.match(voiceTail, /onClick: play/u, '声音只由一次点击触发')
  // The drawer yields only after a bar actually rendered: an early claim on a
  // host that never draws the slot would leave the line with no player at all.
  assert.match(source, /if \(mine\) voiceTailReady = true;/u)
  assert.match(source, /if \(voiceTailReady\) return;/u)
})

test('语音条的样式跟着包自己的前缀走', () => {
  const css = source.match(/const css = `([\s\S]*?)`;/u)?.[1] || ''
  for (const name of ['yc-vtail', 'yc-vtail-bar', 'yc-vtail-wave', 'yc-vtail-time', 'yc-vtail-note']) {
    assert.ok(css.includes(`.${name}`), `.${name} 少了样式`)
  }
  // It renders inside the host conversation, outside .yc-page, so no --lwb-* is inherited.
  assert.match(css, /\.yc-vtail-bar\{[^}]*var\(--lwb-surface,#fff\)/u)
})

test('还在合成时画六个点，且点不动；就绪了才是播放键', () => {
  const voiceTail = source.slice(source.indexOf('function VoiceTail'), source.indexOf('function Drawer'))
  assert.match(voiceTail, /mine\.state === 'pending'/u, '等待态要能被认出来')
  assert.match(voiceTail, /disabled: making/u, '没合成完的条子不能按')
  assert.match(voiceTail, /\[0, 1, 2, 3, 4, 5\]/u, '六个点')
  assert.match(voiceTail, /yc-vtail-dots/u)
  assert.match(voiceTail, /onClick: play/u, '就绪之后仍然只由一次点击播放')
  // A press during the wait must not start a synthesis: the whole point is that
  // the audio is made before the bar is allowed to be a button.
  assert.match(voiceTail, /if \(!mine \|\| busy \|\| mine\.state === 'pending'\) return;/u)

  const css = source.match(/const css = `([\s\S]*?)`;/u)?.[1] || ''
  assert.match(css, /\.yc-vtail-dots i\{[^}]*animation:yc-vtail-dot/u)
  assert.match(css, /@keyframes yc-vtail-dot/u)
  assert.match(css, /prefers-reduced-motion: reduce\)\{\.yc-vtail-dots i\{animation:none/u, '减少动效时点要静下来')
})

test('页面既按轮询也要按秒问一次语音进度', () => {
  assert.match(source, /api\('voiceSignal'\)/u, '五秒一次的轮询来不及画“正在生成”')
  assert.match(source, /voiceTrail\.put\(id, row\)\) setSpoken/u, '同一条同一状态不该反复当成新消息')
  // Idempotence lives in `put`: same line, same state is not news.
  assert.match(source, /previous\.seq === row\.seq && previous\.state === row\.state/u)
})
