import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import test from 'node:test'

import { linkLwbPackForRuntime } from '../pack-runtime-links.mjs'

/**
 * A pack outside this repository has no sibling `pack-sdk/`, so it cannot use
 * the relative `../../pack-sdk/store.mjs` the in-repo template uses. The host
 * links `@scitiger-ai/lwb-pack-sdk` into the pack's own `node_modules` before
 * the Loader imports it; this test exercises that link without starting a host.
 *
 * It is deliberately named `pack-external-link.test.mjs` so the existing
 * `pack-*.test.mjs` unit glob keeps running it after a pack moves.
 */
test('an external pack resolves the SDK through the link the host creates', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'lwb-external-pack-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const source = join(root, 'packs', 'external-pack')
  const profile = join(root, 'profile')
  await mkdir(source, { recursive: true })

  const packageJson = {
    name: '@acme/lwb-external-pack',
    version: '1.0.0',
    type: 'module',
    main: 'index.mjs',
    exports: { '.': './index.mjs', './client': './client.js' },
    dependencies: { ws: '8.18.3' },
    peerDependencies: { '@scitiger-ai/lwb-pack-sdk': '0.1.0' },
    dsh: { client: { platform: 'web', inject: ['@scitiger-ai/lwb-dsh-bundle'] } },
  }
  const manifest = {
    schemaVersion: 1,
    id: 'external-pack',
    packageName: packageJson.name,
    name: 'External pack',
    version: packageJson.version,
    description: 'link fixture',
    menus: [{ id: 'home', label: 'Home' }],
  }
  await writeFile(join(source, 'package.json'), `${JSON.stringify(packageJson, null, 2)}\n`)
  await writeFile(join(source, 'lwb-pack.json'), `${JSON.stringify(manifest, null, 2)}\n`)
  // The exact import an external/private pack must use: no relative pack-sdk.
  await writeFile(join(source, 'store.mjs'), "import { SerialQueue } from '@scitiger-ai/lwb-pack-sdk/store'\nexport const queue = new SerialQueue()\n")
  await writeFile(join(source, 'index.mjs'), 'export const manifest = {}\n')
  await writeFile(join(source, 'client.js'), `window.__ModuleLoader__.load({ id: '${packageJson.name}', factory: () => ({}) })\n`)

  await linkLwbPackForRuntime({ source, manifest }, profile)

  const store = await import(pathToFileURL(join(source, 'store.mjs')).href)
  assert.equal(typeof store.queue.run, 'function', 'the bare SDK import must resolve through the pack-local link')

  const link = join(source, 'node_modules', '@scitiger-ai', 'lwb-pack-sdk')
  assert.equal((await readFile(join(link, 'package.json'), 'utf8')).includes('@scitiger-ai/lwb-pack-sdk'), true)
  // An external pack also has no parent `node_modules`; ordinary dependencies
  // have to resolve through the product install, not only the SDK.
  assert.equal(await readFile(join(source, 'node_modules', 'ws', 'package.json'), 'utf8').then((text) => JSON.parse(text).name), 'ws')
})