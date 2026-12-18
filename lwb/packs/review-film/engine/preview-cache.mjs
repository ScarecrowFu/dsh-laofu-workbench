/**
 * Reusable pre-edit clip for repeated previews of one episode.
 *
 * A second edit in the same revision asks for the same untouched "before"
 * picture. This module reuses one verified clip while the episode and every
 * input that produced it still hash the same. Only the most recent clip is
 * kept, in the caller-provided `cacheDir` (the store scopes it per episode and
 * removes it on discard, undo and apply). Nothing is written into the project
 * or the candidate, and no project script is run here.
 *
 * Contract: `withBeforeClip({cacheDir, project, timeline, bounds, window,
 * storyboardShots, assetInfo, scope, verifiedDigests, voiceEvidence, outputDir,
 * signal, progress, render})`. `render` is a no-argument closure that writes
 * `outputDir/before.mp4` and returns `{start, duration, ...}`. A hit copies the
 * cached clip there and returns the flat `{start, duration}`. Without
 * `cacheDir`, `render()` runs directly. A corrupt, linked or unwritable cache
 * is only a miss; cancellation still propagates.
 *
 * `voiceEvidence` is an optional `Map` filled **only on a hit** with the voice
 * digests the cache key was already built from. Those digests describe the
 * same bytes that produced the cached clip, so the caller can record them as
 * proof without re-reading the files after the copy. A miss leaves the map
 * untouched: the renderer then reports what it actually read.
 *
 * `scope` is optional and describes only what this window renders:
 * `{chapters, aliases, voices}`. Any field left out is hashed in full, so an
 * absent scope keeps the conservative whole-episode key. Scoping only limits
 * which files are read; the full timeline, storyboard, bounds and window
 * digests still invalidate the clip for any editorial change. `verifiedDigests`
 * is an optional `Map` of absolute file paths to sha256 values that this run
 * already hashed byte-for-byte (for example after `loadAssetInfo`'s strict
 * pass); it saves reading the same files twice, and a plain `assetInfo.sha256`
 * is never trusted in its place.
 */

import { createHash, randomUUID } from 'node:crypto'
import { constants, createReadStream, createWriteStream } from 'node:fs'
import { copyFile, lstat, mkdir, readFile, readdir, rename, rm, writeFile } from 'node:fs/promises'
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import { pipeline } from 'node:stream/promises'
import { fileURLToPath } from 'node:url'

const CACHE_VERSION = 1
const CLIP = 'before.mp4'
const META = 'before.json'
const PACK_DIR = dirname(dirname(fileURLToPath(import.meta.url)))
// Every tree that can shape the picture or the mix: engine code, templates,
// components, fonts, music and sound effects.
const PACK_TREES = ['engine', 'components', 'templates', 'resources']

const isAbort = (error, signal) => signal?.aborted === true
  || error?.name === 'AbortError' || error?.code === 'ABORT_ERR'
const digestText = (text) => createHash('sha256').update(text).digest('hex')

function stableJson(value) {
  if (Array.isArray(value)) return `[${value.map(stableJson).join(',')}]`
  if (value !== null && typeof value === 'object') {
    return `{${Object.keys(value).sort().map((key) => `${JSON.stringify(key)}:${stableJson(value[key])}`).join(',')}}`
  }
  const text = JSON.stringify(value)
  return text === undefined ? 'null' : text
}

function inside(root, target) {
  const rel = relative(resolve(root), resolve(target))
  return rel === '' || (!rel.startsWith(`..${sep}`) && rel !== '..' && !isAbsolute(rel))
}

/** Stream a regular file into sha256; a link, directory or missing file is not cacheable. */
async function digestFile(path, signal) {
  signal?.throwIfAborted?.()
  const info = await lstat(path).catch(() => null)
  if (!info?.isFile()) return null
  const hash = createHash('sha256')
  try {
    for await (const chunk of createReadStream(path, { signal })) {
      signal?.throwIfAborted?.()
      hash.update(chunk)
    }
    return hash.digest('hex')
  } catch (error) {
    if (isAbort(error, signal)) throw error
    return null
  }
}

