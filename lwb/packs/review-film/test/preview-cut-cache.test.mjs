/**
 * Preview cut cache: reuse a verified FFmpeg cut for an unchanged shot.
 *
 * These tests use synthetic files only. They cover the key's dependence on
 * the verified source digest and every cut argument, the copied-byte digest
 * check, corrupted/missing/linked entries, bounded growth and cancellation.
 */

import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { lstat, mkdtemp, mkdir, readFile, readdir, rm, symlink, utimes, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import {
  CUT_CACHE_MAX_ENTRIES, cutCacheKey, publishCut, pruneCutCache, reuseCut,
} from '../engine/preview-cut-cache.mjs'

const sha = (data) => createHash('sha256').update(data).digest('hex')
const SOURCE_SHA = sha('source-bytes')
const SIGNATURE = ['-nostdin', '-v', 'error', '-y', '-ss', '5.033333333333333', '-t', '5.3',
  '-i', '<source>', '-an', '-vf', 'scale=1920:1080', '-t', '5.2', '<dest>']
const KEY = cutCacheKey(SOURCE_SHA, SIGNATURE)

async function setup(t) {
  const root = await mkdtemp(join(tmpdir(), 'rf-cut-cache-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const cacheDir = join(root, 'cache')
  await mkdir(cacheDir, { recursive: true, mode: 0o700 })
  const source = join(root, 'cut.mp4')
  await writeFile(source, Buffer.from('freshly-cut-bytes-0123456789'))
  const dest = join(root, 'work', 'h1s0v0.mp4')
  return { root, cacheDir, source, dest }
}

test('the cache key binds the source digest and every cut argument', () => {
  assert.match(KEY, /^[0-9a-f]{64}$/u)
  assert.equal(cutCacheKey(SOURCE_SHA, SIGNATURE), KEY)
  assert.notEqual(cutCacheKey(sha('other-bytes'), SIGNATURE), KEY)
  assert.notEqual(cutCacheKey(SOURCE_SHA, [...SIGNATURE].map(a => (a === '5.2' ? '5.3' : a))), KEY)
  assert.equal(cutCacheKey('not-a-digest', SIGNATURE), null)
  assert.equal(cutCacheKey(SOURCE_SHA, []), null)
  assert.equal(cutCacheKey(sha('x'), null), null)
})

test('a published cut is copied and byte-verified on reuse', async (t) => {
  const f = await setup(t)
  await publishCut({ cacheDir: f.cacheDir, key: KEY, source: f.source })
  const cached = await readdir(join(f.cacheDir, 'cuts'))
  assert.deepEqual(cached.sort(), [`${KEY}.json`, `${KEY}.mp4`])

  assert.equal(await reuseCut({ cacheDir: f.cacheDir, key: KEY, dest: f.dest }), true)
  assert.deepEqual(await readFile(f.dest), await readFile(f.source))

  // The cache entry is not handed out by reference: changing the destination
  // after a hit leaves the cache and a later hit intact.
  await writeFile(f.dest, Buffer.from('edited-preview'))
  assert.equal(await reuseCut({ cacheDir: f.cacheDir, key: KEY, dest: f.dest }), true)
  assert.deepEqual(await readFile(f.dest), await readFile(f.source))
})

test('a miss does not create the destination', async (t) => {
  const f = await setup(t)
  assert.equal(await reuseCut({ cacheDir: f.cacheDir, key: KEY, dest: f.dest }), false)
  await assert.rejects(lstat(f.dest), { code: 'ENOENT' })
})

test('a same-size corrupt clip, wrong key, or bad digest is a miss', async (t) => {
  const f = await setup(t)
  await publishCut({ cacheDir: f.cacheDir, key: KEY, source: f.source })
  const clip = join(f.cacheDir, 'cuts', `${KEY}.mp4`)
  const original = await readFile(clip)
  const corrupted = Buffer.from(original)
  corrupted[0] ^= 0xff
  await writeFile(clip, corrupted)
  assert.equal(await reuseCut({ cacheDir: f.cacheDir, key: KEY, dest: f.dest }), false)
  await assert.rejects(lstat(f.dest), { code: 'ENOENT' })

  await writeFile(clip, original)
  const metaPath = join(f.cacheDir, 'cuts', `${KEY}.json`)
  const meta = JSON.parse(await readFile(metaPath, 'utf8'))
  await writeFile(metaPath, JSON.stringify({ ...meta, key: sha('another-key') }))
  assert.equal(await reuseCut({ cacheDir: f.cacheDir, key: KEY, dest: f.dest }), false)

  await writeFile(metaPath, JSON.stringify({ ...meta, sha256: 'zz' }))
  assert.equal(await reuseCut({ cacheDir: f.cacheDir, key: KEY, dest: f.dest }), false)

  await writeFile(metaPath, '{not json')
  assert.equal(await reuseCut({ cacheDir: f.cacheDir, key: KEY, dest: f.dest }), false)

  await writeFile(metaPath, JSON.stringify(meta))
  assert.equal(await reuseCut({ cacheDir: f.cacheDir, key: KEY, dest: f.dest }), true)
})

test('a linked cache entry or linked cache directory is refused', async (t) => {
  const f = await setup(t)
  await publishCut({ cacheDir: f.cacheDir, key: KEY, source: f.source })
  const clip = join(f.cacheDir, 'cuts', `${KEY}.mp4`)
  const poison = join(f.root, 'poison.mp4')
  await writeFile(poison, await readFile(clip))
  await rm(clip)
  await symlink(poison, clip)
  assert.equal(await reuseCut({ cacheDir: f.cacheDir, key: KEY, dest: f.dest }), false)

  // A cacheDir that is a symlink (to a complete, valid cache) is not used.
  const linkDir = join(f.root, 'cache-link')
  await symlink(f.cacheDir, linkDir)
  assert.equal(await reuseCut({ cacheDir: linkDir, key: KEY, dest: f.dest }), false)
  await publishCut({ cacheDir: linkDir, key: KEY, source: f.source })
  assert.equal(await reuseCut({ cacheDir: linkDir, key: KEY, dest: f.dest }), false)

  // A cacheDir that is a plain file degrades to a miss, and publishing is
  // ignored instead of throwing.
  const fileDir = join(f.root, 'cache-file')
  await writeFile(fileDir, 'not a directory')
  assert.equal(await reuseCut({ cacheDir: fileDir, key: KEY, dest: f.dest }), false)
  await publishCut({ cacheDir: fileDir, key: KEY, source: f.source })
  assert.equal(await reuseCut({ cacheDir: fileDir, key: KEY, dest: f.dest }), false)
})

test('cancellation propagates instead of becoming a silent miss', async (t) => {
  const f = await setup(t)
  await publishCut({ cacheDir: f.cacheDir, key: KEY, source: f.source })
  const abort = new AbortController()
  abort.abort()
  await assert.rejects(reuseCut({ cacheDir: f.cacheDir, key: KEY, dest: f.dest, signal: abort.signal }))
  await assert.rejects(publishCut({ cacheDir: f.cacheDir, key: KEY, source: f.source, signal: abort.signal }))
})

test('the cache is bounded by entry count, oldest first and never evicts the new key', async (t) => {
  const f = await setup(t)
  const keys = []
  for (let index = 0; index < CUT_CACHE_MAX_ENTRIES + 3; index += 1) {
    const key = sha(`cut-${index}`)
    keys.push(key)
    const source = join(f.root, `cut-${index}.mp4`)
    await writeFile(source, Buffer.from(`cut-${index}`))
    await publishCut({ cacheDir: f.cacheDir, key, source })
    // Distinct mtimes so "oldest first" is deterministic without waiting.
    const at = new Date(Date.now() - (1000 - index) * 1000)
    await utimes(join(f.cacheDir, 'cuts', `${key}.mp4`), at, at)
  }
  const clips = (await readdir(join(f.cacheDir, 'cuts'))).filter(name => name.endsWith('.mp4'))
  assert.equal(clips.length, CUT_CACHE_MAX_ENTRIES)
  assert.ok(clips.includes(`${keys.at(-1)}.mp4`), 'the just-published key stays')
  assert.ok(!clips.includes(`${keys[0]}.mp4`), 'the oldest key was evicted')
  const metas = (await readdir(join(f.cacheDir, 'cuts'))).filter(name => name.endsWith('.json'))
  assert.equal(metas.length, CUT_CACHE_MAX_ENTRIES)

  // An orphan old temporary file is cleaned up but a fresh one is left alone.
  const oldTemp = join(f.cacheDir, 'cuts', '.orphan.cut.tmp')
  await writeFile(oldTemp, 'partial')
  const old = new Date(Date.now() - 2 * 60 * 60 * 1000)
  await utimes(oldTemp, old, old)
  await pruneCutCache(join(f.cacheDir, 'cuts'), keys.at(-1))
  await assert.rejects(lstat(oldTemp), { code: 'ENOENT' })
})

test('the byte cap evicts old entries and drops the just-published one when it alone is over', async (t) => {
  const f = await setup(t)
  const keys = []
  for (let index = 0; index < 3; index += 1) {
    const key = sha(`byte-cap-${index}`)
    keys.push(key)
    const source = join(f.root, `byte-${index}.mp4`)
    await writeFile(source, Buffer.alloc(100, index + 1))
    await publishCut({ cacheDir: f.cacheDir, key, source })
    const at = new Date(Date.now() - (30 - index) * 1000)
    await utimes(join(f.cacheDir, 'cuts', `${key}.mp4`), at, at)
  }
  const root = join(f.cacheDir, 'cuts')
  await pruneCutCache(root, keys[2], { maxEntries: 10, maxBytes: 250 })
  let clips = (await readdir(root)).filter(name => name.endsWith('.mp4'))
  assert.equal(clips.length, 2, 'the oldest entry is evicted to stay under the byte cap')
  assert.ok(!clips.includes(`${keys[0]}.mp4`))

  await pruneCutCache(root, keys[2], { maxEntries: 10, maxBytes: 50 })
  clips = (await readdir(root)).filter(name => name.endsWith('.mp4'))
  assert.equal(clips.length, 0, 'an entry larger than the whole cap is not kept')
  const metas = (await readdir(root)).filter(name => name.endsWith('.json'))
  assert.equal(metas.length, 0, 'evicted clips leave no orphan sidecars')
})
