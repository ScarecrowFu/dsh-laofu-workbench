/**
 * Safe, narrow template upgrade for existing account-review workspaces.
 *
 * An imported project keeps its own copy of `project/scripts` (seedTemplate
 * never overwrites existing trees). A release that changes a few report files
 * therefore needs an explicit, conservative upgrade path:
 *
 *   - target missing                          -> copy the current template file;
 *   - target already equals the template      -> current (no write);
 *   - target equals a known legacy template   -> replace with the current file;
 *   - anything else (user modified / unknown) -> CONFLICT: never overwrite it.
 *
 * Only the six files touched by the M7 report work are considered. The known
 * legacy hashes are the template files at commit ef8452e (before M7); the real
 * 277-row workspace's four report files were verified byte-identical to them.
 * A user-edited file is preserved and reported in state/template-upgrade.json.
 */
import { createHash } from 'node:crypto'
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'

export const TEMPLATE_UPGRADE_SCHEMA = 'lwb.account-review.template-upgrade/1'
export const TEMPLATE_UPGRADE_REVISION = 'm7-receipt-feedback-1'

/**
 * The six template files changed/added by M7 report consumption:
 * four rewritten report scripts + two new modules.
 *
 * `legacySha256` lists the pre-M7 template contents (HEAD ef8452e). New files
 * have no legacy hash: a missing file is added, an existing different file is
 * treated as user-owned and left alone.
 */
export const TEMPLATE_UPGRADE_FILES = Object.freeze([
  Object.freeze({
    file: 'scripts/报告/r_overview.py',
    legacySha256: Object.freeze(['e7a7494f3e4ae7ff27a08db978e5bff245ed794a3e1cfda817bb845114533006']),
  }),
  Object.freeze({
    file: 'scripts/报告/r_bili.py',
    legacySha256: Object.freeze(['6faf89bf471bca8430bb16222ba08b94c340ae86c7d8a0d77391cc49413b6424']),
  }),
  Object.freeze({
    file: 'scripts/报告/r_douyin.py',
    legacySha256: Object.freeze(['fa28bde0bede18d653b59416a5c46c8796ed9de36f35e8f18801c82429667dc9']),
  }),
  Object.freeze({
    file: 'scripts/报告/r_topics.py',
    legacySha256: Object.freeze(['11750e7f2f82a99e1e6541439a34b03274e464c3ea6d9d850480364042b39020']),
  }),
  Object.freeze({ file: 'scripts/契约/receipt_feedback.py', legacySha256: Object.freeze([]) }),
  Object.freeze({ file: 'scripts/报告/r_receipts.py', legacySha256: Object.freeze([]) }),
])

export function templateSha256(text) {
  return createHash('sha256').update(String(text ?? ''), 'utf8').digest('hex')
}

async function readIfExists(path) {
  try {
    return await readFile(path, 'utf8')
  } catch (error) {
    if (error?.code === 'ENOENT') return null
    throw error
  }
}

async function atomicWrite(path, content) {
  await mkdir(dirname(path), { recursive: true, mode: 0o700 })
  const tmp = `${path}.lwb-upgrade-${process.pid}-${Date.now()}.tmp`
  await writeFile(tmp, content, 'utf8')
  await rename(tmp, path)
}

/**
 * Upgrade the six M7 template files under an existing project.
 *
 * Pure enough to test: returns the audit record that is also written to
 * `<stateRoot>/template-upgrade.json`. Never touches any other file.
 */
export async function upgradeTemplateFiles({ projectRoot, templateRoot, stateRoot, now = new Date() } = {}) {
  if (!projectRoot || !templateRoot || !stateRoot) throw new Error('模板升级需要 projectRoot / templateRoot / stateRoot。')
  const entries = []
  for (const spec of TEMPLATE_UPGRADE_FILES) {
    const parts = spec.file.split('/')
    const source = join(templateRoot, ...parts)
    const target = join(projectRoot, ...parts)
    const expected = await readIfExists(source)
    if (expected === null) {
      entries.push({ file: spec.file, action: 'template-missing', reason: '能力包模板里缺少这个文件，未改动项目文件。' })
      continue
    }
    const current = await readIfExists(target)
    if (current === null) {
      await atomicWrite(target, expected)
      entries.push({ file: spec.file, action: 'added', afterSha256: templateSha256(expected) })
      continue
    }
    if (current === expected) {
      entries.push({ file: spec.file, action: 'current' })
      continue
    }
    const currentSha = templateSha256(current)
    if (spec.legacySha256.includes(currentSha)) {
      await atomicWrite(target, expected)
      entries.push({
        file: spec.file, action: 'upgraded', beforeSha256: currentSha, afterSha256: templateSha256(expected),
      })
      continue
    }
    entries.push({
      file: spec.file, action: 'conflict', currentSha256: currentSha,
      reason: '项目里的文件既不是当前模板，也不是已知旧模板（可能被用户改过）；未覆盖，保留原文件。',
    })
  }

  const count = (action) => entries.filter((entry) => entry.action === action).length
  const counts = {
    total: entries.length,
    added: count('added'),
    upgraded: count('upgraded'),
    current: count('current'),
    conflict: count('conflict'),
    templateMissing: count('template-missing'),
  }
  const at = (now instanceof Date ? now : new Date(now)).toISOString()

  const recordPath = join(stateRoot, 'template-upgrade.json')
  let previous = null
  try {
    previous = JSON.parse(await readFile(recordPath, 'utf8'))
  } catch (error) {
    if (error?.code !== 'ENOENT' && !(error instanceof SyntaxError)) throw error
  }
  const history = Array.isArray(previous?.history) ? previous.history.slice(-19) : []
  const changed = entries.filter((entry) => entry.action !== 'current')
  if (changed.length) history.push({ at, revision: TEMPLATE_UPGRADE_REVISION, counts, files: changed })

  const record = {
    schema: TEMPLATE_UPGRADE_SCHEMA,
    revision: TEMPLATE_UPGRADE_REVISION,
    checkedAt: at,
    counts,
    files: entries,
    conflicts: entries.filter((entry) => entry.action === 'conflict'),
    history,
  }
  await atomicWrite(recordPath, JSON.stringify(record, null, 2) + '\n')
  return record
}
