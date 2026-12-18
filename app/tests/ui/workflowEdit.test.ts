import { describe, expect, it } from 'vitest'
import type { WorkflowDef } from '@shared/types'
import { validateWorkflowDef } from '@shared/workflow'
import {
  addNodeAt,
  availableRefs,
  deriveNodeId,
  issuesByNode,
  loopSpans,
  mergeIssues,
  moveNode,
  normalizeWorkflow,
  removeNodeAt,
  renameNodeId,
  sameWorkflow,
  updateNode
} from '../../src/renderer/src/lib/workflowEdit'

const wf = (): WorkflowDef => ({
  version: 1,
  name: 'Delivery',
  nodes: [
    { id: 'design', name: 'Design', prompt: 'Design {{task.input}}', gate: 'review', permissions: 'edit' },
    { id: 'code', name: 'Code', prompt: 'Implement {{ steps.design.output }}', inputs: ['steps.design.output'], gate: 'auto', permissions: 'edit_and_run' },
    {
      id: 'check',
      name: 'Check',
      prompt: 'Review',
      inputs: ['steps.code.output'],
      gate: 'auto_unless_blocked',
      permissions: 'read_only',
      checks: [{ kind: 'verdict_file' }],
      onFail: { goto: 'code', maxIterations: 3 }
    }
  ]
})

describe('adding, moving, removing', () => {
  it('inserts a node with the spec defaults (review, edit)', () => {
    const { def, id } = addNodeAt(wf(), 1, 'Plan')
    expect(def.nodes.map((n) => n.id)).toEqual(['design', 'plan', 'code', 'check'])
    expect(def.nodes[1]).toMatchObject({ id, gate: 'review', permissions: 'edit' })
  })
  it('makes unique ids', () => {
    const a = addNodeAt(wf(), 3, 'Code')
    expect(a.id).toBe('code-2')
  })
  it('moves nodes and ignores bad indexes', () => {
    const d = moveNode(wf(), 2, 0)
    expect(d.nodes.map((n) => n.id)).toEqual(['check', 'design', 'code'])
    expect(moveNode(wf(), 0, 5)).toEqual(wf())
  })
  it('removes a node and cleans loop-backs and inputs that pointed at it', () => {
    const { def, notes } = removeNodeAt(wf(), 1)
    expect(def.nodes.map((n) => n.id)).toEqual(['design', 'check'])
    expect(def.nodes[1].onFail).toBeUndefined()
    expect(def.nodes[1].inputs).toEqual([])
    expect(notes.length).toBe(2)
    expect(validateWorkflowDef(def).filter((i) => i.level === 'error')).toEqual([])
  })
  it('warns when a prompt still uses the removed step', () => {
    const { notes } = removeNodeAt(wf(), 0)
    expect(notes.some((n) => /prompt of "Code"/.test(n))).toBe(true)
  })
})

describe('renaming ids', () => {
  it('updates inputs, placeholders and loop-back targets', () => {
    const d = renameNodeId(wf(), 'code', 'implement')
    expect(d.nodes[1].id).toBe('implement')
    expect(d.nodes[2].inputs).toEqual(['steps.implement.output'])
    expect(d.nodes[2].onFail?.goto).toBe('implement')
    const d2 = renameNodeId(wf(), 'design', 'tech-design')
    expect(d2.nodes[1].prompt).toBe('Implement {{ steps.tech-design.output }}')
    expect(d2.nodes[1].inputs).toEqual(['steps.tech-design.output'])
    expect(validateWorkflowDef(d2).filter((i) => i.level === 'error')).toEqual([])
  })
  it('derives ids from names without clashing', () => {
    expect(deriveNodeId(wf(), 'design', 'Code')).toBe('code-2')
    expect(deriveNodeId(wf(), 'design', 'Tech design')).toBe('tech-design')
    expect(deriveNodeId(wf(), 'code', 'Code')).toBe('code')
  })
})

