/**
 * The gate between "she wrote something" and "we are willing to render it".
 *
 * Two jobs, and the second one is the point. The obvious job is to catch a
 * broken file before a render wastes minutes: a syntax error, a removed
 * placeholder, an edit to the shell that the composition depends on.
 *
 * The subtler job is to catch the failure that renders fine and looks cheap —
 * browser-timed motion. A `transition` or a CSS `@keyframes` in a Remotion
 * component does not animate the video; it animates whichever frame the
 * screenshot happened to catch, so the render is non-deterministic and the
 * result is a film that is subtly wrong in every frame and invisible in preview.
 * That defect cannot be reviewed into existence, so it is refused here.
 *
 * This file is copied verbatim into each video project and run there with
 * `node scripts/preflight.mjs`, so the creator and the host check with the same
 * rules — a second implementation would eventually disagree, and the one that
 * disagreed would be the one the fish was told to satisfy.
 *
 * @module yuchi/preflight
 */

import { createRequire } from 'node:module'
import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

/** The one file a video job is allowed to rewrite. */
export const CREATIVE_FILE = 'src/CreativeVideo.tsx'

/** Anything below this is a placeholder with extra words, not a composition. */
const MIN_CREATIVE_BYTES = 900

/**
 * The two parsers this check wants, loaded rather than imported.
 *
 * A static `import '@babel/parser'` is a hard dependency on the pack's
 * resolution, and this file lives in two very different places: inside the
 * product (where `node_modules` is above it) and inside a video project in a
 * user's workspace (where `node_modules` is a link to the shared kit). A static
 * import that fails does not degrade the check — it fails the whole pack at
 * load time, on a machine where everything else works.
 *
 * So the parsers are optional. Without them the check falls back to a much
 * weaker textual pass and says so; the renderer will still refuse a file that
 * cannot compile. With them, it catches the failures that compile and look
 * cheap, which is the reason this file exists.
 */
function optionalRequire(name) {
  const roots = [
    import.meta.url,
    join(process.cwd(), 'noop.cjs'),
    process.env.LWB_REMOTION_NODE_MODULES ? join(process.env.LWB_REMOTION_NODE_MODULES, 'noop.cjs') : null,
  ]
  for (const root of roots) {
    if (!root) continue
    try { return createRequire(root)(name) } catch { /* the next root, or nothing */ }
  }
  return null
}

const babel = optionalRequire('@babel/parser')
const postcss = optionalRequire('postcss')
const parsersReady = Boolean(babel?.parse && postcss)

const LITERAL_TYPES = new Set(['TSAsExpression', 'TSSatisfiesExpression', 'TSNonNullExpression', 'ParenthesizedExpression'])

/** CSS properties that hand timing to the browser, which a renderer cannot honour. */
const MOTION_PROPERTY = /^(?:animation|animationname|animationduration|animationdelay|transition|transitionproperty|transitionduration)$/u

function propertyIsMotion(name) {
  return MOTION_PROPERTY.test(String(name).replace(/^(?:-webkit-|-moz-|-o-|Webkit|Moz|O)/u, '').replaceAll('-', '').toLowerCase())
}

function literal(node) {
  if (!node) return null
  if (LITERAL_TYPES.has(node.type)) return literal(node.expression)
  if (node.type === 'StringLiteral') return node.value
  if (node.type === 'TemplateLiteral' && node.expressions.length === 0) return node.quasis[0].value.cooked
  return null
}

function propertyName(node) {
  return node?.type === 'Identifier' ? node.name : literal(node)
}

/**
 * Static findings for one authored TSX file.
 *
 * Locations point at the real declaration so the repair prompt can name a line
 * the fish can go and fix, rather than a complaint about the file as a whole.
 * @param {string} source - the file's text.
 * @returns {{ code: string, file: string, line: number, column: number, message: string }[]}
 */
