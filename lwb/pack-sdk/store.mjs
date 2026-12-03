import { randomUUID } from 'node:crypto'
import { readFile, rename, writeFile } from 'node:fs/promises'

/**
 * Durable JSON state for capability packs.
 *
 * Every pack that keeps records needs the same three properties, and each one
 * wrote its own copy: a reader must never see a half-written file, two writers
 * must not interleave a read-modify-write, and a crash must leave the previous
 * record intact rather than a truncated one. One of them had the queue pasted
 * four times inside a single file.
 *
 * This lives in the SDK rather than in the host because it is not a service the
 * host hands out — it is file plumbing a pack runs in its own workspace. Packs
 * import it relatively (`../../pack-sdk/store.mjs`): the product tree ships
 * `lwb/packs/<id>` beside `lwb/pack-sdk`, and that layout is the same in a
 * checkout and in a packaged build.
 */

/**
 * Write text or bytes so a reader sees either the previous file or the new one.
 *
 * `rename` is atomic within a filesystem, so a crash can leave a temporary file
 * behind but never a half-written record. The mode keeps the file private to the
 * account running the host: pack workspaces hold conversation content and
 * provider settings.
 */
export async function writeAtomic(path, data, { mode = 0o600, encoding } = {}) {
  const temporary = `${path}.${randomUUID()}.tmp`
  // `wx`: a name that already exists is a bug worth failing on, never a file to
  // truncate. The UUID makes it unreachable in practice.
  await writeFile(temporary, data, encoding ? { encoding, mode, flag: 'wx' } : { mode, flag: 'wx' })
  await rename(temporary, path)
}

/** Write `value` as pretty-printed JSON through {@link writeAtomic}. */
export async function writeJsonAtomic(path, value, options = {}) {
  await writeAtomic(path, `${JSON.stringify(value, null, 2)}\n`, options)
}

/** Read one JSON record. Callers own the "missing or corrupt" decision. */
export async function readJson(path) {
  return JSON.parse(await readFile(path, 'utf8'))
}

/**
 * Serialize read-modify-write cycles that share a key.
 *
 * The queue is per key so unrelated records do not wait on each other, and the
 * last one out removes it so a long-lived host does not keep an entry for every
 * key it ever touched.
 */
export class SerialQueue {
  constructor() {
    this.tails = new Map()
  }

  /** Number of keys with work queued or running. Zero when the queue is idle. */
  get size() {
    return this.tails.size
  }

  run(key, operation) {
    const previous = this.tails.get(key) || Promise.resolve()
    const result = previous.then(operation)
    // The tail swallows the rejection so one failed operation cannot poison every
    // later one; the caller still receives the original result.
    const tail = result.catch(() => {})
    this.tails.set(key, tail)
    return result.finally(() => {
      if (this.tails.get(key) === tail) this.tails.delete(key)
    })
  }
}