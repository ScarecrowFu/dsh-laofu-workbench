import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'

const source = await readFile(new URL('../client.js', import.meta.url), 'utf8')

/** Extract one source block, skipping braces inside strings/templates. */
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

function extractDeclaration(marker) {
  const start = source.indexOf(marker)
  assert.notEqual(start, -1, `client should define ${marker}`)
  return braceBlock(start)
}

const helpers = new Function([
  "const ORDER = ['youtube', 'douyin', 'bilibili', 'wechat', 'xiaohongshu', 'kuaishou'];",
  extractFunction('stableText'),
  extractFunction('formSignature'),
  extractFunction('mergeReusedPlatforms'),
  'return { stableText, formSignature, mergeReusedPlatforms };',
].join('\n'))()

function draft(overrides = {}) {
  return {
    revision: 5,
    copy: { title: '第二版作品', description: '基础正文', tags: ['基础标签'], hashtags: ['#基础'] },
    video: { name: 'v2.mp4', path: '/synthetic/v2.mp4', bytes: 100 },
    covers: { '16:9': '/synthetic/cover.jpg' },
    instruction: '按上次的样子发',
    intake: { notes: ['已识别'] },
    sourceAssets: [],
    coversDerived: {},
    adapt: { at: '2026-12-18T00:00:00.000Z' },
    target: { creator: { id: 'creator-a', name: '甲账号' } },
    targetSelection: { douyin: '甲抖音一号' },
    targetSupplements: {},
    platforms: {
      douyin: {
        enabled: true,
        title: '基础抖音标题',
        description: '基础抖音正文',
        tags: ['基础标签'],
        hashtags: ['#基础'],
        schedule: { date: '2026-12-20', time: '19:30', at: '2026-12-20T19:30' },
        visibility: 'public',
        locked: false,
      },
      wechat: {
        enabled: true,
        title: '',
        description: '视频号正文',
        shortTitle: '',
        schedule: null,
        visibility: 'public',
      },
    },
    ...overrides,
  }
}

test('the saved baseline ignores revision/timestamps and notices real form edits', () => {
  const saved = draft()
  const { formSignature } = helpers

  assert.equal(
    formSignature(saved),
    formSignature({ ...saved, revision: saved.revision + 1, updatedAt: '2026-12-18T01:00:00.000Z' }),
    'a server revision or timestamp alone is not an unsaved edit',
  )
  assert.notEqual(formSignature(saved), formSignature({
    ...saved,
    platforms: { ...saved.platforms, douyin: { ...saved.platforms.douyin, schedule: { date: '2026-12-25', time: '20:00', at: '2026-12-25T20:00' } } },
  }), 'a changed platform schedule is an unsaved edit')
  assert.notEqual(formSignature(saved), formSignature({
    ...saved,
    platforms: { ...saved.platforms, douyin: { ...saved.platforms.douyin, enabled: false } },
  }), 'a platform toggle is an unsaved edit')
  assert.notEqual(formSignature(saved), formSignature({
    ...saved,
    copy: { ...saved.copy, title: '第三版作品' },
  }), 'a changed base draft is an unsaved edit')
})

