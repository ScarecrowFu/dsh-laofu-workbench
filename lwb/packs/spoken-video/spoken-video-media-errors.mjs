/**
 * Error shapes and transport diagnostics for the spoken-video media host.
 *
 * Provider failures lose their cause in translation: `fetch failed` hides DNS,
 * connect, TLS and timeout details on `cause`, and the page only ever shows a
 * sentence. This module turns that tree into one readable line and owns the
 * shared error codes; the media host decides when to use them.
 *
 * @module spoken-video/media-errors
 */
import { SpokenVideoMediaError } from './spoken-video-media.mjs'

export function fail(code, message) {
  throw new SpokenVideoMediaError(code, message)
}

export function mediaErrorMessage(error) {
  return String(error instanceof Error ? error.message : error).replace(/^Error \[[A-Z0-9_]+\]\s*/u, '')
}

/** Raw bytes for the execution record's "technical details"; never the task-card sentence. */
export function mediaErrorDetail(error) {
  const raw = error instanceof Error ? (error.stack || error.message) : String(error ?? '')
  return raw.slice(0, 8000)
}

/**
 * What the task card is allowed to say.
 *
 * Two failures used to leak straight into the card: a `Command failed:` from
 * Remotion (the whole command line, the user's home path, and the English
 * download retry), and the same text persisted in old records. The full log is
 * still useful, so it moves to `errorDetail`; the card gets one sentence and one
 * next step.
 *
 * Deliberately conservative: an error that is already a Chinese explanation
 * (the media host writes many) is returned unchanged. Only command lines,
 * browser download chatter and machine-only text are rewritten, so the
 * diagnostics tests keep their cause chain.
 * @param {unknown} error - Error, stored string, or anything thrown.
 * @returns {string} one readable sentence.
 */
export function humanizeMediaError(error) {
  const raw = mediaErrorMessage(error).trim()
  if (!raw) return '媒体任务执行失败，但没有留下原因。请重试，或打开执行详情查看日志。'
  const browserDownload = /chrome-headless-shell|chrome-for-testing|Downloading\s+https?:\/\/[^\s]*(?:chrome|headless)/iu.test(raw)
  if (browserDownload) {
    return '首次渲染需要准备渲染浏览器（约 94 MB），当前网络没有完成下载。请检查网络或代理后重试；安装 Google Chrome 后会自动改用本机浏览器。'
  }
  if (/^Command failed:/mu.test(raw)) {
    if (/remotion/iu.test(raw)) return '视频渲染命令执行失败。请打开执行详情查看日志，或重试；如果反复失败，请检查渲染工程是否正确。'
    if (/ffmpeg|ffprobe/iu.test(raw)) return '音视频处理命令执行失败。请检查配音、字幕或背景音乐文件后重试。'
    return '媒体处理命令执行失败。请打开执行详情查看日志，或重试。'
  }
  const hasChinese = /[\u4e00-\u9fff]/u.test(raw)
  if (!hasChinese && /\/(?:Users|home|Applications)\/|[A-Za-z]:\\/u.test(raw)) {
    return '媒体任务执行失败，错误信息只包含本机路径。请打开执行详情查看日志，或重试。'
  }
  return raw.length > 600 ? `${raw.slice(0, 600)}…` : raw
}

/** 传输失败向下追溯的层数：`fetch failed` → 聚合错误 → 具体 socket 错误，通常 3 层到底。 */
export const TRANSPORT_CAUSE_DEPTH = 4
/** 聚合错误里最多展开的候选地址数：Happy Eyeballs 会为每个候选地址各报一条。 */
export const TRANSPORT_CAUSE_BRANCHES = 4

/** 耗时写成人读得懂的一小段：小于一秒给毫秒，否则给一位小数的秒。 */
export function elapsedText(milliseconds) {
  return milliseconds < 1_000 ? `${milliseconds}ms` : `${(milliseconds / 1_000).toFixed(1)}s`
}

