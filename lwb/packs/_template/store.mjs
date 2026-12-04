// Relative import: this template lives in `lwb/packs/<id>`, beside `pack-sdk/`.
// A pack kept outside this repository (a private checkout, or `pack:install` of
// an external directory) must import `@scitiger-ai/lwb-pack-sdk/store` instead:
// there is no sibling `pack-sdk/` to resolve, and the host links that package
// into the pack's own node_modules when it loads it.
import { SerialQueue, writeJsonAtomic } from '../../pack-sdk/store.mjs'
import { join } from 'node:path'
import { mkdir, readFile } from 'node:fs/promises'
import { randomUUID } from 'node:crypto'

/**
 * One JSON file per pack workspace, written the way every other pack writes.
 *
 * The two things easy to get wrong — a reader seeing a half-written file, and two
 * writers interleaving a read-modify-write — are the shared module's job; this
 * file only decides what a record is.
 */
export default class TemplateStore {
  constructor(workspacePath) {
    this.path = join(workspacePath, 'records.json')
    this.writes = new SerialQueue()
    this.items = []
  }

  async init() {
    await mkdir(join(this.path, '..'), { recursive: true, mode: 0o700 })
    this.items = await readFile(this.path, 'utf8').then(JSON.parse, (error) => {
      if (error?.code === 'ENOENT') return []
      throw error
    })
    return this
  }

  list() {
    return [...this.items].sort((left, right) => right.createdAt.localeCompare(left.createdAt))
  }

  /** Create one record. Serialized per file, so two clicks cannot interleave. */
  async create(title) {
    const text = String(title ?? '').trim()
    if (!text) throw new Error('标题不能为空。')
    return this.writes.run('records', async () => {
      const record = { id: randomUUID(), title: text.slice(0, 200), createdAt: new Date().toISOString() }
      this.items = [record, ...this.items]
      await writeJsonAtomic(this.path, this.items)
      return record
    })
  }
}