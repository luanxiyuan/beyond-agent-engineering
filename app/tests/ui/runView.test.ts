import { describe, expect, it } from 'vitest'
import type { RunEvent, RunState } from '@shared/types'
import { applyEvents, checkSummary, currentTarget, emptyStream, itemsFor, loopLabel } from '../../src/renderer/src/lib/runView'

let seq = 0
const ev = (e: Record<string, unknown>, scope: { nodeId?: string; attempt?: number } = { nodeId: 'a', attempt: 1 }): RunEvent =>
  ({ seq: ++seq, ts: '2026-01-01T00:00:00Z', ...scope, ...e }) as RunEvent
const agent = (event: Record<string, unknown>, scope?: { nodeId?: string; attempt?: number }) => ev({ type: 'agent', event }, scope)

describe('applyEvents', () => {
  it('merges consecutive text chunks of the same attempt', () => {
    seq = 0
    const s = applyEvents(emptyStream, [agent({ type: 'text', text: 'Hel' }), agent({ type: 'text', text: 'lo' }), agent({ type: 'reasoning', text: 'hmm' })])
    expect(s.items.map((i) => i.kind)).toEqual(['text', 'reasoning'])
    expect(s.items[0].kind === 'text' && s.items[0].text).toBe('Hello')
  })
  it('does not merge text across attempts', () => {
    seq = 0
    const s = applyEvents(emptyStream, [agent({ type: 'text', text: 'a' }, { nodeId: 'a', attempt: 1 }), agent({ type: 'text', text: 'b' }, { nodeId: 'a', attempt: 2 })])
    expect(s.items).toHaveLength(2)
  })
  it('pairs a tool result with its call', () => {
    seq = 0
    const s = applyEvents(emptyStream, [
      agent({ type: 'tool_call', id: 't1', name: 'Read', summary: 'Read a.ts' }),
      agent({ type: 'text', text: 'between' }),
      agent({ type: 'tool_result', id: 't1', ok: false, summary: 'not found' })
    ])
    expect(s.items).toHaveLength(2)
    const tool = s.items[0]
    expect(tool.kind === 'tool' && tool.result).toEqual({ ok: false, summary: 'not found' })
  })
  it('attaches answers and permission decisions to their cards', () => {
    seq = 0
    const s = applyEvents(emptyStream, [
      ev({ type: 'question', id: 'q1', questions: [{ key: 'k', question: 'Which?' }] }),
      ev({ type: 'permission', id: 'p1', request: { tool: 'Bash', summary: 'Run: ls' } }),
      ev({ type: 'answer', id: 'q1', answers: { k: 'v2' } }),
      ev({ type: 'permission_decision', id: 'p1', allow: false })
    ])
    expect(s.items).toHaveLength(2)
    expect(s.items[0].kind === 'question' && s.items[0].answers).toEqual({ k: 'v2' })
    expect(s.items[1].kind === 'permission' && s.items[1].allowed).toBe(false)
  })
  it('ignores events it has already seen and is incremental', () => {
    seq = 0
    const first = [agent({ type: 'notice', text: 'one' }), agent({ type: 'notice', text: 'two' })]
    const s1 = applyEvents(emptyStream, first)
    const s2 = applyEvents(s1, first)
    expect(s2).toBe(s1)
    const s3 = applyEvents(s1, [...first, agent({ type: 'notice', text: 'three' })])
    expect(s3.items).toHaveLength(3)
    expect(s3.lastSeq).toBe(3)
  })
  it('does not mutate the previous state', () => {
    seq = 0
    const s1 = applyEvents(emptyStream, [agent({ type: 'text', text: 'a' })])
    const before = JSON.stringify(s1)
    applyEvents(s1, [agent({ type: 'text', text: 'b' })])
    expect(JSON.stringify(s1)).toBe(before)
  })
  it('orders out of order batches by seq', () => {
    seq = 0
    const a = agent({ type: 'notice', text: 'first' })
    const b = agent({ type: 'notice', text: 'second' })
    const s = applyEvents(emptyStream, [b, a])
    expect(s.items.map((i) => (i.kind === 'notice' ? i.text : ''))).toEqual(['first', 'second'])
  })
  it('keeps checks, loops, files, errors and run messages as items', () => {
    seq = 0
    const s = applyEvents(emptyStream, [
      ev({ type: 'run', message: 'Started' }, {}),
      agent({ type: 'file_written', path: '/x/out.md' }),
      ev({ type: 'check', results: [{ check: { kind: 'file_exists' }, passed: true, message: 'ok' }] }),
      ev({ type: 'loop', from: 'b', to: 'a', iteration: 1, max: 3 }),
      ev({ type: 'error', error: { title: 't', reason: 'r', fix: 'f' } }),
      agent({ type: 'usage', costUsd: 0.1 }),
      agent({ type: 'session', id: 's' })
    ])
    expect(s.items.map((i) => i.kind)).toEqual(['run', 'file', 'check', 'loop', 'error'])
  })
  it('handles thousands of events quickly', () => {
    seq = 0
    const events = Array.from({ length: 20000 }, (_, i) => agent({ type: 'tool_call', id: `c${i}`, name: 'Read', summary: `file ${i}` }))
    const t = Date.now()
    const s = applyEvents(emptyStream, events)
    expect(s.items).toHaveLength(20000)
    expect(Date.now() - t).toBeLessThan(2000)
  })
})

