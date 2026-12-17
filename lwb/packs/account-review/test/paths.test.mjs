import assert from 'node:assert/strict'
import { join, resolve } from 'node:path'
import test from 'node:test'

import { childPath, projectRoot, stateRoot } from '../account-review-paths.mjs'

test('project and state roots sit under the pack workspace', () => {
  const workspace = resolve('/tmp/ar-workspace')
  assert.equal(projectRoot(workspace), join(workspace, 'project'))
  assert.equal(stateRoot(workspace), join(workspace, 'state'))
})

test('childPath refuses to leave its root', () => {
  const root = resolve('/tmp/ar-workspace/project')
  assert.equal(childPath(root, '报告', '平台_抖音.html'), join(root, '报告', '平台_抖音.html'))
  assert.throws(() => childPath(root, '..', 'etc', 'passwd'), /路径越界/u)
  assert.throws(() => childPath(root, '../../outside'), /路径越界/u)
})

test('a workspace path must be absolute', () => {
  assert.throws(() => projectRoot('relative/path'), /专属工作区/u)
})