async function treeDigest(dir, signal) {
  const rows = []
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name)
    const digest = entry.isDirectory()
      ? await treeDigest(path, signal)
      : entry.isFile() ? await digestFile(path, signal) : null
    if (!digest) return null
    rows.push([entry.name, digest])
  }
  return digestText(stableJson(rows.sort((left, right) => left[0].localeCompare(right[0]))))
}

/** Engine code, templates, components, music and effects. */
async function packDigest(signal) {
  const rows = []
  for (const name of PACK_TREES) {
    const digest = await treeDigest(join(PACK_DIR, name), signal)
    if (!digest) return null
    rows.push([name, digest])
  }
  const manifest = await digestFile(join(PACK_DIR, 'package.json'), signal)
  if (!manifest) return null
  rows.push(['package.json', manifest])
  return digestText(stableJson(rows))
}

/** `null` means no scope; otherwise accept any iterable of names/ids. */
function scopeSet(value) {
  if (value === undefined || value === null) return null
  if (typeof value === 'string' || typeof value[Symbol.iterator] !== 'function') return null
  return new Set(value)
}

function aliasesFromShots(storyboardShots) {
  const aliases = new Set()
  for (const shot of storyboardShots ?? []) {
    for (const source of shot?.sources ?? []) {
      if (typeof source === 'string') aliases.add(source)
      else if (source && typeof source.id === 'string') aliases.add(source.id)
    }
  }
  return aliases
}

/**
 * Reuse a digest only when this run already hashed these exact file bytes.
 * `verifiedDigests` is written by the caller after a real byte check; the
 * lazy `assetInfo` digest is deliberately not consulted here.
 */
async function verifiedDigest(file, verifiedDigests) {
  if (!(verifiedDigests instanceof Map)) return null
  const digest = verifiedDigests.get(file)
  if (typeof digest !== 'string' || !/^[0-9a-f]{64}$/u.test(digest)) return null
  const info = await lstat(file).catch(() => null)
  return info?.isFile() ? digest : null
}

/** Real bytes, not `build/media.json`'s mtime-based guess. */
async function inputDigest({
  project, timeline, bounds, storyboardShots, assetInfo, scope, verifiedDigests, signal,
}) {
  const chapters = scopeSet(scope?.chapters)
  const aliases = scopeSet(scope?.aliases) ?? aliasesFromShots(storyboardShots)
  const voices = scopeSet(scope?.voices)
    ?? new Set((timeline?.lines ?? []).map((line) => line?.stable_id).filter(Boolean))

  const assets = []
  for (const alias of [...aliases].sort()) {
    const item = project.assets?.[alias]
    if (!item || typeof item.file !== 'string') return null
    const file = resolve(project.dir, item.file)
    if (!inside(project.dir, file)) return null
    const digest = await verifiedDigest(file, verifiedDigests) ?? await digestFile(file, signal)
    if (!digest) return null
    assets.push({
      alias,
      file: item.file,
      sha256: digest,
      compiled: typeof assetInfo?.[alias]?.sha256 === 'string' ? assetInfo[alias].sha256 : null,
      marks: assetInfo?.[alias]?.marks ?? item.marks ?? {},
    })
  }
  const voiceRows = []
  for (const id of [...voices].sort()) {
    const digest = await digestFile(join(project.dir, 'voice', `${id}.wav`), signal)
    if (!digest) return null
    voiceRows.push([id, digest])
  }
  const custom = []
  for (const bound of bounds ?? []) {
    if (chapters && !chapters.has(Number(bound?.sec) - 1)) continue
    const name = `h${bound?.sec}`
    const path = join(project.dir, 'custom', `${name}.html`)
    const info = await lstat(path).catch(() => null)
    if (!info) {
      custom.push([name, null])
      continue
    }
    if (!info.isFile()) return null
    const digest = await digestFile(path, signal)
    if (!digest) return null
    custom.push([name, digest])
  }
  return { assets, voices: voiceRows, custom }
}

