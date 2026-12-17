import assert from 'node:assert/strict'
import { chmod, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'

import { buildReport, reportArgs } from '../account-review-engine.mjs'

test('reportArgs maps page kinds to the engine keys and deduplicates', () => {
  assert.deepEqual(reportArgs(['douyin']), ['scripts/报告/build_report.py', '--only', 'douyin'])
  assert.deepEqual(
    reportArgs(['weeklyReview', 'weeklyPeers', 'douyin', 'douyin']),
    ['scripts/报告/build_report.py', '--only', 'review,peers,douyin'],
  )
})

test('reportArgs refuses an unknown kind instead of passing it through', () => {
  assert.throws(() => reportArgs(['unknown']), /没有可生成的报告/u)
})

test('buildReport runs the engine inside the imported project', async (t) => {
  if (process.platform === 'win32') return t.skip('the fake engine is a POSIX shell script')
  const workspace = await mkdtemp(join(tmpdir(), 'ar-engine-'))
  try {
    await mkdir(join(workspace, 'project'), { recursive: true })
    const fake = join(workspace, 'fake-python')
    await writeFile(fake, '#!/bin/sh\necho "fake engine: $*"\nexit 0\n', 'utf8')
    await chmod(fake, 0o755)
    const result = await buildReport(workspace, ['douyin'], { python: fake })
    assert.equal(result.ok, true)
    assert.equal(result.code, 0)
    assert.match(result.output, /--only douyin/u)
  } finally {
    await rm(workspace, { recursive: true, force: true })
  }
})

test('buildReport reports a non-zero exit with its output', async (t) => {
  if (process.platform === 'win32') return t.skip('the fake engine is a POSIX shell script')
  const workspace = await mkdtemp(join(tmpdir(), 'ar-engine-'))
  try {
    await mkdir(join(workspace, 'project'), { recursive: true })
    const fake = join(workspace, 'fake-python')
    await writeFile(fake, '#!/bin/sh\necho "boom"\nexit 3\n', 'utf8')
    await chmod(fake, 0o755)
    const result = await buildReport(workspace, ['douyin'], { python: fake })
    assert.equal(result.ok, false)
    assert.equal(result.code, 3)
    assert.match(result.output, /boom/u)
  } finally {
    await rm(workspace, { recursive: true, force: true })
  }
})

test('first review contract includes Bilibili when its L0 snapshot exists', async (t) => {
  if (process.platform === 'win32') return t.skip('the fake engine is a POSIX shell script')
  const workspace = await mkdtemp(join(tmpdir(), 'ar-engine-first-'))
  try {
    await mkdir(join(workspace, 'project', '数据', 'douyin'), { recursive: true })
    await mkdir(join(workspace, 'project', '数据', 'bili'), { recursive: true })
    await writeFile(join(workspace, 'project', '数据', 'douyin', '采集状态.json'), '{}', 'utf8')
    await writeFile(join(workspace, 'project', '数据', 'bili', '采集状态.json'), '{}', 'utf8')
    const fake = join(workspace, 'fake-python')
    await writeFile(fake, '#!/bin/sh\necho "fake engine: $*"\nexit 0\n', 'utf8')
    await chmod(fake, 0o755)
    const result = await buildReport(workspace, ['first'], { python: fake })
    assert.equal(result.ok, true)
    assert.match(result.output, /build_contract\.py --platforms douyin,bili/u)
  } finally {
    await rm(workspace, { recursive: true, force: true })
  }
})