test('input typed while reuse is in flight survives on the picked platform', () => {
  const { mergeReusedPlatforms } = helpers
  const saved = draft()
  const snapshot = JSON.parse(JSON.stringify(saved))
  const local = JSON.parse(JSON.stringify(saved))
  // The creator typed these after pressing "confirm reuse".
  local.platforms.douyin.title = '沿用期间手改的标题'
  local.platforms.douyin.schedule = { date: '2026-12-25', time: '20:00', at: '2026-12-25T20:00' }
  local.platforms.douyin.enabled = false
  local.copy.title = '沿用期间改的底稿'

  const server = JSON.parse(JSON.stringify(saved))
  server.revision = 6
  server.platforms.douyin = {
    ...server.platforms.douyin,
    title: '旧抖音专稿',
    description: '旧抖音正文',
    tags: ['旧专稿标签'],
    hashtags: ['#旧专稿'],
    locked: true,
    lockBase: { copy: { title: '第一版标题' }, video: { name: 'v1.mp4' } },
  }

  const merged = mergeReusedPlatforms(local, snapshot, server, ['douyin'])

  // Later local input wins field by field.
  assert.equal(merged.platforms.douyin.title, '沿用期间手改的标题')
  assert.deepEqual(merged.platforms.douyin.schedule, local.platforms.douyin.schedule)
  assert.equal(merged.platforms.douyin.enabled, false)
  assert.equal(merged.copy.title, '沿用期间改的底稿')
  // Untouched fields take the reused old copy.
  assert.equal(merged.platforms.douyin.description, '旧抖音正文')
  assert.deepEqual(merged.platforms.douyin.tags, ['旧专稿标签'])
  assert.deepEqual(merged.platforms.douyin.hashtags, ['#旧专稿'])
  assert.equal(merged.platforms.douyin.locked, true)
  assert.deepEqual(merged.platforms.douyin.lockBase, server.platforms.douyin.lockBase)
  // Platforms that were not picked keep the local form untouched.
  assert.deepEqual(merged.platforms.wechat, local.platforms.wechat)
  assert.equal(merged.revision, 6)
  assert.equal(merged.updatedAt, server.updatedAt)
})

test('without later input the server result is applied as a whole', () => {
  const { mergeReusedPlatforms } = helpers
  const saved = draft()
  const snapshot = JSON.parse(JSON.stringify(saved))
  const current = JSON.parse(JSON.stringify(saved))
  const server = JSON.parse(JSON.stringify(saved))
  server.revision = 6
  server.platforms.douyin = { ...server.platforms.douyin, title: '旧抖音专稿', locked: true }

  const merged = mergeReusedPlatforms(current, snapshot, server, ['douyin'])
  assert.equal(merged.platforms.douyin.title, '旧抖音专稿')
  assert.equal(merged.platforms.douyin.locked, true)
  assert.equal(merged.platforms.douyin.schedule.date, '2026-12-20')
  assert.equal(merged.revision, 6)
})

test('a local edit clears the old-draft choice and blocks the prompt until save', () => {
  const patch = extractDeclaration('const patch = next =>')
  assert.match(patch, /editSeqRef\.current \+= 1/u)
  assert.match(patch, /setReusePick\(\{\}\)/u, 'any local edit invalidates the saved comparison')
  assert.match(source, /const formDirty = Boolean\(savedTask && formSignature\(draft\) !== formSignature\(savedTask\)\)/u)
  assert.match(source, /savedRef\.current = result\.task/u, 'a save or reuse result becomes the new baseline')
  assert.match(source, /先保存当前修改，再选择旧稿/u)
  assert.match(source, /saving === 'reuse' \? '正在沿用…'/u)
})

