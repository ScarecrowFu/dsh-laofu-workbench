import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'

const source = await readFile(new URL('../client.js', import.meta.url), 'utf8')

function functionBody(name, pattern) {
  const match = source.match(pattern)
  assert.ok(match, `client should define ${name}`)
  return match[0]
}

test('a missing frozen account offers a draft-only supplement with its consequences', () => {
  for (const needle of [
    "api('supplementTarget', {",
    "api('removeTargetSupplement', {",
    "'补充本次目标'",
    "'撤销补充'",
    "'确认补充'",
    "'本篇补充'",
    "'补充后还需要核对当前登录账号。'",
    "data-test': 'publish-target-supplement-' + platform",
    "data-test': 'confirm-target-supplements'",
    '只对这篇草稿生效',
    '不会自动探测、上传或提交',
    "'这是一次单独确认；补充后需要重新核对方案，旧确认不会沿用。'",
    '这篇草稿已经有发布或预演记录，不能再改目标账号',
  ]) {
    assert.ok(source.includes(needle), `client should contain ${needle}`)
  }
})

test('the supplement operation does not secretly save the form or drop unsaved copy', () => {
  const supplement = functionBody('supplementTarget',
    /const supplementTarget = async \(platform, expected\) => \{[\s\S]*?\n      \};/u)
  assert.match(supplement, /api\('supplementTarget'/u)
  assert.doesNotMatch(supplement, /saveTask/u, 'the dedicated operation must not save pending edits first')

  const remove = functionBody('removeSupplement',
    /const removeSupplement = async \(platform\) => \{[\s\S]*?\n      \};/u)
  assert.match(remove, /api\('removeTargetSupplement'/u)
  assert.doesNotMatch(remove, /saveTask/u)

  // The operation result only replaces target scope/revision. Form fields the
  // user typed but has not saved are carried forward explicitly.
  const apply = functionBody('applyTargetResult',
    /const applyTargetResult = \(result, platform\) => \{[\s\S]*?\n      \};/u)
  for (const field of ['copy: current.copy', 'video: current.video', 'covers: current.covers',
    'platforms: current.platforms', 'intake: current.intake', 'adapt: current.adapt']) {
    assert.ok(apply.includes(field), `applyTargetResult should keep ${field}`)
  }
  assert.match(apply, /setConfirm\(false\)/u, 'an old confirmation is closed, never carried over')
})

test('a revoked supplement restores its detailed reason without a page reload', () => {
  const apply = functionBody('applyTargetResult',
    /const applyTargetResult = \(result, platform\) => \{[\s\S]*?\n      \};/u)
  // The gateway resolves the row again after the change; its fresh issue is the
  // detailed blocker, so the page does not keep the pre-supplement answer.
  assert.match(apply, /issue: result\.target\?\.issue/u)
  assert.match(apply, /candidates: result\.target\?\.candidates/u)
  assert.doesNotMatch(apply, /delete next\[platform\]/u)
  assert.doesNotMatch(apply, /query\.reload/u, 'the operation result is applied in place')
})

test('a local read-back is only shown for the account this draft now names', () => {
  assert.match(source, /const expectedOf = \(platform\) =>/u)
  assert.match(source, /check\.gate\.expected \|\| ''\)\.trim\(\) !== expectedOf\(platform\)/u)
  assert.match(source, /draft\.targetSupplements\?\.\[platform\]\?\.expected/u,
    'a supplement is the expected account while it exists')
  assert.match(source, /draft\.targetSelection\?\.\[platform\]/u,
    'an explicit candidate selection is the expected account')
})

test('the account check no longer reloads the page over unsaved edits', () => {
  const check = functionBody('checkTarget',
    /const checkTarget = async \(platform\) => \{[\s\S]*?\n      \};/u)
  assert.match(check, /setLocalChecks/u)
  assert.doesNotMatch(check, /query\.reload/u, 'checking must not discard unsaved copy')
})

test('target rows and long reasons wrap on a narrow screen', () => {
  assert.match(source, /\.ap-target-row \{ align-items:flex-start; \}/u)
  assert.match(source, /\.ap-target-row > \* \{ flex:1 1 100%; \}/u)
  assert.match(source, /\.ap-note \{[\s\S]*?overflow-wrap:anywhere;/u)
  assert.match(source, /\.ap-error \{[\s\S]*?overflow-wrap:anywhere;/u)
})

test('the old studio dead-end is not present in the publish plan message', async () => {
  const plan = await readFile(new URL('../auto-publish-plan.mjs', import.meta.url), 'utf8')
  assert.doesNotMatch(plan, /请先在工作室完善这个账号/u)
  assert.match(plan, /可以只给这篇草稿补充本次目标账号/u)
})