/** 一个错误节点读成 `Name [CODE]: message (syscall address:port)`；读不出内容时返回空串。 */
export function transportCauseLabel(value) {
  const name = typeof value.name === 'string' ? value.name.trim() : ''
  const code = typeof value.code === 'string' ? value.code.trim() : ''
  const message = typeof value.message === 'string' ? value.message.trim() : ''
  // 地址只在 message 没提到时补上，避免 `connect ECONNREFUSED 1.2.3.4:443 (connect 1.2.3.4:443)`。
  const named = typeof value.address === 'string' && value.address && !message.includes(value.address)
    ? [value.syscall, value.address].filter(part => typeof part === 'string' && part).join(' ')
      + (Number.isInteger(value.port) ? `:${value.port}` : '')
    : ''
  const head = name && name !== 'Error' ? `${name}${code ? ` [${code}]` : ''}` : code ? `[${code}]` : ''
  return [head, [message, named].filter(Boolean).join(' ')].filter(Boolean).join(': ')
}

/**
 * A `fetch` rejection, flattened onto one line.
 *
 * undici reduces every DNS, connect, TLS, timeout and peer-close failure to a bare
 * `TypeError: fetch failed`; the actionable part — `ENOTFOUND`, `ECONNRESET`,
 * `UND_ERR_HEADERS_TIMEOUT`, the address that refused — lives only on `cause`.
 * Happy Eyeballs reports one error per candidate address through
 * `AggregateError.errors`, so the branches are walked as well. Without this the
 * only thing an operator can see is "fetch failed", which names no failure at all.
 */
export function transportFailureDetail(error) {
  const seen = new Set()
  const labels = []
  const visit = (value, depth) => {
    if (value === null || value === undefined || depth > TRANSPORT_CAUSE_DEPTH) return
    if (typeof value !== 'object') { labels.push(String(value)); return }
    if (seen.has(value)) return
    seen.add(value)
    const label = transportCauseLabel(value)
    if (label) labels.push(label)
    visit(value.cause, depth + 1)
    if (Array.isArray(value.errors)) for (const nested of value.errors.slice(0, TRANSPORT_CAUSE_BRANCHES)) visit(nested, depth + 1)
  }
  visit(error, 0)
  return labels.length ? labels.join(' → ') : mediaErrorMessage(error)
}

/**
 * 一次没拿到任何响应的请求。错误码保持 `SPOKEN_VIDEO_MEDIA_SERVICE_UNREACHABLE`，
 * 只是把「等了多久」和整条原因链写进文案：连接被拒是立刻失败，超时是几十秒后失败，
 * 两者只有耗时能分开，而具体原因只有 `cause` 知道。
 */
export function unreachable(label, error, startedAt) {
  return new SpokenVideoMediaError(
    'SPOKEN_VIDEO_MEDIA_SERVICE_UNREACHABLE',
    `${label}不可访问（耗时 ${elapsedText(Date.now() - startedAt)}；原因 ${transportFailureDetail(error)}）`,
  )
}

export function providerFailure(label, detail) {
  if (label.startsWith('LWB') && /(?:insufficient[ _-]*points|积分不足|余额不足)/iu.test(detail)) {
    return new SpokenVideoMediaError(
      'SPOKEN_VIDEO_MEDIA_INSUFFICIENT_POINTS',
      'LWB 账户积分不足，请充值后重试，或切换到百炼 BYOK。',
    )
  }
  return new SpokenVideoMediaError('SPOKEN_VIDEO_MEDIA_SERVICE_FAILED', `${label}失败：${detail}`)
}

/**
 * 这次上传失败值不值得重传。
 *
 * 只认「服务端没拿到完整文件」这一类：超时、传输不可达、以及客户端主动中止。
 * 401/402/4xx 与「已返回但缺资产 id」都是确定结论，重传只会掩盖真正的原因。
 */
export function retryableUpload(error) {
  const code = String(error?.code || '')
  if (code === 'LWB_ATS_SERVICE_TIMEOUT' || code === 'SPOKEN_VIDEO_MEDIA_SERVICE_TIMEOUT') return true
  if (code === 'SPOKEN_VIDEO_MEDIA_SERVICE_UNREACHABLE') return true
  // undici 自己抛的、尚未被上层包装的超时/中断。
  if (error?.name === 'TimeoutError') return true
  return /aborted due to timeout|UND_ERR_HEADERS_TIMEOUT|UND_ERR_BODY_TIMEOUT|ECONNRESET|socket hang up/iu.test(String(error?.message || ''))
}