describe('itemsFor', () => {
  it('filters by node and attempt', () => {
    seq = 0
    const s = applyEvents(emptyStream, [
      agent({ type: 'notice', text: 'a1' }, { nodeId: 'a', attempt: 1 }),
      agent({ type: 'notice', text: 'a2' }, { nodeId: 'a', attempt: 2 }),
      agent({ type: 'notice', text: 'b1' }, { nodeId: 'b', attempt: 1 }),
      ev({ type: 'run', message: 'run' }, {})
    ])
    expect(itemsFor(s, { nodeId: 'a', attempt: 2 })).toHaveLength(1)
    expect(itemsFor(s, { nodeId: 'a' })).toHaveLength(2)
    expect(itemsFor(s, {})).toHaveLength(1)
  })
})

describe('run helpers', () => {
  const base: RunState = {
    taskId: 't',
    status: 'running',
    workflow: {
      version: 1,
      name: 'w',
      nodes: [
        { id: 'code', name: 'Code', gate: 'auto', permissions: 'edit' },
        { id: 'review', name: 'Review', gate: 'auto_unless_blocked', permissions: 'read_only', onFail: { goto: 'code', maxIterations: 3 } }
      ]
    },
    steps: [
      { nodeId: 'code', status: 'done', attempts: [{ n: 1, status: 'done', agent: 'claude', startedAt: '', dir: '/d' }, { n: 2, status: 'done', agent: 'claude', startedAt: '', dir: '/d' }] },
      { nodeId: 'review', status: 'running', attempts: [] }
    ],
    currentIndex: 1,
    loops: { review: 1 },
    startedAt: '',
    updatedAt: ''
  }
  it('follows the pending interaction, else the current step', () => {
    expect(currentTarget(base)).toEqual({ nodeId: 'review', attempt: 1 })
    expect(currentTarget({ ...base, currentIndex: 0 })).toEqual({ nodeId: 'code', attempt: 2 })
    expect(currentTarget({ ...base, pending: { kind: 'review', nodeId: 'code', attempt: 2, reason: 'gate' } })).toEqual({ nodeId: 'code', attempt: 2 })
  })
  it('labels loops', () => {
    expect(loopLabel(base, 'review')).toBe('loop 1 of 3')
    expect(loopLabel({ ...base, loops: {} }, 'review')).toBeNull()
    expect(loopLabel(base, 'code')).toBeNull()
  })
  it('summarises checks', () => {
    expect(checkSummary(undefined)).toEqual({ passed: 0, failed: 0 })
    expect(
      checkSummary([
        { check: { kind: 'file_exists' }, passed: true, message: '' },
        { check: { kind: 'file_exists' }, passed: false, message: '' }
      ])
    ).toEqual({ passed: 1, failed: 1 })
  })
})
