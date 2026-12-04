import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { readdir, readFile } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import test from 'node:test'

const PROJECT_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../..')
const REPOSITORY_LICENSE = 'PolyForm-Noncommercial-1.0.0'
const COMMERCIAL_ROOT = process.env.LWB_COMMERCIAL_PACK_DIR?.trim()
  || join(PROJECT_ROOT, '..', 'dsh-laofu-workbench-commercial')

async function packDirectories(root) {
  if (!existsSync(root)) return []
  return (await readdir(root, { withFileTypes: true }))
    .filter((entry) => entry.isDirectory() && !entry.name.startsWith('_'))
    .map((entry) => join(root, entry.name))
    .filter((directory) => existsSync(join(directory, 'lwb-pack.json')))
}

async function readJson(directory, name) {
  return JSON.parse(await readFile(join(directory, name), 'utf8'))
}

/**
 * Public packs and private packs have to differ in exactly two declarations,
 * and neither difference is enforced by the runtime: a missing `access` makes a
 * paid pack free, and a copied `UNLICENSED` makes a public pack proprietary.
 * Both are review findings unless a test looks for them.
 */
test('every repository pack is public-licensed and not membership-gated', async () => {
  const packs = await packDirectories(join(PROJECT_ROOT, 'lwb', 'packs'))
  assert.ok(packs.length > 0, 'the repository must contain capability packs')
  const offenders = []
  for (const directory of packs) {
    const manifest = await readJson(directory, 'lwb-pack.json')
    const packageJson = await readJson(directory, 'package.json')
    if (packageJson.license !== REPOSITORY_LICENSE) {
      offenders.push(`${manifest.id}: license ${JSON.stringify(packageJson.license)} should be ${REPOSITORY_LICENSE}`)
    }
    if (manifest.access?.membershipRequired === true) {
      offenders.push(`${manifest.id}: a repository-owned pack must not require membership`)
    }
  }
  assert.deepEqual(offenders, [])
})

test('every private pack is proprietary and membership-gated', async () => {
  const packs = await packDirectories(join(COMMERCIAL_ROOT, 'packs'))
  if (packs.length === 0) return // public checkouts and CI have no private packs
  const offenders = []
  for (const directory of packs) {
    const manifest = await readJson(directory, 'lwb-pack.json')
    const packageJson = await readJson(directory, 'package.json')
    if (packageJson.license === REPOSITORY_LICENSE) {
      offenders.push(`${manifest.id}: a private pack cannot ship the public repository license`)
    }
    if (manifest.access?.membershipRequired !== true) {
      offenders.push(`${manifest.id}: a private pack must declare access.membershipRequired`)
    }
  }
  assert.deepEqual(offenders, [])
})

test('the template is allowed to be proprietary but must carry a test', async () => {
  const directory = join(PROJECT_ROOT, 'lwb', 'packs', '_template')
  const packageJson = await readJson(directory, 'package.json')
  assert.ok(['UNLICENSED', REPOSITORY_LICENSE].includes(packageJson.license))
  const tests = await readdir(join(directory, 'test')).catch(() => [])
  assert.ok(tests.some((name) => name.endsWith('.test.mjs')), 'copying the template must produce a pack that passes the test gate')
})