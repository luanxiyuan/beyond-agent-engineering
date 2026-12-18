// Pure editing operations for the workflow editor. Every function returns a new WorkflowDef.

import type { Check, NodeDef, ValidationIssue, WorkflowDef } from '@shared/types'
import { DEFAULT_MAX_ITERATIONS, newNode, uniqueNodeId } from '@shared/workflow'

export function addNodeAt(def: WorkflowDef, index: number, name = 'New step'): { def: WorkflowDef; id: string } {
  const node = newNode(def.nodes, name)
  const at = Math.max(0, Math.min(index, def.nodes.length))
  const nodes = [...def.nodes.slice(0, at), node, ...def.nodes.slice(at)]
  return { def: { ...def, nodes }, id: node.id }
}

export function updateNode(def: WorkflowDef, id: string, patch: Partial<NodeDef>): WorkflowDef {
  return { ...def, nodes: def.nodes.map((n) => (n.id === id ? { ...n, ...patch } : n)) }
}

export function moveNode(def: WorkflowDef, from: number, to: number): WorkflowDef {
  if (from === to || from < 0 || to < 0 || from >= def.nodes.length || to >= def.nodes.length) return def
  const nodes = def.nodes.slice()
  const [n] = nodes.splice(from, 1)
  nodes.splice(to, 0, n)
  return { ...def, nodes }
}

const stepRef = (id: string) => `steps.${id}.output`

/** Removes a node and cleans what pointed at it. `notes` tells the user what else changed. */
export function removeNodeAt(def: WorkflowDef, index: number): { def: WorkflowDef; notes: string[] } {
  const target = def.nodes[index]
  if (!target) return { def, notes: [] }
  const notes: string[] = []
  const nodes = def.nodes
    .filter((_, i) => i !== index)
    .map((n) => {
      let next = n
      if (n.onFail?.goto === target.id) {
        const { onFail: _drop, ...rest } = next
        next = rest
        notes.push(`"${n.name}" no longer loops back, because "${target.name}" was removed.`)
      }
      if (n.inputs?.some((r) => r.replace(/^\{\{\s*|\s*\}\}$/g, '') === stepRef(target.id))) {
        next = { ...next, inputs: n.inputs.filter((r) => r.replace(/^\{\{\s*|\s*\}\}$/g, '') !== stepRef(target.id)) }
        notes.push(`"${n.name}" no longer lists the output of "${target.name}" as an input.`)
      }
      if (n.prompt && new RegExp(`\\{\\{\\s*${stepRef(target.id).replace(/\./g, '\\.')}\\s*\\}\\}`).test(n.prompt)) {
        notes.push(`The prompt of "${n.name}" still uses the output of "${target.name}". Edit it.`)
      }
      return next
    })
  return { def: { ...def, nodes }, notes }
}

/** Changes a node id and every reference to it. */
export function renameNodeId(def: WorkflowDef, oldId: string, newId: string): WorkflowDef {
  if (oldId === newId) return def
  const phText = new RegExp(`\\{\\{(\\s*)steps\\.${oldId.replace(/[^a-z0-9-]/g, '')}\\.output(\\s*)\\}\\}`, 'g')
  return {
    ...def,
    nodes: def.nodes.map((n) => {
      const next: NodeDef = { ...n }
      if (n.id === oldId) next.id = newId
      if (n.inputs) {
        next.inputs = n.inputs.map((r) => {
          const bare = r.replace(/^\{\{\s*|\s*\}\}$/g, '')
          return bare === stepRef(oldId) ? stepRef(newId) : r
        })
      }
      if (n.prompt) next.prompt = n.prompt.replace(phText, `{{$1steps.${newId}.output$2}}`)
      if (n.onFail?.goto === oldId) next.onFail = { ...n.onFail, goto: newId }
      return next
    })
  }
}

/** An id for a node being renamed, derived from its name, unique among the other nodes. */
export function deriveNodeId(def: WorkflowDef, selfId: string, name: string): string {
  return uniqueNodeId(
    name,
    def.nodes.filter((n) => n.id !== selfId)
  )
}

export function isValidIdText(id: string): boolean {
  return /^[a-z0-9][a-z0-9-]*$/.test(id)
}

/** References a node at `index` can use as inputs: the task input and the output of earlier steps. */
export function availableRefs(def: WorkflowDef, index: number): { value: string; label: string }[] {
  const refs = [{ value: 'task.input', label: 'Task input files' }]
  def.nodes.slice(0, Math.max(0, index)).forEach((n) => refs.push({ value: stepRef(n.id), label: `Output of "${n.name || n.id}"` }))
  return refs
}

