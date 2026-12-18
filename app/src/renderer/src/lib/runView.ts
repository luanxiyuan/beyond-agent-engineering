// Folds the flat RunEvent log into the items the live stream shows.
// Pure and incremental: feed it batches, it ignores events it has already seen.

import type { AgentQuestion, CheckResult, PermissionRequest, RunEvent, RunState, UserError } from '@shared/types'

interface Base {
  /** Stable React key. */
  key: string
  /** Seq of the first event folded into this item. */
  seq: number
  ts: string
  nodeId?: string
  attempt?: number
}

export type StreamItem =
  | (Base & { kind: 'text'; text: string })
  | (Base & { kind: 'reasoning'; text: string })
  | (Base & { kind: 'tool'; callId: string; name: string; summary: string; result?: { ok: boolean; summary: string } })
  | (Base & { kind: 'file'; path: string })
  | (Base & { kind: 'notice'; text: string })
  | (Base & { kind: 'run'; text: string })
  | (Base & { kind: 'question'; id: string; questions: AgentQuestion[]; answers?: Record<string, string> })
  | (Base & { kind: 'permission'; id: string; request: PermissionRequest; allowed?: boolean })
  | (Base & { kind: 'check'; results: CheckResult[] })
  | (Base & { kind: 'gate'; text: string })
  | (Base & { kind: 'loop'; from: string; to: string; iteration: number; max: number })
  | (Base & { kind: 'error'; error: UserError })

export interface StreamState {
  items: StreamItem[]
  lastSeq: number
  /** Index in `items` of each tool call, by "<node>/<attempt>/<call id>". */
  toolIndex: Record<string, number>
  /** Index in `items` of each question / permission, by id. */
  askIndex: Record<string, number>
}

export const emptyStream: StreamState = { items: [], lastSeq: 0, toolIndex: {}, askIndex: {} }

const sameScope = (a: Base, e: RunEvent) => a.nodeId === e.nodeId && a.attempt === e.attempt

/** Folds a batch of events into a new state. Events with a seq already seen are skipped. */
export function applyEvents(state: StreamState, events: RunEvent[]): StreamState {
  const fresh = events.filter((e) => e.seq > state.lastSeq).sort((x, y) => x.seq - y.seq)
  if (!fresh.length) return state

  const items = state.items.slice()
  const toolIndex = { ...state.toolIndex }
  const askIndex = { ...state.askIndex }
  let lastSeq = state.lastSeq

  for (const e of fresh) {
    if (e.seq <= lastSeq) continue // duplicate inside the batch
    lastSeq = e.seq
    const base: Base = { key: `e${e.seq}`, seq: e.seq, ts: e.ts, nodeId: e.nodeId, attempt: e.attempt }

    switch (e.type) {
      case 'agent': {
        const a = e.event
        const last = items[items.length - 1]
        if (a.type === 'text' || a.type === 'reasoning') {
          if (last && last.kind === a.type && sameScope(last, e)) {
            items[items.length - 1] = { ...last, text: last.text + a.text }
          } else {
            items.push({ ...base, kind: a.type, text: a.text })
          }
        } else if (a.type === 'tool_call') {
          toolIndex[`${e.nodeId}/${e.attempt}/${a.id}`] = items.length
          items.push({ ...base, kind: 'tool', callId: a.id, name: a.name, summary: a.summary })
        } else if (a.type === 'tool_result') {
          const at = toolIndex[`${e.nodeId}/${e.attempt}/${a.id}`]
          const target = at === undefined ? undefined : items[at]
          if (target && target.kind === 'tool') items[at] = { ...target, result: { ok: a.ok, summary: a.summary } }
          else items.push({ ...base, kind: 'tool', callId: a.id, name: 'result', summary: '', result: { ok: a.ok, summary: a.summary } })
        } else if (a.type === 'file_written') {
          items.push({ ...base, kind: 'file', path: a.path })
        } else if (a.type === 'notice') {
          items.push({ ...base, kind: 'notice', text: a.text })
        }
        // 'session' and 'usage' carry no visible content in the stream.
        break
      }
      case 'run':
        items.push({ ...base, kind: 'run', text: e.message })
        break
      case 'question':
        askIndex[e.id] = items.length
        items.push({ ...base, kind: 'question', id: e.id, questions: e.questions })
        break
      case 'answer': {
        const at = askIndex[e.id]
        const target = at === undefined ? undefined : items[at]
        if (target && target.kind === 'question') items[at] = { ...target, answers: e.answers }
        break
      }
      case 'permission':
        askIndex[e.id] = items.length
        items.push({ ...base, kind: 'permission', id: e.id, request: e.request })
        break
      case 'permission_decision': {
        const at = askIndex[e.id]
        const target = at === undefined ? undefined : items[at]
        if (target && target.kind === 'permission') items[at] = { ...target, allowed: e.allow }
        break
      }
      case 'check':
        items.push({ ...base, kind: 'check', results: e.results })
        break
      case 'gate':
        items.push({ ...base, kind: 'gate', text: e.message })
        break
      case 'loop':
        items.push({ ...base, kind: 'loop', from: e.from, to: e.to, iteration: e.iteration, max: e.max })
        break
      case 'error':
        items.push({ ...base, kind: 'error', error: e.error })
        break
    }
  }
  return { items, lastSeq, toolIndex, askIndex }
}

export interface Scope {
  /** A node id, or undefined for run level items (start, queue, finish). */
  nodeId?: string
  /** An attempt number. Undefined means every attempt of the node. */
  attempt?: number
}

export function itemsFor(state: StreamState, scope: Scope): StreamItem[] {
  return state.items.filter((it) => it.nodeId === scope.nodeId && (scope.attempt === undefined || it.attempt === scope.attempt))
}

/** The node and attempt the view should follow: the pending interaction, else the current step. */
export function currentTarget(run: RunState): { nodeId: string; attempt: number } | null {
  const pending = run.pending
  if (pending) return { nodeId: pending.nodeId, attempt: pending.attempt }
  const node = run.workflow.nodes[run.currentIndex] ?? run.workflow.nodes[run.workflow.nodes.length - 1]
  if (!node) return null
  const step = run.steps.find((s) => s.nodeId === node.id)
  const attempt = step?.attempts[step.attempts.length - 1]?.n ?? 1
  return { nodeId: node.id, attempt }
}

export function attemptsOf(run: RunState, nodeId: string) {
  return run.steps.find((s) => s.nodeId === nodeId)?.attempts ?? []
}

/** "loop 1 of 3" for a node that loops back, or null when it has not looped. */
export function loopLabel(run: RunState, nodeId: string): string | null {
  const node = run.workflow.nodes.find((n) => n.id === nodeId)
  if (!node?.onFail) return null
  const used = run.loops[nodeId] ?? 0
  if (used === 0) return null
  return `loop ${used} of ${node.onFail.maxIterations}`
}

export function checkSummary(results: CheckResult[] | undefined): { passed: number; failed: number } {
  const r = results ?? []
  return { passed: r.filter((c) => c.passed).length, failed: r.filter((c) => !c.passed).length }
}

export function describeCheck(result: CheckResult): string {
  const c = result.check
  switch (c.kind) {
    case 'file_exists':
      return `File exists: ${c.path ?? 'output.md'}`
    case 'command':
      return `Command: ${c.command}`
    case 'verdict_file':
      return `Verdict file: ${c.path ?? 'verdict.json'}`
  }
}
