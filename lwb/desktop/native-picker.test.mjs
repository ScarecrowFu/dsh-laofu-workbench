import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import vm from 'node:vm'
import test from 'node:test'
import {
  NATIVE_FILE_KINDS,
  NATIVE_PICKER_IPC,
  installNativePicker,
  installNativePickerForApp,
  isNativeAppUrl,
} from './native-picker.mjs'

const APP_FRAME = 'dsh-app://app/index.html#/workbench'

/** One BrowserWindow/WebContents/WebFrameMain set that the sender checks can agree on. */
function fakeWindow({ url = APP_FRAME } = {}) {
  const mainFrame = { url }
  const webContents = { mainFrame }
  const calls = { show: 0, focus: 0, restore: 0 }
  const window = {
    webContents,
    destroyed: false,
    isDestroyed() { return this.destroyed },
    isMinimized() { return true },
    show() { calls.show += 1 },
    focus() { calls.focus += 1 },
    restore() { calls.restore += 1 },
  }
  return { window, webContents, mainFrame, calls }
}

function fakeIpc() {
  const handlers = new Map()
  return {
    handlers,
    handle(channel, handler) { handlers.set(channel, handler) },
    removeHandler(channel) { handlers.delete(channel) },
    invoke(channel, event, argument) {
      const handler = handlers.get(channel)
      assert.ok(handler, `handler ${channel} should be installed`)
      return handler(event, argument)
    },
  }
}

function eventFor(owner, { senderFrame, sender } = {}) {
  return {
    sender: sender ?? owner.webContents,
    senderFrame: senderFrame ?? owner.mainFrame,
  }
}

function setup(t, { dialogResult = { canceled: false, filePaths: ['/tmp/chosen'] } } = {}) {
  const ipcMain = fakeIpc()
  const dialogs = []
  const dialog = {
    showOpenDialog(window, options) {
      dialogs.push({ window, options })
      return Promise.resolve(typeof dialogResult === 'function' ? dialogResult(options) : dialogResult)
    },
  }
  const owner = fakeWindow()
  const picker = installNativePicker({
    ipcMain,
    dialog,
    windowFor: event => event.sender === owner.webContents ? owner.window : undefined,
  })
  t.after(() => picker.dispose())
  return { ipcMain, dialog, dialogs, owner, picker }
}

test('the picker bridge only recognises the local application document', () => {
  assert.equal(isNativeAppUrl(APP_FRAME), true)
  assert.equal(isNativeAppUrl('dsh-app://app/'), true)
  assert.equal(isNativeAppUrl('https://app/'), false)
  assert.equal(isNativeAppUrl('dsh-app://app.evil/'), false)
  assert.equal(isNativeAppUrl('dsh-app://user:pass@app/'), false)
  assert.equal(isNativeAppUrl('file:///welcome.html'), false)
  assert.equal(isNativeAppUrl('not a url'), false)
})

test('directory selection returns the picked path and only asks for an existing directory', async t => {
  const { ipcMain, dialogs, owner } = setup(t)
  const path = await ipcMain.invoke(NATIVE_PICKER_IPC.directory, eventFor(owner))
  assert.equal(path, '/tmp/chosen')
  assert.deepEqual(dialogs[0].options, { properties: ['openDirectory'] })
  assert.equal(dialogs[0].window, owner.window)
  assert.equal(owner.calls.restore, 1)
  assert.equal(owner.calls.show, 1)
  assert.equal(owner.calls.focus, 1)
})

test('file selection uses only the declared video and image filters', async t => {
  const { ipcMain, dialogs, owner } = setup(t)
  assert.equal(await ipcMain.invoke(NATIVE_PICKER_IPC.file, eventFor(owner), 'video'), '/tmp/chosen')
  assert.deepEqual(dialogs[0].options, {
    properties: ['openFile'],
    filters: [{ name: '视频', extensions: [...NATIVE_FILE_KINDS.video.extensions] }],
  })
  await ipcMain.invoke(NATIVE_PICKER_IPC.file, eventFor(owner), 'image')
  assert.deepEqual(dialogs[1].options.filters, [{ name: '图片', extensions: [...NATIVE_FILE_KINDS.image.extensions] }])
})

