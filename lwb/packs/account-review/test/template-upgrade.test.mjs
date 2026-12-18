import assert from 'node:assert/strict'
import { cp, mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

import { AccountReviewWorkspace } from '../account-review-workspace.mjs'
import { buildReport } from '../account-review-engine.mjs'
import {
  TEMPLATE_UPGRADE_FILES,
  TEMPLATE_UPGRADE_SCHEMA,
  templateSha256,
} from '../account-review-template-upgrade.mjs'

const PACK = dirname(dirname(fileURLToPath(import.meta.url)))
const TEMPLATE = join(PACK, 'engine', 'template')
const LEGACY = join(PACK, 'test', 'fixtures', 'legacy-template')
const LEGACY_FILES = TEMPLATE_UPGRADE_FILES.filter(spec => spec.legacySha256.length > 0)
const NEW_FILES = TEMPLATE_UPGRADE_FILES.filter(spec => spec.legacySha256.length === 0)
const parts = file => file.split('/')
const inProject = (project, file) => join(project, ...parts(file))

function csvLine(cells) {
  return cells.map(value => {
    const raw = String(value ?? '')
    return /[",\n\r]/u.test(raw) ? `"${raw.replaceAll('"', '""')}"` : raw
  }).join(',')
}

async function writeRaw(project) {
  await mkdir(join(project, '数据', 'douyin'), { recursive: true })
  await mkdir(join(project, '数据', 'bili'), { recursive: true })
  await writeFile(join(project, '数据', 'douyin', '作品清单.csv'), '\ufeff' + [
    csvLine(['作品ID', '标题', '发布时间', '时长秒', '播放量', '点赞数', '评论数', '分享数', '收藏数', '净涨粉', '播放不可得', '指标完整', '作品状态']),
    csvLine(['dy-a', '抖音首采第一条', '2026-12-01 12:00:00', 60, 5000, 50, 5, 2, 4, 3, '', '', 2]),
    csvLine(['dy-b', '抖音首采第二条', '2026-12-02 12:00:00', 60, 3000, 30, 5, 2, 4, 3, '', '', 2]),
    csvLine(['dy-c', '抖音首采第三条', '2026-12-03 12:00:00', 60, 1000, 10, 5, 2, 4, 3, '', '', 2]),
  ].join('\n') + '\n', 'utf8')
  await writeFile(join(project, '数据', 'douyin', '账号.json'), JSON.stringify({
    nick: '测试抖音号', follower: 1000, fetched_at: '2026-12-18T00:00:00.000Z', n_works: 3,
  }), 'utf8')
  await writeFile(join(project, '数据', 'douyin', '采集状态.json'), JSON.stringify({ 采集日: '20261218', 快照: '20261218_0000' }), 'utf8')
  await writeFile(join(project, '数据', 'bili', '作品清单.csv'), '\ufeff' + [
    csvLine(['bvid', '标题', '发布', '时长秒', '播放', '点赞', '投币', '收藏', '分享', '评论', '弹幕', '互动量', '涨粉', '状态', '播放不可得', '来源']),
    csvLine(['BV-a', 'B站首采甲篇', '2026-11-20 12:00:00', 60, 2000, 20, 5, 8, 3, 4, 2, 37, 3, '已发布', '', '数据中心']),
    csvLine(['BV-b', 'B站首采乙篇', '2026-11-21 12:00:00', 60, 800, 20, 5, 8, 3, 4, 2, 37, 3, '已发布', '', '数据中心']),
  ].join('\n') + '\n', 'utf8')
  await writeFile(join(project, '数据', 'bili', '账号.json'), JSON.stringify({
    uname: '测试B站号', follower: 45, fetched_at: '2026-12-18T00:00:00.000Z', n_works: 2,
  }), 'utf8')
  await writeFile(join(project, '数据', 'bili', '采集状态.json'), JSON.stringify({ 采集日: '20261218', 快照: '20261218_0000' }), 'utf8')
}

/** A project as it looked before M7: current template minus the six M7 files, with the old four restored. */
async function legacyProject(t) {
  const workspace = await mkdtemp(join(tmpdir(), 'ar-template-upgrade-'))
  t.after(() => rm(workspace, { recursive: true, force: true }))
  const project = join(workspace, 'project')
  await cp(TEMPLATE, project, { recursive: true })
  for (const spec of LEGACY_FILES) {
    await cp(join(LEGACY, ...parts(spec.file)), inProject(project, spec.file))
  }
  for (const spec of NEW_FILES) await rm(inProject(project, spec.file), { force: true })
  await writeRaw(project)
  return { workspace, project }
}

test('legacy fixture hashes are the pre-M7 templates and differ from the current ones', async () => {
  assert.equal(LEGACY_FILES.length, 4)
  assert.equal(NEW_FILES.length, 2)
  for (const spec of LEGACY_FILES) {
    const legacy = await readFile(join(LEGACY, ...parts(spec.file)), 'utf8')
    const current = await readFile(join(TEMPLATE, ...parts(spec.file)), 'utf8')
    assert.ok(spec.legacySha256.includes(templateSha256(legacy)), `${spec.file}: fixture must match a known legacy hash`)
    assert.notEqual(templateSha256(legacy), templateSha256(current), `${spec.file}: fixture must differ from current template`)
  }
  for (const spec of NEW_FILES) {
    await assert.rejects(stat(join(LEGACY, ...parts(spec.file))), error => error.code === 'ENOENT')
  }
})

test('init upgrades the old template copy + adds missing modules, then new reports actually run', async t => {
  const { workspace, project } = await legacyProject(t)
  const ws = await new AccountReviewWorkspace(workspace).init()
  const record = ws.templateUpgrade
  assert.ok(record, 'init records its template upgrade result')
  assert.equal(record.schema, TEMPLATE_UPGRADE_SCHEMA)
  assert.deepEqual(record.counts, { total: 6, added: 2, upgraded: 4, current: 0, conflict: 0, templateMissing: 0 })
  assert.equal(record.conflicts.length, 0)

  for (const spec of TEMPLATE_UPGRADE_FILES) {
    assert.equal(
      await readFile(inProject(project, spec.file), 'utf8'),
      await readFile(join(TEMPLATE, ...parts(spec.file)), 'utf8'),
      `${spec.file} must equal the current template after init`,
    )
  }
  const stored = JSON.parse(await readFile(join(workspace, 'state', 'template-upgrade.json'), 'utf8'))
  assert.equal(stored.schema, TEMPLATE_UPGRADE_SCHEMA)
  assert.equal(stored.counts.upgraded, 4)
  assert.equal(stored.counts.added, 2)
  assert.equal(stored.history.length, 1)
  assert.equal(stored.history[0].counts.upgraded, 4)
  assert.equal((await ws.status()).templateUpgrade.counts.added, 2)

  // The old overview/bili templates could not run on single-snapshot data; the upgraded ones can.
  const report = await buildReport(workspace, ['overview', 'douyin', 'bili', 'topics'])
  assert.equal(report.ok, true, report.output)
  assert.match(report.output, /账号总览\.html 通过/u)
  assert.match(report.output, /平台_抖音\.html 通过/u)
  assert.match(report.output, /平台_B站\.html 通过/u)
  assert.match(report.output, /对标选题报告\.html 通过/u)
  const overview = await readFile(join(project, '报告', '账号总览.html'), 'utf8')
  assert.match(overview, /回执反馈与一对多切片地图/u)
  assert.match(overview, /本期没有已应用的回执反馈/u)
  const topics = await readFile(join(project, '报告', '对标选题报告.html'), 'utf8')
  assert.match(topics, /本期没有对标数据，无法生成有出处的选题/u)
})

test('a user-modified file and a user-owned new-file path are never overwritten; conflicts are recorded', async t => {
  const { workspace, project } = await legacyProject(t)
  const biliFile = inProject(project, 'scripts/报告/r_bili.py')
  const customBili = (await readFile(biliFile, 'utf8')) + '\n# owner custom report tweak\n'
  await writeFile(biliFile, customBili, 'utf8')
  const receiptsFile = inProject(project, 'scripts/报告/r_receipts.py')
  const customReceipts = '# user-owned custom receipts module\n'
  await writeFile(receiptsFile, customReceipts, 'utf8')
  const unrelated = join(project, 'scripts', '报告', 'custom_keep.py')
  await writeFile(unrelated, '# keep me\n', 'utf8')

  const ws = await new AccountReviewWorkspace(workspace).init()
  assert.deepEqual(ws.templateUpgrade.counts, { total: 6, added: 1, upgraded: 3, current: 0, conflict: 2, templateMissing: 0 })
  assert.equal(await readFile(biliFile, 'utf8'), customBili, 'customised report file must be kept byte-for-byte')
  assert.equal(await readFile(receiptsFile, 'utf8'), customReceipts, 'user-owned new path must be kept')
  assert.equal(await readFile(unrelated, 'utf8'), '# keep me\n')
  const conflictFiles = ws.templateUpgrade.conflicts.map(entry => entry.file).sort()
  assert.deepEqual(conflictFiles, ['scripts/报告/r_bili.py', 'scripts/报告/r_receipts.py'])
  for (const entry of ws.templateUpgrade.conflicts) {
    assert.equal(entry.action, 'conflict')
    assert.match(entry.reason, /未覆盖/u)
    assert.ok(entry.currentSha256)
  }
  assert.equal(ws.templateUpgrade.files.find(entry => entry.file === 'scripts/报告/r_overview.py').action, 'upgraded')
  assert.equal(ws.templateUpgrade.files.find(entry => entry.file === 'scripts/契约/receipt_feedback.py').action, 'added')
  const stored = JSON.parse(await readFile(join(workspace, 'state', 'template-upgrade.json'), 'utf8'))
  assert.equal(stored.conflicts.length, 2)
  assert.equal((await ws.status()).templateUpgrade.conflicts.length, 2)
})

test('a second init is idempotent: all six are current and history is kept', async t => {
  const { workspace } = await legacyProject(t)
  await new AccountReviewWorkspace(workspace).init()
  const second = await new AccountReviewWorkspace(workspace).init()
  assert.deepEqual(second.templateUpgrade.counts, { total: 6, added: 0, upgraded: 0, current: 6, conflict: 0, templateMissing: 0 })
  assert.equal(second.templateUpgrade.history.length, 1)
  assert.equal(second.templateUpgrade.history[0].counts.upgraded, 4)
})

test('importing a legacy project also upgrades its template copy (same safe policy)', async t => {
  const sourceHolder = await mkdtemp(join(tmpdir(), 'ar-template-source-'))
  t.after(() => rm(sourceHolder, { recursive: true, force: true }))
  const source = join(sourceHolder, 'project')
  await cp(TEMPLATE, source, { recursive: true })
  for (const spec of LEGACY_FILES) await cp(join(LEGACY, ...parts(spec.file)), inProject(source, spec.file))
  for (const spec of NEW_FILES) await rm(inProject(source, spec.file), { force: true })
  await writeRaw(source)

  const workspace = await mkdtemp(join(tmpdir(), 'ar-template-import-'))
  t.after(() => rm(workspace, { recursive: true, force: true }))
  const ws = await new AccountReviewWorkspace(workspace).init()
  assert.equal(ws.templateUpgrade.counts.current, 6, 'fresh workspace starts with the current template')
  const status = await ws.importProject({ sourcePath: source })
  assert.equal(status.imported, true)
  assert.equal(ws.templateUpgrade.counts.upgraded, 4)
  assert.equal(ws.templateUpgrade.counts.added, 2)
  assert.equal(status.templateUpgrade.counts.upgraded, 4)
  const project = join(workspace, 'project')
  for (const spec of TEMPLATE_UPGRADE_FILES) {
    assert.equal(
      await readFile(inProject(project, spec.file), 'utf8'),
      await readFile(join(TEMPLATE, ...parts(spec.file)), 'utf8'),
      spec.file,
    )
  }
})
