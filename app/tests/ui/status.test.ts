import { describe, expect, it } from 'vitest'
import type { RunState, StepStatus, TaskStatus } from '@shared/types'
import { GATE_INFO, STEP_STATUS, TASK_STATUS, pendingTitle, runActions, taskLine } from '../../src/renderer/src/lib/status'

const run = (over: Partial<RunState>): RunState => ({
  taskId: 't',
  status: 'running',
  workflow: { version: 1, name: 'w', nodes: [] },
  steps: [],
  currentIndex: 0,
  loops: {},
  startedAt: '2026-01-01T00:00:00Z',
  updatedAt: '2026-01-01T00:00:00Z',
  ...over
})

describe('status labels', () => {
  it('has text and an icon for every status (never colour alone)', () => {
    const tasks: TaskStatus[] = ['not_started', 'queued', 'running', 'waiting', 'failed', 'stopped', 'interrupted', 'done']
    for (const s of tasks) {
      expect(TASK_STATUS[s].label.length).toBeGreaterThan(2)
      expect(TASK_STATUS[s].icon).toBeTruthy()
    }
    const steps: StepStatus[] = ['pending', 'running', 'waiting_input', 'waiting_review', 'done', 'failed', 'stopped', 'interrupted']
    for (const s of steps) expect(STEP_STATUS[s].label.length).toBeGreaterThan(2)
  })
  it('explains every gate mode in one line', () => {
    for (const g of Object.values(GATE_INFO)) expect(g.description.endsWith('.')).toBe(true)
  })
  it('describes where a task is', () => {
    expect(taskLine('running', 'Implement', 2, 5)).toBe('Running: Implement (step 3 of 5)')
    expect(taskLine('done')).toBe('All steps finished')
    expect(pendingTitle('loop_limit')).toBe('Loop limit reached')
  })
})

describe('runActions', () => {
  it('allows start only when there is no run and the repo exists', () => {
    expect(runActions(null).canStart).toBe(true)
    expect(runActions(null, true).canStart).toBe(false)
    expect(runActions(run({})).canStart).toBe(false)
  })
  it('allows stop while active', () => {
    expect(runActions(run({ status: 'running' })).canStop).toBe(true)
    expect(runActions(run({ status: 'waiting', pending: { kind: 'question', id: 'q', nodeId: 'a', attempt: 1, questions: [] } })).canStop).toBe(true)
    expect(runActions(run({ status: 'waiting', pending: { kind: 'review', nodeId: 'a', attempt: 1, reason: 'gate' } })).canStop).toBe(true)
    expect(runActions(run({ status: 'queued' })).canStop).toBe(true)
    expect(runActions(run({ status: 'done' })).canStop).toBe(false)
  })
  it('allows redoing an earlier step when the task is at rest, also while it waits for a review', () => {
    expect(runActions(run({ status: 'done' })).canRedo).toBe(true)
    expect(runActions(run({ status: 'stopped' })).canRedo).toBe(true)
    expect(runActions(run({ status: 'waiting', pending: { kind: 'review', nodeId: 'a', attempt: 1, reason: 'gate' } })).canRedo).toBe(true)
    expect(runActions(run({ status: 'waiting', pending: { kind: 'question', id: 'q', nodeId: 'a', attempt: 1, questions: [] } })).canRedo).toBe(false)
    expect(runActions(run({ status: 'running' })).canRedo).toBe(false)
    expect(runActions(run({ status: 'queued' })).canRedo).toBe(false)
    expect(runActions(run({ status: 'done' }), true).canRedo).toBe(false)
  })
  it('allows resume after stop or interruption', () => {
    expect(runActions(run({ status: 'stopped' })).canResume).toBe(true)
    expect(runActions(run({ status: 'interrupted' })).canResume).toBe(true)
    expect(runActions(run({ status: 'interrupted' }), true).canResume).toBe(false)
    expect(runActions(run({ status: 'running' })).canResume).toBe(false)
  })
  it('allows retry for a failed step only', () => {
    const err = { title: 't', reason: 'r', fix: 'f' }
    expect(runActions(run({ status: 'failed', pending: { kind: 'error', nodeId: 'a', attempt: 1, error: err } })).canRetry).toBe(true)
    expect(runActions(run({ status: 'failed' })).canRetry).toBe(false)
    expect(runActions(run({ status: 'done' })).canRetry).toBe(false)
  })
})

describe('runActions: run again', () => {
  it('is offered for finished runs only, and not when the repo is missing', () => {
    for (const status of ['done', 'failed', 'stopped', 'interrupted'] as const) expect(runActions(run({ status })).canRerun).toBe(true)
    for (const status of ['running', 'waiting', 'queued'] as const) expect(runActions(run({ status })).canRerun).toBe(false)
    expect(runActions(run({ status: 'done' }), true).canRerun).toBe(false)
    expect(runActions(null).canRerun).toBe(false)
  })
})
