import { describe, expect, it } from 'vitest'
import {
  categoryNames,
  flatten,
  groupProjects,
  moveCategory,
  moveCategoryBy,
  moveWithinCategory,
  moveWorkflow,
  positionOf,
  renameCategory,
  visibleGroups
} from '../../src/renderer/src/lib/layout'

type P = { id: string; category?: string }
const p = (id: string, category?: string): P => ({ id, category })

/** Compact view of a placement: "- a b | Backend: c d | Docs: e" ("-" is the section without a category). */
const show = (placed: { id: string; category?: string }[]) => {
  const groups = groupProjects(placed)
  return groups
    .filter((g) => g.items.length || !g.category)
    .map((g) => `${g.category ?? '-'}${g.category ? ':' : ''} ${g.items.map((x) => x.id).join(' ')}`.trim())
    .join(' | ')
}

const list = [p('a'), p('b', 'Backend'), p('c', 'Docs'), p('d', 'Backend'), p('e'), p('f', 'Docs')]

describe('groupProjects', () => {
  it('lists the workflows without a category first, then the categories in the order of their first workflow', () => {
    expect(groupProjects(list).map((g) => [g.category, g.items.map((x) => x.id)])).toEqual([
      [undefined, ['a', 'e']],
      ['Backend', ['b', 'd']],
      ['Docs', ['c', 'f']]
    ])
  })
  it('always has the no-category group, even when empty, and empty input is fine', () => {
    expect(groupProjects([])).toEqual([{ items: [] }])
    expect(groupProjects([p('a', 'X')]).map((g) => g.category)).toEqual([undefined, 'X'])
  })
  it('keeps the order inside a category as listed', () => {
    expect(groupProjects([p('z', 'X'), p('y', 'X'), p('x', 'X')])[1].items.map((i) => i.id)).toEqual(['z', 'y', 'x'])
  })
})

describe('flatten and categoryNames', () => {
  it('writes the category on each item and leaves it out for none', () => {
    expect(flatten(groupProjects(list))).toEqual([
      { id: 'a' },
      { id: 'e' },
      { id: 'b', category: 'Backend' },
      { id: 'd', category: 'Backend' },
      { id: 'c', category: 'Docs' },
      { id: 'f', category: 'Docs' }
    ])
  })
  it('names the categories in display order', () => {
    expect(categoryNames(list)).toEqual(['Backend', 'Docs'])
    expect(categoryNames([p('a')])).toEqual([])
  })
})

describe('moveWorkflow', () => {
  it('drops before or after another workflow and takes its category', () => {
    expect(show(moveWorkflow(list, 'a', { beforeId: 'd' }))).toBe('- e | Backend: b a d | Docs: c f')
    expect(show(moveWorkflow(list, 'a', { afterId: 'd' }))).toBe('- e | Backend: b d a | Docs: c f')
    expect(show(moveWorkflow(list, 'f', { beforeId: 'a' }))).toBe('- f a e | Backend: b d | Docs: c')
  })
  it('reorders inside one section', () => {
    expect(show(moveWorkflow(list, 'e', { beforeId: 'a' }))).toBe('- e a | Backend: b d | Docs: c f')
    expect(show(moveWorkflow(list, 'a', { afterId: 'e' }))).toBe('- e a | Backend: b d | Docs: c f')
  })
  it('drops on a section header: the top of that section', () => {
    expect(show(moveWorkflow(list, 'f', { top: true, category: 'Backend' }))).toBe('- a e | Backend: f b d | Docs: c')
    expect(show(moveWorkflow(list, 'b', { top: true }))).toBe('- b a e | Backend: d | Docs: c f')
  })
  it('a section that loses its last workflow disappears', () => {
    expect(show(moveWorkflow([p('a'), p('b', 'X')], 'b', { top: true }))).toBe('- b a')
  })
  it('a category that does not exist yet is created at the end', () => {
    expect(show(moveWorkflow(list, 'a', { top: true, category: 'New' }))).toBe('- e | Backend: b d | Docs: c f | New: a')
  })
  it('dropping on itself, or on something unknown, changes nothing', () => {
    const same = show(list)
    expect(show(moveWorkflow(list, 'a', { beforeId: 'a' }))).toBe(same)
    expect(show(moveWorkflow(list, 'a', { beforeId: 'nope' }))).toBe(same)
    expect(show(moveWorkflow(list, 'nope', { beforeId: 'a' }))).toBe(same)
    expect(show(moveWorkflow(list, 'a', {}))).toBe(same)
  })
  it('always returns every workflow once', () => {
    const out = moveWorkflow(list, 'c', { afterId: 'e' })
    expect(out.map((x) => x.id).sort()).toEqual(['a', 'b', 'c', 'd', 'e', 'f'])
  })
})

