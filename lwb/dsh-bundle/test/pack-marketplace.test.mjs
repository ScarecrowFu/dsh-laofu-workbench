import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'

async function createPack(root, id, packageName = `@example/lwb-${id}`) {
  await mkdir(root, { recursive: true })
  await writeFile(join(root, 'lwb-pack.json'), `${JSON.stringify({
    schemaVersion: 1,
    id,
    packageName,
    name: id,
    version: '1.0.0',
    description: `${id} fixture`,
    menus: [{ id: 'home', label: 'Home', glyph: 'H', tone: 'blue' }],
  })}\n`)
  await writeFile(join(root, 'package.json'), `${JSON.stringify({
    name: packageName,
    version: '1.0.0',
    type: 'module',
    exports: { '.': './index.mjs', './client': './client.js' },
    dsh: { client: { platform: 'web' } },
  })}\n`)
  await writeFile(join(root, 'index.mjs'), 'export function apply() {}\n')
  await writeFile(join(root, 'client.js'), 'export const apply = () => {}\n')
  return root
}

/**
 * A pack that moved from one checkout to another leaves a registry record
 * pointing at the old path. That record used to shadow the new location
 * forever: the marketplace showed "unavailable", and clicking load could not
 * recover without a manual `pack:remove`.
 */
test('a discovered pack takes over an unavailable registry record after a move', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'lwb-pack-move-'))
  const previous = {
    registry: process.env.LWB_PACK_REGISTRY,
    home: process.env.LWB_DSH_HOME,
    packs: process.env.LWB_PACKS_DIR,
    commercial: process.env.LWB_COMMERCIAL_PACK_DIR,
  }
  process.env.LWB_PACK_REGISTRY = join(root, 'packs.json')
  process.env.LWB_DSH_HOME = join(root, 'dsh-home')
  process.env.LWB_PACKS_DIR = join(root, 'workspace', 'packs')
  process.env.LWB_COMMERCIAL_PACK_DIR = join(root, 'commercial')
  t.after(async () => {
    for (const [name, value] of Object.entries({
      LWB_PACK_REGISTRY: previous.registry,
      LWB_DSH_HOME: previous.home,
      LWB_PACKS_DIR: previous.packs,
      LWB_COMMERCIAL_PACK_DIR: previous.commercial,
    })) {
      if (value === undefined) delete process.env[name]
      else process.env[name] = value
    }
    await rm(root, { recursive: true, force: true })
  })

  const oldSource = await createPack(join(root, 'old', 'pack-a'), 'pack-a')
  const manager = await import(`../../pack-manager.mjs?move=${Date.now()}`)
  await manager.installLwbPack(oldSource)
  await rm(oldSource, { recursive: true, force: true })
  const newSource = await createPack(join(process.env.LWB_PACKS_DIR, 'pack-a'), 'pack-a')

  const market = await manager.marketplaceLwbPacks()
  const row = market.find((pack) => pack.manifest.id === 'pack-a')
  assert.equal(row.available, true)
  assert.equal(row.source, await realpath(newSource))

  await manager.loadMarketplaceLwbPack('pack-a')
  const registry = JSON.parse(await readFile(process.env.LWB_PACK_REGISTRY, 'utf8'))
  assert.equal(registry.packs.find((pack) => pack.id === 'pack-a').source, await realpath(newSource))
})