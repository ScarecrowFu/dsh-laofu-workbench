import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'

const CLIENT = new URL('../client.js', import.meta.url)

test('the review-film client factory still loads without new dependencies', async () => {
  const source = await readFile(CLIENT, 'utf8')
  let definition = null
  new Function('window', source)({ __ModuleLoader__: { load: (value) => { definition = value } } })
  assert.ok(definition, 'client must register with the module loader')
  const fakeReact = { createElement: () => null }
  const exported = definition.factory((name) => (name === 'react' ? fakeReact : { ui: { api: () => null } }))
  assert.deepEqual(exported.inject, ['lwbPackClient'])
  assert.equal(typeof exported.apply, 'function')
})

test('the storyboard page wires the AI suggestion actions and explicit adoption copy', async () => {
  const source = await readFile(CLIENT, 'utf8')
  for (const needle of [
    "api('suggestStoryboard'",
    "api('applyStoryboardSuggestion'",
    "api('discardStoryboardSuggestion'",
    "data-suggestion-status",
    'AI 语义选镜',
    'AI 正在选镜…',
    '采用建议并替换分镜',
    '只有点击「采用建议并替换分镜」才会替换当前分镜',
    'AI 语义选镜未生成建议：',
  ]) {
    assert.ok(source.includes(needle), `client should contain ${needle}`)
  }
})
