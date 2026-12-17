/**
 * The shared footage library.
 *
 * Everything is content-addressed: the original's sha256 is its name, so the
 * same clip referenced by two episodes occupies one file and a changed file is
 * detected. Import keeps the source layout's field names (`path`, `sheet`,
 * `marks`, `origin`) so an existing library can be moved in and out.
 */

import { constants as fsConstants } from 'node:fs'
import { copyFile, mkdir, readFile, stat } from 'node:fs/promises'
import { dirname, extname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import { SerialQueue, writeAtomic, writeJsonAtomic } from '../../../pack-sdk/store.mjs'
import { sha256File } from './assets.mjs'

export const LIBRARY_DIRS = Object.freeze({
  originals: '原件',
  keyframes: '关键帧',
  references: '参考资料',
})

const queue = new SerialQueue()

export class LibraryError extends Error {
  constructor(message, code = 'LIBRARY') {
    super(message)
    this.name = 'LibraryError'
    this.code = code
  }
}

export function libraryPaths(workspacePath) {
  const root = join(workspacePath, 'data', 'library')
  return {
    root,
    catalog: join(root, 'catalog.json'),
    originals: join(root, LIBRARY_DIRS.originals),
    keyframes: join(root, LIBRARY_DIRS.keyframes),
    references: join(root, LIBRARY_DIRS.references),
  }
}

export async function readCatalog(workspacePath) {
  try {
    const catalog = JSON.parse(await readFile(libraryPaths(workspacePath).catalog, 'utf8'))
    return catalog && typeof catalog === 'object' && !Array.isArray(catalog) ? catalog : {}
  } catch (error) {
    if (error?.code === 'ENOENT') return {}
    throw new LibraryError('素材库目录损坏，无法读取 catalog.json。', 'LIBRARY_CORRUPT')
  }
}

function inside(root, target) {
  const rel = relative(root, target)
  return rel !== '' && rel !== '..' && !rel.startsWith(`..${sep}`) && !isAbsolute(rel)
}

function safeItemPath(root, value) {
  const target = resolve(root, String(value ?? ''))
  if (!inside(root, target)) throw new LibraryError('素材库清单里的路径越界。', 'LIBRARY_CORRUPT')
  return target
}

/** Validate an import source directory and its catalog before touching anything. */
export async function inspectSource(sourcePath) {
  if (typeof sourcePath !== 'string' || !sourcePath.trim()) {
    throw new LibraryError('请填写素材库目录。', 'IMPORT_INPUT')
  }
  if (!isAbsolute(sourcePath)) throw new LibraryError('素材库目录需要绝对路径。', 'IMPORT_INPUT')
  const dir = resolve(sourcePath)
  let info
  try {
    info = await stat(dir)
  } catch {
    throw new LibraryError('找不到这个目录。', 'IMPORT_INPUT')
  }
  if (!info.isDirectory()) throw new LibraryError('这个路径不是目录。', 'IMPORT_INPUT')
  let catalog
  try {
    catalog = JSON.parse(await readFile(join(dir, 'catalog.json'), 'utf8'))
  } catch {
    throw new LibraryError('这个目录里没有可读的 catalog.json。', 'IMPORT_INPUT')
  }
  if (!catalog || typeof catalog !== 'object' || Array.isArray(catalog)) {
    throw new LibraryError('catalog.json 格式不对。', 'IMPORT_INPUT')
  }
  const entries = Object.entries(catalog)
  let bytes = 0
  for (const [, item] of entries) {
    bytes += Number(item?.bytes ?? 0) || 0
  }
  return { dir, catalog, entries: entries.length, bytes }
}

/**
 * Copy a source library into this pack's workspace.
 *
 * Same-filesystem copies use clonefile where the OS supports it. Existing
 * entries with the same hash are reused; a source file whose hash does not
 * match its record is reported as corrupt and never copied.
 */
export async function importLibrary({ workspacePath, sourcePath, signal, onProgress }) {
  const source = await inspectSource(sourcePath)
  const paths = libraryPaths(workspacePath)
  if (resolve(source.dir) === resolve(paths.root)) {
    throw new LibraryError('这个目录已经就是当前素材库。', 'IMPORT_INPUT')
  }
  return queue.run('review-film:library', async () => {
    const current = await readCatalog(workspacePath)
    let imported = 0
    let reused = 0
    let corrupt = 0
    const problems = []
    await mkdir(paths.originals, { recursive: true })
    await mkdir(paths.keyframes, { recursive: true })
    await mkdir(paths.references, { recursive: true })
    for (const [id, item] of Object.entries(source.catalog)) {
      signal?.throwIfAborted?.()
      if (!item || typeof item !== 'object' || typeof item.sha256 !== 'string' || !/^[a-f0-9]{64}$/u.test(item.sha256)) {
        corrupt += 1
        problems.push({ id, reason: '缺少 sha256' })
        continue
      }
      const ext = extname(String(item.path ?? '')).toLowerCase()
      const originalRel = `${LIBRARY_DIRS.originals}/${item.sha256}${ext}`
      const sheetRel = `${LIBRARY_DIRS.keyframes}/${item.sha256}.jpg`
      const destination = join(paths.root, originalRel)
      let originalOk = false
      try {
        const info = await stat(destination)
        if (info.isFile() && await sha256File(destination) === item.sha256) originalOk = true
      } catch { /* not copied yet */ }
      if (!originalOk) {
        const sourceOriginal = safeItemPath(source.dir, item.path)
        try {
          if (await sha256File(sourceOriginal) !== item.sha256) {
            corrupt += 1
            problems.push({ id, reason: '原件摘要与清单不符' })
            continue
          }
        } catch {
          corrupt += 1
          problems.push({ id, reason: '找不到原件' })
          continue
        }
        await mkdir(dirname(destination), { recursive: true })
        await copyFile(sourceOriginal, destination, fsConstants.COPYFILE_FICLONE ?? 0)
        if (await sha256File(destination) !== item.sha256) {
          corrupt += 1
          problems.push({ id, reason: '复制后摘要不符' })
          continue
        }
        imported += 1
      } else {
        reused += 1
      }
      const sheetDestination = join(paths.root, sheetRel)
      if (!await stat(sheetDestination).then((s) => s.isFile()).catch(() => false)) {
        const sourceSheet = safeItemPath(source.dir, item.sheet)
        try {
          await mkdir(dirname(sheetDestination), { recursive: true })
          await copyFile(sourceSheet, sheetDestination, fsConstants.COPYFILE_FICLONE ?? 0)
        } catch { problems.push({ id, reason: '没有关键帧（不影响素材使用）' }) }
      }
      current[id] = {
        ...current[id],
        ...item,
        path: originalRel,
        sheet: sheetRel,
      }
      onProgress?.({ id, done: imported + reused, total: Object.keys(source.catalog).length })
    }
    await writeJsonAtomic(paths.catalog, current)
    return { imported, reused, corrupt, total: Object.keys(current).length, problems: problems.slice(0, 50), bytes: source.bytes }
  })
}

/** Verify every record: the original exists and still hashes to its name. */
export async function auditLibrary(workspacePath) {
  const catalog = await readCatalog(workspacePath)
  const ids = Object.keys(catalog)
  const problems = []
  let ok = 0
  for (const id of ids) {
    const item = catalog[id]
    try {
      const file = safeItemPath(libraryPaths(workspacePath).root, item.path)
      const digest = await sha256File(file)
      if (digest !== item.sha256) problems.push({ id, reason: '原件摘要不符' })
      else ok += 1
    } catch {
      problems.push({ id, reason: '找不到原件' })
    }
  }
  return { total: ids.length, ok, problems }
}

/** Copy a library item into the episode's media folder and return its local name. */
export async function publishLibraryItem({ workspacePath, episodeMediaDir, id }) {
  const catalog = await readCatalog(workspacePath)
  const item = catalog[id]
  if (!item) throw new LibraryError('素材库里没有这个编号。', 'LIBRARY_MISSING')
  const source = safeItemPath(libraryPaths(workspacePath).root, item.path)
  const ext = extname(source).toLowerCase() || '.mp4'
  const name = `lib-${id}${ext}`
  const destination = join(episodeMediaDir, name)
  await mkdir(episodeMediaDir, { recursive: true })
  await copyFile(source, destination, fsConstants.COPYFILE_FICLONE ?? 0).catch(() => copyFile(source, destination))
  return { file: name, ...item }
}