/**
 * The renderer, and the shell around whatever the fish drew.
 *
 * Three decisions live here, and they are the ones that make a fish-made video
 * look like a film instead of a slide:
 *
 * **She owns one file.** The composition, the entry point, the props, the
 * subtitle renderer and this project's own preflight are written once and hashed
 * into `preflight-manifest.json`. Only `src/CreativeVideo.tsx` is hers. Without
 * that, every quality rule becomes a suggestion and the props stop matching the
 * timeline that was actually assembled.
 *
 * **Frames come from time, not from the previous frame.** Everything the shell
 * provides is a pure function of `useCurrentFrame()`; the audio and subtitles are
 * laid on top outside her code, so a scene cannot drift out of sync by animating
 * itself forward.
 *
 * **The render is ours, not hers.** A shell command in a fish's turn is cut at
 * two minutes by default and ten at the outside; a one-minute 1080×1920 render
 * takes longer than that on an idle laptop, let alone six fish. So the host
 * runs the renderer and the fish only ever asks for it.
 *
 * Dependencies are shared rather than copied: every video project links to one
 * `node_modules` built from the workbench's own, because a 600 MB Remotion plus
 * a downloaded Chromium per fish is not a product. That sharing is also why the
 * render queue is serialised per pond — one renderer at a time keeps the shared
 * cache honest.
 *
 * @module yuchi/video-project
 */

import { createHash } from 'node:crypto'
import { execFile } from 'node:child_process'
import { copyFile, mkdir, readFile, readdir, realpath, rename, stat, symlink, unlink, writeFile } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'

import { MediaError } from './media-services.mjs'
import { CREATIVE_FILE } from './preflight.mjs'

const execFileAsync = promisify(execFile)

const PACK_ROOT = dirname(fileURLToPath(import.meta.url))

/** The composition id every job renders; the shell owns it, the fish never sees it. */
export const COMPOSITION_ID = 'YuchiVideo'

export const ORIENTATIONS = Object.freeze(['portrait', 'landscape'])

/** Frames per second. Fixed: a variable rate is a format no platform wants. */
export const FPS = 30

/** Files the fish may not touch, relative to the project directory. */
export const PROTECTED_FILES = Object.freeze([
  'src/index.ts',
  'src/Root.tsx',
  'src/VideoShell.tsx',
  'src/DeterministicSrtSubtitles.tsx',
  'src/types.ts',
  'public/task-props.json',
  'scripts/preflight.mjs',
])

/** Where the craft guide sits inside a project, and inside this pack. */
export const SKILL_REL = 'skills/yuchi-video/SKILL.md'

/**
 * How big the finished file may be.
 *
 * Twenty megabytes is the ceiling that keeps a video previewable in the page:
 * past it the file is streamed as a download instead of played, and a fish that
 * made a video nobody can watch has not delivered anything.
 */
const RENDER_TARGET_BYTES = 20 * 1024 * 1024
const RENDER_AUDIO_BPS = 128_000
const RENDER_OVERHEAD_BPS = 64_000
const MIN_VIDEO_BPS = 400_000
const MAX_VIDEO_BPS = 6_000_000

/** A 60 s portrait film is a normal job; ten minutes is a mistake. */
export const MAX_VIDEO_SECONDS = 300
export const MIN_VIDEO_SECONDS = 3

export const DEFAULT_ORIENTATION = 'portrait'

/**
 * Where the renderer lives.
 *
 * A capability pack is loaded from anywhere — a checkout, `lwb/packs`, the
 * product's runtime copy, a sibling commercial repo — so the location cannot be
 * hard-coded. Three answers are tried in order, and the last one is an explicit
 * override for an operator whose layout is none of the above.
 *
 * @returns {Promise<{ ok: boolean, reason: string|null, nodeModules: string|null, cli: string|null, ffmpeg: string|null, ffprobe: string|null }>}
 */
