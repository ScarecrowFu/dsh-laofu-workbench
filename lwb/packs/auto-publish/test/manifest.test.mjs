import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import test from 'node:test'

const root = dirname(dirname(fileURLToPath(import.meta.url)))
const manifest = JSON.parse(await readFile(join(root, 'lwb-pack.json'), 'utf8'))
const packageJson = JSON.parse(await readFile(join(root, 'package.json'), 'utf8'))
const client = await readFile(join(root, 'client.js'), 'utf8')

test('manifest and package.json describe the same package', () => {
  assert.equal(packageJson.name, manifest.packageName)
  assert.equal(packageJson.version, manifest.version)
  assert.equal(manifest.id, 'auto-publish')
  assert.ok(manifest.menus.length > 0, 'a pack needs at least one menu')
  assert.ok(manifest.market?.features?.length, 'the marketplace reads market.features')
})

test('the browser bundle registers the package name and the manifest id', () => {
  assert.match(client, new RegExp(`id:\\s*['"]${packageJson.name.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&')}['"]`, 'u'),
    'the module-loader id must be packageName')
  assert.match(client, new RegExp(`packId:\\s*['"]${manifest.id}['"]`, 'u'),
    'the registered packId must be the manifest id')
})

test('every menu id has a page in the browser bundle', () => {
  for (const menu of manifest.menus) {
    assert.match(client, new RegExp(`['"]?${menu.id}['"]?\\s*:`, 'u'), `missing page for menu ${menu.id}`)
  }
})

test('every market feature points at a real menu', () => {
  const ids = new Set(manifest.menus.map((menu) => menu.id))
  for (const feature of manifest.market.features) assert.ok(ids.has(feature.menuId), `unknown menuId ${feature.menuId}`)
})

test('the public pack carries the repository license and no membership gate', () => {
  assert.equal(packageJson.license, 'PolyForm-Noncommercial-1.0.0')
  assert.equal(manifest.access?.membershipRequired, undefined)
})
