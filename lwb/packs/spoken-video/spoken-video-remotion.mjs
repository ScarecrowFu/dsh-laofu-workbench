import { createHash } from 'node:crypto'
import { copyFile, lstat, mkdir, readFile, readdir, realpath, rename, symlink, unlink, writeFile } from 'node:fs/promises'
import { dirname, extname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { execFile } from 'node:child_process'

import { inspectAgentProject } from './spoken-video-preflight.mjs'
import { BEAT_FAMILIES, buildBeats } from './spoken-video-video-agent.mjs'

const execFileAsync = promisify(execFile)
const PACK_ROOT = dirname(fileURLToPath(import.meta.url))
const APP_NODE_MODULES = resolve(PACK_ROOT, '../../..', 'node_modules')
const REMOTION_CLI = join(APP_NODE_MODULES, '.bin', 'remotion')
/** Where Remotion keeps the headless browser it downloads on first use. */
const REMOTION_BROWSER_ROOT = join(APP_NODE_MODULES, '.remotion')
const AGENT_SKILL_ROOT = join(PACK_ROOT, 'skills')
const RENDER_TARGET_BYTES = 72 * 1024 * 1024
const RENDER_AUDIO_BITRATE_BPS = 128_000
const RENDER_CONTAINER_OVERHEAD_BPS = 64_000
const MIN_VIDEO_BITRATE_BPS = 400_000
const MAX_VIDEO_BITRATE_BPS = 8_000_000
/**
 * How long the render browser may take to download before a browser that is
 * already on this machine is used instead.
 *
 * Remotion fetches a Chrome Headless Shell of roughly 94 MB on its first render.
 * A link that stalls on that host does not fail fast: the CLI retries for half an
 * hour and the task ends with a raw command line, which is exactly what a user
 * sees as "the video never renders". A download that works finishes well inside
 * this budget, so the deadline only ever cuts off a download that would not have
 * finished during the render anyway.
 */
const BROWSER_ENSURE_TIMEOUT_MS = 90 * 1000

function json(value) {
  return `${JSON.stringify(value, null, 2)}\n`
}

function srtTimestamp(milliseconds) {
  const total = Math.max(0, Math.round(Number(milliseconds) || 0))
  const hours = Math.floor(total / 3_600_000)
  const minutes = Math.floor((total % 3_600_000) / 60_000)
  const seconds = Math.floor((total % 60_000) / 1_000)
  return `${String(hours).padStart(2, '0')}:${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')},${String(total % 1_000).padStart(3, '0')}`
}

function subtitleSrtText(value, cues) {
  const provided = typeof value === 'string' ? value.replace(/^\uFEFF/u, '').trim() : ''
  if (provided) return `${provided}\n`
  const rows = (Array.isArray(cues) ? cues : []).map((cue, index) => `${index + 1}\n${srtTimestamp(cue.startMs)} --> ${srtTimestamp(cue.endMs)}\n${cue.text}`)
  return rows.length ? `${rows.join('\n\n')}\n` : ''
}

async function exists(path) {
  return Boolean(await lstat(path).catch(() => null))
}

async function ensureLinkedNodeModules(projectDir) {
  const target = join(projectDir, 'node_modules')
  const [sourceInfo, targetInfo] = await Promise.all([lstat(APP_NODE_MODULES).catch(() => null), lstat(target).catch(() => null)])
  if (!sourceInfo?.isDirectory()) return false
  if (targetInfo) {
    if (!targetInfo.isSymbolicLink()) return false
    return (await realpath(target).catch(() => null)) === (await realpath(APP_NODE_MODULES).catch(() => null))
  }
  await symlink(APP_NODE_MODULES, target, 'dir')
  return true
}

// Share dependencies and the installed browser; keep Webpack caches task-local.
export async function ensureAgentDependencies(projectDir) {
  const target = join(projectDir, 'node_modules')
  const info = await lstat(target).catch(() => null)
  if (info?.isSymbolicLink()) {
    if (await realpath(target) !== await realpath(APP_NODE_MODULES)) throw new Error('任务依赖链接指向未知目录。')
    await unlink(target)
  } else if (info && !info.isDirectory()) throw new Error('任务依赖目录无效。')
  await mkdir(target, { recursive: true, mode: 0o700 })
  const entries = await readdir(APP_NODE_MODULES)
  for (const name of entries.filter((name) => !name.startsWith('.') || ['.bin', '.remotion'].includes(name))) {
    const link = join(target, name)
    if (!await exists(link)) await symlink(join(APP_NODE_MODULES, name), link)
  }
  const cache = join(target, '.cache')
  const cacheInfo = await lstat(cache).catch(() => null)
  if (cacheInfo?.isSymbolicLink()) throw new Error('任务缓存不得链接到共享目录。')
  await mkdir(cache, { recursive: true, mode: 0o700 })
}

function entrySource() {
  return [
    'import { registerRoot } from "remotion";',
    'import { SpokenVideoRoot } from "./Root";',
    '',
    'registerRoot(SpokenVideoRoot);',
    '',
  ].join('\n')
}

function rootSource() {
  return [
    'import React from "react";',
    'import { Composition, getInputProps } from "remotion";',
    'import { SpokenVideo, type SpokenVideoProps } from "./SpokenVideo";',
    '',
    'export const SpokenVideoRoot: React.FC = () => {',
    '  const props = getInputProps() as SpokenVideoProps;',
    '  const fps = Math.max(1, Number(props.fps || 30));',
    '  const durationSeconds = Math.max(1, Number(props.durationSeconds || 1));',
    '  const landscape = props.orientation === "landscape";',
    '  return (',
    '    <Composition',
    '      id="SpokenVideo"',
    '      component={SpokenVideo}',
    '      width={landscape ? 1920 : 1080}',
    '      height={landscape ? 1080 : 1920}',
    '      fps={fps}',
    '      durationInFrames={Math.max(1, Math.ceil((durationSeconds + 0.1) * fps))}',
    '      defaultProps={props}',
    '    />',
    '  );',
    '};',
    '',
  ].join('\n')
}

function compositionSource() {
  return [
    'import React from "react";',
    'import { AbsoluteFill, Audio, interpolate, staticFile, useCurrentFrame, useVideoConfig } from "remotion";',
    '',
    'type Theme = "ink" | "ocean" | "coral" | "forest" | "plum";',
    'type SceneMode = "editorial" | "kinetic" | "contrast" | "notebook" | "spotlight";',
    'type Scene = { startPercent: number; endPercent: number; mode: SceneMode; eyebrow: string; headline: string; supporting: string; emphasis: string };',
    'type Subtitle = { id: string; startMs: number; endMs: number; text: string };',
    'export type SpokenVideoProps = { title: string; coverTitle: string; theme: Theme; scenes: Scene[]; audioFileName: string; durationSeconds: number; fps: number; orientation: "portrait" | "landscape"; subtitleEnabled: boolean; subtitles: Subtitle[] };',
    '',
    'const themes: Record<Theme, { background: string; panel: string; ink: string; muted: string; accent: string; line: string }> = {',
    '  ink: { background: "#101827", panel: "#1D2B3A", ink: "#F8FAFC", muted: "#B8C4D4", accent: "#40D6B4", line: "#385069" },',
    '  ocean: { background: "#082F49", panel: "#0C4A6E", ink: "#F0F9FF", muted: "#BDE7F5", accent: "#F7C873", line: "#287598" },',
    '  coral: { background: "#3A1F2B", panel: "#5D2B3D", ink: "#FFF7ED", muted: "#F6C9C1", accent: "#86E3CE", line: "#8D5260" },',
    '  forest: { background: "#12352D", panel: "#1E5142", ink: "#F4FFF8", muted: "#BFE2D0", accent: "#FFD166", line: "#4B7968" },',
    '  plum: { background: "#2A1D42", panel: "#46305F", ink: "#FCF8FF", muted: "#D8C9EC", accent: "#8BE9C1", line: "#71558F" },',
    '};',
    '',
    'const activeScene = (scenes: Scene[], progress: number) => scenes.find((scene) => progress >= scene.startPercent && progress < scene.endPercent) || scenes[scenes.length - 1];',
    '',
    'const Captions: React.FC<{ enabled: boolean; subtitles: Subtitle[]; width: number; height: number }> = ({ enabled, subtitles, width, height }) => {',
    '  const frame = useCurrentFrame();',
    '  const { fps } = useVideoConfig();',
    '  const now = (frame / fps) * 1000;',
    '  const active = subtitles.find((subtitle) => now >= subtitle.startMs && now < subtitle.endMs);',
    '  if (!enabled || !active) return null;',
    '  const charCount = Math.max(1, Array.from(active.text).length);',
    '  const fontSize = Math.max(34, Math.min(56, Math.floor((width - 180) / Math.max(10, Math.ceil(charCount / 2)))));',
    '  return <div style={{ position: "absolute", left: 72, right: 72, bottom: 138, display: "flex", justifyContent: "center", pointerEvents: "none" }}><div style={{ maxWidth: "100%", padding: `${Math.round(fontSize * .26)}px ${Math.round(fontSize * .48)}px`, borderRadius: 10, background: "rgba(0,0,0,.78)", color: "#fff", fontFamily: "PingFang SC, Microsoft YaHei, sans-serif", fontSize, fontWeight: 760, lineHeight: 1.22, textAlign: "center", whiteSpace: "pre-wrap", overflowWrap: "anywhere", textShadow: "0 2px 5px rgba(0,0,0,.9)" }}>{active.text}</div></div>;',
    '};',
    '',
    'export const SpokenVideo: React.FC<SpokenVideoProps> = (props) => {',
    '  const frame = useCurrentFrame();',
    '  const { fps, width, height, durationInFrames } = useVideoConfig();',
    '  const theme = themes[props.theme] || themes.ink;',
    '  const landscape = width > height;',
    '  const progress = (frame / Math.max(1, durationInFrames - 1)) * 100;',
    '  const scene = activeScene(props.scenes, progress);',
    '  const sceneStart = Math.max(0, Math.round((scene.startPercent / 100) * durationInFrames));',
    '  const localFrame = Math.max(0, frame - sceneStart);',
    '  const entrance = interpolate(localFrame, [0, Math.max(8, Math.round(fps * .45))], [0, 1], { extrapolateLeft: "clamp", extrapolateRight: "clamp" });',
    '  const scale = scene.mode === "kinetic" ? 1 + interpolate(localFrame, [0, fps * 3], [0, .035], { extrapolateRight: "clamp" }) : 1;',
    '  const offset = Math.round((1 - entrance) * (scene.mode === "spotlight" ? 42 : 28));',
    '  const column = scene.mode === "contrast" ? "1fr 12px" : "1fr";',
    '  return <AbsoluteFill style={{ background: theme.background, color: theme.ink, fontFamily: "PingFang SC, Microsoft YaHei, sans-serif", overflow: "hidden" }}>',
    '    <Audio src={staticFile(props.audioFileName)} />',
    '    <div style={{ position: "absolute", inset: 0, opacity: .24, backgroundImage: `linear-gradient(${theme.line} 1px, transparent 1px), linear-gradient(90deg, ${theme.line} 1px, transparent 1px)`, backgroundSize: "72px 72px" }} />',
    '    <div style={{ position: "absolute", top: -180, right: -Math.round(width * .3), width: Math.round(width * .7), height: Math.round(height * .46), background: theme.accent, opacity: .1, transform: `skewY(-18deg) translateY(${Math.round(progress * .8)}px)` }} />',
    '    <div style={{ position: "absolute", inset: landscape ? 46 : 58, border: `1px solid ${theme.line}`, borderRadius: 10, opacity: .72 }} />',
    '    <div style={{ position: "absolute", left: landscape ? 126 : 94, right: landscape ? 126 : 94, top: landscape ? 82 : 116, bottom: landscape ? 224 : 320, display: "grid", gridTemplateRows: "auto 1fr auto", gap: landscape ? 22 : 30 }}>',
    '      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", color: theme.muted, fontSize: 24, letterSpacing: 0 }}><span>{scene.eyebrow}</span><span>{String(Math.min(99, Math.floor(progress))).padStart(2, "0")}%</span></div>',
    '      <div style={{ display: "grid", alignContent: "center", gridTemplateColumns: column, gap: 24, transform: `translateY(${offset}px) scale(${scale})`, opacity: .35 + entrance * .65 }}>',
    '        <div style={{ padding: scene.mode === "notebook" ? "54px 42px" : "0", border: scene.mode === "notebook" ? `1px solid ${theme.line}` : "none", background: scene.mode === "notebook" ? theme.panel : "transparent", borderRadius: scene.mode === "notebook" ? 8 : 0 }}>',
    '          <div style={{ color: theme.accent, fontSize: 28, fontWeight: 800, minHeight: 34 }}>{scene.emphasis}</div>',
    '          <h1 style={{ margin: landscape ? "12px 0 20px" : "18px 0 28px", fontSize: landscape ? (scene.mode === "spotlight" ? 76 : 64) : (scene.mode === "spotlight" ? 92 : 78), lineHeight: 1.16, letterSpacing: 0, fontWeight: 840, whiteSpace: "pre-wrap", overflowWrap: "anywhere" }}>{scene.headline}</h1>',
    '          <p style={{ margin: 0, maxWidth: landscape ? 1280 : 760, color: theme.muted, fontSize: landscape ? 30 : 34, lineHeight: 1.55, whiteSpace: "pre-wrap", overflowWrap: "anywhere" }}>{scene.supporting}</p>',
    '        </div>',
    '        {scene.mode === "contrast" ? <div style={{ width: 12, borderRadius: 8, background: theme.accent, alignSelf: "stretch" }} /> : null}',
    '      </div>',
    '      <div style={{ display: "flex", alignItems: "center", gap: 12 }}><div style={{ height: 5, flex: 1, background: theme.line, borderRadius: 5 }}><div style={{ height: "100%", width: `${Math.max(3, progress)}%`, background: theme.accent, borderRadius: 5 }} /></div><span style={{ color: theme.muted, fontSize: 22 }}>{props.coverTitle}</span></div>',
    '    </div>',
    '    <Captions enabled={props.subtitleEnabled} subtitles={props.subtitles || []} width={width} height={height} />',
    '  </AbsoluteFill>;',
    '};',
    '',
  ].join('\n')
}

function agentRootSource() {
  return [
    'import React from "react";',
    'import { AbsoluteFill, Audio, Composition, getInputProps, staticFile } from "remotion";',
    'import { CreativeVideo, type CreativeVideoProps } from "./CreativeVideo";',
    'import { DeterministicSrtSubtitles } from "./DeterministicSrtSubtitles";',
    '',
    'export type TaskProps = CreativeVideoProps & { audioFileName: string; bgmFileName: string | null; bgmVolume: number | null };',
    '',
    'const SpokenVideo: React.FC<TaskProps> = (props) => (',
    '  <AbsoluteFill style={{backgroundColor: "#f4f5f2"}}>',
    '    {props.bgmFileName ? <Audio src={staticFile(props.bgmFileName)} loop volume={Math.max(0, Math.min(0.5, Number(props.bgmVolume ?? 0.12)))} /> : null}',
    '    <Audio src={staticFile(props.audioFileName)} />',
    '    <CreativeVideo {...props} />',
    '    <DeterministicSrtSubtitles enabled={props.subtitleEnabled} subtitles={props.subtitles} orientation={props.orientation} />',
    '  </AbsoluteFill>',
    ');',
    '',
    'export const SpokenVideoRoot: React.FC = () => {',
    '  const props = getInputProps() as TaskProps;',
    '  const landscape = props.orientation === "landscape";',
    '  return <Composition id="SpokenVideo" component={SpokenVideo} width={landscape ? 1920 : 1080} height={landscape ? 1080 : 1920} fps={30} durationInFrames={Math.max(1, Math.ceil((props.durationSeconds + 0.1) * 30))} defaultProps={props} />;',
    '};',
    '',
  ].join('\n')
}

function deterministicSubtitleSource() {
  return [
    'import React from "react";',
    'import { useCurrentFrame, useVideoConfig } from "remotion";',
    'import type { SubtitleCue } from "./CreativeVideo";',
    '',
    'export const DeterministicSrtSubtitles: React.FC<{enabled: boolean; subtitles: SubtitleCue[]; orientation: "portrait" | "landscape"}> = ({enabled, subtitles, orientation}) => {',
    '  const frame = useCurrentFrame();',
    '  const {fps} = useVideoConfig();',
    '  const now = frame / fps * 1000;',
    '  const active = subtitles.find((cue) => now >= cue.startMs && now < cue.endMs);',
    '  if (!enabled || !active) return null;',
    '  const portrait = orientation === "portrait";',
    '  return <div style={{position: "absolute", inset: 0, pointerEvents: "none", zIndex: 1000}}>',
    '    <div style={{position: "absolute", left: 0, right: 0, bottom: 0, height: portrait ? 420 : 250, background: "linear-gradient(to top, rgba(0,0,0,.62), rgba(0,0,0,0))"}} />',
    '    <div style={{position: "absolute", left: portrait ? 90 : 200, right: portrait ? 130 : 200, bottom: portrait ? 430 : 96, display: "flex", justifyContent: "center"}}>',
    '      <div style={{maxWidth: portrait ? 760 : 1180, color: "#fff", fontFamily: "PingFang SC, Microsoft YaHei, Noto Sans CJK SC, sans-serif", fontSize: portrait ? 40 : 42, fontWeight: 650, lineHeight: 1.36, letterSpacing: 0.5, textAlign: "center", whiteSpace: "pre-wrap", overflowWrap: "anywhere", textShadow: "0 2px 8px rgba(0,0,0,.92), 0 0 2px rgba(0,0,0,.9)"}}>{active.text}</div>',
    '    </div>',
    '  </div>;',
    '};',
    '',
  ].join('\n')
}

function creativePlaceholderSource() {
  return [
    'import React from "react";',
    'import { AbsoluteFill } from "remotion";',
    '',
    'export type SubtitleCue = { id: string; startMs: number; endMs: number; text: string };',
    'export type CreativeVideoProps = { title: string; script: string; durationSeconds: number; orientation: "portrait" | "landscape"; subtitleEnabled: boolean; subtitles: SubtitleCue[] };',
    '',
    'export const CreativeVideo: React.FC<CreativeVideoProps> = ({title}) => (',
    '  <AbsoluteFill data-agent-placeholder="true" style={{justifyContent: "center", alignItems: "center", fontFamily: "PingFang SC, Microsoft YaHei, sans-serif"}}>',
    '    <div>{title}</div>',
    '  </AbsoluteFill>',
    ');',
    '',
  ].join('\n')
}

function agentPackageSource() {
  return {
    private: true,
    type: 'module',
    scripts: {
      check: 'node scripts/preflight.mjs',
      still: 'remotion still src/index.ts SpokenVideo outputs/check.png --props public/task-props.json --gl=swiftshader --overwrite',
      render: 'remotion render src/index.ts SpokenVideo outputs/final_video.mp4 --props public/task-props.json --gl=swiftshader --overwrite',
    },
  }
}

function sha256(value) {
  return createHash('sha256').update(value).digest('hex')
}

async function copyAgentGuidance(projectDir) {
  const targets = [
    ['remotion-best-practices/SKILL.md', 'remotion-best-practices/SKILL.md'],
    ['remotion-best-practices/rules/subtitles.md', 'remotion-best-practices/rules/subtitles.md'],
    ['remotion-best-practices/rules/ffmpeg.md', 'remotion-best-practices/rules/ffmpeg.md'],
    ['remotion-best-practices/rules/sequencing.md', 'remotion-best-practices/rules/sequencing.md'],
    ['remotion-best-practices/rules/timing.md', 'remotion-best-practices/rules/timing.md'],
    ['remotion-best-practices/rules/transitions.md', 'remotion-best-practices/rules/transitions.md'],
    ['content-video/SKILL.md', 'content-video/SKILL.md'],
  ]
  await Promise.all(targets.map(async ([source, target]) => {
    const destination = join(projectDir, 'skills', target)
    await mkdir(dirname(destination), { recursive: true, mode: 0o700 })
    await copyFile(join(AGENT_SKILL_ROOT, source), destination)
  }))
}

/** Build one isolated Remotion workspace whose creative source is owned by a DSH child. */
export async function prepareSpokenVideoAgentProject({ projectRoot, runId, title, script, audioPath, durationSeconds, subtitles, subtitleSrt = '', subtitleEnabled, orientation = 'landscape', visualBrief, bgmPath = null, backgroundMusic = null, bgmVolume = null }) {
  if (!await remotionRendererAvailable()) throw new Error('当前安装未包含 Remotion 渲染器。')
  const projectDir = join(projectRoot, 'media', 'video-agent', runId)
  const srcDir = join(projectDir, 'src')
  const scenesDir = join(srcDir, 'scenes')
  const publicDir = join(projectDir, 'public')
  const inputsDir = join(projectDir, 'inputs')
  const outputsDir = join(projectDir, 'outputs')
  await Promise.all([srcDir, scenesDir, publicDir, inputsDir, outputsDir].map((directory) => mkdir(directory, { recursive: true, mode: 0o700 })))
  await ensureAgentDependencies(projectDir)

  const audioFileName = `narration${extname(audioPath) || '.wav'}`
  await copyFile(audioPath, join(publicDir, audioFileName))
  await copyFile(audioPath, join(inputsDir, audioFileName))
  const bgmFileName = bgmPath ? `background-music${extname(bgmPath) || '.mp3'}` : null
  if (bgmPath) {
    await copyFile(bgmPath, join(publicDir, bgmFileName))
    await copyFile(bgmPath, join(inputsDir, bgmFileName))
  }
  const root = agentRootSource()
  const captions = deterministicSubtitleSource()
  const entry = entrySource()
  const creative = creativePlaceholderSource()
  // Beats are the planning unit: subtitles when present, script sentences
  // otherwise. The creator answers one intent per beat before writing code.
  const beats = buildBeats({ cues: subtitles, script, durationSeconds: Math.max(1, Number(durationSeconds) || 1) })
  const props = {
    title,
    script,
    durationSeconds: Math.max(1, Number(durationSeconds) || 1),
    orientation: orientation === 'landscape' ? 'landscape' : 'portrait',
    subtitleEnabled,
    subtitles: subtitleEnabled ? subtitles : [],
    audioFileName,
    bgmFileName,
    bgmVolume: bgmFileName ? Math.max(0, Math.min(0.5, Number(bgmVolume ?? 0.12))) : null,
  }
  const task = {
    schemaVersion: 1,
    videoTaskId: runId,
    renderer: 'remotion',
    requirements: {
      width: props.orientation === 'landscape' ? 1920 : 1080,
      height: props.orientation === 'landscape' ? 1080 : 1920,
      fps: 30,
      durationSeconds: props.durationSeconds,
      orientation: props.orientation,
      subtitleEnabled,
      backgroundMusicEnabled: Boolean(bgmFileName),
      bgmVolume: props.bgmVolume,
      subtitleRenderer: 'orchestrator-deterministic-srt',
      editableFiles: ['src/CreativeVideo.tsx', 'src/scenes/*.tsx'],
      protectedFiles: ['src/index.ts', 'src/Root.tsx', 'src/DeterministicSrtSubtitles.tsx', 'public/task-props.json', 'scripts/preflight.mjs', 'preflight-manifest.json'],
      beatFamilies: [...BEAT_FAMILIES],
    },
    inputs: {
      draft: 'inputs/draft.json',
      beats: 'inputs/beats.json',
      subtitles: subtitleEnabled ? 'inputs/subtitles.srt' : null,
      narration: `inputs/${audioFileName}`,
      backgroundMusic: bgmFileName ? { file: `inputs/${bgmFileName}`, name: backgroundMusic?.name || bgmFileName, volume: props.bgmVolume } : null,
    },
    skillPaths: { remotionBestPractices: 'skills/remotion-best-practices/SKILL.md', contentVideo: 'skills/content-video/SKILL.md' },
    outputs: { beatPlan: 'outputs/beat-plan.json' },
    commands: { check: 'node scripts/preflight.mjs', still: 'node_modules/.bin/remotion still src/index.ts SpokenVideo outputs/check.png --props public/task-props.json --gl=swiftshader --overwrite', render: 'npm run render', output: 'outputs/final_video.mp4' },
    visualBrief,
  }
  await Promise.all([
    writeFile(join(projectDir, 'package.json'), json(agentPackageSource()), { encoding: 'utf8', mode: 0o600 }),
    writeFile(join(projectDir, 'tsconfig.json'), json({ compilerOptions: { target: 'ES2020', module: 'ESNext', moduleResolution: 'Node', strict: true, skipLibCheck: true, jsx: 'react-jsx', noEmit: true }, include: ['src'] }), { encoding: 'utf8', mode: 0o600 }),
    writeFile(join(srcDir, 'index.ts'), entry, { encoding: 'utf8', mode: 0o600 }),
    writeFile(join(srcDir, 'Root.tsx'), root, { encoding: 'utf8', mode: 0o600 }),
    writeFile(join(srcDir, 'DeterministicSrtSubtitles.tsx'), captions, { encoding: 'utf8', mode: 0o600 }),
    writeFile(join(srcDir, 'CreativeVideo.tsx'), creative, { encoding: 'utf8', mode: 0o600 }),
    writeFile(join(publicDir, 'task-props.json'), json(props), { encoding: 'utf8', mode: 0o600 }),
    writeFile(join(inputsDir, 'draft.json'), json({ title, body: script }), { encoding: 'utf8', mode: 0o600 }),
    writeFile(join(inputsDir, 'beats.json'), json({ schemaVersion: 1, beats }), { encoding: 'utf8', mode: 0o600 }),
    writeFile(join(inputsDir, 'subtitles.srt'), subtitleEnabled ? subtitleSrtText(subtitleSrt, subtitles) : '', { encoding: 'utf8', mode: 0o600 }),
    writeFile(join(projectDir, 'task.json'), json(task), { encoding: 'utf8', mode: 0o600 }),
  ])
  await copyAgentGuidance(projectDir)
  const protectedFiles = {
    'src/index.ts': sha256(entry), 'src/Root.tsx': sha256(root),
    'src/DeterministicSrtSubtitles.tsx': sha256(captions), 'public/task-props.json': sha256(json(props)),
  }
  const checker = await readFile(join(PACK_ROOT, 'spoken-video-preflight.mjs'), 'utf8')
  await mkdir(join(projectDir, 'scripts'), { recursive: true, mode: 0o700 })
  await writeFile(join(projectDir, 'scripts/preflight.mjs'), checker, { mode: 0o600 })
  protectedFiles['scripts/preflight.mjs'] = sha256(checker)
  const manifest = json({ protected: protectedFiles })
  await writeFile(join(projectDir, 'preflight-manifest.json'), manifest, { mode: 0o600 })
  protectedFiles['preflight-manifest.json'] = sha256(manifest)
  return {
    projectDir,
    relativeProjectDir: `media/video-agent/${runId}`,
    creativeFile: join(srcDir, 'CreativeVideo.tsx'),
    scenesDir,
    beatPlanPath: join(outputsDir, 'beat-plan.json'),
    beats,
    outputPath: join(outputsDir, 'final_video.mp4'),
    durationSeconds: props.durationSeconds,
    protected: protectedFiles,
  }
}

/** Reject placeholder output and changes to the deterministic shell before rendering. */
export const inspectSpokenVideoAgentProject = inspectAgentProject

/** Keep normal spoken-video renders below the host's 80 MiB artifact boundary. */
export function remotionEncodingSettings(durationSeconds) {
  const parsedDuration = Number(durationSeconds)
  const duration = Number.isFinite(parsedDuration) && parsedDuration > 0
    ? Math.max(1, parsedDuration)
    : 1
  const totalBudgetBps = Math.floor(RENDER_TARGET_BYTES * 8 / duration)
  const videoBitrateBps = Math.max(
    MIN_VIDEO_BITRATE_BPS,
    Math.min(MAX_VIDEO_BITRATE_BPS, totalBudgetBps - RENDER_AUDIO_BITRATE_BPS - RENDER_CONTAINER_OVERHEAD_BPS),
  )
  return {
    codec: 'h264',
    audioBitrate: `${Math.floor(RENDER_AUDIO_BITRATE_BPS / 1000)}k`,
    videoBitrate: `${Math.floor(videoBitrateBps / 1000)}k`,
    x264Preset: 'medium',
    targetBytes: RENDER_TARGET_BYTES,
  }
}

// Optional local executable avoids a browser download on restricted networks.
function browserExecutableArgs() {
  const executable = process.env.LWB_REMOTION_BROWSER_EXECUTABLE?.trim()
  return executable ? ['--browser-executable', executable] : []
}

/** Remotion's own name for this host's browser download. */
function remotionPlatform() {
  if (process.platform === 'darwin') return process.arch === 'arm64' ? 'mac-arm64' : 'mac-x64'
  if (process.platform === 'linux') return process.arch === 'arm64' ? 'linux-arm64' : 'linux64'
  if (process.platform === 'win32') return 'win64'
  return null
}

/** Where Remotion puts the headless shell it downloaded itself. */
function cachedHeadlessShellPath() {
  const platform = remotionPlatform()
  if (!platform) return null
  const binary = process.platform === 'win32' ? 'chrome-headless-shell.exe' : 'chrome-headless-shell'
  return join(REMOTION_BROWSER_ROOT, 'chrome-headless-shell', platform, `chrome-headless-shell-${platform}`, binary)
}

/** Chromium-family browsers Remotion can drive, in the order a user is likely to have them. */
function localBrowserCandidates() {
  if (process.platform === 'darwin') {
    const home = process.env.HOME || ''
    return [
      '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
      join(home, 'Applications/Google Chrome.app/Contents/MacOS/Google Chrome'),
      '/Applications/Chromium.app/Contents/MacOS/Chromium',
      '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
    ]
  }
  if (process.platform === 'win32') {
    const programFiles = process.env.PROGRAMFILES || 'C:\\Program Files'
    const programFilesX86 = process.env['PROGRAMFILES(X86)'] || 'C:\\Program Files (x86)'
    const localAppData = process.env.LOCALAPPDATA || ''
    return [
      join(programFiles, 'Google/Chrome/Application/chrome.exe'),
      join(programFilesX86, 'Google/Chrome/Application/chrome.exe'),
      join(localAppData, 'Google/Chrome/Application/chrome.exe'),
      join(programFiles, 'Microsoft/Edge/Application/msedge.exe'),
      join(programFilesX86, 'Microsoft/Edge/Application/msedge.exe'),
    ]
  }
  return ['/usr/bin/google-chrome', '/usr/bin/google-chrome-stable', '/usr/bin/chromium', '/usr/bin/chromium-browser', '/snap/bin/chromium']
}

async function localBrowserExecutable() {
  for (const candidate of localBrowserCandidates()) {
    const info = await lstat(candidate).catch(() => null)
    if (info?.isFile()) return candidate
  }
  return null
}

/**
 * The browser arguments one render should use.
 *
 * An explicit `LWB_REMOTION_BROWSER_EXECUTABLE` and an already downloaded headless
 * shell are both left exactly as they were. Only a render that would have to
 * download one gets the deadline, and only a download that misses it falls back
 * to a browser the user already has.
 *
 * The download goes into the app's own `node_modules/.remotion`, not into the
 * task: a task that was set up before the browser existed has no link to it, and
 * without one every task would download the same 94 MB into its own directory.
 * @param projectDir - Remotion project the render runs in.
 * @param options.onProgress - Receives one line per decision, for the run's execution record.
 * @returns CLI arguments to append to the render command.
 */
export async function renderBrowserArgs(projectDir, { onProgress } = {}) {
  if (process.env.LWB_REMOTION_BROWSER_EXECUTABLE?.trim()) return browserExecutableArgs()
  const cached = cachedHeadlessShellPath()
  if (cached && await exists(cached)) return []
  onProgress?.('正在准备渲染浏览器：首次渲染需要下载 Chrome Headless Shell（约 94 MB）')
  try {
    // Remotion resolves its download cache from the nearest `package.json` above
    // the working directory, so the app root is what puts the browser where the
    // next task's dependency links will find it.
    await execFileAsync(REMOTION_CLI, ['browser', 'ensure'], {
      cwd: dirname(APP_NODE_MODULES), timeout: BROWSER_ENSURE_TIMEOUT_MS, maxBuffer: 1024 * 1024 * 8,
    })
  } catch {
    const local = await localBrowserExecutable()
    if (!local) {
      throw new Error(
        '渲染浏览器不可用：首次渲染需要准备 Chrome Headless Shell（约 94 MB），当前网络没有完成下载，本机也没有可用的 Chrome/Chromium。'
        + '请检查网络或代理后重试，安装 Google Chrome 后会自动改用本机浏览器，'
        + '也可以设置 LWB_REMOTION_BROWSER_EXECUTABLE 指向已有的浏览器。',
      )
    }
    onProgress?.(`渲染浏览器下载未完成，改用本机浏览器：${local}`)
    return ['--browser-executable', local, '--chrome-mode=chrome-for-testing']
  }
  const link = join(projectDir, 'node_modules', '.remotion')
  if (!await exists(link) && await exists(REMOTION_BROWSER_ROOT)) await symlink(REMOTION_BROWSER_ROOT, link, 'dir').catch(() => {})
  return []
}

/**
 * What a failed render should say.
 *
 * The CLI reports a failure as `Command failed:` plus the whole command line and
 * then whatever the last retry printed, so the task card shows a page of paths
 * instead of the reason. The log keeps the full output; this keeps the sentence.
 * @param error - The `execFile` rejection.
 * @param options.localBrowser - Whether this render ran on a browser already installed on this machine.
 * @returns The error to surface, or a new one that says what happened.
 */
function renderFailure(error, { localBrowser = false } = {}) {
  const output = `${error?.stdout || ''}\n${error?.stderr || ''}\n${error?.message || ''}`
  const lines = output.split('\n').map(line => line.replace(/\x1b\[[0-9;]*[A-Za-z]/gu, '').trim()).filter(Boolean)
  const detail = lines.filter(line => !/^Command failed:/u.test(line)).pop() || '没有输出'
  if (/chrome-headless-shell/iu.test(output) && /(failed|no data|ENOTFOUND|ECONN|ETIMEDOUT|timed out)/iu.test(output)) {
    return new Error(localBrowser
      ? `渲染失败：本机浏览器未能完成 Remotion 渲染（${detail}）。`
      : `渲染浏览器下载失败：Remotion 首次渲染需要联网下载 Chrome Headless Shell（约 94 MB），当前网络没有完成（${detail}）。请检查网络后重试；安装 Google Chrome 后重新提交会自动改用本机浏览器。`)
  }
  return new Error(`Remotion 渲染失败：${detail}`)
}

/**
 * Pull the frame counter out of Remotion's progress bar.
 *
 * The CLI writes an ANSI progress bar with `Rendered 123/4380` and later
 * `Encoded 123/4380`; the host only needs those two numbers to render a real
 * progress bar instead of the phase label "正在渲染成片".
 * @param {string} message - one chunk of CLI output.
 * @returns {{stage:'render'|'encode',done:number,total:number,percent:number}|null}
 */
export function parseRenderProgress(message) {
  const text = String(message || '')
    .replace(/\x1b\[[0-9;]*[A-Za-z]/gu, '')
    .replace(/\r/gu, '\n')
  const matches = []
  const pattern = /(Rendered|Rendering|Encoded|Encoding)\s+(?:frames?\s+)?(\d+)\s*\/\s*(\d+)/giu
  for (const match of text.matchAll(pattern)) {
    const total = Number(match[3])
    if (!Number.isFinite(total) || total <= 0) continue
    matches.push({
      index: match.index ?? 0,
      stage: /^Encod/iu.test(match[1]) ? 'encode' : 'render',
      done: Math.min(total, Math.max(0, Number(match[2]))),
      total,
    })
  }
  const last = matches.sort((left, right) => left.index - right.index).at(-1)
  if (!last) return null
  return {
    stage: last.stage,
    done: last.done,
    total: last.total,
    percent: Math.max(0, Math.min(100, Number(((last.done / last.total) * 100).toFixed(1)))),
  }
}

/** Render the already-authored Agent project through the locally pinned Remotion CLI. */
export async function renderSpokenVideoAgentProject(workspace, { signal, onProgress } = {}) {
  signal?.throwIfAborted()
  const temporaryOutput = `${workspace.outputPath}.partial.mp4`
  const encoding = remotionEncodingSettings(workspace.durationSeconds)
  const browserArgs = await renderBrowserArgs(workspace.projectDir, { onProgress })
  const localBrowser = browserArgs.length > 0 && !process.env.LWB_REMOTION_BROWSER_EXECUTABLE?.trim()
  // Do not abort only the CLI parent and leave renderer descendants writing.
  // An in-progress render keeps its lifecycle lease until the CLI settles;
  // the host's stop deadline blocks data maintenance if that takes too long.
  const rendering = execFileAsync(REMOTION_CLI, [
    'render', join('src', 'index.ts'), 'SpokenVideo', temporaryOutput,
    '--props', join('public', 'task-props.json'), '--gl=swiftshader', '--overwrite', ...browserArgs,
    '--codec', encoding.codec, '--audio-bitrate', encoding.audioBitrate,
    '--video-bitrate', encoding.videoBitrate, '--x264-preset', encoding.x264Preset,
  ], { cwd: workspace.projectDir, timeout: 30 * 60 * 1000, maxBuffer: 1024 * 1024 * 24 })
  let pending = ''; let lastProgressAt = 0; let progressTail = Promise.resolve()
  const flushProgress = () => {
    const text = pending.replace(/\x1b\[[0-9;]*[A-Za-z]/gu, '').trim(); pending = ''
    if (text && onProgress) progressTail = progressTail.then(() => onProgress(text.slice(-1600))).catch(() => {})
    lastProgressAt = Date.now()
  }
  const observe = (chunk) => { pending += String(chunk); if (Date.now() - lastProgressAt > 5000) flushProgress() }
  rendering.child?.stdout?.on('data', observe)
  rendering.child?.stderr?.on('data', observe)
  try {
    const output = await rendering
    await writeFile(join(workspace.projectDir, 'outputs', 'render.log'), `${output.stdout || ''}\n${output.stderr || ''}`, 'utf8')
  } catch (error) {
    await writeFile(join(workspace.projectDir, 'outputs', 'render.log'), `${error.stdout || ''}\n${error.stderr || ''}\n${error.message}`, 'utf8').catch(() => {})
    throw renderFailure(error, { localBrowser })
  } finally { flushProgress(); await progressTail }
  signal?.throwIfAborted()
  if (!await exists(temporaryOutput)) throw new Error('Remotion 没有生成视频文件。')
  await rename(temporaryOutput, workspace.outputPath)
  return workspace.outputPath
}

async function writeProject(projectDir) {
  const srcDir = join(projectDir, 'src')
  await mkdir(join(projectDir, 'public'), { recursive: true, mode: 0o700 })
  await mkdir(srcDir, { recursive: true, mode: 0o700 })
  await Promise.all([
    writeFile(join(projectDir, 'package.json'), json({ private: true, type: 'module' }), { encoding: 'utf8', mode: 0o600 }),
    writeFile(join(projectDir, 'tsconfig.json'), json({ compilerOptions: { target: 'ES2020', module: 'ESNext', moduleResolution: 'Node', strict: true, skipLibCheck: true, jsx: 'react-jsx', noEmit: true }, include: ['src'] }), { encoding: 'utf8', mode: 0o600 }),
    writeFile(join(srcDir, 'index.ts'), entrySource(), { encoding: 'utf8', mode: 0o600 }),
    writeFile(join(srcDir, 'Root.tsx'), rootSource(), { encoding: 'utf8', mode: 0o600 }),
    writeFile(join(srcDir, 'SpokenVideo.tsx'), compositionSource(), { encoding: 'utf8', mode: 0o600 }),
  ])
}

/** Check locally bundled Remotion without invoking network package resolution. */
export async function remotionRendererAvailable() {
  return Boolean((await lstat(REMOTION_CLI).catch(() => null)) && (await lstat(APP_NODE_MODULES).catch(() => null)))
}

/**
 * Whether a render browser can be resolved without downloading one.
 *
 * "Installed" and "ready to render" are different questions. The probe above
 * only proves the CLI is present; on a machine with no browser the CLI answers
 * by downloading a headless shell of roughly 150 MB, which at a slow link looks
 * exactly like a render that never starts. Tests that render for real ask this
 * first so they skip with a reason instead of timing out.
 */
export async function remotionBrowserAvailable() {
  const executable = process.env.LWB_REMOTION_BROWSER_EXECUTABLE?.trim()
  if (executable) return Boolean(await lstat(executable).catch(() => null))
  return Boolean(await lstat(REMOTION_BROWSER_ROOT).catch(() => null))
}

/**
 * Render a DSH-planned, deterministic Remotion composition. The model owns only
 * task props; this module owns the executable composition and all filesystem paths.
 */
export async function renderSpokenVideoWithRemotion({ projectRoot, runId, audioPath, durationSeconds, plan, subtitles, subtitleEnabled, orientation = 'landscape', outputPath }) {
  if (!await remotionRendererAvailable()) throw new Error('当前安装未包含 Remotion 渲染器。')
  const projectDir = join(projectRoot, 'media', 'remotion', runId)
  const publicDir = join(projectDir, 'public')
  await writeProject(projectDir)
  if (!await ensureLinkedNodeModules(projectDir)) throw new Error('Remotion 运行依赖不可用。')

  const audioExtension = extname(audioPath) || '.wav'
  const audioFileName = `narration${audioExtension}`
  await copyFile(audioPath, join(publicDir, audioFileName))
  const props = {
    title: plan.coverTitle,
    coverTitle: plan.coverTitle,
    theme: plan.theme,
    scenes: plan.scenes,
    audioFileName,
    durationSeconds: Math.max(1, Number(durationSeconds) || 1),
    fps: 30,
    orientation: orientation === 'landscape' ? 'landscape' : 'portrait',
    subtitleEnabled,
    subtitles: subtitleEnabled ? subtitles : [],
  }
  const propsPath = join(publicDir, 'task-props.json')
  await writeFile(propsPath, json(props), { encoding: 'utf8', mode: 0o600 })
  await mkdir(dirname(outputPath), { recursive: true, mode: 0o700 })
  const temporaryOutput = `${outputPath}.partial.mp4`
  const browserArgs = await renderBrowserArgs(projectDir)
  const localBrowser = browserArgs.length > 0 && !process.env.LWB_REMOTION_BROWSER_EXECUTABLE?.trim()
  try {
    await execFileAsync(REMOTION_CLI, [
      'render', join('src', 'index.ts'), 'SpokenVideo', temporaryOutput,
      '--props', propsPath, '--gl=swiftshader', '--overwrite', ...browserArgs,
    ], { cwd: projectDir, timeout: 15 * 60 * 1000, maxBuffer: 1024 * 1024 * 12 })
  } catch (error) {
    throw renderFailure(error, { localBrowser })
  }
  if (!await exists(temporaryOutput)) throw new Error('Remotion 没有生成视频文件。')
  await rename(temporaryOutput, outputPath)
  return {
    projectDir: `media/remotion/${runId}`,
    propsFile: `media/remotion/${runId}/public/task-props.json`,
    entryFile: `media/remotion/${runId}/src/index.ts`,
  }
}
