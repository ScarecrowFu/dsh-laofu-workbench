import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { validateLwbPackManifest } from '../../../pack-sdk/index.mjs'

const root = dirname(dirname(fileURLToPath(import.meta.url)))
const manifest = JSON.parse(await readFile(join(root, 'lwb-pack.json'), 'utf8'))
const packageJson = JSON.parse(await readFile(join(root, 'package.json'), 'utf8'))
const client = await readFile(join(root, 'client.js'), 'utf8')

test('the manifest is valid and matches the npm identity', () => {
  const normalized = validateLwbPackManifest(manifest)
  assert.equal(normalized.id, 'review-film')
  assert.equal(packageJson.name, normalized.packageName)
  assert.equal(packageJson.version, normalized.version)
  assert.equal(packageJson.license, 'PolyForm-Noncommercial-1.0.0')
  assert.equal(manifest.access, undefined, 'a repository pack must not require membership')
})

test('the browser bundle registers the package name and the manifest id', () => {
  assert.match(client, /id:\s*'@scitiger-ai\/lwb-review-film'/u)
  assert.match(client, /packId:\s*'review-film'/u)
})

test('every menu has a page and a market feature', () => {
  const menus = new Set(manifest.menus.map((menu) => menu.id))
  assert.deepEqual([...menus], ['episodes', 'studio', 'library'])
  for (const menu of menus) {
    assert.match(client, new RegExp(`\\b${menu}:\\s*[A-Z]`, 'u'), `missing page for ${menu}`)
  }
  assert.deepEqual(manifest.market.features.map((feature) => feature.menuId).sort(), [...menus].sort())
})

test('the pack ships no runtime dependency the product would have to guess at', () => {
  assert.equal(packageJson.dependencies, undefined)
  assert.equal(packageJson.peerDependencies['@scitiger-ai/lwb-pack-sdk'], '0.1.0')
  assert.deepEqual(packageJson.dsh.client.inject, ['@scitiger-ai/lwb-dsh-bundle'])
})