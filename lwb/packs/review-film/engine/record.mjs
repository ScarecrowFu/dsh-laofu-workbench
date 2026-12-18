/**
 * Automated page recording: a local review demo → an mp4 this episode can use.
 *
 * The smallest honest vertical slice for "自动录屏" is a real recording of a
 * local page's viewport: launch a throwaway headless Chrome on an isolated
 * profile, open the loopback URL, take every paint Chrome delivers through
 * `Page.startScreencast` (timestamped JPEG frames) and map them onto a
 * constant-fps picture that ffmpeg encodes into an H.264 mp4. It reuses the
 * host's browser discovery (the gateway passes `scope.browser.status()`'s
 * Chromium), ffmpeg, and the same media probe / checksum machinery as every
 * uploaded asset.
 *
 * What it is not: it does not capture the desktop, other windows, the browser
 * chrome, system audio or a microphone, and it does not share the user's
 * cookies. Pages that need a login will record the login screen. Those limits
 * are deliberately visible in the record (`mode: 'cdp-viewport'`) instead of
 * being sold as a full screen recorder.
 *
 * Every URL is restricted to loopback. There is no external network access by
 * design: a typo or a pasted remote URL is rejected before Chrome is started.
 * The CDP client is Node's built-in global WebSocket (Node >= 22), so the pack
 * still ships no runtime dependency of its own.
 */

import { execFile, spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { existsSync } from 'node:fs'
import { copyFile, mkdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { writeJsonAtomic } from '../../../pack-sdk/store.mjs'
import { probeMedia, sha256File } from './assets.mjs'

const execFileAsync = promisify(execFile)

export class RecordingError extends Error {
  constructor(message, code = 'RECORD') {
    super(message)
    this.name = 'RecordingError'
    this.code = code
  }
}

/** Hard bounds for one recording. Small enough to stay cheap, large enough for a demo chapter. */
export const RECORD_LIMITS = Object.freeze({
  minSeconds: 2,
  maxSeconds: 120,
  defaultSeconds: 8,
  minFps: 5,
  maxFps: 30,
  defaultFps: 10,
  minWidth: 640,
  maxWidth: 1920,
  minHeight: 360,
  maxHeight: 1080,
  defaultWidth: 1280,
  defaultHeight: 720,
  maxRecordings: 60,
})

const CHROME_START_TIMEOUT_MS = 20_000
const NAVIGATE_TIMEOUT_MS = 30_000
const SOCKET_OPEN_TIMEOUT_MS = 10_000
const SETTLE_MS = 350

function cancelled() {
  return new RecordingError('自动录屏已取消，没有登记素材。', 'RECORD_CANCELLED')
}

function abortableDelay(ms, signal) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(cancelled())
      return
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort)
      resolve()
    }, ms)
    const onAbort = () => {
      clearTimeout(timer)
      reject(cancelled())
    }
    signal?.addEventListener('abort', onAbort, { once: true })
  })
}

function numberOr(value, fallback) {
  if (value === undefined || value === null || value === '') return fallback
  return Number(value)
}

/**
 * A loopback hostname only: 127.0.0.0/8, localhost, *.localhost or ::1.
 * This is the whole network boundary of automatic recording.
 */
export function isLoopbackHostname(hostname) {
  const host = String(hostname ?? '').trim().toLowerCase().replace(/^\[|\]$/gu, '')
  if (host === 'localhost' || host === '::1' || host === '0:0:0:0:0:0:0:1' || host.endsWith('.localhost')) return true
  return /^127(?:\.\d{1,3}){3}$/u.test(host) && host.split('.').every((part) => Number(part) <= 255)
}

/**
 * Validate one recording request and apply the documented defaults.
 * Throws a `RecordingError` with a user-readable message before any browser runs.
 */