export async function resolveRenderKit() {
  const nodeModules = process.env.LWB_REMOTION_NODE_MODULES?.trim()
    || await findNodeModules()
  const cli = nodeModules ? join(nodeModules, '.bin', 'remotion') : null
  const ffmpeg = process.env.LWB_FFMPEG?.trim() || 'ffmpeg'
  const ffprobe = process.env.LWB_FFPROBE?.trim() || 'ffprobe'

  const remotionReady = Boolean(cli && await exists(cli))
  const probeReady = Boolean(await commandWorks(ffprobe))
  const kit = {
    ok: remotionReady && probeReady,
    nodeModules: remotionReady ? nodeModules : null,
    cli: remotionReady ? cli : null,
    ffmpeg: await commandWorks(ffmpeg) ? ffmpeg : null,
    ffprobe: probeReady ? ffprobe : null,
    reason: null,
  }
  if (!remotionReady) kit.reason = '这台机器上找不到 Remotion 渲染器，做不了视频。'
  else if (!probeReady) kit.reason = '这台机器上找不到 ffprobe，量不出成片参数，做不了视频。'
  return kit
}

/**
 * Look for the workbench's `node_modules`, near the pack and near the process.
 *
 * Walking up from this file covers a pack installed under the product; walking
 * up from the current directory and from the running script covers a pack
 * loaded from a sibling repository, which is how the commercial packs are
 * developed. `remotion` is the marker rather than the directory name, because a
 * repository root has a `node_modules` long before it has a renderer.
 */
async function findNodeModules() {
  // `realpath` first: a pack the product installed by linking it in resolves
  // next to the product, not next to the checkout it points at.
  const resolvedPack = await realpath(PACK_ROOT).catch(() => PACK_ROOT)
  const starts = [
    PACK_ROOT,
    ...(resolvedPack === PACK_ROOT ? [] : [resolvedPack]),
    process.cwd(),
    process.argv[1] ? dirname(resolve(process.argv[1])) : null,
  ]
  for (const start of starts) {
    if (!start) continue
    let current = resolve(start)
    for (let level = 0; level < 6; level += 1) {
      const candidate = join(current, 'node_modules')
      if (await exists(join(candidate, 'remotion', 'package.json'))) return candidate
      const parent = dirname(current)
      if (parent === current) break
      current = parent
    }
  }
  return null
}

async function commandWorks(command) {
  if (!command) return false
  try {
    await execFileAsync(command, ['-version'], { timeout: 10_000 })
    return true
  } catch {
    return false
  }
}

async function exists(path) {
  try { await stat(path); return true } catch { return false }
}

/**
 * One `node_modules` shared by every video project in this workspace.
 *
 * Built by linking each entry of the workbench's own directory, which is what
 * makes `remotion`, `react` and the preflight's parser resolvable from a project
 * that lives outside any repository. The marker records the target so a
 * workbench upgrade rebuilds the links instead of silently using the old ones.
 *
 * @param {string} root - the pack workspace.
 * @param {string} nodeModules - the workbench's `node_modules`.
 */
export async function ensureSharedDeps(root, nodeModules) {
  const depsDir = join(root, 'video', '.deps', 'node_modules')
  const marker = join(depsDir, '.lwb-kit-target')
  const target = await realpath(nodeModules).catch(() => nodeModules)
  const known = await readFile(marker, 'utf8').catch(() => null)
  if (known === target && await exists(join(depsDir, 'remotion'))) return depsDir

  await mkdir(depsDir, { recursive: true, mode: 0o700 })
  for (const name of await readdir(nodeModules)) {
    // `.bin` holds the CLI we execute; `.remotion` holds the downloaded browser.
    if (name.startsWith('.') && !['.bin', '.remotion'].includes(name)) continue
    const link = join(depsDir, name)
    if (await exists(link)) continue
    await symlink(join(nodeModules, name), link, process.platform === 'win32' ? 'junction' : 'dir').catch(() => {})
  }
  await writeFile(marker, target, { mode: 0o600 })
  return depsDir
}

/* ------------------------------------------------------------- the shell */

function entrySource() {
  return [
    'import { registerRoot } from "remotion";',
    'import { YuchiRoot } from "./Root";',
    '',
    'registerRoot(YuchiRoot);',
    '',
  ].join('\n')
}