export function defaultCheck(kind: Check['kind']): Check {
  switch (kind) {
    case 'file_exists':
      return { kind: 'file_exists' }
    case 'command':
      return { kind: 'command', command: '' }
    case 'verdict_file':
      return { kind: 'verdict_file' }
  }
}

export const CHECK_LABELS: Record<Check['kind'], string> = {
  file_exists: 'File exists',
  command: 'Command exits with 0',
  verdict_file: 'Verdict file says pass'
}

export const DEFAULT_COMMAND_TIMEOUT_SEC = 600

export function defaultOnFail(def: WorkflowDef, index: number): NodeDef['onFail'] {
  const earlier = def.nodes[Math.max(0, index - 1)]
  return { goto: earlier?.id ?? '', maxIterations: DEFAULT_MAX_ITERATIONS }
}

/** Drops empty optional fields so the saved file stays clean. */
export function normalizeWorkflow(def: WorkflowDef): WorkflowDef {
  return {
    version: 1,
    name: def.name.trim(),
    nodes: def.nodes.map((n) => {
      const out: NodeDef = { id: n.id, name: n.name.trim(), gate: n.gate, permissions: n.permissions }
      if (n.skill?.trim()) out.skill = n.skill.trim().replace(/\\/g, '/').replace(/\/+$/, '')
      if (n.prompt?.trim()) out.prompt = n.prompt
      if (n.inputs?.length) out.inputs = n.inputs
      if (n.agent) out.agent = n.agent
      if (n.model?.trim()) out.model = n.model.trim()
      const checks = (n.checks ?? []).map((c): Check => {
        if (c.kind === 'command') {
          const timeout = c.timeoutSec !== undefined && Number.isFinite(c.timeoutSec) ? c.timeoutSec : undefined
          const check: Extract<Check, { kind: 'command' }> = { kind: 'command', command: c.command }
          if (timeout !== undefined) check.timeoutSec = timeout
          if (c.repo?.trim()) check.repo = c.repo.trim()
          return check
        }
        return c.path?.trim() ? { kind: c.kind, path: c.path.trim() } : { kind: c.kind }
      })
      if (checks.length) out.checks = checks
      if (n.onFail) out.onFail = { goto: n.onFail.goto, maxIterations: n.onFail.maxIterations }
      return out
    })
  }
}

export function sameWorkflow(a: WorkflowDef | null, b: WorkflowDef | null): boolean {
  if (!a || !b) return a === b
  return JSON.stringify(normalizeWorkflow(a)) === JSON.stringify(normalizeWorkflow(b))
}

export interface NodeIssueCount {
  errors: number
  warnings: number
}

export function issuesByNode(issues: ValidationIssue[]): Record<string, NodeIssueCount> {
  const out: Record<string, NodeIssueCount> = {}
  for (const i of issues) {
    if (!i.nodeId) continue
    const c = (out[i.nodeId] ??= { errors: 0, warnings: 0 })
    if (i.level === 'error') c.errors++
    else c.warnings++
  }
  return out
}

/** Combines local and remote validation results without duplicates. Errors first. */
export function mergeIssues(...lists: ValidationIssue[][]): ValidationIssue[] {
  const seen = new Set<string>()
  const out: ValidationIssue[] = []
  for (const list of lists) {
    for (const i of list) {
      const key = `${i.level}|${i.nodeId ?? ''}|${i.message}`
      if (seen.has(key)) continue
      seen.add(key)
      out.push(i)
    }
  }
  return out.sort((a, b) => (a.level === b.level ? 0 : a.level === 'error' ? -1 : 1))
}

export interface LoopSpan {
  /** Index of the node that loops back. */
  from: number
  /** Index of the node it goes back to. */
  to: number
  max: number
  /** Nesting lane, 0 is closest to the cards. */
  lane: number
}

/** The loop-backs of a workflow as spans, with lanes so overlapping arrows do not collide. */
export function loopSpans(def: WorkflowDef): LoopSpan[] {
  const raw: Omit<LoopSpan, 'lane'>[] = []
  def.nodes.forEach((n, from) => {
    if (!n.onFail) return
    const to = def.nodes.findIndex((m) => m.id === n.onFail?.goto)
    if (to >= 0 && to < from) raw.push({ from, to, max: n.onFail.maxIterations })
  })
  raw.sort((a, b) => a.from - a.to - (b.from - b.to))
  const placed: LoopSpan[] = []
  for (const s of raw) {
    let lane = 0
    // eslint-disable-next-line no-constant-condition
    while (true) {
      const clash = placed.some((p) => p.lane === lane && !(s.from < p.to || s.to > p.from))
      if (!clash) break
      lane++
    }
    placed.push({ ...s, lane })
  }
  return placed
}
