import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { readdir, readFile } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import test from 'node:test'

const PROJECT_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../..')
const COMMERCIAL_ROOT = process.env.LWB_COMMERCIAL_PACK_DIR?.trim()
  || join(PROJECT_ROOT, '..', 'dsh-laofu-workbench-commercial')

async function gateways(root) {
  if (!existsSync(root)) return []
  const entries = await readdir(root, { withFileTypes: true })
  const files = []
  for (const entry of entries) {
    if (!entry.isDirectory() || entry.name.startsWith('_')) continue
    const file = join(root, entry.name, 'gateway.mjs')
    if (existsSync(file)) files.push(file)
  }
  return files
}

/**
 * The host cannot intercept a pack's own Typert remotes, so the membership and
 * workspace gate lives in the pack gateway: every browser-callable method has to
 * run through the pack scope's `request()`. This gate is deliberately static and
 * blunt — it catches a new gateway that never learned the rule, not a single
 * method that bypasses it — because the alternative is trusting review.
 */
test('every capability-pack gateway routes browser calls through the pack scope', async () => {
  const files = [
    ...await gateways(join(PROJECT_ROOT, 'lwb', 'packs')),
    ...await gateways(join(COMMERCIAL_ROOT, 'packs')),
  ]
  assert.ok(files.length > 0, 'the repository must contain capability-pack gateways')
  const offenders = []
  for (const file of files) {
    const source = await readFile(file, 'utf8')
    if (!/\.request\s*\(/u.test(source)) offenders.push(`${file}: no scope.request()`)
    if (/\.rpc\??\.call\b/u.test(source)) offenders.push(`${file}: calls the RPC connection directly`)
  }
  assert.deepEqual(offenders, [])
})

test('the template demonstrates the same scope gate', async () => {
  const file = join(PROJECT_ROOT, 'lwb', 'packs', '_template', 'gateway.mjs')
  const source = await readFile(file, 'utf8')
  assert.match(source, /\.request\s*\(/u)
})
