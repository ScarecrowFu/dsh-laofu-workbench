import test from 'node:test'
import assert from 'node:assert/strict'

import { videoProgressSummary } from '../spoken-video-media-host.mjs'
import { parseRenderProgress } from '../spoken-video-remotion.mjs'

const NOW = Date.parse('2026-12-16T13:20:00.000Z')

function run(overrides = {}) {
  return {
    id: 'video-1',
    type: 'video',
    status: 'running',
    phase: 'rendering',
    startedAt: '2026-12-16T12:52:41.645Z',
    createdAt: '2026-12-16T12:52:41.645Z',
    pipeline: {
      phaseStartedAt: '2026-12-16T13:11:59.690Z',
      stages: {
        preparing: { status: 'succeeded', startedAt: '2026-12-16T12:52:41.648Z', completedAt: '2026-12-16T12:52:42.300Z', attempt: 1 },
        directing: { status: 'succeeded', startedAt: '2026-12-16T12:52:42.300Z', completedAt: '2026-12-16T13:11:59.660Z', attempt: 1 },
        rendering: { status: 'running', startedAt: '2026-12-16T13:11:59.690Z', attempt: 2 },
      },
      render: { stage: 'render', done: 1200, total: 4380, percent: 27.4, at: '2026-12-16T13:19:55.000Z' },
      editorialRepair: { attempts: 1, maxAttempts: 2, history: [{ attempt: 0, passed: false, score: 64 }] },
      activity: { label: 'DSH 正在调用工具', detail: 'read_image', at: '2026-12-16T13:19:50.000Z' },
      ...overrides.pipeline,
    },
    ...overrides,
  }
}

test('reports elapsed time, the current phase and the render frame counter', () => {
  const progress = videoProgressSummary(run(), NOW)
  assert.equal(progress.phase, 'rendering')
  assert.equal(progress.status, 'running')
  assert.equal(progress.elapsedMs, 27 * 60_000 + 18_355)
  assert.equal(progress.phaseElapsedMs, 8 * 60_000 + 310)
  assert.deepEqual(progress.render, { done: 1200, total: 4380, percent: 27.4, stage: 'render', at: '2026-12-16T13:19:55.000Z' })
  assert.equal(progress.stages.find((stage) => stage.id === 'rendering').attempt, 2)
})

test('reports the review round, the last score and the current activity', () => {
  const progress = videoProgressSummary(run(), NOW)
  assert.deepEqual(progress.review, { round: 2, total: 3, lastScore: 64, lastPassed: false, attempts: 1 })
  assert.equal(progress.activity.label, 'DSH 正在调用工具')
  assert.ok(progress.estimate.remainingMs > 0)
  assert.equal(progress.estimate.phaseExpectedMs, 3 * 60_000)
})

test('extracts the last frame counter from Remotion progress-bar output', () => {
  const message = '\u001b[2KRendering frames 10/4380\u001b[0m\rRendered 120/4380 (2%)'
  assert.deepEqual(parseRenderProgress(message), { stage: 'render', done: 120, total: 4380, percent: 2.7 })
  assert.deepEqual(parseRenderProgress('Encoded 4380/4380'), { stage: 'encode', done: 4380, total: 4380, percent: 100 })
  assert.equal(parseRenderProgress('no progress here'), null)
})

test('a finished task has no remaining estimate', () => {
  const progress = videoProgressSummary({ ...run({ status: 'succeeded', phase: 'completed', completedAt: '2026-12-16T13:55:00.141Z' }) }, NOW)
  assert.equal(progress.estimate.remainingMs, 0)
  assert.equal(progress.elapsedMs, Date.parse('2026-12-16T13:55:00.141Z') - Date.parse('2026-12-16T12:52:41.645Z'))
})

test('an old raw command error is cleaned in the list projection and kept in detail', async () => {
  const { runSummary } = await import('../spoken-video-media-host.mjs')
  const raw = 'Command failed: /Users/alanfu/.../node_modules/.bin/remotion render src/index.ts\nDownloading https://storage.googleapis.com/chrome-for-testing-public/149/mac-arm64/chrome-headless-shell-mac-arm64.zip failed (will retry): the server sent no data for 20 seconds'
  const summary = runSummary({ id: 'old', type: 'video', status: 'failed', phase: 'failed', error: raw, createdAt: '2026-12-16T10:52:02.545Z' })
  assert.match(summary.error, /渲染浏览器/u)
  assert.doesNotMatch(summary.error, /Command failed|\/Users\//u)
  assert.match(summary.errorDetail, /Command failed/u)
})
