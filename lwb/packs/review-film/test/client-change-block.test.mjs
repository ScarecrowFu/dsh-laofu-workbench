// The staged-change block must show each side exactly as stored: the before
// line only marks removals and the after line only marks additions. It also
// must not read a version bump or a WAV-only replacement as an empty change.
// These tests stay on the pure helpers; no React render and no media work.
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'

const source = await readFile(new URL('../client.js', import.meta.url), 'utf8')

const helperStart = source.indexOf('    /* sentence edit helpers: pure, no React or DOM. */')
const helperEnd = source.indexOf('    function EditStateCard(', helperStart)
assert.ok(helperStart >= 0 && helperEnd > helperStart, 'the pure edit helpers must stay extractable')

const helpers = new Function(`${source.slice(helperStart, helperEnd)}
  return {
    editTextUnits, editTextDiff, editDiffSides, editChangeSummary, editRevisionStatus,
  };`)()

function joinParts(parts) {
  return (parts || []).map((part) => part.text).join('')
}

function changedParts(parts) {
  return (parts || []).filter((part) => part.changed).map((part) => part.text)
}

test('the before side reassembles the stored sentence and only marks removals', () => {
  const before = '速度是 12 次。'
  const after = '速度是 13 次。'
  const sides = helpers.editDiffSides(before, after)

  assert.equal(joinParts(sides.before), before)
  assert.equal(joinParts(sides.after), after)
  assert.deepEqual(changedParts(sides.before), ['2'])
  assert.deepEqual(changedParts(sides.after), ['3'])
  assert.equal(sides.diff.same, false)
})

test('only-insert and only-delete edits stay on their own side', () => {
  const inserted = helpers.editDiffSides('第一句。', '第一句，补充说明。')
  assert.equal(joinParts(inserted.before), '第一句。')
  assert.equal(joinParts(inserted.after), '第一句，补充说明。')
  assert.deepEqual(changedParts(inserted.before), [])
  assert.deepEqual(changedParts(inserted.after), ['，补充说明'])

  const deleted = helpers.editDiffSides('第一句有补充。', '第一句。')
  assert.equal(joinParts(deleted.before), '第一句有补充。')
  assert.equal(joinParts(deleted.after), '第一句。')
  assert.deepEqual(changedParts(deleted.before), ['有补充'])
  assert.deepEqual(changedParts(deleted.after), [])
})

test('Chinese and emoji edits never split a surrogate pair', () => {
  const replacement = helpers.editDiffSides('结果😀。', '结果😎。')
  assert.equal(joinParts(replacement.before), '结果😀。')
  assert.equal(joinParts(replacement.after), '结果😎。')
  assert.deepEqual(changedParts(replacement.before), ['😀'])
  assert.deepEqual(changedParts(replacement.after), ['😎'])
  assert.equal(changedParts(replacement.before)[0].length, 2)
  assert.equal(changedParts(replacement.after)[0].length, 2)

  const insertion = helpers.editDiffSides('开场。', '开场🎉。')
  assert.equal(joinParts(insertion.before), '开场。')
  assert.equal(joinParts(insertion.after), '开场🎉。')
  assert.deepEqual(changedParts(insertion.before), [])
  assert.deepEqual(changedParts(insertion.after), ['🎉'])

  const deletion = helpers.editDiffSides('开场🎬 第一句。', '开场 第一句。')
  assert.equal(joinParts(deletion.before), '开场🎬 第一句。')
  assert.equal(joinParts(deletion.after), '开场 第一句。')
  assert.deepEqual(changedParts(deletion.before), ['🎬'])
  assert.deepEqual(changedParts(deletion.after), [])

  const family = '👨‍👩‍👧‍👦'
  const joined = helpers.editDiffSides(`全家${family}。`, '全家。')
  assert.deepEqual(changedParts(joined.before), [family])
  assert.equal(joinParts(joined.before), `全家${family}。`)
})

test('unchanged text keeps both sides whole and unmarked', () => {
  const sides = helpers.editDiffSides('速度是 12 次。', '速度是 12 次。')
  assert.equal(sides.diff.same, true)
  assert.deepEqual(sides.before, [{ text: '速度是 12 次。', changed: false }])
  assert.deepEqual(sides.after, [{ text: '速度是 12 次。', changed: false }])
})

test('an empty field list never claims the text is unchanged', () => {
  const candidate = {
    baseRevision: 5,
    before: { text: '旧句。' },
    after: { text: '新句。' },
    impact: { voice: 'unchanged' },
  }
  const sides = helpers.editDiffSides('旧句。', '新句。')
  const summary = helpers.editChangeSummary(candidate, sides.diff, [])

  assert.match(summary, /文字已改/u)
  assert.match(summary, /镜头入点和数字设置不变/u)
  assert.doesNotMatch(summary, /与改前相同/u)
})

test('unchanged text and fields still report the no-op honestly', () => {
  const candidate = {
    baseRevision: 5,
    before: { text: '同一句。' },
    after: { text: '同一句。' },
    impact: { voice: 'unchanged' },
  }
  const sides = helpers.editDiffSides('同一句。', '同一句。')
  assert.equal(
    helpers.editChangeSummary(candidate, sides.diff, []),
    '文字、镜头入点和数字设置与改前相同。',
  )
})

test('a WAV-only replacement is called out instead of looking like nothing changed', () => {
  const candidate = {
    baseRevision: 5,
    before: { text: '同一句。' },
    after: { text: '同一句。' },
    impact: { voice: 'replaced' },
  }
  const sides = helpers.editDiffSides('同一句。', '同一句。')
  const summary = helpers.editChangeSummary(candidate, sides.diff, [])

  assert.match(summary, /只换了配音 WAV/u)
  assert.match(summary, /文字、镜头入点和数字设置未变/u)
  assert.doesNotMatch(summary, /文字已改/u)
})

test('a current candidate is labelled as pending, never as r5 to r5', () => {
  const pending = helpers.editRevisionStatus({ baseRevision: 5 }, 5)
  assert.deepEqual(pending, { key: 'pending', label: '基于 r5 · 待采纳' })
  assert.doesNotMatch(pending.label, /→/u)

  const stale = helpers.editRevisionStatus({ baseRevision: 5 }, 7)
  assert.deepEqual(stale, { key: 'stale', label: '基于 r5 · 当前 r7 · 已过期' })
  assert.match(stale.label, /已过期/u)

  const unknown = helpers.editRevisionStatus({ baseRevision: 5 }, null)
  assert.equal(unknown.key, 'unknown')
  assert.match(unknown.label, /待采纳/u)
})