#!/usr/bin/env node
/**
 * Link the SDK and DSH peers each repository pack declares into that pack's own
 * `node_modules`.
 *
 * The host already does this at mount time. Tests (and a contributor's first
 * `npm test` on a fresh checkout) run before any mount, so a pack's bare
 * `@scitiger-ai/lwb-pack-sdk` import used to resolve only if that developer had
 * loaded every pack once. This script makes the test prerequisite explicit and
 * repeatable.
 *
 * Run: npm run prepare:packs
 * `npm run pack:test` runs it automatically.
 */
import { readdir } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

import { inspectLwbPack } from '../lwb/dsh-bundle/pack-manager.mjs'
import { linkLwbPackDependencies } from '../lwb/dsh-bundle/pack-runtime-links.mjs'
import { linkProductPeers } from '../lwb/profile-setup.mjs'
import { LWB_RUNTIME } from '../lwb/dsh-bundle/runtime-config.mjs'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const packsRoot = join(root, 'lwb', 'packs')

try {
  // The SDK owns the typert/llm seam, so its own peers have to resolve too.
  await linkProductPeers(join(root, 'lwb', 'pack-sdk'))
} catch (error) {
  throw new Error(`prepare:packs needs the pinned DSH checkout under vendor/. Run "npm run setup" first. ${error instanceof Error ? error.message : String(error)}`)
}

const roots = [packsRoot]
if (LWB_RUNTIME.commercialPacksDir) roots.push(join(LWB_RUNTIME.commercialPacksDir, 'packs'))

const linked = []
for (const root of roots) {
  if (!existsSync(root)) continue
  for (const entry of await readdir(root, { withFileTypes: true })) {
    if (!entry.isDirectory() || entry.name.startsWith('_')) continue
    const source = join(root, entry.name)
    if (!existsSync(join(source, 'lwb-pack.json'))) continue
    const pack = await inspectLwbPack(source)
    await linkLwbPackDependencies(pack)
    linked.push(pack.manifest.id)
  }
}

console.log(`prepare:packs linked ${linked.length} capability pack(s): ${linked.sort().join(', ') || '(none)'}`)