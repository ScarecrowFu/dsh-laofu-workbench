import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'

const CLIENT = new URL('../client.js', import.meta.url)

async function source() {
  return readFile(CLIENT, 'utf8')
}

test('the auto-publish client still loads without new dependencies', async () => {
  let definition = null
  new Function('window', await source())({ __ModuleLoader__: { load: value => { definition = value } } })
  assert.ok(definition, 'client must register with the module loader')
  const fakeReact = { createElement: () => null }
  const exported = definition.factory(name => name === 'react' ? fakeReact : { ui: { api: () => null } })
  assert.deepEqual(exported.inject, ['lwbPackClient'])
  assert.equal(typeof exported.apply, 'function')
})

test('video and cover selection is visual, with paths kept in advanced options', async () => {
  const text = await source()
  for (const needle of [
    'lwbNativePicker',
    'pickDirectory',
    "pick('video')",
    "pick('image')",
    '选择或拖入视频',
    '更换视频',
    '视频缩略图',
    '选择图片并裁切',
    'ap-cover-grid',
    '高级：直接填写本机路径',
    '高级：分别指定封面路径',
    '高级：填写文件夹路径',
    '从本机选择',
    'videoPoster',
  ]) {
    assert.ok(text.includes(needle), `client should contain ${needle}`)
  }
  // The raw path must not be the first thing the form asks for.
  assert.match(text, /h\('details', \{ className: 'ap-advanced' \}[\s\S]*高级：直接填写本机路径/u)
})

test('the whole-episode folder opens through a native directory picker with an honest web fallback', async () => {
  const text = await source()
  for (const needle of [
    'const folderPicker = nativeDirectoryPicker();',
    '选择本期文件夹',
    '选择文件夹',
    '更换文件夹',
    '读取并填充',
    '当前是网页版，不能打开本机文件夹选择器；请在下方填写文件夹绝对路径。',
  ]) {
    assert.ok(text.includes(needle), `client should contain ${needle}`)
  }
})