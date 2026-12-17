import assert from 'node:assert/strict'
import test from 'node:test'
import { mkdtemp, mkdir, readFile, writeFile, rm, realpath, lstat, symlink } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { inspectAgentProject, inspectCreativeSource } from '../spoken-video-preflight.mjs'
import { beatTimestamps, measureBeatVariation } from '../spoken-video-media-audio.mjs'
import { buildBeats, buildVideoCreatorPrompt, buildVideoReviewerPrompt } from '../spoken-video-video-agent.mjs'
import { ensureAgentDependencies, inspectSpokenVideoAgentProject, prepareSpokenVideoAgentProject } from '../spoken-video-remotion.mjs'

const source = (style, extra = '') => `import React from 'react'; import {useCurrentFrame} from 'remotion';
export const CreativeVideo=()=>{const frame=useCurrentFrame();return <div style={${style}}>Hello</div>};
${extra}
/* ${'scene details '.repeat(90)} */`
const motion = text => inspectCreativeSource(text).filter(x => x.code === 'css-motion')

test('parses CSS motion declarations: disabled values, comments and ordinary text do not trigger the gate', () => {
  assert.deepEqual(inspectCreativeSource(source('{transition:"none",animation:`none`,WebkitTransition:"none"}', '// transition: "opacity 1s"\nconst note="animation: spin 1s";')), [])
  assert.deepEqual(inspectCreativeSource(source('{transition: ("none" as const)}')), [])
  const findings = motion(source('{transition:"opacity 1s", "animation-name":"spin", ["transition"]:"all 2s"}'))
  assert.equal(findings.length, 3)
  assert.equal(findings[0].line, 2)
  assert.match(findings[0].message, /opacity 1s/u)
  assert.equal(motion(source('{transition: timing}')).length, 1)
  assert.equal(motion(source('{}', 'const s={};s.transition="all 2s";')).length, 1)
})

test('checks style blocks and CSS templates without matching comments or losing line locations', () => {
  assert.equal(motion(source('{}', 'const styles=<style>{`/* animation:spin */ .card { transition: none; }`}</style>')).length, 0)
  const findings = motion(source('{}', 'const styles=<style>{`\n.card {\n animation: spin 2s;\n}`}</style>'))
  assert.equal(findings.length, 1)
  assert.equal(findings[0].line, 5)
  assert.equal(motion(source('{}', 'const s=css`div {transition: opacity 1s}`;')).length, 1)
  assert.equal(inspectCreativeSource('export const Broken = <div')[0].code, 'syntax')
})

test('workspace preflight CLI and host agree, and dependency caches remain task-local', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'video-preflight-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const audioPath = join(dir, 'test.wav'); await writeFile(audioPath, 'audio fixture')
  const workspace = await prepareSpokenVideoAgentProject({ projectRoot: dir, runId: 'fixture', audioPath, title: 'test', script: 'script', durationSeconds: 2, subtitles: [], subtitleEnabled: false })
  assert.equal((await lstat(join(workspace.projectDir, 'node_modules'))).isSymbolicLink(), false)
  const cache = join(workspace.projectDir, 'node_modules/.cache')
  assert.equal(await realpath(cache), await realpath(workspace.projectDir) + '/node_modules/.cache')
  assert.notEqual(await realpath(join(workspace.projectDir, 'node_modules/react')), await realpath(workspace.projectDir) + '/node_modules/react')
  await writeFile(workspace.creativeFile, source('{transition:"none"}'))
  const host = await inspectSpokenVideoAgentProject(workspace)
  assert.equal(host.passed, true)
  const cli = JSON.parse(execFileSync(process.execPath, ['scripts/preflight.mjs'], { cwd: workspace.projectDir, encoding: 'utf8' }))
  assert.equal(cli.passed, true)
  await writeFile(workspace.creativeFile, source('{transition:"opacity 1s"}'))
  assert.equal((await inspectSpokenVideoAgentProject(workspace)).repairable, true)
  assert.throws(() => execFileSync(process.execPath, ['scripts/preflight.mjs'], { cwd: workspace.projectDir, stdio: 'pipe' }), error => error.status === 1 && /css-motion/.test(error.stdout.toString()))
  await writeFile(join(workspace.projectDir, 'scripts/preflight.mjs'), '// tampered')
  const tampered = await inspectSpokenVideoAgentProject(workspace)
  assert.equal(tampered.repairable, false)
  assert.match(tampered.failures.join(' '), /受保护文件 scripts\/preflight.mjs/u)
})

