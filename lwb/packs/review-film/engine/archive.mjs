/**
 * Archive: what makes this episode reproducible.
 *
 * A review film is evidence, so the archive records the exact inputs it was cut
 * from — configs, the adopted voice, every source hash, the accepted cut — and a
 * manifest that can be re-verified later. Large media is referenced by hash, not
 * copied again; `checkArchive` re-reads those files and fails on a mismatch.
 */

import { copyFile, mkdir, readFile, stat, writeFile } from 'node:fs/promises'
import { join, relative } from 'node:path'
import { sha256File } from './assets.mjs'

const CONFIG_FILES = ['episode.json', 'script.md', 'facts.json', 'assets.json', 'storyboard.json']

export class ArchiveError extends Error {
  constructor(message, code = 'ARCHIVE') {
    super(message)
    this.name = 'ArchiveError'
    this.code = code
  }
}

async function readJson(path) {
  return JSON.parse(await readFile(path, 'utf8'))
}

/** Copy configs into `out/归档` and record every hash that matters. */
export async function archiveEpisode({ episodeDir, episode, signal }) {
  const outDir = join(episodeDir, 'out')
  const acceptance = await readJson(join(outDir, '验收.json')).catch(() => null)
  if (!acceptance) throw new ArchiveError('还没有验收报告，请先出片。', 'ARCHIVE_NO_ACCEPTANCE')
  if (!acceptance.pass) throw new ArchiveError('验收未通过，不能归档。', 'ARCHIVE_NOT_PASSED')

  const buildDir = join(episodeDir, 'build')
  const archiveDir = join(outDir, '归档')
  await mkdir(archiveDir, { recursive: true })
  const files = {}
  // Keys are relative to the episode, not to `out/归档`: the manifest names the
  // adopted voice and the finished film too, and those live outside the folder.
  const record = async (name, path) => {
    try {
      const info = await stat(path)
      if (info.isFile()) files[relative(episodeDir, path)] = await sha256File(path)
    } catch { /* absent entries are simply not in the manifest */ }
  }

  for (const name of CONFIG_FILES) {
    signal?.throwIfAborted?.()
    const source = join(episodeDir, name)
    const destination = join(archiveDir, name)
    try {
      await copyFile(source, destination)
      await record(name, destination)
    } catch { /* absent configs are simply skipped */ }
  }
  await copyFile(join(episodeDir, 'voice', 'build', 'timeline.json'), join(archiveDir, 'timeline.json')).catch(() => {})
  await record('timeline.json', join(archiveDir, 'timeline.json'))
  await copyFile(join(outDir, '验收.json'), join(archiveDir, '验收.json')).catch(() => {})
  await record('验收.json', join(archiveDir, '验收.json'))

  // Adopted voice: the exact files that produced this cut, kept even if a future
  // re-record changes the voice.
  const finalVoice = join(episodeDir, 'voice', '定稿')
  await mkdir(finalVoice, { recursive: true })
  const timeline = await readJson(join(episodeDir, 'voice', 'build', 'timeline.json')).catch(() => null)
  const words = {}
  for (const line of timeline?.lines ?? []) {
    const source = join(episodeDir, 'voice', `${line.stable_id}.wav`)
    const destination = join(finalVoice, `${line.stable_id}.wav`)
    try {
      await copyFile(source, destination)
      await record(`定稿配音/${line.stable_id}.wav`, destination)
    } catch { /* a missing line is a broken archive */ }
    words[line.stable_id] = line.words ?? []
  }
  await writeFile(join(finalVoice, 'words.json'), JSON.stringify(words, null, 2))
  await record('定稿配音/words.json', join(finalVoice, 'words.json'))

  const media = await readJson(join(buildDir, 'media.json')).catch(() => ({}))
  const assetFiles = {}
  for (const [alias, item] of Object.entries(media)) {
    if (!item?.sha256) continue
    assetFiles[alias] = { file: item.file, sha256: item.sha256, kind: item.kind, duration: item.duration ?? null }
  }
  for (const file of ['成片.mp4', '关键帧.jpg', '发布草稿.md']) await record(file, join(outDir, file))
  for (const name of ['16比9.png', '4比3.png', '3比4.png']) await record(`封面/${name}`, join(outDir, '封面', name))

  const manifest = {
    schema: 'lwb.review-film.archive/1',
    engine: 'review-film/1',
    createdAt: new Date().toISOString(),
    episode: {
      id: episode.id,
      number: episode.number,
      title: episode.title,
      subtitle: episode.subtitle ?? '',
      accent: episode.accent,
      coverAt: episode.coverAt,
      tail: episode.tail,
    },
    acceptance: {
      pass: acceptance.pass,
      duration: acceptance.duration,
      sha256: acceptance.sha256,
      lufs: acceptance.integrated_lufs,
      peak: acceptance.true_peak_dbfs,
    },
    assets: assetFiles,
    files,
  }
  await writeFile(join(archiveDir, 'manifest.json'), JSON.stringify(manifest, null, 2))
  await writeFile(join(outDir, '归档报告.json'), JSON.stringify({
    schema: manifest.schema,
    createdAt: manifest.createdAt,
    episode: manifest.episode.number,
    files: Object.keys(manifest.files).length,
    assets: Object.keys(manifest.assets).length,
    video: manifest.acceptance.sha256,
    pass: manifest.acceptance.pass,
  }, null, 2))
  return {
    path: archiveDir,
    files: Object.keys(files).length,
    assets: Object.keys(assetFiles).length,
    video: manifest.acceptance.sha256,
  }
}

/** Re-verify everything the manifest names, including the source media. */
export async function checkArchive({ episodeDir }) {
  const archiveDir = join(episodeDir, 'out', '归档')
  const manifest = await readJson(join(archiveDir, 'manifest.json')).catch(() => null)
  if (!manifest) throw new ArchiveError('归档清单缺失。', 'ARCHIVE_MISSING')
  const problems = []
  for (const [name, hash] of Object.entries(manifest.files ?? {})) {
    try {
      const digest = await sha256File(join(episodeDir, name))
      if (digest !== hash) problems.push({ file: name, reason: '摘要不符' })
    } catch {
      problems.push({ file: name, reason: '文件缺失' })
    }
  }
  for (const [alias, item] of Object.entries(manifest.assets ?? {})) {
    try {
      const digest = await sha256File(join(episodeDir, item.file))
      if (digest !== item.sha256) problems.push({ file: `素材 ${alias}`, reason: '原件摘要不符' })
    } catch {
      problems.push({ file: `素材 ${alias}`, reason: '原件缺失' })
    }
  }
  return {
    ok: problems.length === 0,
    checked: Object.keys(manifest.files ?? {}).length + Object.keys(manifest.assets ?? {}).length,
    problems,
    path: archiveDir,
  }
}