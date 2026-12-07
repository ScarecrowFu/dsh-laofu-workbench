import assert from 'node:assert/strict'
import { test } from 'node:test'
import { resolve } from 'node:path'
import { desktopRuntimeEnvironment } from './profile.mjs'

test('Desktop runtime environment separates profile activation from shared product data', () => {
  // The bundle path is an input, not this product's name: this asserts that two
  // directories under one app are kept apart, and a name with a space keeps the
  // path that actually contains one covered.
  assert.deepEqual(desktopRuntimeEnvironment({
    dshHome: '/tmp/dsh-home',
    packsDir: '/Applications/Laofu Workbench.app/Contents/Resources/packs',
    dshRuntimeDir: '/Applications/Laofu Workbench.app/Contents/Resources/dsh',
  }), {
    LWB_PROFILE_ID: 'desktop',
    DSH_HOME: resolve('/tmp/dsh-home'),
    LWB_DSH_HOME: resolve('/tmp/dsh-home'),
    LWB_PACKS_DIR: resolve('/Applications/Laofu Workbench.app/Contents/Resources/packs'),
    LWB_DSH_RUNTIME_DIR: resolve('/Applications/Laofu Workbench.app/Contents/Resources/dsh'),
  })
})
