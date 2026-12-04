import assert from 'node:assert/strict'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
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

test('the private checkout obeys the underscore rule and two live sources conflict', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'lwb-pack-conflict-'))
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

  await createPack(join(process.env.LWB_PACKS_DIR, 'pack-a'), 'pack-a')
  await createPack(join(process.env.LWB_COMMERCIAL_PACK_DIR, 'packs', 'pack-b'), 'pack-b')
  await createPack(join(process.env.LWB_COMMERCIAL_PACK_DIR, 'packs', '_wip'), 'wip')
  const manager = await import(`../../pack-manager.mjs?conflict=${Date.now()}`)

  const market = await manager.marketplaceLwbPacks()
  assert.deepEqual(market.map((pack) => pack.manifest.id).sort(), ['pack-a', 'pack-b'])

  // A broken manifest must keep a row that says why. Dropping it silently is
  // what makes "I added a pack and nothing appeared" impossible to diagnose.
  const broken = join(process.env.LWB_PACKS_DIR, 'broken-pack')
  await mkdir(broken, { recursive: true })
  await writeFile(join(broken, 'lwb-pack.json'), '{ not json\n')
  const withBroken = await manager.marketplaceLwbPacks()
  const brokenRow = withBroken.find((pack) => pack.manifest.id === 'broken-pack')
  assert.equal(brokenRow.available, false)
  assert.match(brokenRow.error, /not valid JSON|manifest/u)
  assert.ok(brokenRow.manifest.menus.length > 0, 'the browser catalog rejects a pack with no menu')

  await createPack(join(process.env.LWB_COMMERCIAL_PACK_DIR, 'packs', 'pack-a'), 'pack-a')
  await assert.rejects(manager.marketplaceLwbPacks(), /conflicting sources/u)
})