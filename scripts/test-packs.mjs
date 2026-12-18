/**
 * Run every capability pack's test suite.
 *
 * The old `unit:test` line named two packs by hand and `arena:test` /
 * `yuchi:test` named the other two, so a fifth pack could be added with a
 * full test directory and `npm test` would still be green. Discovery here is
 * the same rule the marketplace uses: a directory under `lwb/packs/` is a pack
 * unless it starts with `_`, and its `test/*.test.mjs` files are its suite.
 *
 * A repository pack with no test file is a failure, not a silent pass: the
 * template tells authors where tests go, and a pack with none is the case this
 * gate exists to catch.
 *
 * Files run one at a time (`--test-concurrency=1`) because several packs now
 * render video through different engines (Remotion, Hyperframes). Running the
 * files concurrently lets those engines compete for the same browser/GPU
 * resources, which shows up as flaky `getPool` failures, not as a product
 * defect. Serial execution keeps the gate deterministic without skipping or
 * retrying any test.
 *
 * Run: node scripts/test-packs.mjs
 * Also available as `npm run pack:test`; `npm test` includes it.
 */
import { spawn } from 'node:child_process'
import { readdir } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = dirname(dirname(fileURLToPath(import.meta.url)))
const packsRoot = join(root, 'lwb', 'packs')

const packs = []
for (const entry of await readdir(packsRoot, { withFileTypes: true })) {
  if (!entry.isDirectory() || entry.name.startsWith('_')) continue
  const tests = join(packsRoot, entry.name, 'test')
  let files = []
  try {
    files = (await readdir(tests))
      .filter((name) => name.endsWith('.test.mjs'))
      .sort()
      .map((name) => join(tests, name))
  } catch (error) {
    if (error?.code !== 'ENOENT') throw error
  }
  packs.push({ id: entry.name, files })
}

const silent = packs.filter((pack) => pack.files.length === 0).map((pack) => pack.id)
if (silent.length > 0) {
  console.error(`pack tests: no test file for ${silent.join(', ')}; add test/*.test.mjs`)
  process.exit(1)
}

const files = packs.flatMap((pack) => pack.files)
if (files.length === 0) {
  console.log('pack tests: no capability packs in this checkout')
  process.exit(0)
}

console.log(`pack tests: ${files.length} file(s) from ${packs.length} pack(s)`)
const child = spawn(process.execPath, ['--test', '--test-concurrency=1', ...files], {
  cwd: root,
  stdio: 'inherit',
})
const code = await new Promise((resolve) => {
  child.on('error', (error) => {
    console.error(`pack tests could not start: ${error.message}`)
    resolve(1)
  })
  child.on('exit', (exitCode, signal) => {
    if (signal) console.error(`pack tests stopped by ${signal}`)
    resolve(signal ? 1 : exitCode ?? 1)
  })
})
process.exit(code)