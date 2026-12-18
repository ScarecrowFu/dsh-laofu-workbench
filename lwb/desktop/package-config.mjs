import { join } from 'node:path'
import { cp, mkdir } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { DSH_ROOT } from '../upstream.mjs'
import { verifyPackagedPacks } from './pack-smoke.mjs'

/**
 * Extend the official builder configuration without modifying its source.
 *
 * The identity is the resolved build input. The official build uses the
 * complete capability set while keeping one product name, data root and URL
 * scheme for every user.
 */
export async function createLwbPackageConfig(payload, identity) {
  if (!identity?.productName || !identity?.artifactName || !identity?.protocolScheme) {
    throw new Error('createLwbPackageConfig needs a resolved edition identity.')
  }
  const { createElectronBuilderConfig } = await import(pathToFileURL(join(DSH_ROOT, 'apps/desktop/scripts/electron-builder-config.mjs')))
  if (identity.unsigned && process.env.LWB_DESKTOP_UNSIGNED !== '1') throw new Error('Unsigned package config requires the test-build loader')
  const config = createElectronBuilderConfig()
  if (identity.unsigned) {
    config.directories.output = identity.output
    config.extraMetadata.version = identity.version
  }
  config.productName = identity.productName
  config.artifactName = identity.artifactName
  config.protocols = [{ name: identity.productName, schemes: [identity.protocolScheme] }]
  if (identity.portable) applyLwbDistributionTargets(config)
  config.extraMetadata = { ...config.extraMetadata, main: 'lwb-bootstrap.mjs' }
  const entry = join(payload, '..', 'desktop-entry')
  await mkdir(entry, { recursive: true })
  const entryFiles = [
    ['bootstrap.mjs', 'lwb-bootstrap.mjs'],
    ['entry-policy.mjs', 'lwb-entry-policy.mjs'],
    ['registry-migration.mjs', 'registry-migration.mjs'],
    // The local selection bridge. `native-picker.mjs` owns the IPC checks; the
    // preload is what the app document actually receives. Both must ship
    // together, or the pack falls back to manual paths in the desktop build.
    ['native-picker.mjs', 'lwb-native-picker.mjs'],
    ['native-picker-preload.cjs', 'lwb-native-picker-preload.cjs'],
  ]
  for (const [source, target] of entryFiles) {
    await cp(fileURLToPath(new URL(`./${source}`, import.meta.url)), join(entry, target))
  }
  config.files.push({ from: entry, to: '.', filter: entryFiles.map(([, target]) => target) })
  applyLwbProductResources(config, payload, identity.logoFile)
  const afterPack = config.afterPack
  config.afterPack = async context => {
    await afterPack?.(context)
    const filename = context.packager.appInfo.productFilename
    const executable = context.electronPlatformName === 'darwin'
      ? join(context.appOutDir, `${filename}.app`, 'Contents', 'MacOS', filename)
      : join(context.appOutDir, `${filename}.exe`)
    await verifyPackagedPacks({
      executable,
      resources: context.packager.getResourcesDir(context.appOutDir),
      // Acceptance budgets widen when the package architecture differs from the
      // host: a first launch of a fresh x64 bundle on Apple Silicon runs through
      // Rosetta and can take far longer than a native start.
      ...(identity.targetPlatform === undefined || identity.targetArch === undefined
        ? {}
        : { target: { platform: identity.targetPlatform, arch: identity.targetArch } }),
    })
  }
  return config
}

/**
 * Point the upstream runtime icons and the payload at this product's own files.
 * @param config - electron-builder configuration to adjust in place.
 * @param payload - staged product source directory.
 * @param logoFile - asset file name from `lwb/brand.json`'s `display.logo`.
 *   A packaged build always passes it; the default only keeps a direct call
 *   from a test working, and names the mark this record currently ships.
 * @returns the same configuration.
 */
export function applyLwbProductResources(config, payload, logoFile = 'laofu-workbench-mark.png') {
  const resources = fileURLToPath(new URL('./resources/', import.meta.url))
  const logo = fileURLToPath(new URL(`../dsh-bundle/assets/${logoFile}`, import.meta.url))
  config.mac = { ...config.mac, icon: join(resources, 'icon-macos.icns') }
  config.win = { ...config.win, icon: join(resources, 'icon-windows.ico') }
  // Replace the upstream runtime icons as well as the executable/bundle icon.
  config.extraResources = config.extraResources.map(resource => {
    if (resource.to === 'icon.png') return { ...resource, from: logo }
    if (resource.to === 'tray.ico') return { ...resource, from: join(resources, 'tray-windows.ico') }
    return resource
  })
  config.extraResources.push(
    { from: payload, to: 'lwb-product', filter: ['**/*'] },
    // electron-builder excludes a FileSet source's root node_modules.
    { from: join(payload, 'node_modules'), to: 'lwb-product/node_modules', filter: ['**/*'] },
  )
  /* Remotion keeps its render browser under node_modules/.remotion. A FileSet
     with `**` may skip a dot-directory, and a missing browser is a 94 MB first
     render download. Ship the warmed cache explicitly when packaging produced it. */
  const remotionBrowser = join(payload, 'node_modules', '.remotion')
  if (existsSync(remotionBrowser)) {
    config.extraResources.push({ from: remotionBrowser, to: 'lwb-product/node_modules/.remotion', filter: ['**/*'] })
  }
  return config
}

/**
 * Distributable shapes for a package the user installs by copying it.
 *
 * macOS ships the `.app` in a zip and is replaced in place, so it needs nothing
 * beyond that. Windows produces an unpacked directory instead of an artifact:
 * the launch package (`launch-package.mjs`) is assembled from it around a
 * launcher that unpacks once into a reusable directory. The `portable` target
 * this replaces was a self-extracting shell that re-created the whole tree on
 * every double-click, which is exactly the delay the launcher removes.
 * @param config - electron-builder configuration to adjust in place.
 * @returns the same configuration.
 */
export function applyLwbDistributionTargets(config) {
  config.mac = { ...config.mac, target: ['zip'] }
  config.win = { ...config.win, target: ['dir'] }
  return config
}
