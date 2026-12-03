import assert from 'node:assert/strict'
import test from 'node:test'
import { LwbPackRuntime } from '../pack-runtime.mjs'
import { DshPackDriver } from '../dsh-adapter/loader.mjs'

test('dependency import failures reach the caller before Loader hides them', async () => {
  const error = new Error('Cannot find package ws')
  const driver = new DshPackDriver({}, { tree: { import: async () => { throw error } } })
  await assert.rejects(driver.importPackage('@test/pack'), failure => failure === error)
})

test('dynamic group entries remain owned and removal awaits asynchronous service disposal', async () => {
  const entries = new Map()
  let release
  const disposal = new Promise((resolve) => { release = resolve })
  const group = {
    data: [], tree: { entries: () => entries.values() },
    async create(options) {
      options.id = 'host-entry'
      entries.set(options.id, { id: options.id, options, parent: group, fiber: {} })
      return options.id
    },
    remove(id) {
      const entry = entries.get(id)
      entry.fiber.inertia = disposal.then(() => { entry.fiber.inertia = undefined })
      entries.delete(id)
      group.data.splice(group.data.indexOf(entry.options), 1)
    },
  }
  const runtime = new LwbPackRuntime({}, { group })
  await runtime.createEntry({ name: '@test/pack' })
  assert.equal(group.data.length, 1, 'parent group disposal must include dynamic entries')
  const [entry] = runtime.entriesFor('@test/pack')
  assert.ok(entry)
  let removed = false
  const removing = runtime.removeEntry(entry).then(() => { removed = true })
  await Promise.resolve()
  assert.equal(removed, false)
  release(); await removing
  assert.equal(group.data.length, 0)
  assert.deepEqual(runtime.entriesFor('@test/pack'), [])
})

test('a membership-gated pack is refused at mount, before anything is linked', async () => {
  // The gate runs before the pack is linked into the runtime, so a refused pack
  // leaves nothing behind: no entries, no module links, no workspace. This is the
  // load half of the membership policy — the request half is covered in
  // pack-services.test.mjs.
  let asked = null
  const runtime = new LwbPackRuntime({
    lwbPackRegistry: { list: () => [] },
    lwbPackEntitlements: {
      async assertAllowed(manifest) {
        asked = manifest.id
        throw Object.assign(new Error('当前 LWB 账号没有有效会员。'), { code: 'LWB_PACK_MEMBERSHIP_REQUIRED' })
      },
    },
  }, { group: {} })
  const manifest = { id: 'gated-pack', packageName: '@test/gated-pack', name: 'gated', access: { account: 'lwb', membershipRequired: true } }

  await assert.rejects(runtime.mount({ manifest, available: true }), error => error.code === 'LWB_PACK_MEMBERSHIP_REQUIRED')
  assert.equal(asked, 'gated-pack', 'the policy is asked about this pack')
  assert.equal(runtime.isMounted('gated-pack'), false, 'a refused pack is not mounted')
})

test('a free pack reaches the linker when the policy allows it', async () => {
  let asked = 0
  const runtime = new LwbPackRuntime({ lwbPackRegistry: { list: () => [] }, lwbPackEntitlements: { async assertAllowed() { asked += 1; return { allowed: true, required: false } } } }, { group: {} })
  const manifest = { id: 'free-pack', packageName: '@test/free-pack', name: 'free' }
  // Nothing is linked in this harness, so the mount fails at the link step — that
  // is the point: it got *past* the gate rather than being refused by it.
  const failure = await runtime.mount({ manifest, available: true }).then(() => null, error => error)
  assert.equal(asked, 1, 'the policy still runs for a pack without access')
  assert.notEqual(failure?.code, 'LWB_PACK_MEMBERSHIP_REQUIRED')
})
