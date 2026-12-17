/**
 * Which browser a render uses.
 *
 * The download path itself needs the network, so these tests only cover the two
 * decisions that must never depend on it: an explicit executable is passed through
 * untouched, and an installed headless shell is reused instead of downloaded.
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { lstat, mkdir, rm, writeFile } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

import { renderBrowserArgs } from '../spoken-video-remotion.mjs'

const PACK_ROOT = dirname(fileURLToPath(import.meta.url))
// This file lives one level below the pack: test → spoken-video → packs → lwb → repo root.
const APP_NODE_MODULES = resolve(PACK_ROOT, '../../../..', 'node_modules')

function platform() {
  if (process.platform === 'darwin') return process.arch === 'arm64' ? 'mac-arm64' : 'mac-x64'
  if (process.platform === 'linux') return process.arch === 'arm64' ? 'linux-arm64' : 'linux64'
  if (process.platform === 'win32') return 'win64'
  return null
}

test('an explicit browser executable is passed through untouched', async () => {
  const previous = process.env.LWB_REMOTION_BROWSER_EXECUTABLE
  process.env.LWB_REMOTION_BROWSER_EXECUTABLE = '/opt/browser/with space/chrome'
  try {
    const progress = []
    assert.deepEqual(await renderBrowserArgs('/tmp', { onProgress: line => progress.push(line) }), ['--browser-executable', '/opt/browser/with space/chrome'])
    assert.deepEqual(progress, [], 'a user-chosen browser needs no download and no announcement')
  } finally {
    if (previous === undefined) delete process.env.LWB_REMOTION_BROWSER_EXECUTABLE
    else process.env.LWB_REMOTION_BROWSER_EXECUTABLE = previous
  }
})

test('an installed headless shell is reused without a download', async (t) => {
  const override = process.env.LWB_REMOTION_BROWSER_EXECUTABLE
  delete process.env.LWB_REMOTION_BROWSER_EXECUTABLE
  t.after(() => { if (override !== undefined) process.env.LWB_REMOTION_BROWSER_EXECUTABLE = override })
  const name = platform()
  if (!name) return t.skip('this host has no Remotion browser download')
  const root = join(APP_NODE_MODULES, '.remotion')
  const executable = join(root, 'chrome-headless-shell', name, `chrome-headless-shell-${name}`, process.platform === 'win32' ? 'chrome-headless-shell.exe' : 'chrome-headless-shell')
  // A developer who already rendered once has a real cache here; only a missing
  // one is created, and only what this test created is removed again.
  const existed = Boolean(await lstat(root).catch(() => null))
  if (existed && await lstat(executable).catch(() => null)) return t.skip('this checkout already has a headless shell; the reuse path is covered by a real render')
  await mkdir(dirname(executable), { recursive: true })
  await writeFile(executable, '')
  try {
    const progress = []
    assert.deepEqual(await renderBrowserArgs('/tmp', { onProgress: line => progress.push(line) }), [])
    assert.deepEqual(progress, [], 'nothing is downloaded, so nothing is announced')
  } finally {
    if (!existed) await rm(root, { recursive: true, force: true })
    else await rm(join(root, 'chrome-headless-shell', name), { recursive: true, force: true })
  }
})
