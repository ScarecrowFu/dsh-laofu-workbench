import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { readdir, readFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { basename, join, relative, sep } from 'node:path'

const PROJECT_ROOT = fileURLToPath(new URL('../..', import.meta.url))
// The release runner extracts the commercial checkout to its own directory and
// names it in LWB_COMMERCIAL_PACK_DIR; a developer machine keeps it beside this
// repository. Either way the commercial packs are checked when present.
const COMMERCIAL_ROOT = process.env.LWB_COMMERCIAL_PACK_DIR?.trim()
  || join(PROJECT_ROOT, '..', 'dsh-laofu-workbench-commercial')

async function packDirectories(root) {
  if (!existsSync(root)) return []
  const entries = await readdir(root, { withFileTypes: true })
  return entries.filter(entry => entry.isDirectory()).map(entry => join(root, entry.name))
    // `_template` is a starting point, not a pack this checkout ships.
    .filter(directory => !basename(directory).startsWith('_') && existsSync(join(directory, 'lwb-pack.json')))
}

// The Desktop payload runs `npm ci --omit=dev` against the product's own
// package.json and copies packs without their node_modules, so a dependency a
// pack declares only for itself is missing from the build. The packaged
// acceptance finds that only at the very end of a long packaging run; this
// finds it in the unit suite. Where no commercial checkout exists, as in
// public CI, only the public packs are checked.
test('every runtime dependency a pack declares is a product dependency', async () => {
  const product = JSON.parse(await readFile(join(PROJECT_ROOT, 'package.json'), 'utf8'))
  const declared = new Set(Object.keys(product.dependencies ?? {}))
  const directories = [
    ...await packDirectories(join(PROJECT_ROOT, 'lwb', 'packs')),
    ...await packDirectories(join(COMMERCIAL_ROOT, 'packs')),
  ]
  assert.ok(directories.length > 0, 'the checkout must contain capability packs')
  const missing = []
  for (const directory of directories) {
    const manifest = JSON.parse(await readFile(join(directory, 'package.json'), 'utf8'))
    for (const name of Object.keys(manifest.dependencies ?? {})) {
      if (!declared.has(name)) missing.push(`${manifest.name}: ${name}`)
    }
  }
  assert.deepEqual(missing, [], 'declare these in the root package.json dependencies')
})

test('capability packs reach the Remote protocol through the SDK, not directly', async () => {
  // The gateway seam is one upstream API: `Remote`, its decorator context and
  // the service constructor contract. When a pack imports it directly, an
  // upstream change becomes one edit per business package; when it imports the
  // SDK, it stays one edit. `LwbPackGateway` + `declareRemotes` own that seam.
  const forbidden = '@deepseek-ai/dsh-typert-protocol'
  const directories = [
    ...await packDirectories(join(PROJECT_ROOT, 'lwb', 'packs')),
    ...await packDirectories(join(COMMERCIAL_ROOT, 'packs')),
  ]
  const offenders = []
  for (const directory of directories) {
    for (const entry of await readdir(directory, { recursive: true, withFileTypes: true })) {
      if (!entry.isFile() || !/\.(?:mjs|js)$/u.test(entry.name)) continue
      const path = join(entry.parentPath ?? entry.path, entry.name)
      if (path.split(sep).some(part => part === 'node_modules' || part === 'test')) continue
      const source = await readFile(path, 'utf8')
      if (source.includes(forbidden)) offenders.push(relative(PROJECT_ROOT, path))
    }
  }
  assert.deepEqual(offenders, [], `import the SDK gateway instead of ${forbidden}`)
})