describe('references', () => {
  it('offers the task input and earlier outputs only', () => {
    expect(availableRefs(wf(), 0).map((r) => r.value)).toEqual(['task.input'])
    expect(availableRefs(wf(), 2).map((r) => r.value)).toEqual(['task.input', 'steps.design.output', 'steps.code.output'])
  })
})

describe('normalize and compare', () => {
  it('drops empty optional fields', () => {
    const d: WorkflowDef = {
      version: 1,
      name: ' X ',
      nodes: [{ id: 'a', name: ' A ', skill: ' ', prompt: 'p', model: '', inputs: [], checks: [{ kind: 'file_exists', path: ' ' }, { kind: 'command', command: 'ls', timeoutSec: NaN }], gate: 'review', permissions: 'edit' }]
    }
    const n = normalizeWorkflow(d)
    expect(n.name).toBe('X')
    expect(n.nodes[0]).toEqual({ id: 'a', name: 'A', prompt: 'p', gate: 'review', permissions: 'edit', checks: [{ kind: 'file_exists' }, { kind: 'command', command: 'ls' }] })
  })
  it('keeps the repo a command check runs in, and treats changing it as a real change', () => {
    const d: WorkflowDef = {
      version: 1,
      name: 'X',
      nodes: [{ id: 'a', name: 'A', prompt: 'p', checks: [{ kind: 'command', command: 'ls', repo: ' api ', timeoutSec: 5 }, { kind: 'command', command: 'ls', repo: ' ' }], gate: 'auto', permissions: 'edit' }]
    }
    expect(normalizeWorkflow(d).nodes[0].checks).toEqual([{ kind: 'command', command: 'ls', timeoutSec: 5, repo: 'api' }, { kind: 'command', command: 'ls' }])
    const other = JSON.parse(JSON.stringify(d)) as WorkflowDef
    other.nodes[0].checks![0] = { kind: 'command', command: 'ls', timeoutSec: 5 }
    expect(sameWorkflow(d, other)).toBe(false)
  })
  it('treats cosmetic differences as the same workflow', () => {
    const a = wf()
    const b = updateNode(wf(), 'design', { model: '', skill: '' })
    expect(sameWorkflow(a, b)).toBe(true)
    expect(sameWorkflow(a, updateNode(wf(), 'design', { model: 'x' }))).toBe(false)
    expect(sameWorkflow(null, null)).toBe(true)
    expect(sameWorkflow(a, null)).toBe(false)
  })
})

describe('issues', () => {
  it('groups issues per node and merges duplicates, errors first', () => {
    const local = [{ level: 'warning' as const, nodeId: 'a', message: 'w' }, { level: 'error' as const, nodeId: 'a', message: 'e' }]
    const remote = [{ level: 'error' as const, nodeId: 'a', message: 'e' }, { level: 'error' as const, message: 'global' }]
    const merged = mergeIssues(local, remote)
    expect(merged.map((i) => i.message)).toEqual(['e', 'global', 'w'])
    expect(issuesByNode(merged)).toEqual({ a: { errors: 1, warnings: 1 } })
  })
})

describe('loop spans', () => {
  it('finds loop-backs and puts overlapping ones in different lanes', () => {
    const d = wf()
    d.nodes.push({ id: 'last', name: 'Last', prompt: 'x', gate: 'auto_unless_blocked', permissions: 'edit', checks: [{ kind: 'file_exists' }], onFail: { goto: 'design', maxIterations: 2 } })
    const spans = loopSpans(d)
    expect(spans).toHaveLength(2)
    const inner = spans.find((s) => s.from === 2)
    const outer = spans.find((s) => s.from === 3)
    expect(inner).toMatchObject({ to: 1, max: 3, lane: 0 })
    expect(outer?.lane).toBe(1)
  })
  it('ignores forward or unknown targets', () => {
    const d = wf()
    d.nodes[0].onFail = { goto: 'check', maxIterations: 3 }
    d.nodes[1].onFail = { goto: 'nope', maxIterations: 3 }
    expect(loopSpans(d).map((s) => s.from)).toEqual([2])
  })
})
