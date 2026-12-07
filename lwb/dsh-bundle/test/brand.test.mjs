import assert from 'node:assert/strict'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { fileURLToPath } from 'node:url'
import { join } from 'node:path'
import test from 'node:test'
import {
  LwbBrandError, brandForClient, identityDigest, normalizeBrand, readBrand, readPinnedIdentity, verifyIdentity,
} from '../brand.mjs'

const PROJECT_ROOT = fileURLToPath(new URL('../../..', import.meta.url))

function record(overrides = {}) {
  return {
    schemaVersion: 1,
    display: { name: '老傅自媒体工作台', nameEn: 'LaoFuWorkbench', tagline: '自媒体创作工作台', logo: 'mark.svg', ...overrides.display },
    identity: {
      product: 'reelboard',
      artifactSlug: 'reelboard',
      protocolScheme: 'reelboard',
      productHome: 'Reelboard',
      appId: 'com.example.reelboard',
      ...overrides.identity,
    },
  }
}

async function temporaryRoot(t) {
  const root = await mkdtemp(join(tmpdir(), 'lwb-brand-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  return root
}

test('the shipped record is valid and its identity matches the pin', async () => {
  const brand = await readBrand(PROJECT_ROOT)
  assert.ok(brand.display.name)
  assert.ok(brand.display.nameEn)
  const verdict = verifyIdentity(brand, await readPinnedIdentity(PROJECT_ROOT))
  assert.equal(verdict.ok, true, verdict.reason)
})

test('a rename moves the display half and leaves the identity digest alone', () => {
  const before = normalizeBrand(record())
  const after = normalizeBrand(record({ display: { name: '砚台', nameEn: 'Inkstone', tagline: '', logo: 'inkstone.svg' } }))
  assert.equal(identityDigest(after), identityDigest(before),
    'a rename must not look like a broken upgrade path')
  assert.equal(verifyIdentity(after, identityDigest(before)).ok, true)
})

test('changing any identity field is refused against the pin', () => {
  const pinned = identityDigest(normalizeBrand(record()))
  for (const [key, value] of Object.entries({
    product: 'other-product',
    artifactSlug: 'other-slug',
    protocolScheme: 'other',
    productHome: 'OtherHome',
    appId: 'com.example.other',
  })) {
    const moved = normalizeBrand(record({ identity: { [key]: value } }))
    const verdict = verifyIdentity(moved, pinned)
    assert.equal(verdict.ok, false, `identity.${key} must not pass the pin`)
    assert.match(verdict.reason, /identity half of lwb\/brand\.json changed/u)
  }
})

test('an unpinned identity is reported rather than treated as a pass', () => {
  const verdict = verifyIdentity(normalizeBrand(record()), undefined)
  assert.equal(verdict.ok, false)
  assert.match(verdict.reason, /no identity digest is pinned/u)
})

test('a missing or empty display field is rejected', () => {
  for (const key of ['name', 'nameEn', 'logo']) {
    const broken = record()
    delete broken.display[key]
    assert.throws(() => normalizeBrand(broken), LwbBrandError, `display.${key} must be required`)
    const blank = record({ display: { [key]: '   ' } })
    assert.throws(() => normalizeBrand(blank), LwbBrandError, `display.${key} must not be blank`)
  }
})

test('a tagline may be absent or empty, and reads as an empty string', () => {
  const absent = record()
  delete absent.display.tagline
  assert.equal(normalizeBrand(absent).display.tagline, '')
  assert.equal(normalizeBrand(record({ display: { tagline: '  ' } })).display.tagline, '')
})

test('a logo must be a file name, not a path', () => {
  for (const logo of ['../secret.png', 'assets/mark.svg', '/etc/passwd', '.hidden']) {
    assert.throws(() => normalizeBrand(record({ display: { logo } })), LwbBrandError, `logo ${logo} must be refused`)
  }
})

test('identity fields keep the shapes the machinery depends on', () => {
  const cases = [
    ['product', 'Uppercase'],
    ['product', '1leading-digit'],
    ['product', 'has space'],
    ['product', 'a'],
    ['artifactSlug', 'UPPER'],
    ['protocolScheme', '1bad'],
    ['protocolScheme', 'has_underscore'],
    ['productHome', 'has space'],
    ['productHome', '1leading'],
    ['appId', 'single'],
    ['appId', 'com.example'],
    ['appId', 'Com.Example.App'],
    ['appId', 'com.1example.app'],
  ]
  for (const [key, value] of cases) {
    assert.throws(
      () => normalizeBrand(record({ identity: { [key]: value } })),
      LwbBrandError,
      `identity.${key} = ${JSON.stringify(value)} must be refused`,
    )
  }
})

test('a missing record is reported with its path', async (t) => {
  const root = await temporaryRoot(t)
  await assert.rejects(readBrand(root), (error) => error instanceof LwbBrandError && /Brand manifest is missing/u.test(error.message))
})

test('a record that is not JSON is reported as such', async (t) => {
  const root = await temporaryRoot(t)
  await mkdir(join(root, 'lwb'), { recursive: true })
  await writeFile(join(root, 'lwb', 'brand.json'), '{ not json')
  await assert.rejects(readBrand(root), (error) => error instanceof LwbBrandError && /not valid JSON/u.test(error.message))
})

test('the browser view carries display fields only', () => {
  const view = brandForClient(normalizeBrand(record()), '/lwb/branding/logo.png')
  assert.deepEqual(Object.keys(view).sort(), ['logo', 'name', 'nameEn', 'tagline'])
  assert.equal(view.name, '老傅自媒体工作台')
  assert.equal(view.logo, '/lwb/branding/logo.png')
})

test('normalising twice produces the same record', () => {
  const once = normalizeBrand(record())
  const twice = normalizeBrand(JSON.parse(JSON.stringify(once)))
  assert.deepEqual(twice, once)
  assert.equal(identityDigest(twice), identityDigest(once))
})

test('field order in the file does not move the identity digest', () => {
  const forward = normalizeBrand(record())
  const reversed = normalizeBrand({
    schemaVersion: 1,
    identity: { appId: 'com.example.reelboard', productHome: 'Reelboard', protocolScheme: 'reelboard', artifactSlug: 'reelboard', product: 'reelboard' },
    display: { logo: 'mark.svg', tagline: '自媒体创作工作台', nameEn: 'LaoFuWorkbench', name: '老傅自媒体工作台' },
  })
  assert.equal(identityDigest(reversed), identityDigest(forward))
})
