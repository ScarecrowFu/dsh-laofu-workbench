import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { existsSync } from 'node:fs'
import { readdir } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import test from 'node:test'

import { inspectLwbPack } from '../dsh-bundle/pack-manager.mjs'

const execFileAsync = promisify(execFile)
const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..')
const template = join(root, 'lwb', 'packs', '_template')

/**
 * The template is the copy-me starting point for every new pack. It is skipped
 * by the marketplace and by the pack test discovery, so this is the only place
 * that notices when its manifest, package identity or browser bundle stops
 * agreeing with each other.
 */
test('the capability-pack template is a valid, testable package', async () => {
  const inspected = await inspectLwbPack(template)
  assert.equal(inspected.manifest.id, 'my-pack')
  assert.equal(inspected.manifest.packageName, '@your-scope/lwb-my-pack')

  const tests = await readdir(join(template, 'test')).catch(() => [])
  assert.ok(tests.some((name) => name.endsWith('.test.mjs')), 'the template must ship at least one test')

  await execFileAsync(process.execPath, ['--test', join(template, 'test', 'manifest.test.mjs')], { cwd: root })
})

test('a copied template is discoverable by the pack test gate', async () => {
  // `_template` is skipped by design, but its test directory has to be shaped
  // the way `scripts/test-packs.mjs` expects once the directory is renamed.
  assert.equal(existsSync(join(template, 'test')), true)
  assert.equal(existsSync(join(template, 'test', 'manifest.test.mjs')), true)
})