test('the confirmation can never carry a hidden, locked or disabled platform', () => {
  const selected = extractDeclaration('const reuseSelected = async () =>')
  assert.match(selected, /!enabled\.includes\(platform\)/u, 'a platform turned off after selection is dropped')
  assert.match(selected, /draft\.platforms\?\.\[platform\]\?\.locked/u, 'a locked platform is dropped')
  assert.match(selected, /candidate\.sourceRevision !== pick\.expectedSourceRevision/u, 'a changed old draft is dropped')
  assert.match(selected, /entry\.available/u)
  assert.match(selected, /valid\.length !== Object\.keys\(reusePick \|\| \{\}\)\.length/u)
  assert.match(selected, /setReusePick\(Object\.fromEntries\(valid\)\)/u)
  assert.match(source, /reuseSelectedCount = reuseRows\.filter\(\(\{ candidate, entry \}\) => reusePickable/u,
    'the button count only includes still-valid choices')
})

test('reuse keeps later input, guards stale responses and never saves the form first', () => {
  const selected = extractDeclaration('const reuseSelected = async () =>')
  assert.match(selected, /if \(formDirty\)/u, 'the operation refuses an unsaved form')
  assert.match(selected, /reuseTicketRef/u, 'overlapping responses cannot overwrite each other')
  assert.match(selected, /current\.revision !== requestDraft\.revision/u, 'a newer save wins')
  assert.match(selected, /mergeReusedPlatforms\(current, snapshot, result\.task/u)
  assert.match(selected, /JSON\.parse\(JSON\.stringify\(requestDraft\.platforms/u, 'the request snapshot is detached')
  assert.match(selected, /finally \{ setSaving\(''\); \}/u)
  assert.doesNotMatch(selected, /saveTask/u, 'the dedicated operation must not save unsaved edits first')
})

test('the comparison names the work and version without raw ids or task UUIDs', () => {
  const block = source.slice(source.indexOf('const reuseBlock ='), source.indexOf('const stepPlatforms = h(Step'))
  assert.ok(block.includes('const reuseBlock ='), 'client should define the reuse block')
  assert.match(block, /作品「\$\{reuseWorkTitle\}」/u)
  assert.match(block, /旧稿版本 v\$\{candidate\.source\.version\}/u)
  assert.match(block, /candidate\.updatedAt/u)
  assert.match(block, /'旧稿：' \+ reuseText\(change\.after\)/u)
  assert.match(block, /'当前：' \+ reuseText\(change\.before\)/u)
  assert.doesNotMatch(block, /candidate\.source\.id/u, 'a raw source id is not creator-facing')
  assert.doesNotMatch(block, /sourceTaskId\)\.slice/u, 'a task UUID prefix is not creator-facing')
  assert.doesNotMatch(block, /凭据地址|token|credential/iu)
})

test('reuse copy says only wording moves and avoids internal packaging terms', () => {
  const block = source.slice(source.indexOf('const reuseBlock ='), source.indexOf('const stepPlatforms = h(Step'))
  assert.match(block, /只替换所选平台的标题、正文、标签和短标题/u)
  assert.match(block, /账号、平台开关、发布时间、可见性、视频、封面和授权都不变/u)
  assert.match(block, /沿用后仍要核对平台账号和发布设置/u)
  assert.match(block, /不会上传、提交或改写旧稿/u)
  assert.doesNotMatch(block, /来源包|凭据|内部术语/u)
})

test('locked copy and old-draft comparison stay readable before re-adaptation', () => {
  const block = source.slice(source.indexOf('const adapted = Boolean'), source.indexOf('const stepRuns'))
  assert.ok(block.includes('const stepDiff = showFinalCopy'), 'the section is conditional, not always on')
  assert.match(block, /const showFinalCopy = enabled\.length > 0 && \(adapted \|\| hasLockedCopy \|\| reuseRows\.length > 0 \|\| hasPreferences\)/u,
    'a locked copy, an old draft or a frozen preference snapshot is viewable even when adapt.at is empty')
  assert.match(block, /'还没重新适配：这里不表示已按当前底稿完成适配'/u)
  assert.match(block, /'publish-final-copy-stale'/u)
  assert.match(block, /draft\.adapt\?\.notes\?\.\[platform\]/u, 'missing adaptation notes must not throw')
  assert.match(block, /按平台适配/u)
  // The publish boundary is untouched: no adaptation means the same button
  // still runs adaptation, not the confirmation panel.
  assert.match(source, /draft\.adapt\?\.at \? void preview\('now'\) : void adapt\(\)/u)
  assert.match(source, /disabled: Boolean\(saving \|\| live \|\| !draft\.adapt\?\.at\)/u,
    'rehearsal still requires a fresh adaptation')
})

test('the old-copy entry stays in the platform final-copy editor', () => {
  const platforms = source.slice(source.indexOf('const stepPlatforms = h(Step'), source.indexOf('const stepDiff'))
  assert.doesNotMatch(platforms, /reuseBlock/u, 'the entry belongs with the platform final copy')
  const diff = source.slice(source.indexOf('const stepDiff'), source.indexOf('const stepRuns'))
  assert.match(diff, /reuseBlock,/u, 'the entry is rendered for authors, not only held in state')
  // The pick is only offered when the old copy can actually be applied.
  const block = source.slice(source.indexOf('const reuseBlock ='), source.indexOf('const stepPlatforms = h(Step'))
  assert.match(block, /entry\.available && !localLocked && !formDirty/u)
  assert.match(block, /!available \|\| Boolean\(saving \|\| live\)/u)
})