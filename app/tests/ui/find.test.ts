import { describe, expect, it } from 'vitest'
import { MAX_MATCHES, findAll, findLabel, stepIndex } from '../../src/renderer/src/lib/find'

describe('findAll', () => {
  it('finds every match, ignoring case', () => {
    expect(findAll('Result: result, RESULT', 'result')).toEqual([0, 8, 16])
  })
  it('does not overlap matches', () => {
    expect(findAll('aaaa', 'aa')).toEqual([0, 2])
  })
  it('finds nothing for an empty search, a missing word or a word longer than the text', () => {
    expect(findAll('some text', '')).toEqual([])
    expect(findAll('some text', 'other')).toEqual([])
    expect(findAll('ab', 'abc')).toEqual([])
  })
  it('keeps offsets right for text whose lower case has another length', () => {
    const text = 'İstanbul and Istanbul'
    for (const at of findAll(text, 'stanbul')) expect(text.slice(at, at + 7).toLowerCase()).toBe('stanbul')
  })
  it('stops at a limit', () => {
    expect(findAll('a'.repeat(MAX_MATCHES * 3), 'a')).toHaveLength(MAX_MATCHES)
  })
})

describe('stepIndex', () => {
  it('moves and wraps around', () => {
    expect(stepIndex(0, 3, 1)).toBe(1)
    expect(stepIndex(2, 3, 1)).toBe(0)
    expect(stepIndex(0, 3, -1)).toBe(2)
    expect(stepIndex(0, 0, 1)).toBe(0)
  })
})

describe('findLabel', () => {
  it('says where the user is', () => {
    expect(findLabel('', 0, 0)).toBe('')
    expect(findLabel('x', 0, 0)).toBe('No results')
    expect(findLabel('x', 12, 2)).toBe('3 of 12')
  })
})
