import assert from 'node:assert/strict'
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'

import { AccountReviewWorkspace } from '../account-review-workspace.mjs'

async function tempWorkspace() {
  const workspace = await mkdtemp(join(tmpdir(), 'ar-workspace-'))
  return { workspace, cleanup: () => rm(workspace, { recursive: true, force: true }) }
}

test('an empty workspace is usable and says it has no project', async () => {
  const fixture = await tempWorkspace()
  try {
    const workspace = await new AccountReviewWorkspace(fixture.workspace).init()
    const status = await workspace.status()
    assert.equal(status.imported, false)
    assert.equal(status.reports.length, 7)
    assert.equal(typeof status.dependencies.python.ok, 'boolean')
  } finally {
    await fixture.cleanup()
  }
})

test('status reads the imported account and counts the fixed-name CSV', async () => {
  const fixture = await tempWorkspace()
  try {
    const project = join(fixture.workspace, 'project')
    await mkdir(join(project, '数据', 'douyin'), { recursive: true })
    await writeFile(join(project, '数据', 'douyin', '作品清单.csv'), '作品ID,标题\n1,a\n2,b\n', 'utf8')
    await writeFile(join(project, '数据', 'douyin', '账号.json'), JSON.stringify({ nick: '测试账号', follower: 123, n_works: 2 }), 'utf8')
    await writeFile(join(project, '数据', 'douyin', '采集状态.json'), JSON.stringify({ 采集日: '20261217', 快照: '20261217_1024', 实取条数: 2, 警告: ['一条警告'] }), 'utf8')

    const workspace = await new AccountReviewWorkspace(fixture.workspace).init()
    const status = await workspace.status()
    assert.equal(status.imported, true)
    assert.equal(status.account.nick, '测试账号')
    assert.equal(status.chains.find((chain) => chain.id === 'douyin-l0').count, 2)
    assert.equal(status.chains.find((chain) => chain.id === 'douyin-l0').state.快照, '20261217_1024')
  } finally {
    await fixture.cleanup()
  }
})

test('import copies the project but leaves archive and probe trees behind', async () => {
  const source = await mkdtemp(join(tmpdir(), 'ar-source-'))
  const fixture = await tempWorkspace()
  try {
    await mkdir(join(source, '配置'), { recursive: true })
    await mkdir(join(source, '数据', 'douyin'), { recursive: true })
    await mkdir(join(source, '归档'), { recursive: true })
    await mkdir(join(source, '数据', 'douyin', '_探针原始'), { recursive: true })
    await writeFile(join(source, '配置', '账号配置.json'), '{}', 'utf8')
    await writeFile(join(source, '数据', 'douyin', '作品清单.csv'), '作品ID\n1\n', 'utf8')
    await writeFile(join(source, '归档', 'old.txt'), 'old', 'utf8')
    await writeFile(join(source, '数据', 'douyin', '_探针原始', 'raw.json'), '{}', 'utf8')

    const workspace = await new AccountReviewWorkspace(fixture.workspace).init()
    const status = await workspace.importProject({ sourcePath: source })
    assert.equal(status.imported, true)
    const project = join(fixture.workspace, 'project')
    await assert.rejects(() => import('node:fs/promises').then((fs) => fs.stat(join(project, '归档'))), /ENOENT/u)
    await assert.rejects(() => import('node:fs/promises').then((fs) => fs.stat(join(project, '数据', 'douyin', '_探针原始'))), /ENOENT/u)
  } finally {
    await rm(source, { recursive: true, force: true })
    await fixture.cleanup()
  }
})