export function normalizeRecordingRequest(input = {}) {
  const rawUrl = typeof input?.url === 'string' ? input.url.trim() : ''
  if (!rawUrl) throw new RecordingError('请填写本机页面地址，例如 http://127.0.0.1:5173/demo。', 'RECORD_URL')
  if (rawUrl.length > 2000) throw new RecordingError('页面地址太长。', 'RECORD_URL')
  let parsed
  try {
    parsed = new URL(rawUrl)
  } catch {
    throw new RecordingError('页面地址不是有效的 URL（需要 http:// 或 https://）。', 'RECORD_URL')
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new RecordingError('自动录屏只支持 http:// 或 https:// 的本机页面。', 'RECORD_URL')
  }
  if (parsed.username || parsed.password) {
    throw new RecordingError('页面地址里不要带账号或密码。', 'RECORD_URL')
  }
  if (!isLoopbackHostname(parsed.hostname)) {
    throw new RecordingError('自动录屏只录制本机页面（127.0.0.1 / localhost），不会访问外部站点。', 'RECORD_URL')
  }

  const seconds = numberOr(input.seconds, RECORD_LIMITS.defaultSeconds)
  if (!Number.isFinite(seconds) || seconds < RECORD_LIMITS.minSeconds || seconds > RECORD_LIMITS.maxSeconds) {
    throw new RecordingError(`录制时长需要在 ${RECORD_LIMITS.minSeconds}–${RECORD_LIMITS.maxSeconds} 秒之间。`, 'RECORD_INPUT')
  }
  const fps = numberOr(input.fps, RECORD_LIMITS.defaultFps)
  if (!Number.isInteger(fps) || fps < RECORD_LIMITS.minFps || fps > RECORD_LIMITS.maxFps) {
    throw new RecordingError(`帧率需要是 ${RECORD_LIMITS.minFps}–${RECORD_LIMITS.maxFps} 之间的整数。`, 'RECORD_INPUT')
  }
  const width = numberOr(input.width, RECORD_LIMITS.defaultWidth)
  const height = numberOr(input.height, RECORD_LIMITS.defaultHeight)
  if (!Number.isInteger(width) || width < RECORD_LIMITS.minWidth || width > RECORD_LIMITS.maxWidth
    || !Number.isInteger(height) || height < RECORD_LIMITS.minHeight || height > RECORD_LIMITS.maxHeight) {
    throw new RecordingError(`录制画幅需要在 ${RECORD_LIMITS.minWidth}×${RECORD_LIMITS.minHeight} 到 ${RECORD_LIMITS.maxWidth}×${RECORD_LIMITS.maxHeight} 之间。`, 'RECORD_INPUT')
  }
  if (width % 2 !== 0 || height % 2 !== 0) {
    throw new RecordingError('录制画幅的宽高需要是偶数（编码器要求）。', 'RECORD_INPUT')
  }
  const title = typeof input.title === 'string' ? input.title.trim().slice(0, 60) : ''
  return { url: parsed.href, seconds: Math.round(seconds * 10) / 10, fps, width, height, title }
}

/** Candidate Chrome/Chromium executables for the platforms the product ships on. */
export function chromeCandidates({ env = process.env, platform = process.platform, home = homedir() } = {}) {
  const explicit = typeof env.LWB_CHROME_PATH === 'string' ? env.LWB_CHROME_PATH.trim() : ''
  // An explicit path is the whole answer: a typo should be a clear "not found",
  // never a silent switch to whatever browser happens to be installed.
  if (explicit) return [explicit]
  const list = []
  if (platform === 'darwin') {
    for (const root of ['/Applications', join(home, 'Applications')]) {
      list.push(join(root, 'Google Chrome.app', 'Contents', 'MacOS', 'Google Chrome'))
      list.push(join(root, 'Microsoft Edge.app', 'Contents', 'MacOS', 'Microsoft Edge'))
      list.push(join(root, 'Chromium.app', 'Contents', 'MacOS', 'Chromium'))
    }
    return list
  }
  if (platform === 'win32') {
    const roots = [env.ProgramFiles, env['ProgramFiles(x86)'], env.LOCALAPPDATA].filter(Boolean)
    for (const root of roots) {
      list.push(join(root, 'Google', 'Chrome', 'Application', 'chrome.exe'))
      list.push(join(root, 'Microsoft', 'Edge', 'Application', 'msedge.exe'))
    }
    return list
  }
  list.push('/usr/bin/google-chrome', '/usr/bin/google-chrome-stable', '/usr/bin/chromium', '/usr/bin/chromium-browser', '/usr/bin/microsoft-edge')
  return list
}

