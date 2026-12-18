import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'

const source = await readFile(new URL('../client.js', import.meta.url), 'utf8')

test('the publish page shows the creator target and its real verification state', () => {
  for (const needle of [
    "const target = draft.target || null",
    "'创作账号 · '",
    "'平台预期账号来自这篇作品的创作账号；在这里核对和选择，不会改动账号页，也不会切换当前登录账号。'",
    "data-test': 'publish-target'",
    "data-test': 'publish-target-legacy'",
    "'这条旧草稿没有创作账号目标，沿用账号页的预期账号。'",
    "data-test': 'publish-target-account-' + platform",
    "check.gate.label",
    "check.issue.message",
  ]) {
    assert.ok(source.includes(needle), `client should contain ${needle}`)
  }
})

test('a platform with several targets requires an explicit choice through selectTarget', () => {
  for (const needle of [
    "channels.length > 1",
    "'请选择发布账号'",
    "aria-label': `${NAME[platform]}发布账号`",
    "api('selectTarget', {",
    "id: draft.id, platform, expected, expectedRevision: saved.task.revision",
    "api('checkIdentity', { platform, taskId: draft.id })",
    "'核对当前账号'",
  ]) {
    assert.ok(source.includes(needle), `client should contain ${needle}`)
  }
  assert.match(source, /const chooseTarget = async \(platform, expected\) => \{[\s\S]*?api\('saveTask'[\s\S]*?api\('selectTarget'/u,
    'selection saves pending edits first, then uses the dedicated operation')
})

test('the confirmation panel names the creator and the account approved per platform', () => {
  for (const needle of [
    "data-test': 'confirm-target'",
    "创作账号：${plan.target.creator",
    "confirm-target-account-' + id",
    "'作品目标账号：' + target.expected",
  ]) {
    assert.ok(source.includes(needle), `client should contain ${needle}`)
  }
})

test('the task list keeps the creator visible without treating it as a title', () => {
  assert.match(source, /task\.target\?\.creator\?\.name \? ` · 创作账号 \$\{task\.target\.creator\.name\}`/u)
})