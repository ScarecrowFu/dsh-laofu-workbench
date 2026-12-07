/**
 * The product's brand record: what the product is called, and what it is.
 *
 * These two questions have different lifetimes, and keeping them in one file
 * is the point. `display` is what a person reads — a rename is a normal,
 * reversible edit. `identity` is what the machinery keys on: the update feed
 * matches a release by `product`, installed users reach the app through
 * `protocolScheme`, their data lives under `productHome`, and the OS treats
 * `appId` as the difference between "the same app" and "a second app".
 *
 * Changing an `identity` field after a release has shipped strands whoever
 * already installed it — the update client stops recognising its own releases,
 * deep links die, and the data directory looks empty. So the identity fields
 * are pinned by `brand.lock.json`, and `npm run brand:check` refuses a change
 * that was not made deliberately.
 *
 * @module lwb/brand
 */
import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const BUNDLE_DIR = dirname(fileURLToPath(import.meta.url))
const PROJECT_ROOT = resolve(BUNDLE_DIR, '..', '..')

export const BRAND_MANIFEST_PATH = ['lwb', 'brand.json']
export const BRAND_LOCK_PATH = ['lwb', 'brand.lock.json']

/** Raised for a malformed brand manifest, or an identity that was not pinned. */
export class LwbBrandError extends Error {}

/**
 * Every field the record must carry. `display.tagline` is deliberately absent:
 * a product without a tagline is a valid product, and an empty string here
 * means "show nothing" rather than "fall back to something".
 */
const REQUIRED = Object.freeze({
  display: ['name', 'nameEn', 'logo'],
  identity: ['product', 'artifactSlug', 'protocolScheme', 'productHome', 'appId'],
})

/** Shapes an identity field has to keep to stay usable by the machinery. */
const IDENTITY_PATTERNS = Object.freeze({
  // The update feed and the artifact names are URL and file-name safe slugs.
  product: /^[a-z][a-z0-9-]{1,62}$/u,
  artifactSlug: /^[a-z][a-z0-9-]{1,62}$/u,
  // A custom URL scheme: lowercase, no digits first, no underscore.
  protocolScheme: /^[a-z][a-z0-9+.-]*$/u,
  // A directory name under the OS app-data root.
  productHome: /^[A-Za-z][A-Za-z0-9._-]{1,62}$/u,
  // A reverse-DNS bundle identifier.
  appId: /^[a-z][a-z0-9-]*(\.[a-z][a-z0-9-]*){2,}$/u,
})

function text(value, label, maxLength = 128) {
  if (typeof value !== 'string') throw new LwbBrandError(`${label} must be text`)
  const trimmed = value.trim()
  if (trimmed.length > maxLength) throw new LwbBrandError(`${label} must be at most ${maxLength} characters`)
  return trimmed
}

function requiredText(value, label, maxLength) {
  const trimmed = text(value, label, maxLength)
  if (trimmed === '') throw new LwbBrandError(`${label} must not be empty`)
  return trimmed
}

function object(value, label) {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) throw new LwbBrandError(`${label} must be an object`)
  return value
}

/**
 * Validate a parsed brand record and return it in its canonical shape.
 *
 * Canonical means: known keys only, trimmed values, and `display.tagline`
 * always present as a string. Two records that mean the same thing therefore
 * serialise identically, which is what makes the identity hash comparable.
 * @param parsed - the parsed `brand.json`.
 * @param label - where the record came from, for error messages.
 * @returns the canonical record.
 */
