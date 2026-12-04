import { execFileSync } from 'node:child_process'
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const launcher = join(root, 'lwb', 'dsh-launcher.mjs')
// Pick any repository pack: the assertion is that a local capability pack never
// enters the static Profile, not that a particular pack exists. Naming one here
// made this gate fail as soon as that pack moved to the commercial checkout.
const packsRoot = join(root, 'lwb', 'packs')
const packs = (await readdir(packsRoot, { withFileTypes: true }))
  .filter(entry => entry.isDirectory() && !entry.name.startsWith('_'))
  .map(entry => entry.name)
  .sort()
if (packs.length === 0) throw new Error('The repository must contain at least one capability pack')
const packSource = join(packsRoot, packs[0])
const packManifest = JSON.parse(await readFile(join(packSource, 'lwb-pack.json'), 'utf8'))
const packNames = await Promise.all(packs.map(async (id) => JSON.parse(await readFile(join(packsRoot, id, 'lwb-pack.json'), 'utf8')).packageName))
const temporary = await mkdtemp(join(tmpdir(), 'lwb-pack-profile-smoke-'))

function dump(registryPath) {
  return execFileSync(process.execPath, [launcher, '--dump-config'], {
    cwd: root,
    encoding: 'utf8',
    env: {
      ...process.env,
      // Same reason as profile-smoke: do not inherit the carrier from the shell.
      LWB_PROFILE_ID: 'lwb',
      LWB_DSH_HOME: join(temporary, `dsh-home-${Math.random().toString(36).slice(2)}`),
      LWB_PACK_REGISTRY: registryPath,
    },
  })
}

try {
  const base = dump(join(temporary, 'missing-packs.json'))
  if (['@scitiger-ai/lwb-runtime-packs', ...packNames].some((name) => base.includes(name))) {
    throw new Error('Base Profile unexpectedly mounted a local capability pack')
  }

  const registry = join(temporary, 'packs.json')
  await writeFile(registry, `${JSON.stringify({
    schemaVersion: 2,
    packs: [{
      id: packManifest.id,
      packageName: packManifest.packageName,
      source: packSource,
      installedAt: new Date().toISOString(),
      enabled: true,
      manifest: packManifest,
    }],
  }, null, 2)}\n`)
  const registered = dump(registry)
  const forbidden = [
    '@scitiger-ai/lwb-runtime-packs',
    packManifest.packageName,
    `lwb-pack-${packManifest.id}`,
    `lwb-pack-${packManifest.id}-client`,
  ]
  for (const name of forbidden) {
    if (registered.includes(name)) throw new Error(`Registered capability pack unexpectedly entered the static Profile config: ${name}`)
  }
  process.stdout.write('LWB static capability-pack Profile smoke passed\n')
} finally {
  await rm(temporary, { recursive: true, force: true })
}