function windowState(window) {
  return { startFrame: window?.startFrame, endFrame: window?.endFrame, start: window?.start, duration: window?.duration }
}

async function cacheKey({
  project, timeline, bounds, window, storyboardShots, assetInfo, scope, verifiedDigests, signal,
}) {
  const episode = project.episode ?? {}
  const [inputs, pack] = await Promise.all([
    inputDigest({
      project, timeline, bounds, storyboardShots, assetInfo, scope, verifiedDigests, signal,
    }),
    packDigest(signal),
  ])
  if (!inputs || !pack) return null
  return {
    key: digestText(stableJson({
      cache: CACHE_VERSION,
      pack,
      ...inputs,
      work: {
        dir: resolve(project.dir),
        id: typeof episode.id === 'string' ? episode.id : '',
        revision: Number.isFinite(Number(episode.revision)) ? Number(episode.revision) : null,
        accent: episode.accent ?? null,
        tail: episode.tail ?? null,
        cuts: episode.cuts ?? {},
        script: digestText(String(project.script ?? '')),
        facts: digestText(stableJson(project.facts ?? {})),
      },
      storyboard: digestText(stableJson(storyboardShots ?? [])),
      timeline: digestText(stableJson(timeline ?? {})),
      bounds: digestText(stableJson(bounds ?? [])),
      window: windowState(window),
    })),
    // The same byte checks that chose the key describe the clip it holds. A
    // hit hands these out so the proof never re-reads a voice after the copy.
    voiceDigests: new Map(inputs.voices),
  }
}

/**
 * Metadata is checked here; the clip bytes are checked on the copy that will
 * actually be used (`copyHit`). Any missing, linked, corrupt or mismatched
 * piece is a miss.
 */
async function readEntry(cacheDir, key, signal) {
  if (!(await lstat(cacheDir).catch(() => null))?.isDirectory()) return null
  const metaPath = join(cacheDir, META)
  const clipPath = join(cacheDir, CLIP)
  const [metaInfo, clipInfo] = await Promise.all([
    lstat(metaPath).catch(() => null),
    lstat(clipPath).catch(() => null),
  ])
  if (!metaInfo?.isFile() || !clipInfo?.isFile()) return null
  let meta
  try {
    meta = JSON.parse(await readFile(metaPath, 'utf8'))
  } catch (error) {
    if (isAbort(error, signal)) throw error
    return null
  }
  if (meta?.version !== CACHE_VERSION || meta?.key !== key || typeof meta?.clip?.sha256 !== 'string') return null
  if (Number(meta.clip.bytes) !== clipInfo.size) return null
  return meta
}

async function writeEntry({ cacheDir, key, outputDir, window, signal }) {
  const source = join(outputDir, CLIP)
  if (!(await lstat(source).catch(() => null))?.isFile()) return
  await mkdir(cacheDir, { recursive: true, mode: 0o700 })
  if (!(await lstat(cacheDir).catch(() => null))?.isDirectory()) return
  const stamp = randomUUID()
  const clipTemp = join(cacheDir, `.${CLIP}.${stamp}.tmp`)
  const metaTemp = join(cacheDir, `.${META}.${stamp}.tmp`)
  try {
    await copyFile(source, clipTemp, constants.COPYFILE_EXCL)
    const digest = await digestFile(clipTemp, signal)
    if (!digest) return
    const clip = { sha256: digest, bytes: (await lstat(clipTemp)).size }
    await writeFile(metaTemp, JSON.stringify({
      version: CACHE_VERSION, key, window: windowState(window), clip, savedAt: new Date().toISOString(),
    }, null, 2), { flag: 'wx' })
    // Clip first, metadata last: a crash between the two leaves a digest
    // mismatch, which reads as a miss rather than the wrong clip.
    await rename(clipTemp, join(cacheDir, CLIP))
    await rename(metaTemp, join(cacheDir, META))
  } finally {
    await rm(clipTemp, { force: true }).catch(() => {})
    await rm(metaTemp, { force: true }).catch(() => {})
  }
}

