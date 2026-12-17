import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'

import { AccountReviewSchedule, nextOccurrence } from '../account-review-schedule.mjs'

test('nextOccurrence finds the next matching weekday at the chosen time', () => {
  // Sunday 2026-12-20 10:00 local; weekday 1 is Monday.
  const from = new Date(2026, 11, 20, 10, 0, 0)
  const next = nextOccurrence({ weekday: 1, hour: 8, minute: 0 }, from)
  assert.equal(next.getDay(), 1)
  assert.equal(next.getHours(), 8)
  assert.equal(next.getMinutes(), 0)
  assert.ok(next.getTime() > from.getTime())
})

test('a due slot starts the weekly run and advances nextAt', async () => {
  const workspace = await mkdtemp(join(tmpdir(), 'ar-schedule-'))
  try {
    let started = 0
    const weekly = { active: null, runs: {}, start: async () => { started += 1; return { id: 'w1' } } }
    const now = new Date(2026, 11, 21, 8, 0, 30)
    const schedule = await new AccountReviewSchedule({ workspacePath: workspace, weekly, now: () => now }).init()
    await schedule.save({ enabled: true, weekday: 1, hour: 8, minute: 0 })
    schedule.config.nextAt = new Date(2026, 11, 21, 8, 0, 0).toISOString()
    const result = await schedule.tick()
    assert.equal(result.ran, true)
    assert.equal(started, 1)
    assert.ok(new Date(schedule.config.nextAt).getTime() > now.getTime())
  } finally {
    await rm(workspace, { recursive: true, force: true })
  }
})

test('a slot missed by more than a day is skipped rather than fired late', async () => {
  const workspace = await mkdtemp(join(tmpdir(), 'ar-schedule-'))
  try {
    let started = 0
    const weekly = { active: null, runs: {}, start: async () => { started += 1; return { id: 'w1' } } }
    const now = new Date(2026, 11, 24, 9, 0, 0)
    const schedule = await new AccountReviewSchedule({ workspacePath: workspace, weekly, now: () => now }).init()
    await schedule.save({ enabled: true, weekday: 1, hour: 8, minute: 0 })
    schedule.config.nextAt = new Date(2026, 11, 21, 8, 0, 0).toISOString()
    const result = await schedule.tick()
    assert.equal(result.ran, false)
    assert.equal(result.reason, 'missed')
    assert.equal(started, 0)
  } finally {
    await rm(workspace, { recursive: true, force: true })
  }
})

test('save rejects an invalid hour and clearing enabled clears nextAt', async () => {
  const workspace = await mkdtemp(join(tmpdir(), 'ar-schedule-'))
  try {
    const weekly = { active: null, runs: {}, start: async () => ({ id: 'w1' }) }
    const schedule = await new AccountReviewSchedule({ workspacePath: workspace, weekly }).init()
    await assert.rejects(() => schedule.save({ hour: 30 }), /小时无效/u)
    const saved = await schedule.save({ enabled: true, weekday: 3, hour: 9, minute: 30 })
    assert.match(saved.label, /周三 09:30/u)
    assert.ok(saved.nextAt)
    const cleared = await schedule.save({ enabled: false })
    assert.equal(cleared.nextAt, null)
  } finally {
    await rm(workspace, { recursive: true, force: true })
  }
})