function rootSource() {
  return [
    'import React from "react";',
    'import { Composition, getInputProps } from "remotion";',
    'import { VideoShell } from "./VideoShell";',
    'import type { CreativeVideoProps } from "./types";',
    '',
    'export const YuchiRoot: React.FC = () => {',
    '  const props = getInputProps() as CreativeVideoProps;',
    '  const landscape = props.orientation === "landscape";',
    '  return (',
    `    <Composition`,
    `      id="${COMPOSITION_ID}"`,
    '      component={VideoShell}',
    '      width={landscape ? 1920 : 1080}',
    '      height={landscape ? 1080 : 1920}',
    `      fps={${FPS}}`,
    `      durationInFrames={Math.max(1, Math.ceil((Number(props.durationSeconds) || 1) * ${FPS}))}`,
    '      defaultProps={props}',
    '    />',
    '  );',
    '};',
    '',
  ].join('\n')
}

function typesSource() {
  return [
    'export type SubtitleCue = { id: string; startMs: number; endMs: number; text: string };',
    '',
    'export type CreativeVideoProps = {',
    '  title: string;',
    '  script: string;',
    '  durationSeconds: number;',
    '  orientation: "portrait" | "landscape";',
    '  subtitleEnabled: boolean;',
    '  subtitles: SubtitleCue[];',
    '  audioFileName: string;',
    '};',
    '',
  ].join('\n')
}

function shellSource() {
  return [
    'import React from "react";',
    'import { AbsoluteFill, Audio, staticFile } from "remotion";',
    'import { CreativeVideo } from "./CreativeVideo";',
    'import { DeterministicSrtSubtitles } from "./DeterministicSrtSubtitles";',
    'import type { CreativeVideoProps } from "./types";',
    '',
    'export const VideoShell: React.FC<CreativeVideoProps> = (props) => (',
    '  <AbsoluteFill>',
    '    <Audio src={staticFile(props.audioFileName)} />',
    '    <CreativeVideo {...props} />',
    '    <DeterministicSrtSubtitles enabled={props.subtitleEnabled} subtitles={props.subtitles} orientation={props.orientation} />',
    '  </AbsoluteFill>',
    ');',
    '',
  ].join('\n')
}

function subtitleSource() {
  return [
    'import React from "react";',
    'import { useCurrentFrame, useVideoConfig } from "remotion";',
    'import type { SubtitleCue } from "./types";',
    '',
    'export const DeterministicSrtSubtitles: React.FC<{ enabled: boolean; subtitles: SubtitleCue[]; orientation: "portrait" | "landscape" }> = ({ enabled, subtitles, orientation }) => {',
    '  const frame = useCurrentFrame();',
    '  const { fps } = useVideoConfig();',
    '  const now = (frame / fps) * 1000;',
    '  const active = subtitles.find((cue) => now >= cue.startMs && now < cue.endMs);',
    '  if (!enabled || !active) return null;',
    '  const portrait = orientation === "portrait";',
    '  return (',
    '    <div style={{ position: "absolute", left: portrait ? 64 : 150, right: portrait ? 108 : 150, bottom: portrait ? 420 : 74, display: "flex", justifyContent: "center", pointerEvents: "none", zIndex: 1000 }}>',
    '      <div style={{ maxWidth: portrait ? 820 : 1420, padding: portrait ? "14px 26px" : "10px 24px", borderRadius: 8, background: "rgba(8,12,18,.82)", color: "#fff", fontFamily: "PingFang SC, Microsoft YaHei, sans-serif", fontSize: portrait ? 46 : 46, fontWeight: 760, lineHeight: 1.28, textAlign: "center", whiteSpace: "pre-wrap", overflowWrap: "anywhere", textShadow: "0 2px 4px rgba(0,0,0,.8)" }}>{active.text}</div>',
    '    </div>',
    '  );',
    '};',
    '',
  ].join('\n')
}

