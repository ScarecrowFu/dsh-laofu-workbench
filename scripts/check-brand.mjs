/**
 * Check the brand record, and report where a rename has not landed yet.
 *
 * Two different questions, so two different verdicts:
 *
 * - The identity half must not move. A changed `product`, `protocolScheme`,
 *   `productHome` or `appId` strands installations that already exist, so this
 *   exits non-zero and says which field moved. `--lock` re-pins deliberately.
 * - A rename is allowed to be incomplete in prose. README and the guides name
 *   the product in sentences nobody generates, so this reports the files still
 *   carrying the previous name and leaves the edit to a person. It never fails
 *   the build on prose, because "the docs mention the old name" is a normal
 *   state for a few commits after a rename.
 */
import { readFile, readdir, writeFile } from 'node:fs/promises'
import { join, relative, resolve } from 'node:path'
import { dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { BRAND_LOCK_PATH, identityDigest, readBrand, readPinnedIdentity, verifyIdentity } from '../lwb/dsh-bundle/brand.mjs'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const relock = process.argv.includes('--lock')

/** Directories whose prose names the product and is not generated. */
const PROSE_DIRECTORIES = ['docs', 'lwb', 'notes']
/** Files at the root that name the product. */
const PROSE_FILES = ['README.md', 'CONTRIBUTING.md', 'THIRD_PARTY_NOTICES.md']
const PROSE_EXTENSIONS = new Set(['.md', '.json'])
/** Generated or vendored trees that are not ours to edit. */
const SKIP = new Set(['node_modules', 'vendor', '.git', 'dist', 'local', '.tooling', '.workbuddy', '.lwb'])

async function* proseFiles(directory) {
  let entries
  try {
    entries = await readdir(directory, { withFileTypes: true })
  } catch {
    return
  }
  for (const entry of entries) {
    if (SKIP.has(entry.name)) continue
    const path = join(directory, entry.name)
    if (entry.isDirectory()) { yield* proseFiles(path); continue }
    if (!entry.isFile()) continue
    const dot = entry.name.lastIndexOf('.')
    if (dot > 0 && PROSE_EXTENSIONS.has(entry.name.slice(dot))) yield path
  }
}

const brand = await readBrand(ROOT)

// The current names are never reported as drift, and neither is the identity
// slug: `laofu-workbench` is a frozen machine key that prose legitimately
// still contains in clone URLs, package names and artifact names.
const currentNames = new Set([brand.display.name, brand.display.nameEn].filter(Boolean))
const frozenSlugs = new Set([brand.identity.product, brand.identity.artifactSlug, brand.identity.productHome])

const drift = []
const candidates = [
  ...PROSE_FILES.map(file => join(ROOT, file)),
  ...PROSE_DIRECTORIES.flatMap(directory => [join(ROOT, directory)]),
]
for (const candidate of candidates) {
  for await (const path of proseFiles(candidate)) {
    const relativePath = relative(ROOT, path)
    if (relativePath === BRAND_LOCK_PATH.join('/') || relativePath.endsWith('brand.json')) continue
    const text = await readFile(path, 'utf8')
    for (const name of [...currentNames, ...frozenSlugs]) {
      // The lock file records a digest, not a name; nothing else needs skipping.
      if (!text.includes(name)) continue
      const count = text.split(name).length - 1
      drift.push({ file: relativePath, name, count })
    }
  }
}

if (relock) {
  const digest = identityDigest(brand)
  await writeFile(join(ROOT, ...BRAND_LOCK_PATH), `${JSON.stringify({ schemaVersion: 1, identityDigest: digest }, null, 2)}\n`)
  console.log(`Pinned the current identity: ${digest}`)
  console.log('Only do this when the identity change is intended; it is not reversible for installed users.')
  process.exit(0)
}

const pinned = await readPinnedIdentity(ROOT)
const verdict = verifyIdentity(brand, pinned)
console.log(`Brand: ${brand.display.name} / ${brand.display.nameEn}`)
console.log(`Identity: ${brand.identity.product} · scheme ${brand.identity.protocolScheme} · home ${brand.identity.productHome}`)

if (!verdict.ok) {
  console.error(`\nIdentity is not pinned to what this checkout declares: ${verdict.reason}`)
  console.error('A changed identity strands installations that already exist: they stop recognising their own')
  console.error('releases, deep links die, and the data directory looks empty.')
  console.error('If the change is intended, run `npm run brand:lock` and say so in the commit.')
  process.exit(1)
}
console.log('Identity matches the pinned digest.')

if (drift.length > 0) {
  console.log(`\n${drift.length} place(s) name the product and are not generated from lwb/brand.json:`)
  for (const entry of drift) console.log(`  ${entry.file} — ${entry.name} ×${entry.count}`)
  console.log('\nThese are prose or frozen machine keys. Edit the prose by hand; leave the slugs alone.')
} else {
  console.log('No prose names the product outside lwb/brand.json.')
}