test('an unknown file kind is refused before any dialog opens', async t => {
  const { ipcMain, dialogs, owner } = setup(t)
  await assert.rejects(ipcMain.invoke(NATIVE_PICKER_IPC.file, eventFor(owner), 'anything'), /只支持选择视频或图片/u)
  assert.equal(dialogs.length, 0)
})

test('cancellation and a destroyed window resolve to no path', async t => {
  const cancelled = setup(t, { dialogResult: { canceled: true, filePaths: ['/tmp/ignored'] } })
  assert.equal(await cancelled.ipcMain.invoke(NATIVE_PICKER_IPC.directory, eventFor(cancelled.owner)), null)

  const destroyed = setup(t)
  destroyed.owner.window.destroyed = true
  await assert.rejects(destroyed.ipcMain.invoke(NATIVE_PICKER_IPC.directory, eventFor(destroyed.owner)),
    /只对本机桌面主应用窗口开放/u)
})

test('a subframe, another sender and a leaked window cannot open a dialog', async t => {
  const { ipcMain, dialogs, owner } = setup(t)
  const other = fakeWindow({ url: APP_FRAME })

  await assert.rejects(ipcMain.invoke(NATIVE_PICKER_IPC.directory,
    { sender: owner.webContents, senderFrame: { url: APP_FRAME } }), /只对本机桌面主应用窗口开放/u)
  await assert.rejects(ipcMain.invoke(NATIVE_PICKER_IPC.directory,
    { sender: other.webContents, senderFrame: owner.mainFrame }), /只对本机桌面主应用窗口开放/u)
  await assert.rejects(ipcMain.invoke(NATIVE_PICKER_IPC.directory,
    { sender: owner.webContents, senderFrame: { url: 'https://example.test/' } }), /只对本机桌面主应用窗口开放/u)
  assert.equal(dialogs.length, 0)
})

test('one window cannot stack a second, different request while the first is pending', async t => {
  let release
  const gate = new Promise(resolve => { release = resolve })
  const ipcMain = fakeIpc()
  let opened = 0
  const dialog = { showOpenDialog() { opened += 1; return gate.then(() => ({ canceled: true, filePaths: [] })) } }
  const owner = fakeWindow()
  const picker = installNativePicker({
    ipcMain, dialog, windowFor: event => event.sender === owner.webContents ? owner.window : undefined,
  })
  t.after(() => picker.dispose())

  const first = ipcMain.invoke(NATIVE_PICKER_IPC.directory, eventFor(owner))
  const second = ipcMain.invoke(NATIVE_PICKER_IPC.file, eventFor(owner), 'image')
  assert.equal(opened, 1, 'one dialog is opened for both calls')
  release()
  assert.equal(await first, null)
  // The second caller asked for a file, so the directory dialog's result must
  // not be handed to it as if the user had chosen a file.
  await assert.rejects(second, /另一个本机选择器正在打开/u)
})

test('dispose removes both channels', t => {
  const { ipcMain, picker } = setup(t)
  assert.equal(ipcMain.handlers.size, 2)
  picker.dispose()
  assert.equal(ipcMain.handlers.size, 0)
})

test('the desktop package ships both halves of the selection bridge', async () => {
  const config = await readFile(new URL('./package-config.mjs', import.meta.url), 'utf8')
  assert.match(config, /native-picker\.mjs/u)
  assert.match(config, /native-picker-preload\.cjs/u)
  // The packaging step copies these source files; they must exist in the checkout.
  await readFile(new URL('./native-picker.mjs', import.meta.url))
  await readFile(new URL('./native-picker-preload.cjs', import.meta.url))
})

test('the app wrapper installs IPC now and registers the preload only after ready', async t => {
  const ipcMain = fakeIpc()
  const owner = fakeWindow()
  const order = []
  let ready
  const whenReady = new Promise(resolve => { ready = resolve })
  const picker = installNativePickerForApp({
    app: { whenReady: () => whenReady },
    ipcMain,
    dialog: { showOpenDialog: () => Promise.resolve({ canceled: true, filePaths: [] }) },
    windowFor: event => event.sender === owner.webContents ? owner.window : undefined,
    registerPreload() { order.push('preload') },
  })
  t.after(() => picker.dispose())
  assert.equal(ipcMain.handlers.size, 2, 'IPC is usable before ready')
  assert.deepEqual(order, [], 'a preload cannot be registered before the session exists')
  ready()
  await whenReady
  await Promise.resolve()
  assert.deepEqual(order, ['preload'])
})

