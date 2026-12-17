import assert from 'node:assert/strict'
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { auditLibrary, importLibrary } from '../engine/library.mjs'

async function fixture(t) {
  const root = await mkdtemp(join(tmpdir(), 'rf-lib-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const source = join(root, 'source')
  await mkdir(join(source, '原件'), { recursive: true })
  await mkdir(join(source, '关键帧'), { recursive: true })
  const bytes = Buffer.from('fake video bytes')
  const { createHash } = await import('node:crypto')
  const sha = createHash('sha256').update(bytes).digest('hex')
  await writeFile(join(source, '原件', `${sha}.mp4`), bytes)
  await writeFile(join(source, '关键帧', `${sha}.jpg`), 'sheet')
  await writeFile(join(source, 'catalog.json'), JSON.stringify({
    'EP14-01': { title: '测试素材', kind: 'video', duration: 4, sha256: sha, path: `原件/${sha}.mp4`, sheet: `关键帧/${sha}.jpg`, origin: 'EP14', marks: { 起跑: 1.2 } },
  }))
  return { root, source, workspace: join(root, 'workspace'), sha }
}

test('import copies by hash, keeps marks, and is idempotent', async (t) => {
  const { source, workspace, sha } = await fixture(t)
  const first = await importLibrary({ workspacePath: workspace, sourcePath: source })
  assert.equal(first.imported, 1)
  assert.equal(first.corrupt, 0)
  const second = await importLibrary({ workspacePath: workspace, sourcePath: source })
  assert.equal(second.imported, 0)
  assert.equal(second.reused, 1)
  const audit = await auditLibrary(workspace)
  assert.equal(audit.ok, 1)
  assert.deepEqual(audit.problems, [])
  const { readCatalog } = await import('../engine/library.mjs')
  const catalog = await readCatalog(workspace)
  assert.equal(catalog['EP14-01'].sha256, sha)
  assert.equal(catalog['EP14-01'].marks.起跑, 1.2)
})

test('a corrupt source is reported instead of copied', async (t) => {
  const { source, workspace } = await fixture(t)
  await writeFile(join(source, '原件', 'broken.mp4'), 'different bytes')
  const catalog = JSON.parse(await (await import('node:fs/promises')).readFile(join(source, 'catalog.json'), 'utf8'))
  catalog.broken = { title: '损坏', kind: 'video', sha256: 'a'.repeat(64), path: '原件/broken.mp4', sheet: '关键帧/broken.jpg' }
  await writeFile(join(source, 'catalog.json'), JSON.stringify(catalog))
  const result = await importLibrary({ workspacePath: workspace, sourcePath: source })
  assert.equal(result.corrupt, 1)
  assert.ok(result.problems.some((item) => item.id === 'broken'))
})