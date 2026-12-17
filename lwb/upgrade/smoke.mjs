/** Real, keyless Host acceptance. Every write is confined to a temporary product home. */
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { mkdtemp, realpath, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { once } from 'node:events'
import { createServer } from 'node:net'
import { setTimeout as delay } from 'node:timers/promises'
import { assertUpstream } from '../upstream.mjs'

assertUpstream()
const home = await realpath(await mkdtemp(join(tmpdir(), 'lwb-host-acceptance-')))
let child, output, exited
async function stop() {
  if (!child || exited) return
  const done = once(child, 'exit')
  child.kill('SIGTERM')
  const running = child
  const timer = setTimeout(() => running.kill('SIGKILL'), 10_000)
  try { await done } finally { clearTimeout(timer) }
}
async function start() {
  const reservation = createServer()
  reservation.listen(0, '127.0.0.1'); await once(reservation, 'listening')
  const port = reservation.address().port
  await new Promise(resolve => reservation.close(resolve))
  output = ''; exited = false
  const env = { ...process.env }
  for (const key of ['DSH_HOME', 'LWB_DSH_HOME', 'LWB_PROFILE_DIR', 'LWB_PACK_REGISTRY', 'LWB_PACK_STATE_DIR', 'LWB_PACK_RUNTIME_DIR']) delete env[key]
  child = spawn(process.execPath, ['lwb/dsh-launcher.mjs', '--port', String(port), '--no-open'], {
    env: { ...env, LWB_PRODUCT_HOME: home, LWB_PROFILE_ID: 'lwb' }, stdio: ['ignore', 'pipe', 'pipe'],
  })
  child.on('error', error => { exited = true; output += error.message })
  child.on('exit', () => { exited = true })
  for (const stream of [child.stdout, child.stderr]) stream.on('data', data => { output = (output + data).slice(-100_000) })
  let address
  for (let attempt = 0; attempt < 300; attempt++) {
    address = output.match(/http:\/\/127\.0\.0\.1:\d+\/\?token=[^\s]+/)?.[0]
    if (address) break
    if (exited) throw new Error('Host exited before readiness')
    await delay(100)
  }
  if (!address) throw new Error('Host readiness timed out')
  const origin = new URL(address).origin
  const auth = await fetch(address, { redirect: 'manual', signal: AbortSignal.timeout(10_000) })
  const cookie = auth.headers.get('set-cookie')?.split(';')[0]
  assert.ok(cookie, 'native DSH authentication must issue a cookie')
  return async (method, args = {}) => {
    const response = await fetch(`${origin}/api/${method}`, {
      method: 'POST', signal: AbortSignal.timeout(30_000),
      headers: { 'content-type': 'application/json', cookie, origin },
      body: JSON.stringify({ type: 'client-request', rpcId: 'acceptance', method, payload: { args } }),
    })
    assert.equal(response.status, 200, method)
    const { result } = await response.json()
    assert.equal(result.ok, true, `${method}: ${result.error?.message}`)
    return result.value
  }
}
/** Wait for startup restoration to publish every enabled pack, or fail. */
async function waitForRestored(rpc, ids, timeoutMs = 30_000) {
  const deadline = Date.now() + timeoutMs
  let catalog
  while (Date.now() < deadline) {
    catalog = await rpc('lwbPacks/list')
    const startup = catalog.startup ?? {}
    const present = new Set(catalog.packs.map(pack => pack.id))
    if (startup.started === true && startup.restoring !== true && ids.every(id => present.has(id))) return catalog
    await delay(200)
  }
  throw new Error(`startup restore did not publish ${ids.join(', ')}: ${JSON.stringify(catalog?.startup)}`)
}

try {
  let rpc = await start()
  assert.equal((await rpc('lwbPacks/list')).packs.length, 0)
  // Exercise the packs this checkout ships, not one name chosen in advance.
  // A pack the edition does not ship (or one gated by membership) is skipped;
  // moving a pack between repositories must not break this acceptance.
  const advertised = (await rpc('lwbPacks/market')).packs
  const unavailable = advertised.filter(pack => pack.status === 'unavailable')
  assert.deepEqual(unavailable, [], `capability packs failed inspection: ${unavailable.map(pack => `${pack.id}: ${pack.error || 'unknown'}`).join('; ')}`)
  const market = advertised.filter(pack => pack.access?.membershipRequired !== true)
  assert.ok(market.length > 0, 'the checkout must expose at least one loadable capability pack')
  const loaded = []
  for (const pack of market) {
    const result = await rpc('lwbPacks/load', { request: { id: pack.id } })
    assert.equal(result.status, 'loaded')
    assert.ok(result.client.url.startsWith('plugins/'))
    const catalog = await rpc('lwbPacks/list')
    assert.equal(catalog.packs.find(row => row.id === pack.id).menus.length, pack.menus.length)
    assert.ok((await rpc('lwbPacks/clientGraph')).entries.some(row => row.id === result.packageName))
    loaded.push(result)
  }
  const hasAutoPublish = loaded.some(pack => pack.id === 'auto-publish')
  const autoPublishTools = ['auto_publish_list', 'auto_publish_inspect', 'auto_publish_prepare_draft']
  if (hasAutoPublish) {
    const catalog = await rpc('lwbPacks/toolCatalog')
    assert.ok(Array.isArray(catalog.tools) && catalog.tools.length > 0, 'the Host tool catalog should be readable')
    for (const name of autoPublishTools) {
      assert.ok(catalog.tools.some(tool => tool.name === name), `${name} should be registered in the real Host tool catalog`)
    }
  }
  // The account fixture is spoken-video's own durable record: it proves that
  // unload/reload keeps pack data, not just the registry. Keep it optional so a
  // commercial build that does not ship that pack still gets the lifecycle run.
  const hasSpokenVideo = market.some(pack => pack.id === 'spoken-video')
  if (hasSpokenVideo) {
    await rpc('spokenVideo/createAccount', { request: { name: 'Acceptance account' } })
    // The pack's scheduler starts a source collection on load; a first RPC can
    // sit behind that network work for longer than the acceptance deadline.
    // Disable the feeds so this run measures the host, not the public internet.
    for (const source of await rpc('spokenVideo/sources')) {
      await rpc('spokenVideo/setSourceEnabled', { request: { sourceId: source.id, enabled: false } })
    }
  }
  if (hasSpokenVideo && loaded.some(pack => pack.id === 'review-film')) {
    const studio = await rpc('lwbPacks/studio')
    const written = await rpc('lwbPacks/studioChange', { request: { op: 'brief', title: '验收样本', revision: studio.revision } })
    assert.ok(written.saved)
    const next = await rpc('lwbPacks/studio')
    const brief = next.briefs[0]
    for (const [to, action] of [['spoken-video', 'write'], ['review-film', 'produce']]) {
      const state = await rpc('lwbPacks/studio')
      assert.ok(state.sources.some(source => source.id === to))
      const destination = await rpc('lwbPacks/studioChange', { request: {
        op: 'handoff', revision: state.revision, from: 'studio', to, action, id: brief.id, version: brief.version,
      } })
      const after = await rpc('lwbPacks/studio')
      assert.ok(after.sources.find(source => source.id === to).rows.some(row => row.id === destination.id))
    }
    assert.equal((await rpc('lwbPacks/studio')).links.length, 2)
  }
  for (const result of loaded) await rpc('lwbPacks/unload', { request: { id: result.id } })
  assert.equal((await rpc('lwbPacks/list')).packs.length, 0)
  assert.equal((await rpc('lwbPacks/studio')).sources.length, 0)
  for (const result of loaded) assert.ok(!(await rpc('lwbPacks/clientGraph')).entries.some(row => row.id === result.packageName))
  if (hasAutoPublish) {
    const catalog = await rpc('lwbPacks/toolCatalog')
    for (const name of autoPublishTools) {
      assert.ok(!catalog.tools.some(tool => tool.name === name), `${name} should leave the Host tool catalog on unload`)
    }
  }
  for (const result of loaded) await rpc('lwbPacks/load', { request: { id: result.id } })
  if (hasAutoPublish) {
    const catalog = await rpc('lwbPacks/toolCatalog')
    for (const name of autoPublishTools) {
      assert.ok(catalog.tools.some(tool => tool.name === name), `${name} should return to the Host tool catalog after reload`)
    }
  }
  if (hasSpokenVideo) assert.equal((await rpc('spokenVideo/listAccounts')).accounts[0].name, 'Acceptance account')
  await stop()
  rpc = await start()
  const restored = await waitForRestored(rpc, loaded.map(result => result.id))
  if (hasSpokenVideo && loaded.some(pack => pack.id === 'review-film')) {
    const updated = await rpc('lwbPacks/studio')
    assert.equal(updated.links.length, 2)
    assert.deepEqual(updated.sources.filter(source => source.error).map(source => source.error), [])
  }
  assert.deepEqual(restored.packs.map(pack => pack.id).sort(), loaded.map(result => result.id).sort())
  if (hasSpokenVideo) assert.equal((await rpc('spokenVideo/listAccounts')).accounts[0].name, 'Acceptance account')
  for (const result of loaded) await rpc('lwbPacks/unload', { request: { id: result.id } })
  console.log(`Host acceptance passed: native auth, ${loaded.length} pack(s) load/unload/reload, data retention and startup restore.`)
} catch (error) {
  console.error(output.replace(/token=[^\s&]+/gu, 'token=[redacted]'))
  throw error
} finally {
  await stop()
  await rm(home, { recursive: true, force: true })
}
