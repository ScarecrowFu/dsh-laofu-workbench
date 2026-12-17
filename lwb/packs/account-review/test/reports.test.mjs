import assert from 'node:assert/strict'
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'

import { archiveReports, listReportHistory, listReports, readReport } from '../account-review-reports.mjs'

async function workspaceWithReports(files) {
  const workspace = await mkdtemp(join(tmpdir(), 'ar-reports-'))
  const dir = join(workspace, 'project', '报告')
  await mkdir(dir, { recursive: true })
  for (const [name, html] of Object.entries(files)) await writeFile(join(dir, name), html, 'utf8')
  return { workspace, cleanup: () => rm(workspace, { recursive: true, force: true }) }
}

test('listReports marks every kind, present or not', async () => {
  const fixture = await workspaceWithReports({ '平台_抖音.html': '<html>douyin</html>' })
  try {
    const rows = await listReports(fixture.workspace)
    assert.equal(rows.length, 6)
    assert.equal(rows.find((row) => row.kind === 'douyin').exists, true)
    assert.equal(rows.find((row) => row.kind === 'bili').exists, false)
  } finally {
    await fixture.cleanup()
  }
})

test('readReport returns the report text and the newest weekly file', async () => {
  const fixture = await workspaceWithReports({
    '平台_抖音.html': '<html>douyin</html>',
    '全平台账号复盘_20261211.html': '<html>old</html>',
    '全平台账号复盘_20261214.html': '<html>new</html>',
  })
  try {
    const douyin = await readReport(fixture.workspace, 'douyin')
    assert.equal(douyin.html, '<html>douyin</html>')
    assert.equal(douyin.name, '平台_抖音.html')

    const weekly = await readReport(fixture.workspace, 'weeklyReview')
    assert.equal(weekly.html, '<html>new</html>')
    assert.equal(weekly.name, '全平台账号复盘_20261214.html')
  } finally {
    await fixture.cleanup()
  }
})

test('a missing report names itself instead of returning empty text', async () => {
  const fixture = await workspaceWithReports({})
  try {
    await assert.rejects(() => readReport(fixture.workspace, 'douyin'), /抖音.*还没有生成/u)
  } finally {
    await fixture.cleanup()
  }
})

test('archiveReports keeps the previous build and prunes old stamps', async () => {
  const fixture = await workspaceWithReports({ '平台_抖音.html': '<html>v1</html>' })
  try {
    const first = await archiveReports(fixture.workspace, new Date(2026, 11, 17, 10, 0, 0))
    assert.equal(first, '20261217_100000')
    const history = await listReportHistory(fixture.workspace)
    assert.equal(history.length, 1)
    assert.deepEqual(history[0].files, ['平台_抖音.html'])
    const { readFile } = await import('node:fs/promises')
    const saved = await readFile(join(fixture.workspace, 'project', '报告', '历史', first, '平台_抖音.html'), 'utf8')
    assert.equal(saved, '<html>v1</html>')
  } finally {
    await fixture.cleanup()
  }
})
