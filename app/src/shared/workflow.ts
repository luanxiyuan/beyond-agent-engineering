// Pure workflow helpers shared by the engine and the renderer (no Node or Electron imports).

import type { NodeDef, ValidationIssue, WorkflowDef } from './types'

export const ID_PATTERN = /^[a-z0-9][a-z0-9-]*$/
export const DEFAULT_MAX_ITERATIONS = 3

export function slugify(input: string, fallback = 'item'): string {
  const s = input
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48)
  return s || fallback
}

/** Folder-safe version of a task name that keeps readable characters (for example ticket ids like ABC-123). */
export function safeFolderName(input: string): string {
  const s = input
    .trim()
    .replace(/[\\/:*?"<>|\u0000-\u001f]/g, '-')
    .replace(/\s+/g, ' ')
    .replace(/^\.+/, '')
    .replace(/[. ]+$/, '')
    .slice(0, 80)
  // Windows does not allow these names (with or without an extension) for a file or folder.
  return /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\..*)?$/i.test(s) ? `_${s}` : s
}

export function uniqueNodeId(base: string, nodes: NodeDef[]): string {
  const taken = new Set(nodes.map((n) => n.id))
  const root = slugify(base, 'step')
  if (!taken.has(root)) return root
  for (let i = 2; ; i++) if (!taken.has(`${root}-${i}`)) return `${root}-${i}`
}

export function newNode(nodes: NodeDef[], name = 'New step'): NodeDef {
  return {
    id: uniqueNodeId(name, nodes),
    name,
    prompt: '',
    gate: 'review',
    permissions: 'edit'
  }
}

export function newWorkflow(name = 'Delivery'): WorkflowDef {
  return { version: 1, name, nodes: [] }
}

/** References a node can use in `inputs` and in `{{...}}` placeholders. */
export type Ref = { kind: 'task' } | { kind: 'step'; id: string }

export function parseRef(ref: string): Ref | null {
  const r = ref.trim().replace(/^\{\{\s*|\s*\}\}$/g, '')
  if (r === 'task.input') return { kind: 'task' }
  const m = /^steps\.([a-z0-9][a-z0-9-]*)\.output$/.exec(r)
  return m ? { kind: 'step', id: m[1] } : null
}

export function placeholdersIn(text: string): string[] {
  return [...text.matchAll(/\{\{\s*([^}]+?)\s*\}\}/g)].map((m) => m[1])
}

export function validateWorkflowDef(def: WorkflowDef): ValidationIssue[] {
  const issues: ValidationIssue[] = []
  const err = (message: string, nodeId?: string) => issues.push({ level: 'error', message, nodeId })
  const warn = (message: string, nodeId?: string) => issues.push({ level: 'warning', message, nodeId })

  if (def.version !== 1) err(`Unsupported workflow version "${String(def.version)}". Expected 1.`)
  if (!def.name?.trim()) err('The workflow needs a name.')
  if (!def.nodes?.length) {
    err('The workflow has no steps. Add at least one.')
    return issues
  }

  const seen = new Map<string, number>()
  def.nodes.forEach((n, i) => {
    if (!ID_PATTERN.test(n.id ?? '')) err(`Step ${i + 1} has an invalid id "${n.id}". Use lowercase letters, digits and dashes.`, n.id)
    if (seen.has(n.id)) err(`Two steps share the id "${n.id}".`, n.id)
    seen.set(n.id, i)
  })

  def.nodes.forEach((n, i) => {
    const label = n.name?.trim() || n.id
    if (!n.name?.trim()) err(`Step ${i + 1} needs a name.`, n.id)
    if (!n.skill?.trim() && !n.prompt?.trim()) err(`"${label}" has no skill and no prompt. Add one of them.`, n.id)
    if (!['review', 'auto', 'auto_unless_blocked'].includes(n.gate)) err(`"${label}" has an unknown gate mode "${String(n.gate)}".`, n.id)
    if (!['read_only', 'edit', 'edit_and_run'].includes(n.permissions)) err(`"${label}" has unknown permissions "${String(n.permissions)}".`, n.id)

    const refs = [...(n.inputs ?? []), ...placeholdersIn(n.prompt ?? '')]
    for (const raw of refs) {
      const ref = parseRef(raw)
      if (!ref) {
        err(`"${label}" uses an unknown reference "${raw}". Use task.input or steps.<id>.output.`, n.id)
      } else if (ref.kind === 'step') {
        const at = seen.get(ref.id)
        if (at === undefined) err(`"${label}" refers to step "${ref.id}", which does not exist.`, n.id)
        else if (at >= i) err(`"${label}" refers to "${ref.id}", which does not run before it.`, n.id)
      }
    }

    if (n.onFail) {
      const at = seen.get(n.onFail.goto)
      if (at === undefined) err(`"${label}" loops back to "${n.onFail.goto}", which does not exist.`, n.id)
      else if (at >= i) err(`"${label}" can only loop back to an earlier step.`, n.id)
      if (!Number.isInteger(n.onFail.maxIterations) || n.onFail.maxIterations < 1 || n.onFail.maxIterations > 20)
        err(`"${label}": the loop limit must be a whole number from 1 to 20.`, n.id)
      if (n.gate !== 'auto_unless_blocked') warn(`"${label}" has a loop-back but its gate is not "auto unless blocked", so the loop-back will not trigger on its own.`, n.id)
      if (!n.checks?.length) warn(`"${label}" has a loop-back but no checks, so it will never fail.`, n.id)
    }
    if (n.gate === 'auto_unless_blocked' && !n.checks?.length)
      warn(`"${label}" is "auto unless blocked" but has no checks. It will always continue.`, n.id)

    for (const c of n.checks ?? []) {
      if (c.kind === 'command' && !c.command?.trim()) err(`"${label}" has a command check with no command.`, n.id)
      if (c.kind === 'command' && c.timeoutSec !== undefined && !(c.timeoutSec > 0)) err(`"${label}": the check timeout must be positive.`, n.id)
    }
    if (n.gate === 'auto' && n.permissions === 'edit_and_run' && i === def.nodes.length - 1)
      warn(`"${label}" is the last step, runs commands and is set to "auto". Consider "review" for steps that cannot be undone.`, n.id)
  })

  return issues
}

export const hasErrors = (issues: ValidationIssue[]) => issues.some((i) => i.level === 'error')
