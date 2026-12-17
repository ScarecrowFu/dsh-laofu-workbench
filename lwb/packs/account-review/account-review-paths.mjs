import { mkdir, realpath } from 'node:fs/promises'
import { isAbsolute, join, relative, resolve, sep } from 'node:path'

/** The two roots a pack owns: the imported project and its own run state. */
export const PROJECT_DIR = 'project'
export const STATE_DIR = 'state'
export const RETAINED_DIR = 'retained'

export function assertWorkspacePath(workspacePath) {
  if (typeof workspacePath !== 'string' || !isAbsolute(workspacePath)) {
    throw new Error('账号复盘需要已加载的能力包专属工作区。')
  }
  return resolve(workspacePath)
}

export function projectRoot(workspacePath) {
  return join(assertWorkspacePath(workspacePath), PROJECT_DIR)
}

export function stateRoot(workspacePath) {
  return join(assertWorkspacePath(workspacePath), STATE_DIR)
}

/**
 * Resolve a path under one of the pack roots and refuse to leave it.
 *
 * The browser never supplies an absolute path: it supplies a report kind or a
 * relative name, and this is the only place that turns it into a filesystem
 * location. `resolve` normalizes `..` before the prefix check, so `../x` cannot
 * escape even though it is a legal relative path.
 */
export function childPath(root, ...parts) {
  const base = resolve(root)
  const target = resolve(base, ...parts)
  if (target !== base && !target.startsWith(`${base}${sep}`)) throw new Error('路径越界。')
  return target
}

export async function ensureWorkspace(workspacePath) {
  const project = projectRoot(workspacePath)
  const state = stateRoot(workspacePath)
  await Promise.all([
    mkdir(project, { recursive: true, mode: 0o700 }),
    mkdir(join(state, RETAINED_DIR), { recursive: true, mode: 0o700 }),
  ])
  return { project, state }
}

/** Resolve symlinks and make sure the result is still inside the root. */
export async function realPathInside(root, target) {
  const base = await realpath(root)
  const real = await realpath(target)
  if (real !== base && !real.startsWith(`${base}${sep}`)) throw new Error('路径越界。')
  return real
}

/** A path as it should be shown to the owner: relative to the pack workspace. */
export function displayPath(workspacePath, target) {
  const root = assertWorkspacePath(workspacePath)
  const rel = relative(root, target)
  return rel.startsWith('..') ? target : rel
}