export function inspectCreativeSource(source) {
  if (!parsersReady) return inspectTextually(source)
  const findings = []
  // One fault is one finding: a `@keyframes` block inside a template literal is
  // reachable from both the literal and the style pass, and telling her the same
  // line twice spends a repair turn on nothing.
  const reported = new Set()
  const report = (code, node, message) => {
    const line = node?.loc?.start?.line || 1
    const column = (node?.loc?.start?.column || 0) + 1
    const key = `${code}:${line}:${column}`
    if (reported.has(key)) return
    reported.add(key)
    findings.push({ code, file: CREATIVE_FILE, line, column, message })
  }

  let ast = null
  try {
    ast = babel.parse(source, { sourceType: 'module', plugins: ['typescript', 'jsx'] })
  } catch (error) {
    report('syntax', { loc: { start: error.loc } }, `TSX 语法错误：${error.message}`)
    return findings
  }

  let frameDriven = false
  const checkMotion = (name, value, node) => {
    if (!propertyIsMotion(name)) return
    // `none` explicitly turns animation off, which is exactly what we want.
    if (typeof value === 'string' && value.trim().toLowerCase() === 'none') return
    report('css-motion', node, `${name}: ${value === null ? '动态值' : JSON.stringify(value)} 用了浏览器计时动画；删掉这条、显式写 "none"，或改成帧驱动。`)
  }
  const cssText = (node) => (node?.type === 'TemplateLiteral'
    ? node.quasis.map((quasi) => quasi.value.cooked || '').join('__dynamic__')
    : literal(node))
  const checkCss = (text, node) => {
    if (typeof text !== 'string') return
    // A declaration site inside the block needs the block's own offset folded in:
    // postcss counts from the block, the repair prompt names a line in the file.
    const siteOf = (source) => ({
      loc: {
        start: {
          line: (node.loc?.start?.line || 1) + (source?.start?.line || 1) - 1,
          column: (source?.start?.column || 1) - 1,
        },
      },
    })
    try {
      const root = postcss.parse(text)
      root.walkDecls((decl) => {
        checkMotion(decl.prop, decl.value.replace(/\s*!important\s*$/iu, ''), siteOf(decl.source))
      })
      // `@keyframes` hands timing to the browser the same way `animation` does, but
      // it declares no property for the pass above to see, so it has to be named.
      // The text pass already refuses it; without this one the same file is refused
      // only on machines that lack the parser, which is the wrong way round.
      root.walkAtRules((rule) => {
        if (!/^(?:-\w+-)?keyframes$/iu.test(rule.name)) return
        report('css-motion', siteOf(rule.source), '用了 @keyframes：渲染器不会照着放，只会截到碰巧那一帧；改成帧驱动。')
      })
    } catch (error) {
      report('css-syntax', node, `样式块无法检查：${error.reason || error.message}`)
    }
  }

  const visit = (node) => {
    if (!node || typeof node !== 'object') return
    if (node.type === 'CallExpression' && node.callee?.type === 'Identifier'
      && ['useCurrentFrame', 'interpolate', 'spring', 'random'].includes(node.callee.name)) frameDriven = true
    if (node.type === 'JSXOpeningElement' && node.name?.name === 'Sequence') frameDriven = true
    if (node.type === 'JSXAttribute' && node.name?.name === 'data-agent-placeholder' && literal(node.value) === 'true') {
      report('placeholder', node, '还是初始占位画面，没有换成真正的创意实现。')
    }
    if (node.type === 'ObjectProperty' && (!node.computed || literal(node.key) !== null)) {
      checkMotion(propertyName(node.key), literal(node.value), node)
    }
    if (node.type === 'AssignmentExpression' && node.left?.type === 'MemberExpression') {
      const member = node.left
      if (!member.computed || literal(member.property) !== null) checkMotion(propertyName(member.property), literal(node.right), node)
    }
    if (node.type === 'JSXElement' && node.openingElement?.name?.name === 'style') {
      for (const child of node.children) checkCss(child.type === 'JSXText' ? child.value : cssText(child.expression), child)
    }
    if (node.type === 'TaggedTemplateExpression' && (node.tag?.name === 'css' || node.tag?.object?.name === 'styled')) {
      checkCss(cssText(node.quasi), node.quasi)
    }
    // CSS also arrives as a plain string constant, which no style pass reaches:
    // the text pass refuses `@keyframes` there, so this one has to as well.
    if (node.type === 'TemplateLiteral') {
      const css = node.quasis.map((quasi) => quasi.value.cooked || '').join('')
      if (/@keyframes/iu.test(css)) report('css-motion', node, '用了 @keyframes：渲染器不会照着放，只会截到碰巧那一帧；改成帧驱动。')
    }
    for (const [key, value] of Object.entries(node)) {
      if (['loc', 'comments', 'tokens', 'extra'].includes(key)) continue
      if (Array.isArray(value)) value.forEach(visit)
      else if (value && typeof value === 'object') visit(value)
    }
  }
  visit(ast.program)

  if (!frameDriven) report('frame-driven', null, '画面里没有帧驱动动画（useCurrentFrame / interpolate / spring / Sequence），大概率是一张静止图。')
  if (source.length < MIN_CREATIVE_BYTES) report('incomplete', null, `实现太短（${source.length} 字符），还不到一支完整片子的构图量。`)
  return findings
}

