import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'

const CLIENT = new URL('../client.js', import.meta.url)

async function source() {
  return readFile(CLIENT, 'utf8')
}

test('the account-review client still loads without new dependencies', async () => {
  let definition = null
  new Function('window', await source())({ __ModuleLoader__: { load: value => { definition = value } } })
  assert.ok(definition, 'client must register with the module loader')
  const fakeReact = { createElement: () => null, Fragment: 'fragment' }
  const exported = definition.factory(name => name === 'react' ? fakeReact : { ui: { api: () => null, useDialog: () => ({}) } })
  assert.deepEqual(exported.inject, ['lwbPackClient'])
  assert.equal(typeof exported.apply, 'function')
})

test('the legacy project directory uses the native picker and keeps the path advanced', async () => {
  const text = await source()
  for (const needle of [
    'lwbNativePicker',
    'pickDirectory',
    'nativeDirectoryPicker()',
    '选择旧版复盘项目目录',
    '选择目录',
    '更换目录',
    '高级：填写目录路径',
    '当前是网页版，不能打开本机文件夹选择器；请在下方填写旧项目目录的绝对路径。',
    "api('importProject'",
  ]) {
    assert.ok(text.includes(needle), `client should contain ${needle}`)
  }
  assert.match(text, /if \(path\) setSourcePath\(String\(path\)\)/u)
  // Picking a directory must not itself migrate; the user still confirms.
  assert.match(text, /onClick: \(\) => void chooseLegacyDirectory\(\)/u)
})