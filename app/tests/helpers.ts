import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { AgentId, AskThread, NodeDef, Project, RunEvent, RunState, Task, WorkflowDef } from '@shared/types'
import { FakeAgent, writeOut } from '@engine/agents/fake'
import { AskService } from '@engine/ask'
import { RunManager } from '@engine/manager'
import { Store } from '@engine/store'

export const git = (cwd: string, ...args: string[]) => execFileSync('git', args, { cwd, stdio: 'pipe' }).toString()

export function makeRepo(root: string, name = 'repo'): string {
  const repo = join(root, name)
  mkdirSync(repo, { recursive: true })
  git(repo, 'init', '-q')
  writeFileSync(join(repo, 'README.md'), '# repo\n')
  git(repo, '-c', 'user.name=t', '-c', 'user.email=t@t', 'add', '-A')
  git(repo, '-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-qm', 'init')
  return repo
}

export const node = (id: string, extra: Partial<NodeDef> = {}): NodeDef => ({
  id,
  name: id,
  prompt: `Do the ${id} step.`,
  gate: 'auto',
  permissions: 'edit',
  ...extra
})

export const workflow = (...nodes: NodeDef[]): WorkflowDef => ({ version: 1, name: 'Test', nodes })

export async function sleep(ms: number) {
  await new Promise((r) => setTimeout(r, ms))
}

export async function until<T>(fn: () => Promise<T | undefined | false> | T | undefined | false, what = 'condition', ms = 8000): Promise<T> {
  const t = Date.now()
  for (;;) {
    const v = await fn()
    if (v) return v as T
    if (Date.now() - t > ms) throw new Error(`Timed out waiting for ${what}`)
    await sleep(20)
  }
}

export interface Env {
  root: string
  repo: string
  store: Store
  manager: RunManager
  project: Project
  agents: Record<AgentId, FakeAgent>
  events: RunEvent[]
  updates: RunState[]
  ask: AskService
  askUpdates: AskThread[]
  newManager(): RunManager
  newTask(name: string, input?: string): Promise<Task>
  save(def: WorkflowDef): Promise<void>
  run(taskId: string): Promise<RunState | null>
  waitStatus(taskId: string, status: RunState['status'], pendingKind?: string): Promise<RunState>
}

export async function makeEnv(): Promise<Env> {
  const root = mkdtempSync(join(tmpdir(), 'swc-test-'))
  const repo = makeRepo(root)
  const store = new Store(join(root, 'data'))
  const agents = Object.fromEntries(
    (['claude', 'codex', 'copilot', 'gemini', 'opencode', 'dsh'] as AgentId[]).map((id) => [id, new FakeAgent(id, (o) => void writeOut(o), id === 'claude')])
  ) as Record<AgentId, FakeAgent>
  const events: RunEvent[] = []
  const updates: RunState[] = []
  const hooks = { onUpdate: (_: string, s: RunState) => void updates.push(s), onEvent: (_: string, e: RunEvent) => void events.push(e) }
  const newManager = () => new RunManager(store, (id) => agents[id], hooks)
  const manager = newManager()
  const askUpdates: AskThread[] = []
  const ask = new AskService(manager, (id) => agents[id], (_t, _d, thread) => void askUpdates.push(thread))
  const project = await store.addProject({ repoPaths: [repo], outputFolder: join(root, 'out'), defaultAgent: 'claude' })
  const env: Env = {
    root, repo, store, manager, project, agents, events, updates, ask, askUpdates, newManager,
    async newTask(name, input = '# Requirement\nAdd a thing.\n') {
      const f = join(root, `${name.replace(/[^\w.-]+/g, "_")}-requirement.md`)
      writeFileSync(f, input)
      return store.createTask(project.id, name, [f])
    },
    save: (def) => store.saveWorkflow(project.id, def),
    run: (taskId) => env.manager.getRun(taskId),
    waitStatus: (taskId, status, pendingKind) =>
      until(async () => {
        const r = await env.manager.getRun(taskId)
        return r && r.status === status && (!pendingKind || r.pending?.kind === pendingKind) ? r : undefined
      }, `run ${status}${pendingKind ? '/' + pendingKind : ''}`)
  }
  return env
}
