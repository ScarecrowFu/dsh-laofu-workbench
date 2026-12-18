import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'

const CLIENT = new URL('../client.js', import.meta.url)

async function source() {
  return readFile(CLIENT, 'utf8')
}

test('the review-film client still loads without new dependencies', async () => {
  let definition = null
  new Function('window', await source())({ __ModuleLoader__: { load: value => { definition = value } } })
  assert.ok(definition, 'client must register with the module loader')
  const fakeReact = { createElement: () => null }
  const exported = definition.factory(name => name === 'react' ? fakeReact : { ui: { api: () => null } })
  assert.deepEqual(exported.inject, ['lwbPackClient'])
  assert.equal(typeof exported.apply, 'function')
})

test('the material library directory is chosen natively, keeping the path as an advanced detail', async () => {
  const text = await source()
  for (const needle of [
    'lwbNativePicker',
    'pickDirectory',
    'nativeDirectoryPicker()',
    '选择现有素材库目录',
    '选择文件夹',
    '更换文件夹',
    '高级：填写目录绝对路径',
    '当前是网页版，不能打开本机文件夹选择器；请在下方填写素材库目录的绝对路径。',
    "api('importLibrary'",
  ]) {
    assert.ok(text.includes(needle), `client should contain ${needle}`)
  }
  // Choosing a folder only fills the field; it must not start the import.
  assert.match(text, /if \(path\) setSource\(String\(path\)\)/u)
})

test('the material library import still validates the chosen absolute path in the gateway call', async () => {
  const text = await source()
  assert.match(text, /api\('importLibrary', \{ sourcePath: source\.trim\(\) \}\)/u)
})