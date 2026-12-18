import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'

const clientPath = new URL('../client.js', import.meta.url)

async function leaveDialogRules() {
  const source = await readFile(clientPath, 'utf8')
  const css = source.match(/const css = `([\s\S]*?)`;/u)?.[1]
  assert.ok(css, 'client must define its product CSS')

  const dialog = css.match(/\.lwb-leave-dialog\s*\{([^}]*)\}/u)?.[1]
  const actions = css.match(/\.lwb-leave-dialog \.lwb-row-actions\s*\{([^}]*)\}/u)?.[1]
  assert.ok(dialog, 'client must define the leave dialog')
  assert.ok(actions, 'client must define the leave dialog action row')
  return { dialog, actions }
}

test('leave dialog counts padding and border inside its width', async () => {
  const { dialog } = await leaveDialogRules()
  assert.match(dialog, /box-sizing:border-box;/u)
  assert.match(dialog, /width:min\(480px,calc\(100vw - 32px\)\)/u)
})

test('leave dialog keeps a 16px gutter on a 390px viewport', async () => {
  const { dialog } = await leaveDialogRules()
  const gutter = Number(dialog.match(/calc\(100vw - (\d+)px\)/u)?.[1])
  assert.equal(gutter, 32, 'dialog reserves 32px of the viewport for both gutters')

  const viewport = 390 // .tooling/lead/round5/leaveqa/qa.log measured this width
  const width = Math.min(480, viewport - gutter)
  const left = (viewport - width) / 2
  assert.ok(width + gutter <= viewport, `dialog width ${width} must fit inside ${viewport}px with its gutters`)
  assert.ok(left >= 16, `dialog must not start off-screen; left edge was ${left}px`)
})

test('leave dialog scrolls on short screens and lets its actions wrap', async () => {
  const { dialog, actions } = await leaveDialogRules()
  assert.match(dialog, /max-height:calc\(100dvh - 32px\)/u)
  assert.match(dialog, /overflow-y:auto/u)
  assert.match(actions, /flex-wrap:wrap/u)
})