/** The first installed Chrome/Chromium, or null. */
export function findChromeExecutable(options = {}) {
  return chromeCandidates(options).find((path) => path && existsSync(path)) || null
}

/** Read the episode's recording ledger; a missing or corrupt file is an empty ledger. */
export async function readRecordings(episodeDir) {
  try {
    const value = JSON.parse(await readFile(join(episodeDir, 'recordings.json'), 'utf8'))
    return Array.isArray(value) ? value.filter((item) => item && typeof item === 'object') : []
  } catch {
    return []
  }
}

/** Append one recording record, newest first, capped. */
export async function appendRecording(episodeDir, record) {
  const previous = await readRecordings(episodeDir)
  const next = [record, ...previous.filter((item) => item.id !== record.id)].slice(0, RECORD_LIMITS.maxRecordings)
  await writeJsonAtomic(join(episodeDir, 'recordings.json'), next)
  return next
}

/* ------------------------------------------------------------------ CDP glue */

class CdpSocket {
  constructor(ws, signal) {
    this.ws = ws
    this.nextId = 0
    this.pending = new Map()
    this.listeners = new Map()
    this.failure = null
    ws.addEventListener('message', (event) => this.#message(event))
    ws.addEventListener('close', () => this.#fail(new RecordingError('浏览器调试连接已断开。', 'RECORD_BROWSER')))
    ws.addEventListener('error', () => this.#fail(new RecordingError('浏览器调试连接出错。', 'RECORD_BROWSER')))
    signal?.addEventListener('abort', () => this.#fail(cancelled()), { once: true })
  }

  #message(event) {
    let message
    try { message = JSON.parse(String(event.data)) } catch { return }
    if (message.id !== undefined) {
      const waiter = this.pending.get(message.id)
      if (!waiter) return
      this.pending.delete(message.id)
      if (message.error) waiter.reject(new RecordingError(`浏览器命令失败：${message.error.message ?? message.error.code ?? '未知错误'}`, 'RECORD_BROWSER'))
      else waiter.resolve(message.result ?? {})
      return
    }
    for (const listener of [...(this.listeners.get(message.method) ?? [])]) listener(message.params ?? {})
  }

  #fail(error) {
    if (this.failure) return
    this.failure = error
    for (const waiter of this.pending.values()) waiter.reject(error)
    this.pending.clear()
    try { this.ws.close() } catch { /* already closed */ }
  }

  send(method, params = {}) {
    if (this.failure) return Promise.reject(this.failure)
    return new Promise((resolve, reject) => {
      const id = ++this.nextId
      this.pending.set(id, { resolve, reject })
      try {
        this.ws.send(JSON.stringify({ id, method, params }))
      } catch (error) {
        this.pending.delete(id)
        reject(new RecordingError(`无法发送浏览器命令：${error?.message ?? error}`, 'RECORD_BROWSER'))
      }
    })
  }

  /** Subscribe to one CDP event; returns the unsubscribe function. */
  on(method, listener) {
    const set = this.listeners.get(method) ?? new Set()
    set.add(listener)
    this.listeners.set(method, set)
    return () => set.delete(listener)
  }

  /** Resolve on one CDP event; used for `Page.loadEventFired`. */
  waitFor(method, { timeout = NAVIGATE_TIMEOUT_MS, signal } = {}) {
    return new Promise((resolve, reject) => {
      const cleanup = () => {
        clearTimeout(timer)
        off()
        signal?.removeEventListener('abort', onAbort)
      }
      const handler = () => {
        cleanup()
        resolve()
      }
      const onAbort = () => { cleanup(); reject(cancelled()) }
      const timer = setTimeout(() => {
        cleanup()
        reject(new RecordingError(`页面在 ${Math.round(timeout / 1000)} 秒内没有加载完成。`, 'RECORD_NAVIGATE'))
      }, timeout)
      const off = this.on(method, handler)
      signal?.addEventListener('abort', onAbort, { once: true })
    })
  }

  close() {
    try { this.ws.close() } catch { /* already closed */ }
    for (const waiter of this.pending.values()) waiter.reject(new RecordingError('录制已结束。', 'RECORD_CLOSED'))
    this.pending.clear()
  }
}

async function openCdpSocket(wsUrl, signal) {
  const ws = new WebSocket(wsUrl)
  await new Promise((resolve, reject) => {
    let settled = false
    const finish = (error) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      signal?.removeEventListener('abort', onAbort)
      if (error) {
        try { ws.close() } catch { /* noop */ }
        reject(error)
      } else {
        resolve()
      }
    }
    const timer = setTimeout(() => finish(new RecordingError('连接浏览器调试端口超时。', 'RECORD_BROWSER_TIMEOUT')), SOCKET_OPEN_TIMEOUT_MS)
    const onAbort = () => finish(cancelled())
    signal?.addEventListener('abort', onAbort, { once: true })
    ws.addEventListener('open', () => finish(null))
    ws.addEventListener('error', () => finish(new RecordingError('无法连接浏览器调试端口。', 'RECORD_BROWSER')))
  })
  return new CdpSocket(ws, signal)
}

async function fetchJson(url, { signal, method = 'GET', timeout = 10_000 } = {}) {
  let response
  try {
    response = await fetch(url, {
      method,
      signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(timeout)]) : AbortSignal.timeout(timeout),
    })
  } catch (error) {
    if (signal?.aborted) throw cancelled()
    throw new RecordingError(`连接浏览器调试端口失败：${error?.message ?? error}`, 'RECORD_BROWSER')
  }
  if (!response.ok) throw new RecordingError(`浏览器调试端口返回 ${response.status}。`, 'RECORD_BROWSER')
  try {
    return await response.json()
  } catch {
    throw new RecordingError('浏览器调试端口返回了无法解析的内容。', 'RECORD_BROWSER')
  }
}

