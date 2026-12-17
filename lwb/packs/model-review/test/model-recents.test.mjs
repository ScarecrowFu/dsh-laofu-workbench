import test from 'node:test'
import assert from 'node:assert/strict'

import { recentModelsFromTasks } from '../model-recents.mjs'

test('pins the most recently used models, then the most used', () => {
  const tasks = [
    { createdAt: '2026-12-01T00:00:00Z', runs: [{ model: { provider: 'a', model: 'old', displayName: 'Old' } }] },
    { createdAt: '2026-12-10T00:00:00Z', runs: [
      { model: { provider: 'a', model: 'common', displayName: 'Common' } },
      { model: { provider: 'b', model: 'new', displayName: 'New' } },
    ] },
    { createdAt: '2026-12-12T00:00:00Z', runs: [
      { model: { provider: 'a', model: 'common', displayName: 'Common' } },
    ] },
  ]
  assert.deepEqual(recentModelsFromTasks(tasks, 2).map((entry) => entry.displayName), ['Common', 'New'])
  assert.equal(recentModelsFromTasks(tasks, 2)[0].count, 2)
})

test('ignores malformed tasks and supports an empty history', () => {
  assert.deepEqual(recentModelsFromTasks(null), [])
  assert.deepEqual(recentModelsFromTasks([{ runs: [{ model: { provider: '', model: 'x' } }] }]), [])
})