test('a preload registration failure is reported without discarding the IPC handlers', async t => {
  const ipcMain = fakeIpc()
  const failures = []
  const picker = installNativePickerForApp({
    app: { whenReady: () => Promise.reject(new Error('session unavailable')) },
    ipcMain,
    dialog: { showOpenDialog: () => Promise.resolve({ canceled: true, filePaths: [] }) },
    windowFor: () => undefined,
    registerPreload() { throw new Error('unreachable') },
    onError: error => failures.push(error.message),
  })
  t.after(() => picker.dispose())
  await new Promise(resolve => setTimeout(resolve, 0))
  assert.deepEqual(failures, ['session unavailable'])
  assert.equal(ipcMain.handlers.size, 2)
})

test('the preload exposes the narrow bridge only to the local main frame', async () => {
  const source = await readFile(new URL('./native-picker-preload.cjs', import.meta.url), 'utf8')

  const trusted = runPreload(source, { href: APP_FRAME, mainFrame: true })
  assert.deepEqual(Object.keys(trusted.exposed), ['lwbNativePicker'])
  assert.equal(trusted.exposed.lwbNativePicker.protocolVersion, 1)
  assert.equal(await trusted.exposed.lwbNativePicker.pickDirectory(), null)
  assert.deepEqual(trusted.invocations, [[NATIVE_PICKER_IPC.directory]])
  await trusted.exposed.lwbNativePicker.pickFile('video')
  assert.deepEqual(trusted.invocations.at(-1), [NATIVE_PICKER_IPC.file, 'video'])
  await assert.rejects(trusted.exposed.lwbNativePicker.pickFile('anything'), /只支持选择视频或图片/u)
  assert.equal(trusted.invocations.length, 2, 'an unknown kind never reaches IPC')

  for (const scenario of [
    { href: 'https://example.test/', mainFrame: true },
    { href: 'file:///welcome.html', mainFrame: true },
    { href: APP_FRAME, mainFrame: false },
  ]) {
    const blocked = runPreload(source, scenario)
    assert.deepEqual(blocked.exposed, {}, `${scenario.href} (mainFrame=${scenario.mainFrame}) must not expose the bridge`)
    assert.deepEqual(blocked.invocations, [])
  }

  const idle = runPreload(source, { href: APP_FRAME, mainFrame: true, active: false })
  await assert.rejects(idle.exposed.lwbNativePicker.pickDirectory(), /请先点击选择按钮/u)
  await assert.rejects(idle.exposed.lwbNativePicker.pickFile('image'), /请先点击选择按钮/u)
  assert.deepEqual(idle.invocations, [], 'a page without user activation cannot open a chooser')

  // A future Chromium that stops exposing activation must not make the bridge inert.
  const legacy = runPreload(source, { href: APP_FRAME, mainFrame: true, active: undefined })
  await legacy.exposed.lwbNativePicker.pickDirectory()
  assert.deepEqual(legacy.invocations, [[NATIVE_PICKER_IPC.directory]])
})

/** Evaluate the preload source in a fresh sandbox with only the Electron surface it uses. */
function runPreload(source, { href, mainFrame, active = true }) {
  const exposed = {}
  const invocations = []
  const window = { top: null }
  window.top = window
  window.location = new URL(href)
  const context = {
    window,
    navigator: active === undefined ? {} : { userActivation: { isActive: active } },
    process: { isMainFrame: mainFrame },
    URL,
    require(id) {
      assert.equal(id, 'electron')
      return {
        contextBridge: {
          exposeInMainWorld(name, value) {
            exposed[name] = value
            window[name] = value
          },
        },
        ipcRenderer: {
          invoke(...args) {
            invocations.push(args)
            return Promise.resolve(null)
          },
        },
      }
    },
  }
  vm.runInNewContext(source, context, { filename: 'native-picker-preload.cjs' })
  return { exposed, invocations }
}