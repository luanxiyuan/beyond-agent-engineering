// Read-only git helpers. The engine only observes the repo; the agents change it.
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import type { Repo } from '@shared/types'
import { run } from './util'

export interface GitSnapshot {
  head?: string
  /** path -> two-letter status from `git status --porcelain` */
  files: Map<string, string>
}

export async function snapshot(repo: string): Promise<GitSnapshot> {
  const head = await run('git', ['rev-parse', 'HEAD'], { cwd: repo })
  const st = await run('git', ['status', '--porcelain', '-uall'], { cwd: repo })
  const files = new Map<string, string>()
  for (const line of st.stdout.split('\n')) {
    if (line.length < 4) continue
    files.set(line.slice(3).trim().replace(/^"|"$/g, ''), line.slice(0, 2))
  }
  return { head: head.code === 0 ? head.stdout.trim() : undefined, files }
}

/** Files that are new or changed in status between two snapshots. */
export function changedBetween(before: GitSnapshot, after: GitSnapshot): string[] {
  const changed = new Set<string>()
  for (const [path, status] of after.files) if (before.files.get(path) !== status) changed.add(path)
  for (const path of before.files.keys()) if (!after.files.has(path)) changed.add(path)
  if (before.head && after.head && before.head !== after.head) changed.add(`(new commit ${after.head.slice(0, 8)})`)
  return [...changed].sort()
}

/** Snapshots of every repo of a workflow, by repo name. */
export async function snapshotAll(repos: Pick<Repo, 'name' | 'path'>[]): Promise<Map<string, GitSnapshot>> {
  return new Map(await Promise.all(repos.map(async (r) => [r.name, await snapshot(r.path)] as const)))
}

/**
 * Changed files across all repos. Files of the main repo (the first) are listed relative to it;
 * files of the other repos are written "<repo name>:<relative path>".
 */
export function changedAcross(before: Map<string, GitSnapshot>, after: Map<string, GitSnapshot>, repos: Pick<Repo, 'name'>[]): string[] {
  return repos.flatMap((r, i) => {
    const b = before.get(r.name)
    const a = after.get(r.name)
    if (!b || !a) return []
    return changedBetween(b, a).map((f) => (i === 0 || f.startsWith('(') ? f : `${r.name}:${f}`))
  })
}

/** True when a merge, rebase, cherry-pick or revert is in progress or files are unmerged. */
export async function isConflicted(repo: string): Promise<boolean> {
  const gitDir = (await run('git', ['rev-parse', '--git-dir'], { cwd: repo })).stdout.trim()
  if (gitDir) {
    const abs = gitDir.startsWith('/') ? gitDir : join(repo, gitDir)
    for (const marker of ['MERGE_HEAD', 'rebase-merge', 'rebase-apply', 'CHERRY_PICK_HEAD', 'REVERT_HEAD'])
      if (existsSync(join(abs, marker))) return true
  }
  const unmerged = await run('git', ['diff', '--name-only', '--diff-filter=U'], { cwd: repo })
  return unmerged.stdout.trim().length > 0
}

export async function isGitRepo(dir: string): Promise<boolean> {
  const r = await run('git', ['rev-parse', '--is-inside-work-tree'], { cwd: dir })
  return r.code === 0 && r.stdout.trim() === 'true'
}

export async function repoRoot(dir: string): Promise<string | null> {
  const r = await run('git', ['rev-parse', '--show-toplevel'], { cwd: dir })
  return r.code === 0 ? r.stdout.trim() : null
}