function placeholderSource(title) {
  return [
    'import React from "react";',
    'import { AbsoluteFill } from "remotion";',
    'import type { CreativeVideoProps } from "./types";',
    '',
    '// Placeholder. The whole file is yours to rewrite — keep the export name and props.',
    'export const CreativeVideo: React.FC<CreativeVideoProps> = ({ title }) => (',
    '  <AbsoluteFill data-agent-placeholder="true" style={{ background: "#f4f5f2", justifyContent: "center", alignItems: "center", fontFamily: "PingFang SC, Microsoft YaHei, sans-serif" }}>',
    `    <div style={{ fontSize: 64, color: "#101827" }}>{${JSON.stringify(String(title || ''))}}</div>`,
    '  </AbsoluteFill>',
    ');',
    '',
  ].join('\n')
}

function packageSource() {
  return {
    private: true,
    type: 'module',
    scripts: {
      check: 'node scripts/preflight.mjs',
      still: `remotion still src/index.ts ${COMPOSITION_ID} stills/check.png --props public/task-props.json --gl=swiftshader --overwrite`,
    },
  }
}

function json(value) {
  return `${JSON.stringify(value, null, 2)}\n`
}

function digestOf(value) {
  return createHash('sha256').update(value).digest('hex')
}

/**
 * Write one video project around a generated narration and timeline.
 *
 * @param {object} options
 * @param {string} options.projectDir - where the project goes.
 * @param {string} options.depsDir - the shared `node_modules` to link to.
 * @param {object} options.props - the composition props, already assembled.
 * @param {Buffer} options.audio - the narration.
 * @param {string} options.audioExtension - `mp3` and friends.
 * @param {{ srt: string, cues: object[] }|null} options.subtitles
 * @param {object} options.draft - `{ title, script, visualBrief }`, written for the fish to read.
 * @returns {Promise<{ creativeFile: string, protected: Record<string,string>, props: object }>}
 */
