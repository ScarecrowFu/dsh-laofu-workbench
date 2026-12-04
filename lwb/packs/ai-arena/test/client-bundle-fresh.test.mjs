import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'

const HERE = fileURLToPath(new URL('..', import.meta.url))

/**
 * `client.js` is a build artifact, not source.
 *
 * The other client tests look for markers in the built file, which catches a
 * removed feature but not an edited one: a function can change in
 * `client-source.mjs`, the page keep rendering the old body, and every marker
 * still pass. This rebuilds with the same options and compares the bytes.
 *
 * Run `npm run arena:build` when this fails.
 */
test('client.js is the current build of client-source.mjs', async () => {
  const result = await build({
    entryPoints: [join(HERE, 'client-source.mjs')],
    bundle: true,
    write: false,
    format: 'cjs',
    platform: 'browser',
    target: 'es2022',
    external: ['react', '@scitiger-ai/lwb-dsh-bundle'],
    legalComments: 'eof',
    banner: { js: 'window.__ModuleLoader__.load({id:"@scitiger-ai/lwb-ai-arena",inject:["@scitiger-ai/lwb-dsh-bundle"],external:["react","@scitiger-ai/lwb-dsh-bundle"],factory(require){const module={exports:{}};const exports=module.exports;' },
    footer: { js: 'return module.exports;}});' },
  })
  const fresh = result.outputFiles[0].text
  const shipped = await readFile(join(HERE, 'client.js'), 'utf8')
  assert.equal(fresh, shipped, 'client.js 不是 client-source.mjs 的最新构建：先运行 npm run arena:build')
})