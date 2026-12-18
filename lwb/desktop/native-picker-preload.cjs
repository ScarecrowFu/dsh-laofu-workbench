/**
 * Renderer half of the LWB native-selection bridge.
 *
 * This runs in every frame of the Electron session it is registered on, so its
 * exposure is deliberately conditional: only the local application's top-level
 * document gets `window.lwbNativePicker`. A remote page, the welcome window,
 * an overlay, a webview guest and a subframe get nothing to call.
 *
 * The API returns paths only. It cannot read, list or write anything; the
 * dialog is the consent step, and the main process rejects any caller that is
 * not this window's main frame.
 */
'use strict'

const { contextBridge, ipcRenderer } = require('electron')

const DIRECTORY_CHANNEL = 'lwb-native-picker:directory'
const FILE_CHANNEL = 'lwb-native-picker:file'
const FILE_KINDS = ['video', 'image']

function isMainApplicationFrame() {
  if (process.isMainFrame === false) return false
  if (typeof window === 'undefined' || window.top !== window) return false
  try {
    const url = new URL(window.location.href)
    return url.protocol === 'dsh-app:' && url.hostname === 'app' && url.port === ''
      && url.username === '' && url.password === ''
  } catch {
    return false
  }
}

/**
 * A chooser is opened because the user asked for one, not because a page
 * decided to. Chromium reports the transient activation a click or key press
 * grants; a timer, a load handler or a pack's background refresh does not have
 * it, and gets a rejection instead of a dialog.
 */
function userInitiated() {
  try {
    const activation = navigator.userActivation
    // Chromium exposes this in every current Electron; a future build that
    // stops exposing it falls back to the main process's sender checks rather
    // than making every picker button inert.
    if (!activation || typeof activation.isActive !== 'boolean') return true
    return activation.isActive === true
  } catch {
    return false
  }
}

function requireUserInitiation() {
  return Promise.reject(new Error('请先点击选择按钮，再打开本机文件选择器。'))
}

if (isMainApplicationFrame()) {
  // Object.freeze keeps the bridge a value, not a mutable hook other page code
  // can replace with something broader.
  contextBridge.exposeInMainWorld('lwbNativePicker', Object.freeze({
    protocolVersion: 1,
    pickDirectory: () => userInitiated() ? ipcRenderer.invoke(DIRECTORY_CHANNEL) : requireUserInitiation(),
    pickFile: kind => {
      if (!FILE_KINDS.includes(kind)) return Promise.reject(new Error('只支持选择视频或图片。'))
      if (!userInitiated()) return requireUserInitiation()
      return ipcRenderer.invoke(FILE_CHANNEL, kind)
    },
  }))
}