async function waitForDebugPort(profileDir, child, state, signal) {
  const deadline = Date.now() + CHROME_START_TIMEOUT_MS
  while (Date.now() < deadline) {
    if (signal?.aborted) throw cancelled()
    if (state.spawnError) throw new RecordingError(`无法启动 Chrome：${state.spawnError.message ?? state.spawnError}`, 'RECORD_NO_BROWSER')
    if (child.exitCode !== null || child.signalCode) {
      throw new RecordingError(`Chrome 启动后立即退出（${child.exitCode ?? child.signalCode}）${state.stderr ? `：${state.stderr.slice(-240)}` : ''}`, 'RECORD_BROWSER')
    }
    try {
      const text = await readFile(join(profileDir, 'DevToolsActivePort'), 'utf8')
      const port = Number(text.split('\n')[0])
      if (Number.isInteger(port) && port > 0) return port
    } catch { /* not written yet */ }
    await abortableDelay(100, signal)
  }
  throw new RecordingError(`Chrome 没有在 ${CHROME_START_TIMEOUT_MS / 1000} 秒内打开调试端口。`, 'RECORD_BROWSER_TIMEOUT')
}

function stopChrome(child, { graceMs = 2_000 } = {}) {
  return new Promise((resolve) => {
    if (!child || child.exitCode !== null || child.signalCode !== null) {
      resolve()
      return
    }
    let done = false
    const finish = () => {
      if (done) return
      done = true
      clearTimeout(timer)
      resolve()
    }
    child.once('exit', finish)
    const timer = setTimeout(() => {
      try { child.kill('SIGKILL') } catch { /* already gone */ }
      finish()
    }, graceMs)
    try { child.kill('SIGTERM') } catch { finish() }
  })
}

function chromeArgs({ profileDir, width, height }) {
  return [
    '--headless=new',
    '--remote-debugging-port=0',
    `--user-data-dir=${profileDir}`,
    '--no-first-run',
    '--no-default-browser-check',
    '--disable-background-networking',
    '--disable-component-update',
    '--disable-sync',
    '--disable-extensions',
    '--disable-default-apps',
    '--mute-audio',
    '--hide-scrollbars',
    '--force-device-scale-factor=1',
    `--window-size=${width},${height}`,
    'about:blank',
  ]
}

