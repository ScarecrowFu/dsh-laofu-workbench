import assert from 'node:assert/strict'
import test from 'node:test'

test('a membership-gated pack is refused before its code is imported', async () => {
  const calls = []
  const refusal = Object.assign(new Error('当前 LWB 账号没有使用此能力包的权限。'), {
    code: 'LWB_PACK_MEMBERSHIP_REQUIRED',
  })
  const runtime = new (await import('../pack-runtime.mjs')).LwbPackRuntime({
    lwbPackRegistry: { list: () => [] },
    lwbPackEntitlements: { assertAllowed: async () => { throw refusal } },
    logger: { info: () => {}, error: () => {} },
  }, {
    driver: {
      importPackage: async () => { calls.push('import') },
      refreshResolution: async () => { calls.push('refresh') },
    },
  })

  await assert.rejects(
    runtime.mount({ available: true, manifest: { id: 'paid-pack', packageName: '@example/lwb-paid-pack' } }),
    (error) => error === refusal,
  )
  assert.deepEqual(calls, [], 'no loader or import work may run for a refused pack')
})
