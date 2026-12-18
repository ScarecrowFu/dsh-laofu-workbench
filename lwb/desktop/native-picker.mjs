/**
 * The desktop's narrow native-selection seam.
 *
 * Packs may ask the local application window to open the operating system's
 * file or directory chooser. The result is one path the user just picked — not
 * a filesystem API: nothing here reads, lists, writes or watches a path, and
 * the renderer never supplies a starting directory, filters or default name.
 *
 * Only the local application document (`dsh-app://app/…`) may call these
 * channels. A remote browser preview, an iframe, a shell overlay and a second
 * renderer are all rejected before a dialog is opened. A window has one pending
 * dialog at a time: repeating the same request reuses it, while a different
 * request is refused rather than receiving a path meant for something else.
 *
 * The directory channel is intentionally usable without a file kind so later
 * features (a historical index, for example) can ask for just a directory and
 * receive just a path.
 */
/** IPC names shared with `lwb-native-picker-preload.cjs`. */
export const NATIVE_PICKER_IPC = Object.freeze({
  directory: 'lwb-native-picker:directory',
  file: 'lwb-native-picker:file',
})

/** The only document allowed to use the bridge. */
export const NATIVE_APP_ORIGIN = 'dsh-app://app/'

/** The preload registration id; a second install must fail rather than shadow it. */
export const NATIVE_PICKER_PRELOAD_ID = 'lwb-native-picker'

/**
 * The file kinds the UI can ask for. Narrow on purpose: a pack cannot use this
 * channel as a general "pick anything" primitive, and the renderer cannot
 * choose the dialog's filters.
 */
export const NATIVE_FILE_KINDS = Object.freeze({
  video: Object.freeze({ label: '视频', extensions: Object.freeze(['mp4', 'mov', 'm4v', 'mkv', 'webm']) }),
  image: Object.freeze({ label: '图片', extensions: Object.freeze(['png', 'jpg', 'jpeg', 'webp']) }),
})

/**
 * Whether a URL is the local application document.
 * @param {string} value - a frame URL.
 * @returns {boolean} true only for `dsh-app://app/…` without credentials or a port.
 */
export function isNativeAppUrl(value) {
  try {
    const url = new URL(String(value || ''))
    return url.protocol === 'dsh-app:' && url.hostname === 'app' && url.port === ''
      && url.username === '' && url.password === ''
  } catch {
    return false
  }
}

/**
 * Whether an IPC event came from the local application's top-level document.
 * @param {object} event - Electron `IpcMainInvokeEvent`.
 * @param {object} window - the owning `BrowserWindow`.
 * @returns {boolean} true when this is the window's live main frame on the app URL.
 */
export function isTrustedPickerSender(event, window) {
  if (!event || !window) return false
  if (typeof window.isDestroyed === 'function' && window.isDestroyed()) return false
  const contents = window.webContents
  if (!contents || event.sender !== contents) return false
  if (typeof contents.isDestroyed === 'function' && contents.isDestroyed()) return false
  const frame = event.senderFrame
  if (!frame || frame !== contents.mainFrame) return false
  // A frame that was detached after the renderer sent the message must not make
  // its in-flight request look like it still belongs to this window.
  if (frame.detached === true) return false
  return isNativeAppUrl(frame.url)
}

/**
 * Install the two picker handlers.
 *
 * `windowFor(event)` must return the `BrowserWindow` that owns the sender, or
 * `undefined`. That lookup belongs to the host entry: this module deliberately
 * does not import Electron so the security checks can be tested without one.
 *
 * `activate` is the host's app-level foreground step. Focusing a window does
 * not bring a background application forward on its own, so without it a
 * chooser can open behind whatever the user was actually looking at.
 *
 * Concurrent calls on one window are not all entitled to the same answer. An
 * identical request (the same channel and file kind) is a repeated click on the
 * same control and shares the pending dialog. A different request is a second
 * intent: it is refused instead of receiving a path the user picked for someone
 * else.
 *
 * @param {object} options
 * @param {{ handle: Function, removeHandler: Function }} options.ipcMain - Electron IPC registry.
 * @param {{ showOpenDialog: Function }} options.dialog - Electron dialog module.
 * @param {(event: object) => object | undefined} options.windowFor - owner lookup.
 * @param {() => void} [options.activate] - app-level foreground step.
 * @returns {{ dispose: () => void }} disposer, useful for a later reload.
 */