/**
 * The check without a parser: the four failures that are visible in the text.
 *
 * Deliberately not a substitute. A regular expression cannot tell a JSX
 * attribute from a string that mentions one, so this pass only refuses what it
 * can be sure of and lets the rest through — the renderer will still refuse a
 * file that does not compile, and it refuses it with a line number. Every result
 * built on this pass is marked `degraded`, so a pass here is never mistaken for
 * a pass above.
 *
 * @param {string} source - the file's text.
 */
function inspectTextually(source) {
  const findings = []
  const at = (index) => source.slice(0, index).split('\n').length
  const report = (code, message, line = 1) => findings.push({ code, file: CREATIVE_FILE, line, column: 1, message })

  const placeholder = source.match(/data-agent-placeholder\s*=\s*\{?\s*["']?true/u)
  if (placeholder) report('placeholder', '还是初始占位画面，没有换成真正的创意实现。', at(placeholder.index))

  const keyframes = source.match(/@keyframes/u)
  if (keyframes) report('css-motion', '用了 @keyframes：渲染器不会照着放，只会截到碰巧那一帧；改成帧驱动。', at(keyframes.index))
  // The value is read too: `animation: "none"` is the explicit way to turn motion
  // off, and refusing it would punish the one spelling the guide recommends.
  const declared = source.matchAll(/[{,;\s"'`](?:animation|transition)(?:-[a-z]+)?\s*:\s*([^,;}\n]*)/gu)
  for (const match of declared) {
    if (/^["']?none["']?$/u.test(match[1].trim())) continue
    report('css-motion', `用了 ${match[0].trim().split(':')[0].replace(/^[{,;\s"'`]+/u, '')}：浏览器计时动画在渲染里不生效；改成帧驱动。`, at(match.index))
    break
  }

  if (!/useCurrentFrame|interpolate|spring|\bSequence\b/u.test(source)) {
    report('frame-driven', '画面里没有帧驱动动画（useCurrentFrame / interpolate / spring / Sequence），大概率是一张静止图。')
  }
  if (source.length < MIN_CREATIVE_BYTES) report('incomplete', `实现太短（${source.length} 字符），还不到一支完整片子的构图量。`)
  return findings
}

/**
 * Everything that must hold before a render is queued.
 *
 * `repairable` distinguishes "she can fix this" from "somebody edited the
 * shell", because the two need different answers: the first goes back to her as
 * a repair turn, the second means the job is compromised and rendering it would
 * produce a film that does not match the props the pipeline generated.
 *
 * @param {{ projectDir: string, creativeFile: string, protected: Record<string, string> }} workspace
 */
export async function inspectProject(workspace) {
  const findings = []
  for (const [file, expected] of Object.entries(workspace.protected || {})) {
    const source = await readFile(join(workspace.projectDir, file), 'utf8').catch(() => null)
    const digest = source === null ? null : createHash('sha256').update(source).digest('hex')
    if (digest !== expected) findings.push({ code: 'protected-file', file, line: 1, column: 1, message: `受保护的文件 ${file} 被改过或不见了。` })
  }
  const creativeSource = await readFile(workspace.creativeFile, 'utf8').catch(() => '')
  if (!creativeSource.trim()) findings.push({ code: 'empty', file: CREATIVE_FILE, line: 1, column: 1, message: 'CreativeVideo.tsx 是空的。' })
  else findings.push(...inspectCreativeSource(creativeSource))

  return {
    passed: findings.length === 0,
    repairable: findings.length > 0 && findings.every((item) => item.code !== 'protected-file'),
    findings,
    failures: findings.map((item) => `${item.file}:${item.line}:${item.column} ${item.message}`),
    creativeBytes: Buffer.byteLength(creativeSource),
    // False means the syntax and CSS checks did not run at all; see `inspectTextually`.
    degraded: !parsersReady,
  }
}

/** Also a CLI: `node scripts/preflight.mjs` inside a video project. */
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const projectDir = resolve(dirname(fileURLToPath(import.meta.url)), '..')
  const manifest = JSON.parse(await readFile(join(projectDir, 'preflight-manifest.json'), 'utf8'))
  const result = await inspectProject({ projectDir, creativeFile: join(projectDir, CREATIVE_FILE), protected: manifest.protected })
  console.log(JSON.stringify(result, null, 2))
  process.exitCode = result.passed ? 0 : 1
}