export function normalizeBrand(parsed, label = 'brand manifest') {
  const source = object(parsed, label)
  const display = object(source.display, `${label}.display`)
  const identity = object(source.identity, `${label}.identity`)

  const normalized = { schemaVersion: 1, display: {}, identity: {} }
  for (const key of REQUIRED.display) {
    normalized.display[key] = requiredText(display[key], `${label}.display.${key}`)
  }
  normalized.display.tagline = text(display.tagline ?? '', `${label}.display.tagline`)

  for (const key of REQUIRED.identity) {
    const value = requiredText(identity[key], `${label}.identity.${key}`)
    const pattern = IDENTITY_PATTERNS[key]
    if (!pattern.test(value)) {
      throw new LwbBrandError(`${label}.identity.${key} must match ${pattern.source}, got ${JSON.stringify(value)}`)
    }
    normalized.identity[key] = value
  }

  // A logo file name, not a path: the asset is resolved inside the bundle's
  // own `assets/` directory, so a record cannot point the browser at an
  // arbitrary location.
  if (normalized.display.logo.includes('/') || normalized.display.logo.includes('\\') || normalized.display.logo.startsWith('.')) {
    throw new LwbBrandError(`${label}.display.logo must be a plain file name inside the bundle assets`)
  }
  return normalized
}

/**
 * Read and validate the brand record this checkout carries.
 * @param projectRoot - repository root; defaults to the one this module sits in.
 * @returns the canonical record.
 */
export async function readBrand(projectRoot = PROJECT_ROOT) {
  const path = join(projectRoot, ...BRAND_MANIFEST_PATH)
  let source
  try {
    source = await readFile(path, 'utf8')
  } catch (error) {
    if (error?.code === 'ENOENT') throw new LwbBrandError(`Brand manifest is missing: ${path}`)
    throw error
  }
  try {
    return normalizeBrand(JSON.parse(source), 'brand manifest')
  } catch (error) {
    if (error instanceof LwbBrandError) throw error
    throw new LwbBrandError(`Brand manifest is not valid JSON: ${path}`)
  }
}

/**
 * A digest of the identity half of a record.
 *
 * Only `identity` is hashed. A rename changes `display` and must not move the
 * digest, or every rename would look like a broken upgrade path.
 * @param brand - a canonical record.
 * @returns the hex digest.
 */
export function identityDigest(brand) {
  const canonical = JSON.stringify(Object.keys(brand.identity).sort().map(key => [key, brand.identity[key]]))
  return createHash('sha256').update(canonical).digest('hex')
}

/**
 * Compare a record against the pinned identity.
 *
 * A missing lock file is reported rather than treated as a pass: an unpinned
 * identity is how a product silently stops being able to update itself, and
 * the check exists to make that visible while it is still cheap to fix.
 * @param brand - the canonical record to check.
 * @param pinned - the `identityDigest` recorded in `brand.lock.json`.
 * @returns `{ ok, reason }`; `ok` is false when the identity moved.
 */
export function verifyIdentity(brand, pinned) {
  if (typeof pinned !== 'string' || pinned.trim() === '') {
    return { ok: false, reason: 'no identity digest is pinned; run `npm run brand:lock` once to record the current identity' }
  }
  const actual = identityDigest(brand)
  if (actual !== pinned.trim()) {
    return { ok: false, reason: `the identity half of lwb/brand.json changed (pinned ${pinned.trim().slice(0, 12)}, now ${actual.slice(0, 12)})` }
  }
  return { ok: true, reason: '' }
}

/** Read the pinned identity digest, or undefined when nothing is pinned yet. */
export async function readPinnedIdentity(projectRoot = PROJECT_ROOT) {
  try {
    const parsed = JSON.parse(await readFile(join(projectRoot, ...BRAND_LOCK_PATH), 'utf8'))
    return typeof parsed?.identityDigest === 'string' ? parsed.identityDigest : undefined
  } catch {
    return undefined
  }
}

/**
 * The subset a browser needs, with the logo resolved to a served URL.
 *
 * The browser gets display fields only. `identity` is the host's business, and
 * shipping it to a page would invite the next pack to branch on it.
 * @param brand - the canonical record.
 * @param logoPath - the URL the host serves the logo asset on.
 * @returns the JSON a page may read.
 */
export function brandForClient(brand, logoPath) {
  return Object.freeze({
    name: brand.display.name,
    nameEn: brand.display.nameEn,
    tagline: brand.display.tagline,
    logo: logoPath,
  })
}

/** The bundle-local directory that holds brand assets. */
export const BRAND_ASSETS_DIR = join(BUNDLE_DIR, 'assets')