export function installNativePicker({ ipcMain, dialog, windowFor, activate }) {
  if (!ipcMain || typeof ipcMain.handle !== 'function' || typeof ipcMain.removeHandler !== 'function') {
    throw new TypeError('installNativePicker needs ipcMain.handle/removeHandler.')
  }
  if (!dialog || typeof dialog.showOpenDialog !== 'function') {
    throw new TypeError('installNativePicker needs dialog.showOpenDialog.')
  }
  if (typeof windowFor !== 'function') throw new TypeError('installNativePicker needs a windowFor(event) lookup.')
  if (activate !== undefined && typeof activate !== 'function') throw new TypeError('installNativePicker activate must be a function.')

  /** One pending dialog per window, with the request it is answering. */
  const pending = new WeakMap()

  const open = (window, key, options) => {
    const existing = pending.get(window)
    if (existing !== undefined) {
      if (existing.key === key) return existing.result
      throw new Error('另一个本机选择器正在打开，请先完成当前选择。')
    }
    if (typeof window.isDestroyed === 'function' && window.isDestroyed()) {
      throw new Error('原生选择器只对本机桌面主应用窗口开放。')
    }
    // The window may be minimized, hidden behind another app, or belong to a
    // background application. Restore and raise both the window and the app
    // before the dialog is attached to it.
    if (typeof activate === 'function') activate()
    if (typeof window.isMinimized === 'function' && window.isMinimized()) window.restore()
    if (typeof window.show === 'function') window.show()
    if (typeof window.focus === 'function') window.focus()
    const result = Promise.resolve(dialog.showOpenDialog(window, options))
      .then(selection => {
        if (window.isDestroyed() || selection?.canceled) return null
        const path = Array.isArray(selection?.filePaths) ? selection.filePaths[0] : undefined
        return typeof path === 'string' && path.trim() !== '' ? path : null
      })
      .finally(() => { pending.delete(window) })
    pending.set(window, { key, result })
    return result
  }

  const register = (channel, requestFor) => {
    ipcMain.handle(channel, async (event, argument) => {
      const window = windowFor(event)
      if (!isTrustedPickerSender(event, window)) {
        throw new Error('原生选择器只对本机桌面主应用窗口开放。')
      }
      // The request is validated before the pending check: an unknown kind is
      // refused on its own terms even while another chooser is open.
      const request = requestFor(argument)
      return open(window, request.key, request.options)
    })
  }

  register(NATIVE_PICKER_IPC.directory, () => ({
    key: 'directory',
    options: { properties: ['openDirectory'] },
  }))
  register(NATIVE_PICKER_IPC.file, kind => {
    const value = String(kind)
    const spec = NATIVE_FILE_KINDS[value]
    if (!spec) throw new Error('只支持选择视频或图片。')
    return {
      key: `file:${value}`,
      options: {
        properties: ['openFile'],
        filters: [{ name: spec.label, extensions: [...spec.extensions] }],
      },
    }
  })

  return {
    dispose() {
      ipcMain.removeHandler(NATIVE_PICKER_IPC.directory)
      ipcMain.removeHandler(NATIVE_PICKER_IPC.file)
    },
  }
}

/**
 * Install the picker without ever waiting for the application to be ready.
 *
 * The official Desktop entry registers a privileged scheme at module top level;
 * Electron requires that call before `ready`, so the host must be able to import
 * the entry immediately. Awaiting `app.whenReady()` here would delay that import
 * until after ready.
 *
 * The preload is a different matter: it belongs to a session and can only be
 * registered once the app is ready, but it must precede the first window. The
 * ready continuation below is therefore registered at once — before the host
 * imports the official entry — so it runs ahead of the entry's own ready
 * callback, which is what creates the first window.
 *
 * @param {object} options
 * @param {{ whenReady: Function }} options.app - Electron app.
 * @param {object} options.ipcMain - Electron IPC registry.
 * @param {object} options.dialog - Electron dialog module.
 * @param {(event: object) => object | undefined} options.windowFor - owner lookup.
 * @param {() => void} [options.activate] - app-level foreground step.
 * @param {() => void} options.registerPreload - registers the preload on the app session.
 * @param {(error: unknown) => void} [options.onError] - reports a preload failure.
 * @returns {{ dispose: () => void }} the picker disposer.
 */
export function installNativePickerForApp({ app, ipcMain, dialog, windowFor, activate, registerPreload, onError }) {
  if (!app || typeof app.whenReady !== 'function') throw new TypeError('installNativePickerForApp needs app.whenReady.')
  if (typeof registerPreload !== 'function') throw new TypeError('installNativePickerForApp needs registerPreload.')
  const picker = installNativePicker({ ipcMain, dialog, windowFor, activate })
  app.whenReady().then(registerPreload).catch(error => {
    if (typeof onError === 'function') {
      onError(error)
      return
    }
    console.error('lwb desktop: the native picker preload could not be registered.', error)
  })
  return picker
}