test('migrates a legacy dependency symlink without touching the shared cache', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'video-deps-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  await symlink(resolve('node_modules'), join(dir, 'node_modules'))
  await ensureAgentDependencies(dir)
  await writeFile(join(dir, 'node_modules/.cache/task-only'), 'local')
  await ensureAgentDependencies(dir)
  assert.equal(await readFile(join(dir, 'node_modules/.cache/task-only'), 'utf8'), 'local')
  assert.equal((await lstat(join(dir, 'node_modules'))).isDirectory(), true)
})

test('groups subtitles into beats of roughly 6-13 seconds and caps the planning load', () => {
  const cues = Array.from({ length: 12 }, (_, index) => ({
    id: `srt-${index + 1}`,
    startMs: index * 3_000,
    endMs: index * 3_000 + 2_800,
    text: `第 ${index + 1} 句。`,
  }))
  const beats = buildBeats({ cues, durationSeconds: 36 })
  assert.ok(beats.length >= 3 && beats.length <= 6, `got ${beats.length} beats`)
  assert.equal(beats.map((beat) => beat.id).join(','), beats.map((_, index) => `beat-${String(index + 1).padStart(2, '0')}`).join(','))
  assert.equal(beats.flatMap((beat) => beat.cueIds).length, cues.length)
  for (const beat of beats) {
    const span = beat.endMs - beat.startMs
    assert.ok(span >= 5_000 && span <= 13_500, `beat span ${span}`)
  }
  const many = Array.from({ length: 80 }, (_, index) => ({ id: `c${index}`, startMs: index * 2_000, endMs: index * 2_000 + 1_800, text: '内容' }))
  assert.ok(buildBeats({ cues: many, durationSeconds: 160 }).length <= 24)
  const scriptBeats = buildBeats({ cues: [], script: '第一句。第二句。第三句。第四句。第五句。', durationSeconds: 40 })
  assert.ok(scriptBeats.length >= 1)
  assert.equal(scriptBeats[0].startMs, 0)
})

