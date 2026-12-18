import { describe, expect, it } from 'vitest'
import {
  baseName,
  clockTime,
  defaultOutputFolder,
  dirName,
  errorText,
  formatCost,
  formatDuration,
  joinPath,
  plural,
  relativeTime,
  dateTime,
  timeWithAgo,
  shortPath
} from '../../src/renderer/src/lib/format'

describe('errorText', () => {
  it('strips the Electron IPC prefix', () => {
    expect(errorText(new Error("Error invoking remote method 'projects:add': Error: This folder is not a git repo."))).toBe('This folder is not a git repo.')
  })
  it('handles non errors', () => {
    expect(errorText('plain')).toBe('plain')
    expect(errorText(undefined)).toBe('Something went wrong.')
    expect(errorText(new Error(''))).toBe('Something went wrong.')
  })
})

describe('paths', () => {
  it('splits and joins', () => {
    expect(baseName('/a/b/c/')).toBe('c')
    expect(dirName('/a/b/c')).toBe('/a/b')
    expect(dirName('/a')).toBe('/')
    expect(joinPath('/a/b/', '/c/', 'd.md')).toBe('/a/b/c/d.md')
  })
  it('proposes the default output folder next to the repo', () => {
    expect(defaultOutputFolder('/Users/me/code/shop')).toBe('/Users/me/code/shop-flow-output')
  })
  it('shortens long paths', () => {
    expect(shortPath('/Users/me/code/shop')).toBe('~/code/shop')
    const s = shortPath('/very/long/path/to/some/deeply/nested/project/folder/name', 30)
    expect(s.startsWith('.../')).toBe(true)
    expect(s.length).toBeLessThanOrEqual(34)
  })
})

describe('time and numbers', () => {
  const now = Date.parse('2026-01-10T12:00:00Z')
  it('formats relative time', () => {
    expect(relativeTime('2026-01-10T11:59:50Z', now)).toBe('just now')
    expect(relativeTime('2026-01-10T11:50:00Z', now)).toBe('10 min ago')
    expect(relativeTime('2026-01-10T09:00:00Z', now)).toBe('3 h ago')
    expect(relativeTime('2026-01-08T12:00:00Z', now)).toBe('2 d ago')
    expect(relativeTime('garbage', now)).toBe('')
  })
  it('formats durations, cost and plurals', () => {
    expect(formatDuration(4000)).toBe('4s')
    expect(formatDuration(125000)).toBe('2m 05s')
    expect(formatDuration(3_700_000)).toBe('1h 01m')
    expect(formatCost(0.004)).toBe('<$0.01')
    expect(formatCost(1.234)).toBe('$1.23')
    expect(formatCost(undefined)).toBe('')
    expect(plural(1, 'step')).toBe('1 step')
    expect(plural(2, 'step')).toBe('2 steps')
    expect(clockTime('nope')).toBe('')
  })
})

describe('dateTime and timeWithAgo', () => {
  const local = (y: number, mo: number, d: number, h: number, mi: number) => new Date(y, mo - 1, d, h, mi, 30).toISOString()
  it('writes the local date and time', () => {
    expect(dateTime(local(2026, 12, 11, 14, 32))).toBe('2026-12-11 14:32')
    expect(dateTime(local(2026, 1, 2, 3, 4))).toBe('2026-01-02 03:04')
    expect(dateTime('not a date')).toBe('')
  })
  it('puts the time since then after it', () => {
    const iso = local(2026, 12, 8, 14, 32)
    const now = new Date(2026, 11, 10, 14, 32).getTime()
    expect(timeWithAgo(iso, now)).toBe('2026-12-08 14:32 · 2 d ago')
    expect(timeWithAgo(local(2026, 12, 10, 14, 0), now)).toBe('2026-12-10 14:00 · 32 min ago')
    expect(timeWithAgo(local(2026, 12, 10, 14, 32), now)).toBe('2026-12-10 14:32 · just now')
  })
  it('shows only the date and time when it is more than a month ago, since "ago" would repeat the date', () => {
    const now = new Date(2026, 11, 10).getTime()
    expect(timeWithAgo(local(2026, 9, 1, 9, 5), now)).toBe('2026-09-01 09:05')
  })
  it('can leave the year out', () => {
    const now = new Date(2026, 11, 10, 14, 32).getTime()
    expect(dateTime(local(2026, 12, 11, 14, 32), false)).toBe('12-11 14:32')
    expect(timeWithAgo(local(2026, 12, 8, 14, 32), now, false)).toBe('12-08 14:32 · 2 d ago')
    expect(timeWithAgo(local(2026, 9, 1, 9, 5), now, false)).toBe('09-01 09:05')
  })
  it('is empty for a time that cannot be read', () => {
    expect(timeWithAgo('x')).toBe('')
  })
})
