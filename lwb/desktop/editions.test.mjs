import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, readdir, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { fileURLToPath } from 'node:url'
import { join } from 'node:path'
import { LwbEditionError, loadEditionManifest, resolveEdition } from './editions.mjs'

const PROJECT_ROOT = fileURLToPath(new URL('../..', import.meta.url))
// The release runner extracts the private checkout elsewhere and names it in
// LWB_COMMERCIAL_PACK_DIR; a developer machine keeps it beside this repository.
// Either way the private packs are only checked when a checkout supplies them.
const COMMERCIAL_ROOT = process.env.LWB_COMMERCIAL_PACK_DIR?.trim()
  || join(PROJECT_ROOT, '..', 'dsh-laofu-workbench-commercial')

async function temporaryRoot(t) {
  const root = await mkdtemp(join(tmpdir(), 'lwb-edition-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  return root
}

/** Write a pack directory that satisfies the same rules the host applies. */
async function writePack(root, { id, packageName, version = '1.0.0', directory = id }) {
  const dir = join(root, directory)
  await mkdir(dir, { recursive: true })
  await writeFile(join(dir, 'lwb-pack.json'), JSON.stringify({
    schemaVersion: 1,
    id,
    packageName,
    name: id,
    version,
    description: `${id} fixture`,
    menus: [{ id: 'main', label: id }],
  }))
  await writeFile(join(dir, 'package.json'), JSON.stringify({
    name: packageName,
    version,
    type: 'module',
    main: 'index.mjs',
    exports: { '.': './index.mjs', './client': './client.js' },
    dsh: { client: { platform: 'web', inject: ['@scitiger-ai/lwb-dsh-bundle'] } },
  }))
  await writeFile(join(dir, 'index.mjs'), 'export const manifest = {}\n')
  await writeFile(join(dir, 'client.js'), 'export default {}\n')
  return dir
}

/**
 * Write a project whose lwb/desktop/editions.json holds the given manifest.
 *
 * A brand record is written alongside it because product identity now resolves
 * from `lwb/brand.json`: a fixture that only writes an edition manifest would
 * fail on the identity lookup before reaching the pack rules it means to test.
 */
async function writeProjectManifest(root, manifest) {
  await mkdir(join(root, 'lwb', 'desktop'), { recursive: true })
  await writeFile(join(root, 'lwb', 'desktop', 'editions.json'), JSON.stringify(manifest, null, 2))
  await writeFile(join(root, 'lwb', 'brand.json'), JSON.stringify({
    schemaVersion: 1,
    display: { name: 'Fixture', nameEn: 'Fixture', tagline: '', logo: 'fixture-logo.png' },
    identity: {
      product: 'fixture',
      artifactSlug: 'fixture',
      protocolScheme: 'fixture',
      productHome: 'FixtureHome',
      appId: 'com.example.fixture',
    },
  }, null, 2))
}

function editionFixture(overrides = {}) {
  return {
    productName: 'Fixture',
    artifactName: 'fixture-${version}-${os}-${arch}.${ext}',
    productHome: 'FixtureHome',
    protocolScheme: 'fixture',
    packs: [{ id: 'pack-one' }],
    ...overrides,
  }
}

test('the shipped manifest declares community as the default', async () => {
  const manifest = await loadEditionManifest(PROJECT_ROOT)
  assert.deepEqual(manifest.names, ['commercial', 'community'])
  assert.equal(manifest.default, 'community')
  assert.ok(manifest.editions.community.packs.every((pack) => pack.source === undefined),
    'the public build input must not depend on a private checkout')
})

/** Pack ids this checkout owns: a directory under `lwb/packs`, `_` excluded. */
async function repositoryPackIds() {
  const packsRoot = join(PROJECT_ROOT, 'lwb', 'packs')
  return (await readdir(packsRoot, { withFileTypes: true }))
    .filter(entry => entry.isDirectory() && !entry.name.startsWith('_') && existsSync(join(packsRoot, entry.name, 'lwb-pack.json')))
    .map(entry => entry.name)
    .sort()
}

test('the community edition resolves every repository-owned pack', async () => {
  const repository = await repositoryPackIds()
  const manifest = await loadEditionManifest(PROJECT_ROOT)
  const edition = await resolveEdition(manifest, 'community', {
    projectRoot: PROJECT_ROOT,
    ownedPacks: new Set(repository),
  })
  assert.deepEqual(edition.packs.map(pack => pack.id).sort(), repository)
  assert.ok(edition.packs.every(pack => pack.source.startsWith(PROJECT_ROOT)), 'community packages only this repository')
  assert.equal(edition.productHome, 'LaofuWorkbench')
  assert.equal(edition.protocolScheme, 'lwb')
})

// A source-less entry has to be a directory this checkout owns. That is what
// makes the edition manifest safe to edit when a pack moves: a pack in the
// private checkout must say `source`, and a source-less entry cannot point at
// a pack this repository does not have. The exact set of packs is deliberately
// not hard-coded, so adding one does not require editing this test.
test('every source-less entry in every shipped edition is a repository-owned pack', async () => {
  const repository = await repositoryPackIds()
  const manifest = await loadEditionManifest(PROJECT_ROOT)
  const checkout = process.env.LWB_COMMERCIAL_PACK_DIR?.trim() || COMMERCIAL_ROOT
  const checkoutPresent = existsSync(join(checkout, 'packs'))
  for (const name of manifest.names) {
    const sourceLess = manifest.editions[name].packs
      .filter(pack => pack.source === undefined)
      .map(pack => pack.id)
      .sort()
    assert.deepEqual(sourceLess, repository, `${name} must list every repository pack without a source, and no one else`)
    for (const pack of manifest.editions[name].packs) {
      if (pack.source !== undefined) assert.match(pack.source, /\$\{LWB_COMMERCIAL_PACK_DIR\}/u, `${name}/${pack.id} source must be a pinned commercial checkout`)
    }
    // Resolve each edition so a bad source path or a broken pack manifest is a
    // test failure, not a build-time surprise. A sourced edition needs the
    // private checkout; public CI does not have it, so only resolve then.
    const sourced = manifest.editions[name].packs.some(pack => pack.source !== undefined)
    if (!sourced) {
      const edition = await resolveEdition(manifest, name, { projectRoot: PROJECT_ROOT, ownedPacks: new Set(repository), env: {} })
      assert.deepEqual(edition.packs.map(pack => pack.id).sort(), repository)
      assert.ok(edition.packs.every(pack => pack.source.startsWith(PROJECT_ROOT)), `${name} packages only this repository`)
    } else if (checkoutPresent) {
      const edition = await resolveEdition(manifest, name, {
        projectRoot: PROJECT_ROOT,
        ownedPacks: new Set(repository),
        env: { ...process.env, LWB_COMMERCIAL_PACK_DIR: checkout },
      })
      assert.deepEqual(edition.packs.map(pack => pack.id).sort(), manifest.editions[name].packs.map(pack => pack.id).sort())
    }
  }
})

test('a sourced pack makes the private checkout mandatory', async (t) => {
  const root = await temporaryRoot(t)
  await writePack(root, { id: 'pack-one', packageName: '@acme/pack-one', directory: 'lwb/packs/pack-one' })
  await writeProjectManifest(root, {
    schemaVersion: 1,
    default: 'community',
    editions: {
      community: editionFixture(),
      commercial: editionFixture({ packs: [{ id: 'pack-one' }, { id: 'private-one', source: '${LWB_COMMERCIAL_PACK_DIR}/packs/private-one' }] }),
    },
  })
  const manifest = await loadEditionManifest(root)
  await assert.rejects(
    resolveEdition(manifest, 'commercial', { projectRoot: root, ownedPacks: new Set(['pack-one']), env: {} }),
    (error) => error instanceof LwbEditionError && /LWB_COMMERCIAL_PACK_DIR/u.test(error.message),
  )
})

test('a sourced pack resolves from its pinned checkout', async (t) => {
  const root = await temporaryRoot(t)
  await writePack(root, { id: 'pack-one', packageName: '@acme/pack-one', directory: 'lwb/packs/pack-one' })
  const commercial = join(root, 'commercial-checkout')
  const privateOne = await writePack(root, {
    id: 'private-one',
    packageName: '@acme/private-one',
    directory: 'commercial-checkout/packs/private-one',
  })
  await writeProjectManifest(root, {
    schemaVersion: 1,
    default: 'community',
    editions: {
      community: editionFixture(),
      commercial: editionFixture({ packs: [{ id: 'pack-one' }, { id: 'private-one', source: '${LWB_COMMERCIAL_PACK_DIR}/packs/private-one' }] }),
    },
  })
  const manifest = await loadEditionManifest(root)
  const edition = await resolveEdition(manifest, 'commercial', {
    projectRoot: root,
    ownedPacks: new Set(['pack-one']),
    env: { LWB_COMMERCIAL_PACK_DIR: commercial },
  })
  assert.deepEqual(edition.packs.map(pack => pack.id), ['pack-one', 'private-one'])
  assert.equal(edition.packs[1].source, await realpath(privateOne))
})

test('a source-less pack must be owned by this repository', async (t) => {
  const root = await temporaryRoot(t)
  await writePack(root, { id: 'pack-one', packageName: '@acme/pack-one' })
  await writeProjectManifest(root, { schemaVersion: 1, default: 'community', editions: { community: editionFixture() } })
  const manifest = await loadEditionManifest(root)
  await assert.rejects(
    resolveEdition(manifest, 'community', { projectRoot: root, ownedPacks: new Set() }),
    (error) => error instanceof LwbEditionError && /not owned by this repository/u.test(error.message),
  )
})

test('a resolved pack must match the id the edition declares', async (t) => {
  const root = await temporaryRoot(t)
  const other = await writePack(root, { id: 'something-else', packageName: '@acme/something-else' })
  await writeProjectManifest(root, {
    schemaVersion: 1,
    default: 'private',
    editions: { private: editionFixture({ packs: [{ id: 'pack-one', source: '${FIXTURE_PACK}' }] }) },
  })
  const manifest = await loadEditionManifest(root)
  await assert.rejects(
    resolveEdition(manifest, 'private', { projectRoot: root, env: { FIXTURE_PACK: other } }),
    (error) => error instanceof LwbEditionError && /resolves to capability pack something-else/u.test(error.message),
  )
})

test('community cannot declare a private source', async (t) => {
  const root = await temporaryRoot(t)
  const external = await writePack(root, { id: 'pack-one', packageName: '@acme/pack-one' })
  await writeProjectManifest(root, {
    schemaVersion: 1,
    default: 'community',
    editions: { community: editionFixture({ packs: [{ id: 'pack-one', source: '${FIXTURE_PACK}' }] }) },
  })
  const manifest = await loadEditionManifest(root)
  await assert.rejects(
    resolveEdition(manifest, 'community', { projectRoot: root, env: { FIXTURE_PACK: external } }),
    (error) => error instanceof LwbEditionError && /community ships only repository-owned packs/u.test(error.message),
  )
})

test('one edition cannot reuse a packageName', async (t) => {
  const root = await temporaryRoot(t)
  await writePack(root, { id: 'pack-one', packageName: '@acme/same', directory: 'lwb/packs/pack-one' })
  await writePack(root, { id: 'pack-two', packageName: '@acme/same', directory: 'lwb/packs/pack-two' })
  await writeProjectManifest(root, {
    schemaVersion: 1,
    default: 'community',
    editions: { community: editionFixture({ packs: [{ id: 'pack-one' }, { id: 'pack-two' }] }) },
  })
  const manifest = await loadEditionManifest(root)
  await assert.rejects(
    resolveEdition(manifest, 'community', { projectRoot: root, ownedPacks: new Set(['pack-one', 'pack-two']) }),
    (error) => error instanceof LwbEditionError && /reuses packageName/u.test(error.message),
  )
})

test('a pack source must expand to an absolute directory', async (t) => {
  const root = await temporaryRoot(t)
  await writeProjectManifest(root, {
    schemaVersion: 1,
    default: 'private',
    editions: { private: editionFixture({ packs: [{ id: 'pack-one', source: '${FIXTURE_PACK}' }] }) },
  })
  const manifest = await loadEditionManifest(root)
  await assert.rejects(
    resolveEdition(manifest, 'private', { projectRoot: root, env: { FIXTURE_PACK: 'relative/dir' } }),
    (error) => error instanceof LwbEditionError && /must be absolute/u.test(error.message),
  )
})

test('an unresolvable pack directory is reported, not ignored', async (t) => {
  const root = await temporaryRoot(t)
  await writeProjectManifest(root, {
    schemaVersion: 1,
    default: 'private',
    editions: { private: editionFixture({ packs: [{ id: 'pack-one', source: '${FIXTURE_PACK}' }] }) },
  })
  const manifest = await loadEditionManifest(root)
  await assert.rejects(
    resolveEdition(manifest, 'private', { projectRoot: root, env: { FIXTURE_PACK: join(root, 'absent') } }),
    (error) => error instanceof LwbEditionError && /cannot be packaged/u.test(error.message),
  )
})

test('an unknown edition lists the declared ones', async () => {
  const manifest = await loadEditionManifest(PROJECT_ROOT)
  await assert.rejects(
    resolveEdition(manifest, 'enterprise', { projectRoot: PROJECT_ROOT, ownedPacks: new Set() }),
    (error) => error instanceof LwbEditionError && /declared editions: commercial, community/u.test(error.message),
  )
})

test('a malformed edition manifest is rejected', async (t) => {
  const cases = [
    ['wrong schemaVersion', { schemaVersion: 2, default: 'community', editions: { community: editionFixture() } }],
    ['no editions', { schemaVersion: 1, default: 'community', editions: {} }],
    ['missing default', { schemaVersion: 1, editions: { community: editionFixture() } }],
    ['undeclared default', { schemaVersion: 1, default: 'other', editions: { community: editionFixture() } }],
    ['bad edition name', { schemaVersion: 1, default: 'Community', editions: { Community: editionFixture() } }],
    ['artifactName without a version', { schemaVersion: 1, default: 'community', editions: { community: editionFixture({ artifactName: 'fixed.${ext}' }) } }],
    ['no packs', { schemaVersion: 1, default: 'community', editions: { community: editionFixture({ packs: [] }) } }],
    ['duplicate pack ids', { schemaVersion: 1, default: 'community', editions: { community: editionFixture({ packs: [{ id: 'pack-one' }, { id: 'pack-one' }] }) } }],
    ['bad pack id', { schemaVersion: 1, default: 'community', editions: { community: editionFixture({ packs: [{ id: 'Pack_One' }] }) } }],
    ['bad protocol scheme', { schemaVersion: 1, default: 'community', editions: { community: editionFixture({ protocolScheme: '1bad' }) } }],
  ]
  for (const [label, manifest] of cases) {
    const root = await temporaryRoot(t)
    await writeProjectManifest(root, manifest)
    await assert.rejects(loadEditionManifest(root), LwbEditionError, `expected rejection for ${label}`)
  }
})

test('a missing edition manifest is reported with its path', async (t) => {
  const root = await temporaryRoot(t)
  await assert.rejects(
    loadEditionManifest(root),
    (error) => error instanceof LwbEditionError && /Edition manifest is missing/u.test(error.message),
  )
})

test('every capability pack in the repository is shipped by every build input', async () => {
  // Adding a pack is a directory and a manifest; forgetting `editions.json` is
  // silent — the marketplace scans `lwb/packs/` in a checkout, so the pack shows
  // up on a developer machine and simply is not in the product. This is the test
  // that turns that into a red run.
  const packsRoot = join(PROJECT_ROOT, 'lwb', 'packs')
  const repository = (await readdir(packsRoot, { withFileTypes: true }))
    // `_`-prefixed directories are not packs; `_template` is the copy-me starting
    // point and ships nowhere.
    .filter(entry => entry.isDirectory() && !entry.name.startsWith('_') && existsSync(join(packsRoot, entry.name, 'lwb-pack.json')))
    .map(entry => entry.name)
    .sort()
  assert.ok(repository.length > 0, 'the repository must contain at least one capability pack')

  const manifest = await loadEditionManifest(PROJECT_ROOT)
  for (const name of manifest.names) {
    const listed = new Set(manifest.editions[name].packs.map(pack => pack.id))
    const missing = repository.filter(id => !listed.has(id))
    assert.deepEqual(missing, [], `edition ${name} does not ship ${missing.join(', ')}; add it to lwb/desktop/editions.json`)
  }
})

test('every pack in the private checkout is declared by the commercial build input', async () => {
  // The mirror of the test above, for the packs that do not live here. A private
  // pack reaches a build only when the *snapshot's* editions.json names it; a
  // pack that sits in the checkout but is not listed is linked into the build's
  // runtime and then quietly left out of the payload. Nothing else reads the
  // checkout's own packs/ directory, so this is the run that would otherwise be
  // green while the release ships without the pack.
  const packsRoot = join(COMMERCIAL_ROOT, 'packs')
  if (!existsSync(packsRoot)) return // public checkouts and CI have no private packs
  const shipped = (await readdir(packsRoot, { withFileTypes: true }))
    // `_` marks work in progress that is not a pack yet, the same rule the
    // marketplace and the repository coverage test use.
    .filter(entry => entry.isDirectory() && !entry.name.startsWith('_') && existsSync(join(packsRoot, entry.name, 'lwb-pack.json')))
    .map(entry => entry.name)
    .sort()

  const manifest = await loadEditionManifest(PROJECT_ROOT)
  const listed = new Set(manifest.editions.commercial.packs.map(pack => pack.id))
  assert.deepEqual(
    shipped.filter(id => !listed.has(id)),
    [],
    `the commercial edition does not ship ${shipped.filter(id => !listed.has(id)).join(', ')}; declare it with a source in lwb/desktop/editions.json (or prefix the directory with _ while it is not part of a build)`,
  )
})
