import { describe, expect, it } from 'vitest'
import { AUTO_COLLAPSE_BELOW, SNAP_DISTANCE, initials, isCollapsed, parseChoice, shouldSnapToStrip } from '../../src/renderer/src/lib/sidebar'

describe('the sidebar strip', () => {
  it('reads the remembered choice', () => {
    expect(parseChoice('true')).toBe(true)
    expect(parseChoice('false')).toBe(false)
    expect(parseChoice(null)).toBeNull()
    expect(parseChoice('maybe')).toBeNull()
  })
  it('follows the choice, and without one the width of the window', () => {
    expect(isCollapsed(true, 2000)).toBe(true)
    expect(isCollapsed(false, 400)).toBe(false)
    expect(isCollapsed(null, AUTO_COLLAPSE_BELOW - 1)).toBe(true)
    expect(isCollapsed(null, AUTO_COLLAPSE_BELOW)).toBe(false)
  })
})

describe('dragging the edge into the strip', () => {
  it('only snaps when the edge is dragged well past the narrowest width', () => {
    expect(shouldSnapToStrip(200, 200)).toBe(false)
    expect(shouldSnapToStrip(200 - SNAP_DISTANCE, 200)).toBe(false)
    expect(shouldSnapToStrip(200 - SNAP_DISTANCE - 1, 200)).toBe(true)
    expect(shouldSnapToStrip(-30, 200)).toBe(true)
    expect(shouldSnapToStrip(Number.NaN, 200)).toBe(false)
  })
})

describe('initials', () => {
  it('takes the first letters of the first two words, or the first letter of one word', () => {
    expect(initials('Mobile app')).toBe('MA')
    expect(initials('web-client_v2')).toBe('WC')
    expect(initials('repo')).toBe('R')
    expect(initials('  hotfix ')).toBe('H')
  })
  it('works for other scripts and for empty names', () => {
    expect(initials('日本語 アプリ')).toBe('日ア')
    expect(initials('日本語')).toBe('日')
    expect(initials('')).toBe('?')
    expect(initials('---')).toBe('?')
  })
})
