/**
 * The name a browser saves an arena artifact under.
 *
 * Server artifacts are content-addressed (`video-<key>.mp4`) and never collide.
 * The download name is the only thing the user sees, and it used to carry only
 * the orientation: exporting the silent cut and then the narrated cut produced
 * two files called `ai-arena-<id>-landscape.mp4`, so the second download asked
 * the browser to replace the first. Every input that changes the bytes belongs
 * in the name.
 */
const SEGMENT = /[^A-Za-z0-9_-]+/gu

function safe(value, fallback) {
  const text = String(value ?? '').trim().replace(SEGMENT, '-').replace(/^-+|-+$/gu, '')
  return text || fallback
}

/**
 * @param {string} matchId - the match id; the first eight characters are enough to tell matches apart.
 * @param {{ kind?: string, orientation?: string, withAudio?: boolean, secondsPerMove?: number }} record - one export entry.
 * @param {string} orientation - the orientation selected in the page, when the record has none.
 * @returns {string} a filename unique for the four product combinations of kind/orientation/audio.
 */
export function artifactDownloadName(matchId, record = {}, orientation = 'landscape') {
  const kind = record.kind === 'html' ? 'replay' : 'video'
  const layout = safe(record.orientation || orientation, 'landscape')
  const audio = record.withAudio === true ? 'audio' : 'silent'
  const seconds = Number.isFinite(record.secondsPerMove) && record.secondsPerMove > 0
    ? `-${safe(record.secondsPerMove, '')}s`
    : ''
  const extension = kind === 'replay' ? 'html' : 'mp4'
  return `ai-arena-${safe(String(matchId ?? '').slice(0, 8), 'match')}-${kind}-${layout}-${audio}${seconds}.${extension}`
}
