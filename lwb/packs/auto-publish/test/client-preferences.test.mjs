// Step 5 of a new publish draft shows the frozen writing preferences beside
// each platform draft, even before adaptation. These checks exercise the pure
// view helper and the wiring in the page source; nothing is rendered.
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'

const source = await readFile(new URL('../client.js', import.meta.url), 'utf8')

function braceBlock(start) {
  let depth = 0
  let quote = ''
  for (let i = source.indexOf('{', start); i < source.length; i += 1) {
    const char = source[i]
    if (quote) {
      if (char === '\\') { i += 1; continue }
      if (char === quote) quote = ''
      continue
    }
    if (char === "'" || char === '"' || char === '`') { quote = char; continue }
    if (char === '{') depth += 1
    else if (char === '}') {
      depth -= 1
      if (depth === 0) return source.slice(start, i + 1)
    }
  }
  assert.fail(`unclosed block at ${start}`)
}

function extractFunction(name) {
  const start = source.indexOf(`function ${name}(`)
  assert.notEqual(start, -1, `client should define ${name}`)
  return braceBlock(start)
}

const { preferenceRows, hasPreferenceRows } = new Function([
  extractFunction('preferenceRows'),
  extractFunction('hasPreferenceRows'),
  'return { preferenceRows, hasPreferenceRows };',
].join('\n'))()

test('sources are labelled locally and unknown fields stay out of the page', () => {
  const snapshot = {
    platforms: {
      douyin: [
        { key: 'audience', value: '抖音观众', source: 'platform' },
        { key: 'style', value: '系列风格', source: 'series' },
        { key: 'tone', value: '通用语气', source: 'general' },
        { key: 'avoid', value: '甲账号避免', source: 'account' },
        { key: 'notes', value: '本次补充', source: 'instruction' },
        { key: 'title', value: '不应显示', source: 'general' },
        { key: 'style', value: '重复字段', source: 'general' },
      ],
    },
  }
  assert.deepEqual(preferenceRows(snapshot, 'douyin'), [
    { key: 'audience', label: '目标观众', value: '抖音观众', source: '平台设置' },
    { key: 'style', label: '写作风格', value: '系列风格', source: '系列设置' },
    { key: 'tone', label: '语气', value: '通用语气', source: '通用偏好' },
    { key: 'avoid', label: '避免', value: '甲账号避免', source: '创作账号' },
    { key: 'notes', label: '补充说明', value: '本次补充', source: '本次指令' },
  ])
  assert.deepEqual(preferenceRows({ platforms: { douyin: [{ key: 'style', value: 'x', source: 'confirmedDraft' }] } }, 'douyin')
    .map(row => row.source), ['已确认平台稿'])
  assert.deepEqual(preferenceRows({ platforms: { douyin: [{ key: 'style', value: 'x', source: 'external' }] } }, 'douyin')
    .map(row => row.source), ['来源未说明'])
  assert.deepEqual(preferenceRows(undefined, 'douyin'), [])
  assert.deepEqual(preferenceRows({ platforms: { douyin: [] } }, 'douyin'), [])
})

test('values are trimmed and capped in the view as well', () => {
  const [row] = preferenceRows({
    platforms: { douyin: [{ key: 'style', value: `  ${'长'.repeat(600)}  `, source: 'series' }] },
  }, 'douyin')
  assert.equal(row.value, '长'.repeat(500))
})

test('step 5 is shown before adaptation when a snapshot has content', () => {
  const enabled = ['douyin', 'bilibili']
  assert.equal(hasPreferenceRows({ preferences: { platforms: { douyin: [{ key: 'style', value: 'x', source: 'series' }] } } }, enabled), true)
  assert.equal(hasPreferenceRows({ preferences: { platforms: { xiaohongshu: [{ key: 'style', value: 'x', source: 'series' }] } } }, enabled), false)
  assert.equal(hasPreferenceRows({}, enabled), false, 'old tasks without the field show nothing')
  assert.equal(hasPreferenceRows({ preferences: { platforms: { douyin: [] } } }, enabled), false)

  assert.match(source, /const hasPreferences = hasPreferenceRows\(draft, enabled\)/)
  assert.match(source, /reuseRows\.length > 0 \|\| hasPreferences/)
  assert.match(source, /preferenceBlock\(platform\)/)
  assert.match(source, /写稿偏好 \$\{preferenceCount\} 项/)
  assert.match(source, /'data-test': 'publish-preferences-' \+ platform/)
  assert.match(source, /'data-test': 'publish-preferences-empty-' \+ platform/)
  assert.match(source, /不会按其他平台推断/)
  assert.match(source, /也不会发给模型/)
  assert.match(source, /这些偏好不是平台专稿，也不代表本稿已经改过：这次实际发到哪个平台和账号/)
  assert.match(source, /仍以本页的开关、账号、排期和「已锁定」文字为准/)
})