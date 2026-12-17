import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import ReviewFilmStore from '../store.mjs'

async function episode(t) {
  const root = await mkdtemp(join(tmpdir(), 'rf-proposal-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const store = await new ReviewFilmStore(root).init()
  const created = await store.create('提案测试')
  const saved = await store.saveScript(created.id, '### 开场\n[a] 一句。\n### 第一题\n[b] 两句。\n', created.revision)
  const proposal = {
    schema: 'lwb.review-film.storyboard-draft/1',
    status: 'proposed',
    summary: '2 章 · 2 镜',
    chapters: [
      { index: 0, name: '开场', lines: 1, shotCount: 1, confidence: 'high', approved: false },
      { index: 1, name: '第一题', lines: 1, shotCount: 1, confidence: 'high', approved: false },
    ],
    approvedChapters: [],
    exceptions: [],
    shots: [
      { line: 'a', chapterIndex: 0, order: 0, layout: '全屏', sources: [{ id: '新' }], rationale: 'x', confidence: 'high' },
      { line: 'b', chapterIndex: 1, order: 1, layout: '全屏', sources: [{ id: '新' }], rationale: 'y', confidence: 'high' },
    ],
  }
  await store.saveProposal(created.id, proposal)
  return { store, id: created.id, revision: saved.revision, proposal }
}

test('a half-approved proposal does not write an invalid storyboard', async (t) => {
  const { store, id, revision } = await episode(t)
  const first = await store.approveProposalChapter(id, 0, revision)
  assert.equal(first.proposal.approvedChapters.length, 1)
  assert.equal(first.proposal.status, 'proposed')
  const project = await store.readProject(id)
  assert.deepEqual(project.storyboard, { shots: [] })
})

test('approving the last chapter writes the storyboard and marks the proposal approved', async (t) => {
  const { store, id, revision } = await episode(t)
  await store.approveProposalChapter(id, 0, revision)
  const current = await store.readProject(id)
  const second = await store.approveProposalChapter(id, 1, current.episode.revision)
  assert.equal(second.proposal.status, 'approved')
  const project = await store.readProject(id)
  assert.equal(project.storyboard.shots.length, 2)
  assert.equal(project.storyboard.shots[0].line, 'a')
})

test('discarding keeps the approved storyboard untouched', async (t) => {
  const { store, id, revision } = await episode(t)
  await store.approveAllProposal(id, revision)
  await store.discardProposal(id)
  assert.equal(await store.readProposal(id), null)
  const project = await store.readProject(id)
  assert.equal(project.storyboard.shots.length, 2)
})