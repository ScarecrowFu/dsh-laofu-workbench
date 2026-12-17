// Copied into each video workspace: the creator and host use this same checker.
import { parse } from '@babel/parser'
import postcss from 'postcss'
import { createHash } from 'node:crypto'
import { lstat, readFile, readdir } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

/**
 * Beat families the plan may name.
 *
 * This is a taxonomy for the repetition check, not a menu of layouts: the plan
 * says what mode a beat explains in, and the creator still decides how it looks.
 * Keep in sync with `spoken-video-video-agent.mjs`.
 */
const BEAT_FAMILIES = new Set(['statement', 'comparison', 'mechanism', 'number', 'evidence', 'metaphor', 'interface', 'transformation', 'verdict'])
const MAX_SCENE_FILES = 24
const MAX_EDITABLE_BYTES = 2_000_000
const MIN_CREATIVE_BYTES = 900

const motionProperty = (name) => /^(?:animation|animationname|transition|transitionproperty)$/u.test(String(name).replace(/^(?:-webkit-|-moz-|-o-|Webkit|Moz|O)/u, '').replaceAll('-', '').toLowerCase())
const literal = (node) => ['TSAsExpression', 'TSSatisfiesExpression', 'TSNonNullExpression', 'ParenthesizedExpression'].includes(node?.type) ? literal(node.expression) : node?.type === 'StringLiteral' ? node.value : node?.type === 'TemplateLiteral' && node.expressions.length === 0 ? node.quasis[0].value.cooked : null
const propertyName = (node) => node?.type === 'Identifier' ? node.name : literal(node)

/** Static checks of authored TSX. Locations point to the actual declaration, not a comment. */
function inspectCreativeSourceDetailed(source, file = 'src/CreativeVideo.tsx') {
  const findings = []
  const report = (code, node, message) => findings.push({ code, file, line: node?.loc?.start?.line || 1, column: (node?.loc?.start?.column || 0) + 1, message })
  let ast
  try { ast = parse(source, { sourceType: 'module', plugins: ['typescript', 'jsx'] }) }
  catch (error) {
    report('syntax', { loc: { start: error.loc } }, `TSX 语法错误：${error.message}`)
    return { findings, frameDriven: false }
  }
  let frameDriven = false
  const checkMotion = (name, value, node) => {
    if (!motionProperty(name)) return
    if (typeof value === 'string' && value.trim().toLowerCase() === 'none') return
    report('css-motion', node, `${name}: ${value === null ? '动态值' : JSON.stringify(value)} 使用了浏览器计时动画；请删除该声明、显式设为 "none"，或改用 Remotion 帧驱动。`)
  }
  const cssText = (node) => {
    if (node?.type === 'TemplateLiteral') return node.quasis.map((q) => q.value.cooked || '').join('__dynamic__')
    return literal(node)
  }
  const checkCss = (text, node) => {
    if (typeof text !== 'string') return
    try {
      const css = postcss.parse(text)
      css.walkDecls((decl) => {
        checkMotion(decl.prop, decl.value.replace(/\s*!important\s*$/iu, ''), { loc: { start: { line: (node.loc?.start?.line || 1) + (decl.source?.start?.line || 1) - 1, column: (decl.source?.start?.column || 1) - 1 } } })
      })
    } catch (error) { report('css-syntax', node, `样式块无法检查：${error.reason || error.message}`) }
  }
  const visit = (node) => {
    if (!node || typeof node !== 'object') return
    if (node.type === 'CallExpression' && node.callee?.type === 'Identifier' && ['useCurrentFrame', 'interpolate', 'spring'].includes(node.callee.name)) frameDriven = true
    if (node.type === 'JSXOpeningElement' && node.name?.name === 'Sequence') frameDriven = true
    if (node.type === 'JSXAttribute' && node.name?.name === 'data-agent-placeholder' && literal(node.value) === 'true') report('placeholder', node, '视频 Agent 未替换初始占位画面。')
    if (node.type === 'ObjectProperty' && (!node.computed || literal(node.key) !== null)) checkMotion(propertyName(node.key), literal(node.value), node)
    if (node.type === 'AssignmentExpression' && node.left?.type === 'MemberExpression') {
      const member = node.left
      if (!member.computed || literal(member.property) !== null) checkMotion(propertyName(member.property), literal(node.right), node)
    }
    if (node.type === 'JSXElement' && node.openingElement.name?.name === 'style') {
      for (const child of node.children) checkCss(child.type === 'JSXText' ? child.value : cssText(child.expression), child)
    }
    if (node.type === 'TaggedTemplateExpression' && (node.tag?.name === 'css' || node.tag?.object?.name === 'styled')) checkCss(cssText(node.quasi), node.quasi)
    for (const [key, value] of Object.entries(node)) {
      if (['loc', 'comments', 'tokens', 'extra'].includes(key)) continue
      if (Array.isArray(value)) value.forEach(visit)
      else if (value && typeof value === 'object') visit(value)
    }
  }
  visit(ast.program)
  return { findings, frameDriven }
}

