import assert from 'node:assert/strict'
import { chmod, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'

import { injectRoot, runChain } from '../account-review-collect.mjs'

test('injectRoot replaces the one absolute root line', () => {
  const source = 'const ROOT = "/Users/someone/old";\nconsole.log("ok");\n'
  const next = injectRoot(source, '/tmp/new-root')
  assert.match(next, /^const ROOT = "\/tmp\/new-root";$/mu)
  assert.doesNotMatch(next, /someone/u)
})

test('injectRoot refuses a script that has no root line', () => {
  assert.throws(() => injectRoot('console.log("no root")', '/tmp/x'), /找不到 ROOT/u)
})

test('runChain pipes the rewritten script to ego and returns its log', async (t) => {
  if (process.platform === 'win32') return t.skip('the fake ego is a POSIX shell script')
  const workspace = await mkdtemp(join(tmpdir(), 'ar-collect-'))
  try {
    const project = join(workspace, 'project')
    await mkdir(join(project, 'skills', 'douyin-self'), { recursive: true })
    await writeFile(join(project, 'skills', 'douyin-self', 'l0_list.js'), 'const ROOT = "/old";\nconsole.log("collector");\n', 'utf8')
    const captured = join(workspace, 'stdin.js')
    const fake = join(workspace, 'fake-ego')
    await writeFile(fake, `#!/bin/sh\ncat > ${JSON.stringify(captured)}\necho "fake ego done"\nexit 0\n`, 'utf8')
    await chmod(fake, 0o755)

    const result = await runChain(workspace, 'douyin-l0', { egoCommand: fake, timeoutMs: 5_000 })
    assert.equal(result.ok, true)
    assert.match(result.output, /fake ego done/u)
    const script = await readFile(captured, 'utf8')
    assert.equal(script.includes(JSON.stringify(project)), true)
  } finally {
    await rm(workspace, { recursive: true, force: true })
  }
})

test('runChain names a missing collector instead of failing silently', async () => {
  const workspace = await mkdtemp(join(tmpdir(), 'ar-collect-'))
  try {
    const result = await runChain(workspace, 'douyin-l0', { egoCommand: '/bin/false', timeoutMs: 5_000 })
    assert.equal(result.ok, false)
    assert.match(result.output, /读不到采集脚本/u)
  } finally {
    await rm(workspace, { recursive: true, force: true })
  }
})
