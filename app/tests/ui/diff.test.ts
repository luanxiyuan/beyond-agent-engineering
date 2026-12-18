import { describe, expect, it } from 'vitest'
import { diffLines, diffStats } from '../../src/renderer/src/lib/diff'

describe('diffLines', () => {
  it('marks identical text as all same', () => {
    const rows = diffLines('a\nb\nc', 'a\nb\nc')
    expect(rows.map((r) => r.kind)).toEqual(['same', 'same', 'same'])
  })
  it('pairs a replaced line as a change', () => {
    const rows = diffLines('a\nb\nc', 'a\nB\nc')
    expect(rows.map((r) => r.kind)).toEqual(['same', 'change', 'same'])
    expect(rows[1]).toMatchObject({ left: 'b', right: 'B', leftNo: 2, rightNo: 2 })
  })
  it('reports added and removed lines', () => {
    const rows = diffLines('a\nb', 'a\nb\nc\nd')
    expect(diffStats(rows)).toEqual({ added: 2, removed: 0, changed: 0 })
    const rows2 = diffLines('a\nb\nc', 'a')
    expect(diffStats(rows2)).toEqual({ added: 0, removed: 2, changed: 0 })
  })
  it('keeps line numbers in step on both sides', () => {
    const rows = diffLines('x\ny\nz', 'x\nq\ny\nz')
    const last = rows[rows.length - 1]
    expect(last).toMatchObject({ kind: 'same', left: 'z', right: 'z', leftNo: 3, rightNo: 4 })
  })
  it('handles empty sides', () => {
    expect(diffLines('', '')).toEqual([])
    expect(diffLines('', 'a').map((r) => r.kind)).toEqual(['add'])
    expect(diffLines('a', '').map((r) => r.kind)).toEqual(['del'])
  })
  it('does not blow up on very different large inputs', () => {
    const a = Array.from({ length: 3000 }, (_, i) => `a${i}`).join('\n')
    const b = Array.from({ length: 3000 }, (_, i) => `b${i}`).join('\n')
    const rows = diffLines(a, b)
    expect(rows.length).toBeGreaterThan(0)
  })
})