/** Back-compatible shape: the findings array only. */
export function inspectCreativeSource(source, file = 'src/CreativeVideo.tsx') {
  return inspectCreativeSourceDetailed(source, file).findings
}

function normalizedText(value) {
  return String(value || '').replace(/[\s，。！？、；：,.!?;:""'']+/gu, '')
}

/**
 * The creator writes a plan before the code: one intent sentence per beat and the
 * mode it explains in. It is checked, not trusted — a plan that copies subtitle
 * text, repeats the same mode back-to-back, or covers the beats unevenly fails.
 */
async function inspectBeatPlan(workspace) {
  const beats = Array.isArray(workspace.beats) ? workspace.beats : []
  if (beats.length < 2) return { findings: [], plan: null }
  const file = 'outputs/beat-plan.json'
  const path = workspace.beatPlanPath || join(workspace.projectDir, 'outputs', 'beat-plan.json')
  const fail = (code, message) => ({ code, file, line: 1, column: 1, message })
  let raw
  try { raw = JSON.parse(await readFile(path, 'utf8')) }
  catch { return { findings: [fail('beat-plan-missing', '缺少 beat-plan.json：先为每一拍写清“这一拍要让观众看见什么”，再写代码。')], plan: null } }
  const entries = Array.isArray(raw?.beats) ? raw.beats.filter((entry) => entry && typeof entry === 'object') : []
  const findings = []
  const byId = new Map(beats.map((beat) => [beat.id, beat]))
  const seen = new Set()
  const ordered = []
  entries.forEach((entry, index) => {
    const beatId = typeof entry.beatId === 'string' ? entry.beatId.trim() : ''
    if (!byId.has(beatId)) {
      findings.push(fail('beat-plan-unknown', `第 ${index + 1} 项指向不存在的拍「${beatId || '空'}」。`))
      return
    }
    if (seen.has(beatId)) findings.push(fail('beat-plan-duplicate', `拍「${beatId}」被重复规划。`))
    seen.add(beatId)
    ordered.push({ beatId, entry })
  })
  const missing = beats.filter((beat) => !seen.has(beat.id)).map((beat) => beat.id)
  if (missing.length) findings.push(fail('beat-plan-coverage', `以下拍没有意图：${missing.join('、')}。`))
  const order = ordered.map((item) => item.beatId)
  const expected = beats.filter((beat) => seen.has(beat.id)).map((beat) => beat.id)
  if (order.join('|') !== expected.join('|')) findings.push(fail('beat-plan-order', 'beat-plan 必须按 inputs/beats.json 的顺序排列。'))

  const intents = []
  for (const { beatId, entry } of ordered) {
    const intent = typeof entry.intent === 'string' ? entry.intent.trim() : ''
    if (intent.length < 6 || intent.length > 240) findings.push(fail('beat-plan-intent', `拍「${beatId}」的 intent 必须是 6–240 字的一句话。`))
    else {
      const beat = byId.get(beatId)
      if (normalizedText(intent) === normalizedText(beat?.text) && normalizedText(intent).length > 0) {
        findings.push(fail('beat-plan-copy', `拍「${beatId}」的 intent 只是照抄字幕，写成“这一拍要让观众看见什么”。`))
      }
    }
    const family = typeof entry.family === 'string' ? entry.family.trim().toLowerCase() : ''
    if (!BEAT_FAMILIES.has(family)) findings.push(fail('beat-plan-family', `拍「${beatId}」的 family 必须是 ${[...BEAT_FAMILIES].join(' / ')} 之一。`))
    intents.push({ beatId, family, intent })
  }
  // Two beats in a row may share a mode (a scene can span two planning beats),
  // but a third identical one means the film has settled into one layout.
  for (let index = 2; index < intents.length; index += 1) {
    const family = intents[index].family
    if (family && family === intents[index - 1].family && family === intents[index - 2].family) {
      findings.push(fail('beat-plan-repetition', `拍「${intents[index].beatId}」连续三拍都是 ${family}，请改变其中一拍的视觉表达。`))
    }
  }
  const families = intents.map((item) => item.family).filter((family) => BEAT_FAMILIES.has(family))
  if (beats.length >= 6 && families.length === beats.length) {
    const distinct = new Set(families).size
    const mostUsed = Math.max(...[...new Set(families)].map((family) => families.filter((item) => item === family).length))
    if (distinct < 3) findings.push(fail('beat-plan-variety', `全片只用了 ${distinct} 种镜头类型，至少要有 3 种。`))
    if (mostUsed / families.length > 0.55) findings.push(fail('beat-plan-variety', `有一种镜头类型占了 ${Math.round(mostUsed / families.length * 100)}%，超过一半，全片退化成单一版式。`))
  }
  if (raw?.referenceRules !== undefined) {
    const rules = Array.isArray(raw.referenceRules) ? raw.referenceRules : null
    if (!rules || rules.length < 1 || rules.length > 6 || rules.some((rule) => typeof rule !== 'string' || rule.trim().length < 4 || rule.trim().length > 200)) {
      findings.push(fail('beat-plan-reference', 'referenceRules 必须是 1–6 条、每条 4–200 字的可执行规则。'))
    }
  }
  return { findings, plan: { beats: intents.length, families: [...new Set(families)] } }
}

