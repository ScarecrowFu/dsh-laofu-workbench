import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'
import {
  NATIVE_PICKER_IPC,
  installNativePicker,
  installNativePickerForApp,
  isNativeAppUrl,
} from './native-picker.mjs'

const APP_FRAME = 'dsh-app://app/index.html#/workbench'

function deferred() {
  let resolve
  let reject
  const promise = new Promise((resolvePromise, rejectPromise) => {
    resolve = resolvePromise
    reject = rejectPromise
  })
  return { promise, resolve, reject }
}

function fakeWindow() {
  const mainFrame = { url: APP_FRAME }
  const webContents = { mainFrame }
  const calls = { show: 0, focus: 0, restore: 0 }
  const window = {
    webContents,
    destroyed: false,
    isDestroyed() { return this.destroyed },
    isMinimized() { return false },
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

function eventFor(owner) {
  return { sender: owner.webContents, senderFrame: owner.mainFrame }
}

function pickerFor(owner, { dialog, activate } = {}) {
  const ipcMain = fakeIpc()
  const picker = installNativePicker({
    ipcMain,
    dialog: dialog ?? { showOpenDialog: () => Promise.resolve({ canceled: false, filePaths: ['/tmp/chosen'] }) },
    windowFor: event => event.sender === owner.webContents ? owner.window : undefined,
    ...(activate === undefined ? {} : { activate }),
  })
  return { ipcMain, picker }
}

async function settle() {
  await Promise.resolve()
  await new Promise(resolve => setImmediate(resolve))
}

test('an identical repeated request shares the one pending dialog and its result', async t => {
  const owner = fakeWindow()
  const gate = deferred()
  let opened = 0
  const { ipcMain, picker } = pickerFor(owner, {
    dialog: {
      showOpenDialog() {
        opened += 1
        return gate.promise
      },
    },
  })
  t.after(() => picker.dispose())

  const first = ipcMain.invoke(NATIVE_PICKER_IPC.directory, eventFor(owner))
  const second = ipcMain.invoke(NATIVE_PICKER_IPC.directory, eventFor(owner))
  assert.equal(opened, 1, 'a repeated click reuses the dialog already on screen')
  gate.resolve({ canceled: false, filePaths: ['/tmp/projects'] })
  assert.equal(await first, '/tmp/projects')
  assert.equal(await second, '/tmp/projects')
})

test('a different concurrent request is refused instead of receiving another pick', async t => {
  const owner = fakeWindow()
  const gate = deferred()
  let opened = 0
  let activated = 0
  const { ipcMain, picker } = pickerFor(owner, {
    activate: () => { activated += 1 },
    dialog: {
      showOpenDialog() {
        opened += 1
        return gate.promise
      },
    },
  })
  t.after(() => picker.dispose())

  const video = ipcMain.invoke(NATIVE_PICKER_IPC.file, eventFor(owner), 'video')
  await assert.rejects(ipcMain.invoke(NATIVE_PICKER_IPC.file, eventFor(owner), 'image'),
    /另一个本机选择器正在打开/u)
  await assert.rejects(ipcMain.invoke(NATIVE_PICKER_IPC.directory, eventFor(owner)),
    /另一个本机选择器正在打开/u)
  assert.equal(opened, 1)
  assert.equal(activated, 1, 'a refused request does not raise the window again')
  gate.resolve({ canceled: false, filePaths: ['/tmp/clip.mp4'] })
  assert.equal(await video, '/tmp/clip.mp4')
})

test('the app is brought forward before the dialog is attached to the window', async t => {
  const owner = fakeWindow()
  const order = []
  const { ipcMain, picker } = pickerFor(owner, {
    activate: () => order.push('activate'),
    dialog: {
      showOpenDialog() {
        order.push('dialog')
        return Promise.resolve({ canceled: false, filePaths: ['/tmp/chosen'] })
      },
    },
  })
  t.after(() => picker.dispose())

  assert.equal(await ipcMain.invoke(NATIVE_PICKER_IPC.directory, eventFor(owner)), '/tmp/chosen')
  assert.deepEqual(order, ['activate', 'dialog'])
  assert.equal(owner.calls.show, 1)
  assert.equal(owner.calls.focus, 1)
})

test('a port, a detached frame and dead contents are not the app document', async t => {
  assert.equal(isNativeAppUrl('dsh-app://app:1234/'), false)

  const detached = fakeWindow()
  detached.mainFrame.detached = true
  const detachedPicker = pickerFor(detached)
  t.after(() => detachedPicker.picker.dispose())
  await assert.rejects(detachedPicker.ipcMain.invoke(NATIVE_PICKER_IPC.directory, eventFor(detached)),
    /只对本机桌面主应用窗口开放/u)

  const dead = fakeWindow()
  dead.webContents.isDestroyed = () => true
  const deadPicker = pickerFor(dead)
  t.after(() => deadPicker.picker.dispose())
  await assert.rejects(deadPicker.ipcMain.invoke(NATIVE_PICKER_IPC.directory, eventFor(dead)),
    /只对本机桌面主应用窗口开放/u)
})

test('the picker is ready before the entry is imported and the preload waits for ready', async t => {
  const ready = deferred()
  const order = []
  const ipcMain = fakeIpc()
  const owner = fakeWindow()
  const picker = installNativePickerForApp({
    app: { whenReady: () => ready.promise },
    ipcMain,
    dialog: { showOpenDialog: () => Promise.resolve({ canceled: true, filePaths: [] }) },
    windowFor: event => event.sender === owner.webContents ? owner.window : undefined,
    registerPreload() { order.push('preload') },
  })
  t.after(() => picker.dispose())

  assert.equal(ipcMain.handlers.size, 2, 'IPC exists before the app is ready')
  assert.deepEqual(order, [], 'the session preload is not touched before ready')

  // This is the official entry's own ready callback, registered after the
  // picker: it is what creates the first window.
  ready.promise.then(() => { order.push('entry-window') })
  ready.resolve()
  await settle()
  assert.deepEqual(order, ['preload', 'entry-window'])
})

test('a preload failure is reported instead of becoming an unhandled rejection', async t => {
  const ready = deferred()
  const errors = []
  const owner = fakeWindow()
  const picker = installNativePickerForApp({
    app: { whenReady: () => ready.promise },
    ipcMain: fakeIpc(),
    dialog: { showOpenDialog: () => Promise.resolve({ canceled: true, filePaths: [] }) },
    windowFor: event => event.sender === owner.webContents ? owner.window : undefined,
    registerPreload() { throw new Error('session unavailable') },
    onError(error) { errors.push(error) },
  })
  t.after(() => picker.dispose())

  ready.resolve()
  await settle()
  assert.equal(errors.length, 1)
  assert.match(errors[0].message, /session unavailable/u)
})

test('bootstrap installs the picker before importing the official entry and never awaits ready', async () => {
  const source = await readFile(new URL('./bootstrap.mjs', import.meta.url), 'utf8')
  assert.doesNotMatch(source, /await\s+app\.whenReady\s*\(/u,
    'awaiting ready before the official import moves its privileged scheme registration past ready')
  assert.doesNotMatch(source, /async\s+function\s+installNativeSelection/u,
    'the picker installation itself must not be awaited')

  // The last occurrence is the call; the declaration appears earlier.
  const selectionAt = source.lastIndexOf('installNativeSelection()')
  const policyAt = source.indexOf('installLwbEntryPolicy(')
  const importAt = source.indexOf("await import('./lib/main.js')")
  assert.ok(selectionAt >= 0, 'bootstrap calls installNativeSelection()')
  assert.ok(policyAt > selectionAt, 'the entry policy is loaded after the picker is queued')
  assert.ok(importAt > policyAt, 'the official entry is imported after the picker is queued')
  assert.match(source, /installNativePickerForApp\s*\(/u)
  assert.match(source, /registerPreloadScript\s*\(/u)
})