/**
 * Record one loopback page's viewport to `workDir/recording.mp4`.
 *
 * @param options.url - loopback http(s) URL.
 * @param options.seconds - capture window in seconds (2–120).
 * @param options.fps - capture cadence (5–30, default 10).
 * @param options.width / options.height - viewport (even, 640×360 … 1920×1080).
 * @param options.workDir - a dedicated directory the caller owns; cleaned on failure.
 * @param options.chromePath - Chrome/Chromium executable. Callers pass the host's
 *   `scope.browser.status()` result; LWB_CHROME_PATH and local discovery back it up.
 * @param options.signal - abort → browser is killed, temp files removed, `RECORD_CANCELLED`.
 * @param options.onProgress - `{ phase, frame, total }` updates while capturing.
 * @returns `{ id, mode, file, url, title, width, height, fps, frames, requestedSeconds,
 *   duration, bytes, sha256, browser, startedAt, endedAt }`
 */
export async function recordPage(options = {}) {
  const spec = normalizeRecordingRequest(options)
  const signal = options.signal
  const chromePath = options.chromePath || findChromeExecutable()
  if (!chromePath) {
    throw new RecordingError('没有找到可用于自动录屏的 Chrome/Chromium。请安装 Chrome，或用 LWB_CHROME_PATH 指定可执行文件。', 'RECORD_NO_BROWSER')
  }
  const workDir = options.workDir
  if (!workDir) throw new RecordingError('缺少录屏工作目录。', 'RECORD_INPUT')
  const framesDir = join(workDir, 'frames')
  const profileDir = join(workDir, 'profile')
  const outPath = join(workDir, 'recording.mp4')
  const state = { stderr: '', spawnError: null }
  let child = null
  let socket = null
  let startedAt = ''
  let endedAt = ''
  let browser = ''
  const totalFrames = Math.max(1, Math.round(spec.seconds * spec.fps))

  try {
    await mkdir(framesDir, { recursive: true, mode: 0o700 })
    await mkdir(profileDir, { recursive: true, mode: 0o700 })
    if (signal?.aborted) throw cancelled()

    startedAt = new Date().toISOString()
    child = spawn(chromePath, chromeArgs({ profileDir, width: spec.width, height: spec.height }), {
      stdio: ['ignore', 'ignore', 'pipe'],
      windowsHide: true,
    })
    child.stderr.on('data', (chunk) => {
      if (state.stderr.length < 16_000) state.stderr += String(chunk)
    })
    child.once('error', (error) => { state.spawnError = error })
    const abortKill = () => { try { child?.kill('SIGKILL') } catch { /* noop */ } }
    signal?.addEventListener('abort', abortKill, { once: true })

    const debugPort = await waitForDebugPort(profileDir, child, state, signal)
    const version = await fetchJson(`http://127.0.0.1:${debugPort}/json/version`, { signal })
    browser = String(version.Browser ?? '').slice(0, 80)
    const target = await fetchJson(`http://127.0.0.1:${debugPort}/json/new?about:blank`, { method: 'PUT', signal })
    if (!target.webSocketDebuggerUrl) throw new RecordingError('浏览器没有返回可用的调试连接。', 'RECORD_BROWSER')
    socket = await openCdpSocket(target.webSocketDebuggerUrl, signal)

    await socket.send('Page.enable')
    await socket.send('Runtime.enable')
    await socket.send('Emulation.setDeviceMetricsOverride', {
      width: spec.width, height: spec.height, deviceScaleFactor: 1, mobile: false,
    })
    const loaded = socket.waitFor('Page.loadEventFired', { timeout: NAVIGATE_TIMEOUT_MS, signal })
    // An early navigation error or cancel rejects the navigator below; without
    // this the still-armed 30 s waiter would become an unhandled rejection.
    loaded.catch(() => {})
    const navigation = await socket.send('Page.navigate', { url: spec.url })
    if (navigation?.errorText) {
      throw new RecordingError(`页面无法打开：${navigation.errorText}（${spec.url}）`, 'RECORD_NAVIGATE')
    }
    await loaded

    // Let fonts/layout settle before the recorded window starts.
    await abortableDelay(SETTLE_MS, signal)
    if (signal?.aborted) throw cancelled()

    onProgress(options, { phase: 'capture', frame: 0, total: totalFrames })
    const captureStart = Date.now()
    // CDP screencast delivers a JPEG every time the page paints, with a
    // timestamp. Unlike a screenshot loop this cannot skip a fast page state:
    // the compositor decides how many paints exist and we keep each one.
    const captured = []
    const writes = []
    let lastProgress = 0
    const offFrame = socket.on('Page.screencastFrame', (params) => {
      if (!params?.data || params.sessionId === undefined) return
      const name = `raw-${String(captured.length).padStart(6, '0')}.jpg`
      captured.push({ name, at: Date.now() - captureStart, timestamp: Number(params.metadata?.timestamp ?? NaN) })
      writes.push(writeFile(join(framesDir, name), Buffer.from(params.data, 'base64')).catch(() => {}))
      socket.send('Page.screencastFrameAck', { sessionId: params.sessionId }).catch(() => {})
      if (captured.length === 1 || Date.now() - lastProgress > 400) {
        lastProgress = Date.now()
        onProgress(options, { phase: 'capture', captured: captured.length, total: totalFrames })
      }
    })
    await socket.send('Page.startScreencast', {
      format: 'jpeg', quality: 82, maxWidth: spec.width, maxHeight: spec.height, everyNthFrame: 1,
    })
    await abortableDelay(spec.seconds * 1000, signal)
    await socket.send('Page.stopScreencast').catch(() => {})
    offFrame()
    await Promise.all(writes)
    if (captured.length === 0) {
      throw new RecordingError('浏览器没有返回任何画面帧，请确认页面可以正常显示。', 'RECORD_CAPTURE')
    }

    // Map timestamped paints onto an exact-duration constant-fps picture: for
    // each output frame take the newest paint at or before its time. A static
    // page therefore holds its frame instead of becoming a shorter clip.
    const relative = frameOffsets(captured, spec.seconds)
    let cursor = 0
    for (let index = 0; index < totalFrames; index += 1) {
      const target = index / spec.fps
      while (cursor + 1 < captured.length && relative[cursor + 1] <= target + 1e-6) cursor += 1
      await copyFile(join(framesDir, captured[cursor].name), join(framesDir, `frame-${String(index + 1).padStart(5, '0')}.jpg`))
    }
    onProgress(options, { phase: 'capture', frame: totalFrames, total: totalFrames })
    endedAt = new Date().toISOString()
    socket.close()
    await stopChrome(child)
    child = null
  } catch (error) {
    try { socket?.close() } catch { /* noop */ }
    try { await stopChrome(child) } catch { /* noop */ }
    if (child) { try { child.kill('SIGKILL') } catch { /* noop */ } }
    await rm(workDir, { recursive: true, force: true }).catch(() => {})
    if (signal?.aborted || error?.code === 'RECORD_CANCELLED') throw cancelled()
    if (error instanceof RecordingError) throw error
    throw new RecordingError(`自动录屏失败：${error?.message ?? error}`, 'RECORD_FAILED')
  }

  try {
    onProgress(options, { phase: 'encode', frame: totalFrames, total: totalFrames })
    const ffmpeg = process.env.LWB_FFMPEG?.trim() || 'ffmpeg'
    const ffmpegArgs = [
      '-nostdin', '-v', 'error', '-y',
      '-framerate', String(spec.fps),
      '-i', join(framesDir, 'frame-%05d.jpg'),
      '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '20',
      '-pix_fmt', 'yuv420p', '-movflags', '+faststart', '-an',
      outPath,
    ]
    try {
      await execFileAsync(ffmpeg, ffmpegArgs, {
        signal,
        timeout: 60_000 + spec.seconds * 2_000,
        maxBuffer: 8 * 1024 * 1024,
        windowsHide: true,
      })
    } catch (error) {
      if (signal?.aborted || error?.name === 'AbortError') throw cancelled()
      const detail = String(error?.stderr || error?.message || error).trim().split('\n').slice(-3).join(' ')
      throw new RecordingError(`录屏编码失败：${detail || '未知错误'}`, 'RECORD_ENCODE')
    }
    const [info, digest, meta] = await Promise.all([probeMedia(outPath, { signal }), sha256File(outPath), stat(outPath)])
    if (info.kind !== 'video') throw new RecordingError('录屏产物不是可用视频。', 'RECORD_OUTPUT')
    const record = {
      id: randomUUID(),
      mode: 'cdp-viewport',
      file: outPath,
      url: spec.url,
      title: spec.title,
      width: info.width,
      height: info.height,
      fps: Math.round(Number(info.fps) * 1000) / 1000,
      frames: totalFrames,
      requestedSeconds: spec.seconds,
      duration: Math.round(Number(info.duration) * 1000) / 1000,
      bytes: meta.size,
      sha256: digest,
      browser,
      startedAt,
      endedAt: endedAt || new Date().toISOString(),
    }
    onProgress(options, { phase: 'recorded', frame: totalFrames, total: totalFrames, seconds: record.duration })
    return record
  } catch (error) {
    await rm(workDir, { recursive: true, force: true }).catch(() => {})
    if (signal?.aborted || error?.code === 'RECORD_CANCELLED') throw cancelled()
    if (error instanceof RecordingError) throw error
    throw new RecordingError(`录屏编码失败：${error?.message ?? error}`, 'RECORD_ENCODE')
  } finally {
    // The caller moves recording.mp4 out of the work directory first; here only
    // the throw-away frame and browser-profile trees are removed.
    await rm(framesDir, { recursive: true, force: true }).catch(() => {})
    await rm(profileDir, { recursive: true, force: true }).catch(() => {})
  }
}

