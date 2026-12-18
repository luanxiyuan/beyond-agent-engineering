// Pure helpers for workflows that work in more than one repo. No Node imports: the renderer uses them too.
// The first repo is the main one. Anything that points into it needs no prefix; anything in another repo
// is written "<repo name>:<path>" (for example a skill "backend:skills/api-design").
import type { Repo } from './types'

const norm = (p: string) => p.replace(/\\/g, '/').replace(/\/+$/, '')
const isAbs = (p: string) => p.startsWith('/') || /^[A-Za-z]:[\\/]/.test(p)
const join = (base: string, rel: string) => `${norm(base)}/${rel.replace(/^\/+/, '')}`

/** A repo name that is not taken yet: the folder name, then "-2", "-3"... Colons and slashes are not allowed in names. */
export function uniqueRepoName(path: string, taken: string[]): string {
  const base = norm(path).split('/').pop()?.replace(/[:/\\]+/g, '-') || 'repo'
  let name = base
  for (let n = 2; taken.includes(name); n++) name = `${base}-${n}`
  return name
}

/** Splits "<repo name>:<path>". A reference without a known repo prefix points into the main repo. */
export function splitRepoRef(ref: string, repos: Repo[]): { repo: Repo; rel: string } | null {
  const main = repos[0]
  if (!main || !ref) return null
  const m = /^([^:/\\]+):(.+)$/.exec(ref)
  if (m) {
    const repo = repos.find((r) => r.name === m[1])
    // "C:/x" is a drive letter, not a repo.
    if (repo) return { repo, rel: m[2] }
    if (m[1].length > 1) return null
  }
  return { repo: main, rel: ref }
}

/** The reference text for a path inside a repo: no prefix for the main repo. */
export function formatRepoRef(repos: Repo[], repoName: string, rel: string): string {
  return repos[0]?.name === repoName ? rel : `${repoName}:${rel}`
}

/** The absolute path a reference or a changed file entry points to. Absolute paths pass through. */
export function resolveRepoRef(repos: Repo[], ref: string): string {
  if (isAbs(ref)) return ref
  const hit = splitRepoRef(ref, repos)
  return hit ? join(hit.repo.path, hit.rel) : ref
}

/** Shows an absolute path the short way: relative to its repo, with the repo name when it is not the main repo. */
export function displayRepoPath(repos: Repo[], abs: string): string {
  const p = norm(abs)
  for (const [i, r] of repos.entries()) {
    const root = norm(r.path)
    if (p === root) return i === 0 ? '.' : `${r.name}:.`
    if (p.startsWith(root + '/')) {
      const rel = p.slice(root.length + 1)
      return i === 0 ? rel : `${r.name}:${rel}`
    }
  }
  return abs
}

/**
 * True for a skill that is a folder anywhere on this computer ("/Users/me/skills/x", "C:\skills\x", or "~/skills/x"
 * for a folder under the home folder) instead of a path inside one of the repos.
 */
export function isExternalSkill(skill: string): boolean {
  return /^(~[\\/]|\/|[A-Za-z]:[\\/]|\\\\)/.test(skill.trim())
}
