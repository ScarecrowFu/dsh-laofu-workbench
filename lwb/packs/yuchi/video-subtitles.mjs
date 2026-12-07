/**
 * A real timeline, or none at all.
 *
 * Subtitles are the one part of a video that cannot be faked cheaply. Slicing
 * the script into equal chunks by character count produces a timeline that looks
 * right in a preview and drifts within ten seconds — and because every later
 * stage trusts it (the creative code animates *to* these timestamps), a wrong
 * timeline is not a cosmetic defect, it desynchronises the whole film.
 *
 * So there is exactly one source: the subtitle service, aligning the narration
 * it was given against the script it was given. If it is unavailable, the job
 * renders without subtitles and says so. That is a worse video and an honest
 * one; a fabricated timeline would be a worse video that lies.
 *
 * @module yuchi/video-subtitles
 */

import { MediaError, callJson, firstString, labelOf, openService, payloadOf, pollJob, readable, uploadAsset } from './media-services.mjs'
import { ATS_V2 } from '../../pack-sdk/ats-endpoints.mjs'

export const DEFAULT_LANGUAGE = 'zh'

/**
 * How the service should break lines.
 *
 * 22 characters is what fits two lines under a 1080-wide frame at the size the
 * shell draws; longer cues are read faster than they can be followed.
 */
const SUBTITLE_OPTIONS = Object.freeze({
  max_chars: 22,
  min_duration: 0.6,
  max_duration: 4,
  punctuation_policy: 'strip_trailing',
})

/** `00:00:03,250` */
export function srtTimestamp(milliseconds) {
  const total = Math.max(0, Math.round(Number(milliseconds) || 0))
  const hours = Math.floor(total / 3_600_000)
  const minutes = Math.floor((total % 3_600_000) / 60_000)
  const seconds = Math.floor((total % 60_000) / 1_000)
  return `${String(hours).padStart(2, '0')}:${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')},${String(total % 1_000).padStart(3, '0')}`
}

/** The inverse, for reading a service answer back. */
export function parseSrtTimestamp(value) {
  const match = /^(\d{1,2}):(\d{2}):(\d{2})[,.](\d{1,3})$/u.exec(String(value ?? '').trim())
  if (!match) return null
  return Number(match[1]) * 3_600_000 + Number(match[2]) * 60_000 + Number(match[3]) * 1_000 + Number(match[4].padEnd(3, '0'))
}

/**
 * Cues, checked.
 *
 * Every consumer downstream assumes ascending, non-overlapping, non-empty cues;
 * enforcing it once here is what makes the creative code's `find` over the list
 * correct.
 * @param {{ startMs: number, endMs: number, text: string }[]} cues
 */
export function normalizeCues(cues) {
  const rows = (Array.isArray(cues) ? cues : [])
    .map((cue, index) => ({
      id: `c${index + 1}`,
      startMs: Number(cue?.startMs),
      endMs: Number(cue?.endMs),
      text: String(cue?.text ?? '').trim(),
    }))
    .filter((cue) => Number.isFinite(cue.startMs) && Number.isFinite(cue.endMs) && cue.startMs >= 0 && cue.endMs > cue.startMs && cue.text)
    .sort((left, right) => left.startMs - right.startMs || left.endMs - right.endMs)
    .map((cue, index) => ({ ...cue, id: `c${index + 1}` }))
  if (!rows.length) throw new MediaError('字幕服务没有给出可用的时间轴。', 'yuchi-subtitles-invalid')
  return rows
}

/** Cues as an SRT document the fish can read and the shell can be diffed against. */
export function formatSrt(cues) {
  return `${normalizeCues(cues).map((cue, index) => `${index + 1}\n${srtTimestamp(cue.startMs)} --> ${srtTimestamp(cue.endMs)}\n${cue.text}`).join('\n\n')}\n`
}

/** An SRT document back into cues; tolerant of BOM, CRLF and stray blank lines. */
export function parseSrt(source) {
  const text = String(source ?? '').replace(/^\uFEFF/u, '').replace(/\r\n?/gu, '\n').trim()
  if (!text) return []
  const cues = []
  for (const block of text.split(/\n{2,}/u)) {
    const lines = block.split('\n').filter((line) => line.trim())
    if (lines.length < 2) continue
    const arrow = lines.findIndex((line) => line.includes('-->'))
    if (arrow < 0) continue
    const [from, to] = lines[arrow].split('-->').map((side) => side.trim())
    const startMs = parseSrtTimestamp(from)
    const endMs = parseSrtTimestamp(to)
    const caption = lines.slice(arrow + 1).join(' ').trim()
    if (startMs === null || endMs === null || !caption) continue
    cues.push({ startMs, endMs, text: caption })
  }
  return normalizeCues(cues)
}