/**
 * Relative seconds for each captured paint, in arrival order.
 *
 * Chrome's `metadata.timestamp` is the accurate source. If it is missing or
 * clearly bogus (all equal, or spanning far beyond the requested window), fall
 * back to the host's arrival clock so the recording still has a sane timeline.
 */
function frameOffsets(captured, seconds) {
  const first = captured[0].timestamp
  const last = captured[captured.length - 1].timestamp
  const usable = Number.isFinite(first) && Number.isFinite(last) && last - first > 0.05 && last - first <= seconds + 5
  const base = usable ? first : 0
  let previous = 0
  return captured.map((frame) => {
    const offset = usable ? frame.timestamp - base : frame.at / 1000
    const value = Number.isFinite(offset) ? Math.max(0, offset) : 0
    previous = Math.max(previous, Math.round(value * 1000) / 1000)
    return previous
  })
}

function onProgress(options, update) {
  try { options.onProgress?.(update) } catch { /* progress must not break recording */ }
}

/** A stable, filesystem-safe file name for one recorded page. */
export function recordingFileName(date = new Date()) {
  const pad = (value) => String(value).padStart(2, '0')
  const stamp = `${date.getFullYear()}${pad(date.getMonth() + 1)}${pad(date.getDate())}-${pad(date.getHours())}${pad(date.getMinutes())}${pad(date.getSeconds())}`
  return `record-${stamp}.mp4`
}

/** Avoid overwriting a recording from the same second. */
export async function uniqueRecordingName(mediaDir, baseName) {
  const ext = baseName.slice(baseName.lastIndexOf('.'))
  let name = baseName
  for (let index = 2; await stat(join(mediaDir, name)).then(() => true, () => false); index += 1) {
    name = `${baseName.slice(0, baseName.length - ext.length)}-${index}${ext}`
  }
  return name
}

/** Move the freshly recorded file next to the other media; returns the relative path. */
export async function adoptRecording(recordFile, mediaDir, name) {
  await mkdir(mediaDir, { recursive: true, mode: 0o700 })
  await rename(recordFile, join(mediaDir, name))
  return `media/${name}`
}
