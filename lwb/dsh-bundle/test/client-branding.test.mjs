import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { BRAND_PATH, LOGO_PATH, registerLwbBranding } from '../branding.mjs'
import { readBrand } from '../brand.mjs'

const brand = await readBrand()

function routeHost() {
  const routes = new Map()
  const disposers = []
  return {
    routes,
    ctx: {
      effect(register) { disposers.push(register()) },
      webServer: { register(route) {
        assert.equal(route.kind, 'exact')
        routes.set(route.path, route)
        return () => routes.delete(route.path)
      } },
    },
    disposeAll() { for (const dispose of disposers) dispose() },
  }
}

function respond(route, method) {
  const response = {
    writeHead(status, headers) { this.status = status; this.headers = headers },
    end(body) { this.body = body },
  }
  route.handler({ method }, response)
  return response
}

test('product logo route serves the asset the brand record names, supports HEAD and disposes', async () => {
  const host = routeHost()
  await registerLwbBranding(host.ctx, brand)
  const route = host.routes.get(LOGO_PATH)
  assert.ok(route, 'the logo route must be registered')
  const png = await readFile(new URL(`../assets/${brand.display.logo}`, import.meta.url))
  assert.equal(png.subarray(1, 4).toString(), 'PNG')
  for (const method of ['GET', 'HEAD', 'POST']) {
    const response = respond(route, method)
    assert.equal(response.status, method === 'POST' ? 405 : 200)
    if (method !== 'POST') assert.equal(response.headers['content-type'], 'image/png')
    assert.deepEqual(response.body, method === 'GET' ? png : undefined)
  }
  host.disposeAll()
  assert.equal(host.routes.size, 0)
})

test('the brand route serves the display half and never the identity half', async () => {
  const host = routeHost()
  await registerLwbBranding(host.ctx, brand)
  const route = host.routes.get(BRAND_PATH)
  assert.ok(route, 'the brand route must be registered')

  const response = respond(route, 'GET')
  assert.equal(response.status, 200)
  assert.match(response.headers['content-type'], /application\/json/u)
  const record = JSON.parse(response.body.toString())
  assert.deepEqual(Object.keys(record).sort(), ['logo', 'name', 'nameEn', 'tagline'])
  assert.equal(record.name, brand.display.name)
  assert.equal(record.nameEn, brand.display.nameEn)
  assert.equal(record.logo, LOGO_PATH)
  // The update key, the URL scheme and the data directory are the host's
  // business; a page that could read them would invite a pack to branch on them.
  for (const key of Object.keys(brand.identity)) {
    assert.equal(record[key], undefined, `the browser must not receive identity.${key}`)
  }
  host.disposeAll()
})

test('both routes refuse a method that is not a read', async () => {
  const host = routeHost()
  await registerLwbBranding(host.ctx, brand)
  for (const path of [LOGO_PATH, BRAND_PATH]) {
    const response = respond(host.routes.get(path), 'POST')
    assert.equal(response.status, 405)
    assert.equal(response.headers.allow, 'GET, HEAD')
  }
  host.disposeAll()
})

test('a logo the record names but the assets do not carry fails at start-up', async () => {
  const missing = { ...brand, display: { ...brand.display, logo: 'no-such-mark.png' } }
  await assert.rejects(
    registerLwbBranding(routeHost().ctx, missing),
    (error) => /does not exist/u.test(error.message),
  )
})

test('a logo this host cannot serve is reported rather than sent with a guessed type', async (t) => {
  // The file has to exist for the type check to be what fails; a missing file
  // is the more fundamental problem and is reported first.
  const root = await mkdtemp(join(tmpdir(), 'lwb-brand-assets-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  await writeFile(join(root, 'mark.txt'), 'not an image')
  const unsupported = { ...brand, display: { ...brand.display, logo: 'mark.txt' } }
  await assert.rejects(
    registerLwbBranding(routeHost().ctx, unsupported, root),
    (error) => /cannot serve/u.test(error.message),
  )
})
