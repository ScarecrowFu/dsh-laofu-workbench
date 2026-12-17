import assert from 'node:assert/strict'
import test from 'node:test'
import { resolveMark } from '../engine/scene-compiler.mjs'

test('manual marks win over automatic candidates', () => {
  const info = { marks: { 起跑: 2.6 }, autoMarks: { cut01: 1.2, t05: 5 } }
  assert.equal(resolveMark(info, '起跑'), 2.6)
  assert.equal(resolveMark(info, 'cut01'), 1.2)
  assert.equal(resolveMark(info, 't05'), 5)
  assert.equal(resolveMark(info, 12.5), 12.5)
  assert.equal(resolveMark(info, undefined), 0)
  assert.equal(resolveMark(info, 'missing'), undefined)
})