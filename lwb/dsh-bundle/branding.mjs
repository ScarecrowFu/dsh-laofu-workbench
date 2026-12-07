/**
 * Serve the product's brand record and mark through the Host.
 *
 * Both routes exist because the browser shell has no other way to learn what
 * the product is called: the bundle that renders the sidebar is compiled
 * separately from the host, so the name cannot be an import. Reading it over
 * HTTP also means a rename needs no rebuild of the client bundle.
 *
 * The logo route keeps its historical path and content type. A product that
 * changes its mark changes the bytes behind that path, not the path, so a page
 * already holding the URL keeps working.
 */
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { BRAND_ASSETS_DIR, brandForClient } from './brand.mjs'

export const LOGO_PATH = '/lwb/branding/logo.png'
export const BRAND_PATH = '/lwb/branding/brand.json'

/**
 * Read the logo named by the brand record.
 *
 * The name comes from the record rather than being fixed here, so switching
 * marks is an edit to `brand.json` plus a file in `assets/`. A missing file is
 * a hard failure: a product that cannot show its own mark should say so at
 * start-up, not render a broken image to every user.
 * @param brand - the canonical brand record.
 * @returns the asset bytes and the type to serve them as.
 */
export async function readBrandLogo(brand, assetsDir = BRAND_ASSETS_DIR) {
  const file = join(assetsDir, brand.display.logo)
  let bytes
  try {
    bytes = await readFile(file)
  } catch (error) {
    if (error?.code === 'ENOENT') {
      throw new Error(`lwb-branding: the logo named by lwb/brand.json does not exist: ${file}`)
    }
    throw error
  }
  const extension = brand.display.logo.split('.').pop()?.toLowerCase()
  const contentType = { png: 'image/png', svg: 'image/svg+xml', webp: 'image/webp', jpg: 'image/jpeg', jpeg: 'image/jpeg' }[extension]
  if (!contentType) {
    throw new Error(`lwb-branding: lwb/brand.json names a logo this host cannot serve: ${brand.display.logo}`)
  }
  return { bytes, contentType }
}

/**
 * Register the logo and brand-record routes.
 * @param ctx - the host context.
 * @param brand - the canonical brand record.
 * @param assetsDir - where the named asset lives; the bundle's own by default.
 */
export async function registerLwbBranding(ctx, brand, assetsDir = BRAND_ASSETS_DIR) {
  const logo = await readBrandLogo(brand, assetsDir)
  const record = JSON.stringify(brandForClient(brand, LOGO_PATH))

  const serve = (body, contentType) => (request, response) => {
    if (!['GET', 'HEAD'].includes(request.method)) {
      response.writeHead(405, { allow: 'GET, HEAD' })
      response.end()
      return
    }
    response.writeHead(200, {
      'content-type': contentType,
      // Both answers are read once per page load and must follow a rename, so
      // a stale copy is worse than a second request.
      'cache-control': 'no-cache',
      'x-content-type-options': 'nosniff',
    })
    response.end(request.method === 'HEAD' ? undefined : body)
  }

  ctx.effect(() => ctx.webServer.register({
    kind: 'exact',
    path: LOGO_PATH,
    handler: serve(logo.bytes, logo.contentType),
  }), 'lwb-branding: product logo')

  ctx.effect(() => ctx.webServer.register({
    kind: 'exact',
    path: BRAND_PATH,
    handler: serve(record, 'application/json; charset=utf-8'),
  }), 'lwb-branding: brand record')
}