test('requires a beat plan before code and rejects copied, repetitive or thin planning', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'video-beats-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const projectDir = join(dir, 'task')
  await Promise.all(['src/scenes', 'outputs', 'inputs'].map((name) => mkdir(join(projectDir, name), { recursive: true })))
  const protectedSource = 'protected shell'
  await writeFile(join(projectDir, 'src/index.ts'), protectedSource)
  const protectedHash = createHash('sha256').update(protectedSource).digest('hex')
  const beats = Array.from({ length: 6 }, (_, index) => ({ id: `beat-${String(index + 1).padStart(2, '0')}`, startMs: index * 10_000, endMs: index * 10_000 + 9_000, text: `第 ${index + 1} 段字幕` }))
  const workspace = {
    projectDir,
    creativeFile: join(projectDir, 'src/CreativeVideo.tsx'),
    scenesDir: join(projectDir, 'src/scenes'),
    beatPlanPath: join(projectDir, 'outputs/beat-plan.json'),
    beats,
    protected: { 'src/index.ts': protectedHash },
  }
  await writeFile(workspace.creativeFile, source('{transition:"none"}'))
  const plan = { beats: beats.map((beat, index) => ({ beatId: beat.id, intent: `这一拍要让观众看见第 ${index + 1} 个变化`, family: ['statement', 'comparison', 'mechanism', 'number', 'metaphor', 'verdict'][index] })) }
  await writeFile(workspace.beatPlanPath, JSON.stringify(plan))
  assert.equal((await inspectAgentProject(workspace)).passed, true, (await inspectAgentProject(workspace)).failures.join(' '))

  await rm(workspace.beatPlanPath)
  let report = await inspectAgentProject(workspace)
  assert.equal(report.findings.some((finding) => finding.code === 'beat-plan-missing'), true)

  await writeFile(workspace.beatPlanPath, JSON.stringify({ beats: beats.map((beat) => ({ beatId: beat.id, intent: beat.text, family: 'statement' })) }))
  report = await inspectAgentProject(workspace)
  assert.equal(report.findings.some((finding) => finding.code === 'beat-plan-copy'), true)
  assert.equal(report.findings.some((finding) => finding.code === 'beat-plan-repetition'), true)

  // Two adjacent beats may share a mode; the third identical one is the gate.
  const pairPlan = { beats: beats.map((beat, index) => ({ beatId: beat.id, intent: `这一拍要让观众看见第 ${index + 1} 个变化`, family: index === 0 || index === 1 ? 'statement' : ['comparison', 'mechanism', 'number', 'verdict'][index - 2] })) }
  await writeFile(workspace.beatPlanPath, JSON.stringify(pairPlan))
  report = await inspectAgentProject(workspace)
  assert.equal(report.findings.some((finding) => finding.code === 'beat-plan-repetition'), false)

  const scenes = join(workspace.scenesDir, 'scene-01.tsx')
  await writeFile(scenes, source('{transition:"all 2s"}'))
  await writeFile(workspace.beatPlanPath, JSON.stringify(plan))
  report = await inspectAgentProject(workspace)
  assert.equal(report.findings.some((finding) => finding.file === 'src/scenes/scene-01.tsx' && finding.code === 'css-motion'), true)
  assert.equal(report.editableFiles.includes('src/scenes/scene-01.tsx'), true)
})

test('review frames are checked beat by beat, not only as a global average', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'video-beat-frames-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const make = (name, color) => {
    const file = join(dir, name)
    execFileSync('ffmpeg', ['-y', '-v', 'error', '-f', 'lavfi', '-i', `color=c=${color}:s=64x64`, '-frames:v', '1', file], { stdio: 'ignore' })
    return file
  }
  const beats = [{ startMs: 0, endMs: 2_000 }, { startMs: 2_000, endMs: 4_000 }, { startMs: 4_000, endMs: 6_000 }]
  assert.deepEqual(beatTimestamps(beats), [1, 3, 5])
  const moving = await measureBeatVariation([make('a.png', '0xFF0000'), make('b.png', '0xFFFF00'), make('c.png', '0x0000FF')], 'landscape', 10)
  assert.equal(moving.passed, true)
  assert.equal(moving.staticTransitions, 0)
  const still = await measureBeatVariation([make('d.png', '0xFF0000'), make('e.png', '0xFF0000'), make('f.png', '0xFF0000')], 'landscape', 10)
  assert.equal(still.passed, false)
  assert.equal(still.longestStaticRun, 2)
})

test('prompts require a beat plan, name the cliches, and show previous looks to the reviewer', () => {
  const creator = buildVideoCreatorPrompt({ runDir: '/tmp/task' })
  assert.match(creator, /outputs\/beat-plan\.json/u)
  assert.match(creator, /反例，不是替代方案/u)
  assert.match(creator, /src\/scenes\//u)
  assert.match(creator, /相邻两拍/u)
  const reviewer = buildVideoReviewerPrompt({
    runDir: '/tmp/task', technicalReportFile: '/tmp/task/outputs/technical-qc.json',
    frameFiles: ['/tmp/task/a.png'], timestamps: [1],
    recentLooks: [{ title: '上一期', createdAt: '2026-12-01T00:00:00.000Z', beats: 8, families: ['comparison'], thumbFiles: ['/tmp/task/looks/x.png'] }],
  })
  assert.match(reviewer, /上一期/u)
  assert.match(reviewer, /撞脸/u)
  assert.match(reviewer, /beat-plan\.json/u)
  assert.match(reviewer, /左文右图/u)
})
