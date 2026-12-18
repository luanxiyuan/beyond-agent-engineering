import { describe, expect, it } from 'vitest'
import { parseViewState, reconcileView, serializeViewState } from '../../src/renderer/src/lib/viewState'

describe('view state persistence', () => {
  it('round trips', () => {
    const v = { projectId: 'p1', tab: 'workflow' as const, taskId: 't9' }
    expect(parseViewState(serializeViewState(v))).toEqual(v)
  })
  it('falls back on bad input', () => {
    expect(parseViewState(null)).toEqual({ tab: 'tasks' })
    expect(parseViewState('{nope')).toEqual({ tab: 'tasks' })
    expect(parseViewState('42')).toEqual({ tab: 'tasks' })
    expect(parseViewState('{"projectId":5,"tab":"x"}')).toEqual({ tab: 'tasks', projectId: undefined, taskId: undefined })
  })
  it('reconciles with the projects that exist', () => {
    expect(reconcileView({ projectId: 'gone', tab: 'workflow' }, ['a', 'b'])).toEqual({ tab: 'tasks', projectId: 'a' })
    expect(reconcileView({ projectId: 'b', tab: 'workflow', taskId: 't' }, ['a', 'b'])).toEqual({ projectId: 'b', tab: 'workflow', taskId: 't' })
    expect(reconcileView({ projectId: 'b', tab: 'workflow' }, [])).toEqual({ tab: 'tasks' })
  })
})