describe('moveCategory', () => {
  it('moves a whole section before another one', () => {
    expect(show(moveCategory(list, 'Docs', 'Backend'))).toBe('- a e | Docs: c f | Backend: b d')
  })
  it('moves to the end when no target is given', () => {
    expect(show(moveCategory(list, 'Backend'))).toBe('- a e | Docs: c f | Backend: b d')
  })
  it('never goes above "no category" and ignores unknown names', () => {
    const same = show(list)
    expect(show(moveCategory(list, 'Backend', undefined))).not.toBe(same)
    expect(show(moveCategory(list, 'Nope', 'Backend'))).toBe(same)
    expect(show(moveCategory(list, 'Docs', 'Nope'))).toBe(same)
    expect(show(moveCategory(list, 'Docs', 'Docs'))).toBe(same)
  })
  it('steps one place up or down, and stops at the ends', () => {
    expect(show(moveCategoryBy(list, 'Docs', -1))).toBe('- a e | Docs: c f | Backend: b d')
    expect(show(moveCategoryBy(list, 'Backend', 1))).toBe('- a e | Docs: c f | Backend: b d')
    expect(show(moveCategoryBy(list, 'Backend', -1))).toBe(show(list))
    expect(show(moveCategoryBy(list, 'Docs', 1))).toBe(show(list))
  })
})

describe('moveWithinCategory', () => {
  it('swaps with the neighbour in its own section', () => {
    expect(show(moveWithinCategory(list, 'd', -1))).toBe('- a e | Backend: d b | Docs: c f')
    expect(show(moveWithinCategory(list, 'a', 1))).toBe('- e a | Backend: b d | Docs: c f')
  })
  it('does nothing at the ends or for an unknown workflow', () => {
    const same = show(list)
    expect(show(moveWithinCategory(list, 'b', -1))).toBe(same)
    expect(show(moveWithinCategory(list, 'f', 1))).toBe(same)
    expect(show(moveWithinCategory(list, 'nope', 1))).toBe(same)
  })
})

describe('renameCategory', () => {
  it('renames it for all its workflows', () => {
    expect(show(renameCategory(list, 'Backend', 'Services'))).toBe('- a e | Services: b d | Docs: c f')
  })
  it('an empty name removes the category: the workflows go to "no category"', () => {
    expect(show(renameCategory(list, 'Backend', '  '))).toBe('- a b d e | Docs: c f')
  })
  it('a name that matches another category, ignoring case, merges into it with that spelling', () => {
    expect(show(renameCategory(list, 'Backend', 'docs'))).toBe('- a e | Docs: b c d f')
  })
  it('keeps the spelling when only the case changes', () => {
    expect(show(renameCategory(list, 'Backend', 'BACKEND'))).toBe('- a e | BACKEND: b d | Docs: c f')
  })
  it('an unknown category changes nothing', () => {
    expect(show(renameCategory(list, 'Nope', 'X'))).toBe(show(list))
  })
})

describe('positionOf', () => {
  it('says where a workflow stands in its section', () => {
    expect(positionOf(list, 'd')).toEqual({ index: 2, count: 2, category: 'Backend' })
    expect(positionOf(list, 'a')).toEqual({ index: 1, count: 2, category: undefined })
    expect(positionOf(list, 'nope')).toBeNull()
  })
})

describe('visibleGroups', () => {
  const ids = (g: { category?: string; items: P[] }[]) => g.map((x) => x.category ?? '-')

  it('hides the "no category" group when nothing is in it', () => {
    expect(ids(visibleGroups(groupProjects([p('a', 'Backend'), p('b', 'Docs')])))).toEqual(['Backend', 'Docs'])
  })

  it('shows it when it has workflows, and when nothing has a category', () => {
    expect(ids(visibleGroups(groupProjects([p('a'), p('b', 'Backend')])))).toEqual(['-', 'Backend'])
    expect(ids(visibleGroups(groupProjects([p('a')])))).toEqual(['-'])
  })
})