async function editableSources(workspace) {
  const entries = []
  const findings = []
  const read = async (file, absolute, required) => {
    const info = await lstat(absolute).catch(() => null)
    if (info?.isSymbolicLink()) {
      findings.push({ code: 'unsafe-file', file, line: 1, column: 1, message: `${file} 不得是符号链接。` })
      return
    }
    if (!info?.isFile()) {
      if (required) entries.push({ file, source: '' })
      return
    }
    entries.push({ file, source: await readFile(absolute, 'utf8').catch(() => '') })
  }
  await read('src/CreativeVideo.tsx', workspace.creativeFile, true)
  const scenesDir = workspace.scenesDir || join(workspace.projectDir, 'src', 'scenes')
  const info = await lstat(scenesDir).catch(() => null)
  if (info?.isSymbolicLink()) findings.push({ code: 'unsafe-file', file: 'src/scenes', line: 1, column: 1, message: 'src/scenes 不得是符号链接。' })
  else if (info && !info.isDirectory()) findings.push({ code: 'unsafe-file', file: 'src/scenes', line: 1, column: 1, message: 'src/scenes 必须是目录。' })
  else {
    const names = (await readdir(scenesDir).catch(() => [])).filter((entry) => /\.tsx$/u.test(entry)).sort()
    if (names.length > MAX_SCENE_FILES) findings.push({ code: 'scene-limit', file: 'src/scenes', line: 1, column: 1, message: `场景文件超过 ${MAX_SCENE_FILES} 个，请合并。` })
    for (const name of names.slice(0, MAX_SCENE_FILES)) await read(`src/scenes/${name}`, join(scenesDir, name), false)
  }
  return { entries, findings }
}

export async function inspectAgentProject(workspace) {
  const findings = []
  for (const [file, expected] of Object.entries(workspace.protected)) {
    const source = await readFile(join(workspace.projectDir, file), 'utf8').catch(() => null)
    if (source === null || createHash('sha256').update(source).digest('hex') !== expected) findings.push({ code: 'protected-file', file, line: 1, column: 1, message: `受保护文件 ${file} 被修改或丢失。` })
  }
  const { entries: editable, findings: fileFindings } = await editableSources(workspace)
  findings.push(...fileFindings)
  let frameDriven = false
  let totalBytes = 0
  for (const { file, source } of editable) {
    if (!source.trim()) {
      findings.push({ code: 'empty', file, line: 1, column: 1, message: `${file} 为空。` })
      continue
    }
    const inspected = inspectCreativeSourceDetailed(source, file)
    findings.push(...inspected.findings)
    frameDriven ||= inspected.frameDriven
    totalBytes += Buffer.byteLength(source)
  }
  if (!frameDriven) findings.push({ code: 'frame-driven', file: 'src/CreativeVideo.tsx', line: 1, column: 1, message: '创意画面没有使用 Remotion 帧驱动动画。' })
  if (totalBytes < MIN_CREATIVE_BYTES) findings.push({ code: 'incomplete', file: 'src/CreativeVideo.tsx', line: 1, column: 1, message: '创意画面实现过于简单，未达到完整视频构图要求。' })
  if (totalBytes > MAX_EDITABLE_BYTES) findings.push({ code: 'too-large', file: 'src/CreativeVideo.tsx', line: 1, column: 1, message: '可编辑画面超过 2 MB，请拆分场景或删减代码。' })
  const beatPlan = await inspectBeatPlan(workspace)
  findings.push(...beatPlan.findings)
  const creativeSource = editable.find((entry) => entry.file === 'src/CreativeVideo.tsx')?.source || ''
  return {
    passed: findings.length === 0,
    repairable: findings.length > 0 && findings.every((item) => item.code !== 'protected-file'),
    findings,
    failures: findings.map((item) => `${item.file}:${item.line}:${item.column} ${item.message}`),
    creativeBytes: totalBytes,
    creativeSource,
    editableFiles: editable.map((entry) => entry.file),
    beatPlan: beatPlan.plan,
  }
}

// The installed workspace copy is a CLI; imports by the host have no side effects.
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const projectDir = resolve(dirname(fileURLToPath(import.meta.url)), '..')
  const manifest = JSON.parse(await readFile(join(projectDir, 'preflight-manifest.json'), 'utf8'))
  const beats = await readFile(join(projectDir, 'inputs', 'beats.json'), 'utf8')
    .then((text) => JSON.parse(text)?.beats)
    .catch(() => [])
  const result = await inspectAgentProject({
    projectDir,
    creativeFile: join(projectDir, 'src', 'CreativeVideo.tsx'),
    scenesDir: join(projectDir, 'src', 'scenes'),
    beatPlanPath: join(projectDir, 'outputs', 'beat-plan.json'),
    beats: Array.isArray(beats) ? beats : [],
    protected: manifest.protected,
  })
  const { creativeSource, ...report } = result
  console.log(JSON.stringify(report, null, 2))
  process.exitCode = result.passed ? 0 : 1
}