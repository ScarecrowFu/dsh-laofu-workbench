/**
 * The pack ships one stylesheet, injected for every page. Nothing scopes it, so
 * a class name is a global: two rules with the same name do not merge, the later
 * one simply wins, and whatever the earlier one laid out breaks silently.
 *
 * That is exactly how the diary lost its body: `.yc-day` was the diary's day box
 * (auto height) and then, 260 lines later, a 30px weekday pill; the pill won, the
 * box became 30px tall, and `overflow:hidden` from the first rule cut the day's
 * text out of sight while the header's "N 条" still rendered. The data was fine
 * the whole time, which is why no data test caught it and why this file exists.
 */
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'

const source = await readFile(new URL('../client.js', import.meta.url), 'utf8')
const css = source.match(/const css = `([\s\S]*?)`;/u)?.[1]

/** Drop `@media …{…}` blocks: a responsive override of a class is intentional. */
function withoutMedia(sheet) {  let out = ''
  let index = 0
  while (index < sheet.length) {
    const open = sheet.indexOf('@media', index)
    if (open === -1) { out += sheet.slice(index); break }
    out += sheet.slice(index, open)
    let cursor = sheet.indexOf('{', open)
    let depth = 0
    for (; cursor < sheet.length; cursor += 1) {
      if (sheet[cursor] === '{') depth += 1
      else if (sheet[cursor] === '}') { depth -= 1; if (!depth) break }
    }
    index = cursor + 1
  }
  return out
}

/** `{ selector: body }` for rules whose selector is one plain class and nothing else. */
function topLevelClassRules(sheet) {
  const rules = new Map()
  // Comments sit between rules and would otherwise be read as part of the next
  // selector, which silently drops every annotated rule from this check.
  const bare = withoutMedia(sheet).replace(/\/\*[\s\S]*?\*\//gu, '')
  for (const match of bare.matchAll(/([^{}]+)\{([^{}]*)\}/gu)) {
    const selector = match[1].trim()
    if (!/^\.yc-[A-Za-z0-9_-]+$/u.test(selector)) continue
    const bodies = rules.get(selector) || []
    bodies.push(match[2].trim())
    rules.set(selector, bodies)
  }
  return rules
}

test('the pack defines its own stylesheet', () => {
  assert.ok(css, 'client.js 里必须有一份产品 CSS')
  assert.match(css, /\.yc-page\{/u, '页面自己带调色板')
})

test('no class is laid out twice at the top level', () => {
  const rules = topLevelClassRules(css)
  const twiced = [...rules].filter(([, bodies]) => bodies.length > 1)
  assert.deepEqual(
    twiced.map(([selector, bodies]) => ({ selector, bodies })),
    [],
    '同一个类名定义了两次：后一条会静悄悄赢掉前一条（@media 里做响应式覆盖是允许的）',
  )
})

test('the diary day is its own box, tall as its content', () => {
  const rules = topLevelClassRules(css)
  const diary = rules.get('.yc-day')
  assert.ok(diary, '日记的每一天要有自己的规则')
  // 定了高度就会被裁：盒子里还有表头和展开的正文，`overflow:hidden` 在另一条规则里。
  assert.doesNotMatch(diary.join(';'), /(?:^|;)\s*height:/u, '日记的盒子不能有固定高度')
  assert.match(css, /\.yc-day\{[^}]*overflow:hidden/u, '裁切仍在，所以高度必须由内容决定')
  assert.match(css, /\.yc-day-body\{[^}]*display:flex/u, '展开后的正文要能撑开盒子')
})

test('the weekday picker does not borrow the diary class', () => {
  const rules = topLevelClassRules(css)
  for (const selector of ['.yc-weekdays', '.yc-weekday']) {
    assert.ok(rules.has(selector), `周几选择器应当用 ${selector}`)
  }
  assert.match(css, /\.yc-weekday\{[^}]*height:30px/u, '周几是一排 30px 的小方块')
  assert.match(source, /className: 'yc-weekday'/u, '表单渲染的也是这个类')
})