/** The service's preferred shape: an array of segments with millisecond bounds. */
export function cuesFromSegments(segments) {
  return normalizeCues((Array.isArray(segments) ? segments : []).map((segment) => ({
    startMs: Number(segment?.start_time ?? segment?.startMs),
    endMs: Number(segment?.end_time ?? segment?.endMs),
    text: typeof segment?.text === 'string' ? segment.text : '',
  })))
}

/**
 * Pull a timeline out of whichever shape the service answered with.
 *
 * Four spellings are accepted because this endpoint has produced all four across
 * versions: segments, a raw SRT, its base64 twin, and the same pair one level
 * deeper under `result`.
 */
export function timelineOf(body) {
  const data = payloadOf(body) || {}
  const result = data.result && typeof data.result === 'object' ? data.result : {}
  const segments = result.subtitle_segments || data.subtitle_segments
  if (Array.isArray(segments) && segments.length) return cuesFromSegments(segments)
  const srt = firstString(result, ['subtitle_srt']) || firstString(data, ['subtitle_srt'])
  if (srt) return parseSrt(srt)
  const encoded = firstString(result, ['subtitle_srt_base64']) || firstString(data, ['subtitle_srt_base64'])
  if (encoded) {
    try { return parseSrt(Buffer.from(encoded, 'base64').toString('utf8')) } catch { /* falls through to the error below */ }
  }
  throw new MediaError('字幕服务没有返回时间轴。', 'yuchi-subtitles-invalid')
}

/**
 * Align a narration against its script.
 *
 * `referenceText` is what makes this alignment rather than transcription: the
 * service is told the words it should hear, so a mispronounced name is still
 * subtitled correctly.
 *
 * @param {object} options
 * @param {object} options.scope - the pack scope.
 * @param {Buffer} options.bytes - the narration audio.
 * @param {string} options.format - `mp3`, `wav`, `m4a` or `ogg`.
 * @param {string} options.referenceText - the spoken script.
 * @param {string} [options.language]
 * @param {AbortSignal} [options.signal]
 * @returns {Promise<{ cues: object[], srt: string, assetId: string }>}
 */
export async function alignSubtitles({ scope, bytes, format, referenceText, language = DEFAULT_LANGUAGE, signal }) {
  if (!bytes?.length) throw new MediaError('没有配音，就没法对字幕。', 'yuchi-subtitles-empty')
  const { request } = await openService(scope, 'subtitle', { signal })
  let asset = null
  try {
    asset = await uploadAsset(request, bytes, {
      filename: `narration.${format}`,
      mime: mimeOf(format),
      label: '配音上传',
    })
  } catch (error) {
    throw new MediaError(`配音传不上去：${readable(error, '服务拒绝了这次上传')}`, 'yuchi-subtitles-upload')
  }

  let submitted = null
  try {
    submitted = await callJson(request, ATS_V2.subtitleJobs, {
      method: 'POST',
      body: {
        audio_asset_id: asset.assetId,
        audio_format: format,
        language,
        reference_text: String(referenceText ?? ''),
        subtitle_options: { ...SUBTITLE_OPTIONS, ai_optimize: false },
      },
      label: labelOf('subtitle'),
      signal,
    })
  } catch (error) {
    throw new MediaError(`字幕没提交成功：${readable(error, '服务拒绝了这次请求')}`, 'yuchi-subtitles-request')
  }

  const jobId = firstString(payloadOf(submitted) || {}, ['jobId', 'job_id', 'task_id', 'id'])
  if (!jobId) throw new MediaError('字幕服务没有返回任务 id。', 'yuchi-subtitles-protocol')
  const completed = await pollJob(request, () => ATS_V2.job(jobId), {
    label: '字幕', signal,
  })
  const cues = timelineOf(completed)
  return { cues, srt: formatSrt(cues), assetId: asset.assetId }
}

function mimeOf(format) {
  return ({ mp3: 'audio/mpeg', wav: 'audio/wav', m4a: 'audio/mp4', ogg: 'audio/ogg' })[format] || 'audio/mpeg'
}

/** The last cue's end, which is how long the narration actually is. */
export function timelineSeconds(cues) {
  const rows = Array.isArray(cues) ? cues : []
  return rows.reduce((max, cue) => Math.max(max, Number(cue?.endMs) || 0), 0) / 1_000
}
