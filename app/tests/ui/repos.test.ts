import { describe, expect, it } from 'vitest'
import type { Repo } from '@shared/types'
import { displayRepoPath, formatRepoRef, resolveRepoRef, splitRepoRef, uniqueRepoName } from '@shared/repos'

const repos: Repo[] = [
  { name: 'api', path: '/work/api' },
  { name: 'web', path: '/work/web' }
]

describe('uniqueRepoName', () => {
  it('uses the folder name, then numbers duplicates', () => {
    expect(uniqueRepoName('/work/api', [])).toBe('api')
    expect(uniqueRepoName('/other/api', ['api'])).toBe('api-2')
    expect(uniqueRepoName('/third/api/', ['api', 'api-2'])).toBe('api-3')
  })
  it('handles Windows paths and replaces characters that break references', () => {
    expect(uniqueRepoName('C:\\code\\shop-web\\', [])).toBe('shop-web')
    expect(uniqueRepoName('/work/we:ird', [])).toBe('we-ird')
    expect(uniqueRepoName('/', [])).toBe('repo')
  })
})

describe('splitRepoRef', () => {
  it('points an unprefixed reference at the main repo', () => {
    expect(splitRepoRef('skills/design', repos)).toEqual({ repo: repos[0], rel: 'skills/design' })
  })
  it('finds the repo named before the colon', () => {
    expect(splitRepoRef('web:skills/ui', repos)).toEqual({ repo: repos[1], rel: 'skills/ui' })
    expect(splitRepoRef('api:skills/x', repos)).toEqual({ repo: repos[0], rel: 'skills/x' })
  })
  it('rejects an unknown repo name but lets a drive letter through as a plain path', () => {
    expect(splitRepoRef('ghost:skills/x', repos)).toBeNull()
    expect(splitRepoRef('C:/skills/x', repos)).toEqual({ repo: repos[0], rel: 'C:/skills/x' })
  })
  it('has nothing to resolve against without repos or without a reference', () => {
    expect(splitRepoRef('a', [])).toBeNull()
    expect(splitRepoRef('', repos)).toBeNull()
  })
})

describe('formatRepoRef', () => {
  it('leaves the main repo unprefixed and prefixes the others', () => {
    expect(formatRepoRef(repos, 'api', 'src/a.ts')).toBe('src/a.ts')
    expect(formatRepoRef(repos, 'web', 'src/a.ts')).toBe('web:src/a.ts')
  })
})

describe('resolveRepoRef', () => {
  it('builds absolute paths, whatever repo the reference is in', () => {
    expect(resolveRepoRef(repos, 'src/a.ts')).toBe('/work/api/src/a.ts')
    expect(resolveRepoRef(repos, 'web:src/a.ts')).toBe('/work/web/src/a.ts')
  })
  it('passes absolute paths and unknown references through', () => {
    expect(resolveRepoRef(repos, '/tmp/x.md')).toBe('/tmp/x.md')
    expect(resolveRepoRef(repos, 'C:\\temp\\x.md')).toBe('C:\\temp\\x.md')
    expect(resolveRepoRef(repos, 'ghost:src/a.ts')).toBe('ghost:src/a.ts')
  })
  it('copes with a trailing slash on the repo path', () => {
    expect(resolveRepoRef([{ name: 'api', path: '/work/api/' }], 'src/a.ts')).toBe('/work/api/src/a.ts')
  })
})

describe('displayRepoPath', () => {
  it('shortens a path to its repo, with the repo name for the others', () => {
    expect(displayRepoPath(repos, '/work/api/src/a.ts')).toBe('src/a.ts')
    expect(displayRepoPath(repos, '/work/web/src/a.ts')).toBe('web:src/a.ts')
    expect(displayRepoPath(repos, '/work/web')).toBe('web:.')
  })
  it('does not mistake a sibling folder for the repo and leaves other paths alone', () => {
    expect(displayRepoPath(repos, '/work/api-tools/a.ts')).toBe('/work/api-tools/a.ts')
    expect(displayRepoPath(repos, '/tmp/task/output.md')).toBe('/tmp/task/output.md')
  })
  it('round-trips with resolveRepoRef', () => {
    for (const ref of ['src/a.ts', 'web:src/b.ts']) expect(displayRepoPath(repos, resolveRepoRef(repos, ref))).toBe(ref)
  })
})