/**
 * Copy the cached clip, verify the copy and only then rename it into place.
 *
 * The bytes that are checked are exactly the bytes the caller receives, so a
 * cache file swapped after `readEntry` reads as a miss instead of becoming
 * the preview. Only the temp copy is hashed: copying and verification read
 * the clip once each and the cache file is never hashed separately.
 *
 * Returns `false` for any non-abort failure; cancellation propagates.
 */
async function copyHit(cacheDir, outputDir, meta, signal) {
  await mkdir(outputDir, { recursive: true, mode: 0o700 }).catch(() => {})
  const temp = join(outputDir, `.${CLIP}.${randomUUID()}.tmp`)
  try {
    await pipeline(
      createReadStream(join(cacheDir, CLIP)),
      createWriteStream(temp, { mode: 0o600 }),
      { signal },
    )
    const info = await lstat(temp).catch(() => null)
    if (!info?.isFile() || Number(meta.clip.bytes) !== info.size) return false
    if (await digestFile(temp, signal) !== meta.clip.sha256) return false
    await rename(temp, join(outputDir, CLIP))
    return true
  } catch (error) {
    if (isAbort(error, signal)) throw error
    return false
  } finally {
    await rm(temp, { force: true }).catch(() => {})
  }
}

/** A hit's key-time digest cannot overwrite evidence another side recorded. */
function publishVoiceDigests(target, digests) {
  if (!(target instanceof Map) || !(digests instanceof Map)) return
  for (const [id, digest] of digests) {
    if (!target.has(id)) target.set(id, digest)
  }
}

export async function withBeforeClip(input) {
  const {
    cacheDir, project, timeline, bounds, window, storyboardShots, assetInfo, scope,
    verifiedDigests, voiceEvidence, outputDir, signal, progress, render,
  } = input ?? {}
  if (typeof render !== 'function') throw new TypeError('withBeforeClip 需要 render 闭包。')
  if (typeof cacheDir !== 'string' || !cacheDir.trim() || !isAbsolute(cacheDir)) return render()
  const dir = resolve(cacheDir)
  if (dir === resolve('/') || dir === resolve(process.env.HOME ?? '/') || dir.length < 4) return render()

  signal?.throwIfAborted?.()
  let cache = null
  try {
    cache = await cacheKey({
      project, timeline, bounds, window, storyboardShots, assetInfo, scope, verifiedDigests, signal,
    })
  } catch (error) {
    if (isAbort(error, signal)) throw error
  }
  const key = cache?.key ?? null

  if (key) {
    let entry = null
    try {
      entry = await readEntry(dir, key, signal)
    } catch (error) {
      if (isAbort(error, signal)) throw error
    }
    if (entry) {
      let copied = false
      try {
        copied = await copyHit(dir, outputDir, entry, signal)
      } catch (error) {
        if (isAbort(error, signal)) throw error
      }
      if (copied) {
        // These are the digests the hit was keyed on: the same bytes that
        // rendered the cached clip, read before the copy, not after it.
        publishVoiceDigests(voiceEvidence, cache.voiceDigests)
        progress?.({ phase: 'before-cache', hit: true })
        return { start: window?.start, duration: window?.duration }
      }
      // An unreadable, swapped or partially copied cache is only a miss.
    }
  }

  progress?.({ phase: 'before-cache', hit: false })
  const result = await render()
  if (key && !signal?.aborted) await writeEntry({ cacheDir: dir, key, outputDir, window, signal }).catch(() => {})
  return result
}

export default withBeforeClip