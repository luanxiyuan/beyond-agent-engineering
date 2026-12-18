import { describe, expect, it } from 'vitest'
import { SIDEBAR, STEP_PANEL, STEP_RAIL, clampWidth, parseWidth } from '../../src/renderer/src/lib/panes'

describe.each([
  ['sidebar', SIDEBAR],
  ['step settings', STEP_PANEL],
  ['step list of a task', STEP_RAIL]
])('width of the %s', (_name, spec) => {
  it('stays between the smallest and the largest width', () => {
    expect(clampWidth(spec, 10)).toBe(spec.min)
    expect(clampWidth(spec, 5000)).toBe(spec.max)
    expect(clampWidth(spec, spec.min + 0.4)).toBe(spec.min)
  })
  it('falls back to the default for anything that is not a number', () => {
    expect(clampWidth(spec, Number.NaN)).toBe(spec.default)
    expect(parseWidth(spec, null)).toBe(spec.default)
    expect(parseWidth(spec, '')).toBe(spec.default)
    expect(parseWidth(spec, 'wide')).toBe(spec.default)
  })
  it('reads a remembered width and keeps it within the limits', () => {
    expect(parseWidth(spec, String(spec.min + 20))).toBe(spec.min + 20)
    expect(parseWidth(spec, '99999')).toBe(spec.max)
    expect(parseWidth(spec, '-5')).toBe(spec.min)
  })
  it('has a default that is inside its own limits', () => {
    expect(spec.default).toBeGreaterThanOrEqual(spec.min)
    expect(spec.default).toBeLessThanOrEqual(spec.max)
  })
})

describe('the panes are remembered separately', () => {
  it('use different storage keys', () => {
    expect(new Set([SIDEBAR.key, STEP_PANEL.key, STEP_RAIL.key]).size).toBe(3)
  })
})
