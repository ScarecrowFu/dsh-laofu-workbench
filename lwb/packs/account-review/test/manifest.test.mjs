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
  assert.equal(manifest.id, 'account-review')
  assert.equal(manifest.menus.length, 5)
})

test('the browser bundle registers the package name and the manifest id', () => {
  assert.match(client, /id:\s*['"]@scitiger-ai\/lwb-account-review['"]/u)
  assert.match(client, /packId:\s*['"]account-review['"]/u)
})

test('every menu id has a page in the browser bundle', () => {
  for (const menu of manifest.menus) {
    assert.match(client, new RegExp(`\\b${menu.id}\\s*:`, 'u'), `missing page for menu ${menu.id}`)
  }
})

test('market features point at menus that exist', () => {
  const ids = new Set(manifest.menus.map((menu) => menu.id))
  for (const feature of manifest.market.features) assert.ok(ids.has(feature.menuId), feature.menuId)
})