export async function scaffoldProject({ projectDir, depsDir, props, audio, audioExtension, subtitles, draft }) {
  const srcDir = join(projectDir, 'src')
  const publicDir = join(projectDir, 'public')
  const inputsDir = join(projectDir, 'inputs')
  await Promise.all([srcDir, publicDir, inputsDir, join(projectDir, 'scripts'), join(projectDir, 'stills'), join(projectDir, 'skills', 'yuchi-video')]
    .map((directory) => mkdir(directory, { recursive: true, mode: 0o700 })))

  const link = join(projectDir, 'node_modules')
  if (!await exists(link)) await symlink(depsDir, link, process.platform === 'win32' ? 'junction' : 'dir')

  const audioFileName = `narration.${audioExtension}`
  const entry = entrySource()
  const root = rootSource()
  const types = typesSource()
  const shell = shellSource()
  const subtitlesSource = subtitleSource()
  const creative = placeholderSource(draft.title)
  const propsText = json(props)
  const preflight = await readFile(join(PACK_ROOT, 'preflight.mjs'), 'utf8')

  await Promise.all([
    writeFile(join(projectDir, 'package.json'), json(packageSource()), { encoding: 'utf8', mode: 0o600 }),
    writeFile(join(projectDir, 'tsconfig.json'), json({
      compilerOptions: { target: 'ES2020', module: 'ESNext', moduleResolution: 'Node', strict: true, skipLibCheck: true, jsx: 'react-jsx', noEmit: true },
      include: ['src'],
    }), { encoding: 'utf8', mode: 0o600 }),
    writeFile(join(srcDir, 'index.ts'), entry, { encoding: 'utf8', mode: 0o600 }),
    writeFile(join(srcDir, 'Root.tsx'), root, { encoding: 'utf8', mode: 0o600 }),
    writeFile(join(srcDir, 'types.ts'), types, { encoding: 'utf8', mode: 0o600 }),
    writeFile(join(srcDir, 'VideoShell.tsx'), shell, { encoding: 'utf8', mode: 0o600 }),
    writeFile(join(srcDir, 'DeterministicSrtSubtitles.tsx'), subtitlesSource, { encoding: 'utf8', mode: 0o600 }),
    writeFile(join(srcDir, CREATIVE_FILE.replace(/^src\//u, '')), creative, { encoding: 'utf8', mode: 0o600 }),
    writeFile(join(publicDir, 'task-props.json'), propsText, { encoding: 'utf8', mode: 0o600 }),
    writeFile(join(publicDir, audioFileName), audio, { mode: 0o600 }),
    writeFile(join(inputsDir, audioFileName), audio, { mode: 0o600 }),
    writeFile(join(inputsDir, 'draft.json'), json(draft), { encoding: 'utf8', mode: 0o600 }),
    writeFile(join(inputsDir, 'subtitles.srt'), subtitles?.srt || '', { encoding: 'utf8', mode: 0o600 }),
    writeFile(join(projectDir, 'scripts', 'preflight.mjs'), preflight, { encoding: 'utf8', mode: 0o600 }),
    copyFile(join(PACK_ROOT, SKILL_REL), join(projectDir, SKILL_REL)),
  ])

  const protectedFiles = {
    'src/index.ts': digestOf(entry),
    'src/Root.tsx': digestOf(root),
    'src/types.ts': digestOf(types),
    'src/VideoShell.tsx': digestOf(shell),
    'src/DeterministicSrtSubtitles.tsx': digestOf(subtitlesSource),
    'public/task-props.json': digestOf(propsText),
    'scripts/preflight.mjs': digestOf(preflight),
  }
  await writeFile(join(projectDir, 'preflight-manifest.json'), json({ protected: protectedFiles }), { encoding: 'utf8', mode: 0o600 })

  return { creativeFile: join(srcDir, 'CreativeVideo.tsx'), protected: protectedFiles, props }
}

/** The props a job's composition is rendered with. */
export function compositionProps({ title, script, durationSeconds, orientation, subtitleEnabled, subtitles, audioExtension }) {
  return {
    title: String(title || '未命名'),
    script: String(script || ''),
    durationSeconds: Math.max(MIN_VIDEO_SECONDS, Number(durationSeconds) || MIN_VIDEO_SECONDS),
    orientation: ORIENTATIONS.includes(orientation) ? orientation : DEFAULT_ORIENTATION,
    subtitleEnabled: Boolean(subtitleEnabled),
    subtitles: Array.isArray(subtitles) ? subtitles : [],
    audioFileName: `narration.${audioExtension}`,
  }
}

/* --------------------------------------------------------------- ffprobe */

/**
 * What ffprobe says a file is.
 *
 * `null` dimensions and a missing audio stream are facts, not errors: the
 * quality report is the thing that decides whether they are acceptable.
 */
export async function probe(kit, file) {
  let stdout = ''
  try {
    ({ stdout } = await execFileAsync(kit.ffprobe, [
      '-v', 'error', '-print_format', 'json', '-show_format', '-show_streams', file,
    ], { timeout: 60_000, maxBuffer: 8 * 1024 * 1024 }))
  } catch (error) {
    throw new MediaError(`量不出这个文件的参数：${error instanceof Error ? error.message.split('\n')[0] : 'ffprobe 出错了'}`, 'yuchi-video-probe')
  }
  let parsed = null
  try { parsed = JSON.parse(stdout) } catch { throw new MediaError('ffprobe 返回了看不懂的内容。', 'yuchi-video-probe') }
  const streams = Array.isArray(parsed?.streams) ? parsed.streams : []
  const video = streams.find((stream) => stream?.codec_type === 'video' && Number(stream?.disposition?.attached_pic || 0) !== 1) || null
  const audio = streams.find((stream) => stream?.codec_type === 'audio') || null
  const duration = Number(parsed?.format?.duration || video?.duration || audio?.duration || 0)
  return {
    durationSeconds: Number.isFinite(duration) && duration > 0 ? duration : null,
    width: Number.isSafeInteger(video?.width) ? video.width : null,
    height: Number.isSafeInteger(video?.height) ? video.height : null,
    fps: frameRate(video?.avg_frame_rate || video?.r_frame_rate),
    hasVideo: Boolean(video),
    hasAudio: Boolean(audio),
    videoCodec: typeof video?.codec_name === 'string' ? video.codec_name : null,
    audioCodec: typeof audio?.codec_name === 'string' ? audio.codec_name : null,
  }
}

function frameRate(value) {
  const parts = String(value || '').split('/').map(Number)
  if (parts.length === 2 && Number.isFinite(parts[0]) && Number.isFinite(parts[1]) && parts[1] !== 0) return parts[0] / parts[1]
  return Number.isFinite(parts[0]) && parts[0] > 0 ? parts[0] : null
}

/** How long the narration is; the composition is built to exactly this. */
export async function audioSeconds(kit, file) {
  const info = await probe(kit, file)
  if (!info.durationSeconds) throw new MediaError('量不出旁白有多长，这支片子没法定时长。', 'yuchi-video-probe')
  return info.durationSeconds
}

/* ---------------------------------------------------------------- render */

/**
 * Encoding settings that keep the file previewable.
 *
 * The ceiling is a byte budget, not a quality setting: a fixed bitrate makes a
 * 20-second clip look wasteful and a three-minute one look like a blur, and the
 * only thing either must satisfy is "the page can play it".
 * @param {number} durationSeconds
 */
export function encodingSettings(durationSeconds) {
  const duration = Math.max(MIN_VIDEO_SECONDS, Number(durationSeconds) || MIN_VIDEO_SECONDS)
  const totalBps = (RENDER_TARGET_BYTES * 8) / duration
  const videoBps = Math.max(MIN_VIDEO_BPS, Math.min(MAX_VIDEO_BPS, Math.floor(totalBps - RENDER_AUDIO_BPS - RENDER_OVERHEAD_BPS)))
  return {
    codec: 'h264',
    audioBitrate: `${Math.floor(RENDER_AUDIO_BPS / 1000)}k`,
    videoBitrate: `${Math.floor(videoBps / 1000)}k`,
  }
}

/** Optional local Chromium, for a machine that cannot download one. */
function browserArgs() {
  const executable = process.env.LWB_REMOTION_BROWSER_EXECUTABLE?.trim()
  return executable ? ['--browser-executable', executable] : []
}

/** A frame, at half scale, so a self-check costs seconds instead of minutes. */
export async function renderStill({ kit, projectDir, seconds, output }) {
  const frame = Math.max(0, Math.round(Number(seconds) * FPS))
  try {
    await execFileAsync(kit.cli, [
      'still', join('src', 'index.ts'), COMPOSITION_ID, output,
      '--props', join('public', 'task-props.json'),
      '--frame', String(frame), '--scale', '0.5', '--gl=swiftshader', '--overwrite',
      ...browserArgs(),
    ], { cwd: projectDir, timeout: 8 * 60_000, maxBuffer: 32 * 1024 * 1024 })
  } catch (error) {
    throw new MediaError(`这一帧渲不出来：${firstLine(error)}`, 'yuchi-video-still')
  }
  if (!await exists(join(projectDir, output))) throw new MediaError('渲染器没有生成这一帧。', 'yuchi-video-still')
  return join(projectDir, output)
}

/**
 * How long to let the encoder run, from how long the film is.
 *
 * A fixed ceiling and a duration limit are two numbers that can disagree, and
 * when they do a film that passed every gate fails at the last step with a
 * timeout nobody can act on. Encoding runs at roughly eight times realtime here;
 * twelve is the allowance, with a floor for a very short clip (browser launch,
 * bundling) and a ceiling so one runaway job cannot hold the queue all day.
 */
function renderTimeoutMs(durationSeconds) {
  const seconds = Math.max(1, Number(durationSeconds) || 1)
  return Math.min(90 * 60_000, Math.max(10 * 60_000, Math.ceil(seconds * 12_000)))
}

/**
 * The whole film.
 *
 * The output is written to a temporary name and renamed on success, so a
 * cancelled or crashed render never leaves a half-written MP4 where the page
 * expects a finished one.
 */
export async function renderVideo({ kit, projectDir, output, durationSeconds, onProgress, signal }) {
  signal?.throwIfAborted()
  const encoding = encodingSettings(durationSeconds)
  const temporary = `${output}.partial.mp4`
  const rendering = execFileAsync(kit.cli, [
    'render', join('src', 'index.ts'), COMPOSITION_ID, temporary,
    '--props', join('public', 'task-props.json'),
    '--gl=swiftshader', '--overwrite',
    '--codec', encoding.codec,
    '--audio-bitrate', encoding.audioBitrate,
    '--video-bitrate', encoding.videoBitrate,
    '--x264-preset', 'medium',
    ...browserArgs(),
  ], { cwd: projectDir, timeout: renderTimeoutMs(durationSeconds), maxBuffer: 32 * 1024 * 1024 })

  // Remotion reports progress on stderr as carriage-returned lines; the caller
  // only wants the last one, so the tail is throttled rather than streamed.
  let pending = ''
  let lastAt = 0
  let chain = Promise.resolve()
  const flush = () => {
    const text = pending.replace(/\x1b\[[0-9;]*[A-Za-z]/gu, '').trim()
    pending = ''
    if (text && onProgress) chain = chain.then(() => onProgress(text.slice(-400))).catch(() => {})
    lastAt = Date.now()
  }
  const observe = (chunk) => {
    pending += String(chunk)
    if (Date.now() - lastAt > 5_000) flush()
  }
  rendering.child?.stdout?.on('data', observe)
  rendering.child?.stderr?.on('data', observe)

  try {
    await rendering
  } catch (error) {
    await writeFile(join(projectDir, 'stills', 'render.log'), `${firstLine(error)}\n${String(error?.stderr || '').slice(-8_000)}`, 'utf8').catch(() => {})
    throw new MediaError(`渲染失败了：${firstLine(error)}`, 'yuchi-video-render')
  } finally {
    flush()
    await chain
  }
  signal?.throwIfAborted()
  if (!await exists(temporary)) throw new MediaError('渲染器跑完了，但没有生成视频文件。', 'yuchi-video-render')
  await mkdir(dirname(output), { recursive: true })
  await rename(temporary, output).catch(async () => {
    // Cross-device rename is the one case a plain rename cannot serve.
    await writeFile(output, await readFile(temporary))
    await unlink(temporary).catch(() => {})
  })
  return output
}

function firstLine(error) {
  const text = String(error?.stderr || error?.message || '渲染器没有说明原因').trim()
  return text.split('\n').filter(Boolean).slice(-1)[0].slice(0, 400) || '渲染器没有说明原因'
}

/* ------------------------------------------------------------------- qc */

/**
 * The deterministic half of "is this a usable film".
 *
 * Deliberately not a judgement: it does not care whether the picture is good.
 * It cares whether the file is 1080×1920 at 30 fps with a soundtrack that
 * matches the picture — the things an encoder either got right or did not, and
 * the things every platform will reject silently if they are wrong.
 *
 * @param {{ video: object, narrationSeconds?: number|null, subtitleEnabled: boolean, cueCount: number, orientation: string }} input
 */
export function buildTechnicalReport({ video, narrationSeconds = null, subtitleEnabled = true, cueCount = 0, orientation = DEFAULT_ORIENTATION }) {
  const issues = []
  const landscape = orientation === 'landscape'
  const expectedWidth = landscape ? 1920 : 1080
  const expectedHeight = landscape ? 1080 : 1920

  if (!video?.hasVideo) issues.push('文件里没有画面。')
  if (video?.width !== expectedWidth || video?.height !== expectedHeight) {
    issues.push(`画面必须是 ${expectedWidth}×${expectedHeight} ${landscape ? '横屏' : '竖屏'}，现在是 ${video?.width || '?'}×${video?.height || '?'}。`)
  }
  if (!video?.fps || Math.abs(video.fps - FPS) > 0.2) issues.push(`帧率必须是 ${FPS}fps，现在是 ${video?.fps ? video.fps.toFixed(2) : '?'}。`)
  if (!video?.hasAudio) issues.push('文件里没有声轨。')
  if (!video?.durationSeconds) issues.push('量不出时长。')
  if (video?.durationSeconds && narrationSeconds && Math.abs(video.durationSeconds - narrationSeconds) > 2) {
    issues.push(`成片 ${video.durationSeconds.toFixed(1)} 秒，旁白 ${narrationSeconds.toFixed(1)} 秒，差得太多。`)
  }
  if (subtitleEnabled && !cueCount) issues.push('开了字幕但一帧都没有。')

  return {
    passed: issues.length === 0,
    issues,
    video,
    subtitles: { enabled: subtitleEnabled, cueCount },
  }
}
