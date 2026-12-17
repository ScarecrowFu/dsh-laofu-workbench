import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'

import { runExporter } from '../account-review-engine.mjs'

function pythonAvailable() {
  const result = spawnSync(process.env.LWB_PYTHON || 'python3', ['--version'], { encoding: 'utf8' })
  return result.status === 0
}

test('export_facts writes facts.json from the contract layer', async (t) => {
  if (!pythonAvailable()) return t.skip('python3 is not available on this host')
  const workspace = await mkdtemp(join(tmpdir(), 'ar-facts-'))
  try {
    const project = join(workspace, 'project')
    await mkdir(join(project, '数据', '契约'), { recursive: true })
    await mkdir(join(project, '配置'), { recursive: true })
    await writeFile(join(project, '配置', '运营阶段.json'), JSON.stringify({ 当前口径起点: '2026-02-06' }), 'utf8')
    await writeFile(join(project, '数据', '契约', '统一作品表.csv'), [
      '平台,平台作品ID,标题,发布时刻,播放,点赞,涨粉,已发布',
      'douyin,1,a,2026-12-01,1000,10,2,是',
      'douyin,2,b,2025-01-01,2000,20,3,是',
      'bili,3,c,2026-12-01,,5,1,是',
    ].join('\n'), 'utf8')
    await writeFile(join(project, '数据', '契约', '契约状态.json'), JSON.stringify({
      生成时刻: '2026-12-17T00:00:00',
      平台: { douyin: { 账号: { follower: '123', fetched_at: 'x' } } },
      警告: [],
    }), 'utf8')

    const result = await runExporter(workspace, 'facts')
    assert.equal(result.ok, true, result.output)
    const facts = JSON.parse(await readFile(join(project, '数据', '契约', 'facts.json'), 'utf8'))
    assert.equal(facts.schema, 'lwb.account-review.facts/1')
    assert.equal(facts.platforms.douyin.works, 2)
    assert.equal(facts.platforms.douyin.playMedianCurrent, 1000)
    assert.equal(facts.platforms.douyin.playMedian, 1500)
    assert.equal(facts.platforms.douyin.playMissing, 0)
    assert.equal(facts.platforms.bili.playMissing, 1)
  } finally {
    await rm(workspace, { recursive: true, force: true })
  }
})

test('export_first_review writes a standalone first diagnosis', async (t) => {
  if (!pythonAvailable()) return t.skip('python3 is not available on this host')
  const workspace = await mkdtemp(join(tmpdir(), 'ar-first-'))
  try {
    const project = join(workspace, 'project')
    await mkdir(join(project, '数据', '契约'), { recursive: true })
    await mkdir(join(project, '数据', 'douyin'), { recursive: true })
    await writeFile(join(project, '数据', '契约', '统一作品表.csv'), [
      '平台,平台作品ID,标题,发布时刻,播放,点赞,收藏,涨粉,已发布',
      'douyin,1,第一条,2026-12-01,1000,10,2,1,是',
      'douyin,2,第二条,2026-12-02,2000,20,3,2,是',
    ].join('\n'), 'utf8')
    await writeFile(join(project, '数据', 'douyin', '账号.json'), JSON.stringify({ nick: '测试账号', follower: 123 }), 'utf8')
    await mkdir(join(project, '报告'), { recursive: true })

    const result = await runExporter(workspace, 'first')
    assert.equal(result.ok, true, result.output)
    const html = await readFile(join(project, '报告', '首次复盘.html'), 'utf8')
    assert.match(html, /测试账号/u)
    assert.match(html, /第一条/u)
    assert.doesNotMatch(html, /https?:\/\/(?!www\.w3\.org)/u)
  } finally {
    await rm(workspace, { recursive: true, force: true })
  }
})
