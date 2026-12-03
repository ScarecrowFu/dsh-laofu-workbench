import assert from 'node:assert/strict'
import { lstat, mkdtemp, readdir, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { SerialQueue, readJson, writeJsonAtomic } from '../store.mjs'

test('writes a record atomically, privately, and leaves no temporary file', async (t) => {
  const directory = await mkdtemp(join(tmpdir(), 'lwb-pack-store-'))
  t.after(() => rm(directory, { recursive: true, force: true }))
  const file = join(directory, 'record.json')

  await writeJsonAtomic(file, { revision: 1 })
  assert.deepEqual(await readJson(file), { revision: 1 })

  // The second write must replace the first, not merge or truncate it: this is
  // what a pack's read-modify-write cycle depends on after a crash.
  await writeJsonAtomic(file, { revision: 2, extra: true })
  assert.deepEqual(await readJson(file), { revision: 2, extra: true })

  assert.deepEqual(await readdir(directory), ['record.json'], 'rename leaves nothing behind')
  const mode = (await lstat(file)).mode & 0o777
  assert.equal(mode, 0o600, 'pack records stay private to the host account')
})

test('serializes work that shares a key, and lets other keys proceed', async () => {
  const queue = new SerialQueue()
  const log = []
  let release
  const gate = new Promise((resolvePromise) => { release = resolvePromise })

  const first = queue.run('a', async () => { log.push('a1-start'); await gate; log.push('a1-end') })
  const second = queue.run('a', async () => { log.push('a2') })
  const other = queue.run('b', async () => { log.push('b') })

  // `b` is not behind `a1`: the queue is per key, so an unrelated record never
  // waits for a slow one.
  await other
  assert.deepEqual(log, ['a1-start', 'b'])

  release()
  await Promise.all([first, second])
  assert.deepEqual(log, ['a1-start', 'b', 'a1-end', 'a2'])
  assert.equal(queue.size, 0, 'the queue is empty once the last writer leaves')
})

test('a failed operation neither blocks nor swallows the next one', async () => {
  const queue = new SerialQueue()
  await assert.rejects(queue.run('k', async () => { throw new Error('boom') }), /boom/u)
  // The tail stored for the next writer is the swallowed rejection; without that
  // the queue would hand every later caller the same failure.
  assert.equal(await queue.run('k', async () => 'ok'), 'ok')
  assert.equal(queue.size, 0)
})