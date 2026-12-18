// Owns all run controllers. Enforces "one active task per repo" (others queue, also across workflows that share a repo) and
// turns runs that were live when the app closed into "interrupted" so they can be resumed.
import { promises as fs } from 'node:fs'
import { isAbsolute, join, relative, resolve } from 'node:path'
import type { AttemptState, NodeDef, Project, RunEvent, RunState, RunSummary, Task, TaskStatus, TaskSummary, ValidationIssue, WorkflowDef } from '@shared/types'
import { hasErrors, validateWorkflowDef } from '@shared/workflow'
import { isExternalSkill } from '@shared/repos'
import type { AdapterRegistry } from './agents/types'
import { canRedoIn, newRunState, RunController } from './runner'
import { type Store, StoreError } from './store'

export interface ManagerHooks {
  onUpdate: (taskId: string, state: RunState) => void
  onEvent: (taskId: string, event: RunEvent) => void
}

const HOLDS_REPO: TaskStatus[] = ['running', 'waiting']

const repoKeys = (project: Pick<Project, 'repos'>) => project.repos.map((r) => resolve(r.path))
const sharesRepo = (a: Pick<Project, 'repos'>, b: Pick<Project, 'repos'>) => repoKeys(a).some((k) => repoKeys(b).includes(k))

export class RunManager {
  private controllers = new Map<string, RunController>()

  constructor(
    private store: Store,
    private adapters: AdapterRegistry,
    private hooks: ManagerHooks
  ) {}

  // ------------------------------------------------------------------ reading

  /** Normalise a persisted run that no live controller owns (the app was closed or crashed). */
  private normalizeStale(state: RunState): RunState {
    const stale =
      state.status === 'running' ||
      state.status === 'queued' ||
      (state.status === 'waiting' && (state.pending?.kind === 'question' || state.pending?.kind === 'permission'))
    if (!stale) return state
    const next = structuredClone(state)
    next.status = 'interrupted'
    if (next.pending?.kind === 'question' || next.pending?.kind === 'permission') next.pending = undefined
    next.queuedBehind = undefined
    const step = next.steps[next.currentIndex]
    if (step && ['running', 'waiting_input'].includes(step.status)) {
      step.status = 'interrupted'
      const a = step.attempts.at(-1)
      if (a && ['running', 'waiting_input'].includes(a.status)) a.status = 'interrupted'
    }
    return next
  }

  async getRun(taskId: string): Promise<RunState | null> {
    const live = this.controllers.get(taskId)
    if (live) return live.state
    const task = await this.store.getTask(taskId)
    const raw = await this.store.readRun(task.dir)
    if (!raw) return null
    const fixed = this.normalizeStale(raw)
    if (fixed !== raw) await this.store.writeRun(task.dir, fixed)
    return fixed
  }

  async listRuns(taskId: string): Promise<RunSummary[]> {
    const task = await this.store.getTask(taskId)
    const summarize = (run: RunState, id: string, number: number, current: boolean): RunSummary => {
      const attempts = run.steps.flatMap((s) => s.attempts)
      const costs = attempts.map((a) => a.costUsd).filter((c): c is number => c !== undefined)
      return {
        id,
        number,
        current,
        status: run.status,
        workflow: run.workflow.name,
        startedAt: run.startedAt,
        endedAt: ['running', 'waiting', 'queued'].includes(run.status) ? undefined : run.updatedAt,
        stepsTotal: run.steps.length,
        stepsDone: run.steps.filter((s) => s.status === 'done').length,
        attempts: attempts.length,
        costUsd: costs.length ? costs.reduce((a, b) => a + b, 0) : undefined
      }
    }
    const out: RunSummary[] = []
    const past = await this.store.listPastRunIds(task)
    for (const id of past) {
      const run = await this.store.readRun(join(task.dir, 'previous-runs', id))
      if (run) out.push(summarize(run, id, Number(id.split('-')[1]), false))
    }
    const current = await this.getRun(taskId)
    if (current) out.push(summarize(current, 'current', (out[out.length - 1]?.number ?? 0) + 1, true))
    return out
  }

  async getPastRun(taskId: string, runId: string): Promise<{ run: RunState; events: RunEvent[] }> {
    return this.store.readPastRun(await this.store.getTask(taskId), runId)
  }

  async getEvents(taskId: string, since = 0): Promise<RunEvent[]> {
    return this.store.readEvents((await this.store.getTask(taskId)).dir, since)
  }

  async listTasks(projectId: string): Promise<TaskSummary[]> {
    const list = await this.store.listTasks(projectId)
    return Promise.all(
      list.map(async (t) => {
        if (['not_started', 'done', 'failed', 'stopped', 'interrupted'].includes(t.status) && !this.controllers.has(t.id)) return t
        const run = await this.getRun(t.id)
        return run ? { ...t, status: run.status, currentStepName: run.workflow.nodes[run.currentIndex]?.name } : t
      })
    )
  }

  /** The task that holds a repo of this workflow right now (in this workflow or in another one that shares a repo), if any. */
  private async findHolder(project: Project, exceptTaskId: string): Promise<TaskSummary | undefined> {
    for (const other of await this.store.listProjects()) {
      if (other.id !== project.id && !sharesRepo(project, other)) continue
      const holder = (await this.listTasks(other.id)).find((t) => t.id !== exceptTaskId && HOLDS_REPO.includes(t.status))
      if (holder) return holder
    }
    return undefined
  }

  // ------------------------------------------------------------------ lifecycle

  private async controllerFor(taskId: string): Promise<RunController> {
    let c = this.controllers.get(taskId)
    if (c) return c
    const task = await this.store.getTask(taskId)
    const state = await this.getRun(taskId)
    if (!state) throw new StoreError('This task has not been started yet.')
    c = await this.makeController(task, state)
    return c
  }

  private async makeController(task: Task, state: RunState): Promise<RunController> {
    const project = await this.store.getProject(task.projectId)
    const c = new RunController(
      {
        store: this.store,
        adapters: this.adapters,
        project,
        task,
        onUpdate: (s) => this.hooks.onUpdate(task.id, s),
        onEvent: (e) => this.hooks.onEvent(task.id, e),
        onIdle: (s) => void this.onIdle(project, task.id, s)
      },
      state
    )
    await c.init()
    this.controllers.set(task.id, c)
    return c
  }

  async validateFor(project: Project, def: WorkflowDef): Promise<ValidationIssue[]> {
    const issues = validateWorkflowDef(def)
    for (const n of def.nodes) {
      if (n.skill) {
        const dir = this.store.resolveSkill(project, n.skill)
        const ok = dir ? await fs.stat(resolve(dir, 'SKILL.md')).then(() => true, () => false) : false
        if (!ok) issues.push({ level: 'error', nodeId: n.id, message: isExternalSkill(n.skill) ? `"${n.name}": no SKILL.md was found in the folder "${n.skill}" on this computer.` : `"${n.name}": no SKILL.md was found at "${n.skill}" in the repos of this workflow.` })
      }
      for (const c of n.checks ?? []) {
        if (c.kind === 'command' && c.repo && !project.repos.some((r) => r.name === c.repo))
          issues.push({ level: 'error', nodeId: n.id, message: `"${n.name}": the check "${c.command}" runs in the repo "${c.repo}", which is not one of the repos of this workflow.` })
      }
    }
    // agents the workflow uses must be installed
    const used = [...new Set([project.defaultAgent, ...def.nodes.map((n) => n.agent).filter((a): a is NonNullable<typeof a> => !!a)])]
    for (const id of used) {
      const info = await this.adapters(id).detect().catch(() => undefined)
      if (info?.installed) continue
      const nodes = def.nodes.filter((n) => (n.agent ?? project.defaultAgent) === id)
      for (const n of nodes.length ? nodes : [undefined])
        issues.push({
          level: 'error',
          nodeId: n?.id,
          message: `${n ? `"${n.name}" uses` : 'The workflow default is'} ${id}, which is not installed. Install it, or choose another agent.`
        })
    }
    return issues
  }

  private assertReposFound(project: Project): void {
    const gone = project.repos.filter((r) => r.missing)
    if (gone.length)
      throw new StoreError(`${gone.length === 1 ? 'The repo folder' : 'Repo folders'} ${gone.map((r) => `"${r.name}"`).join(', ')} of this workflow ${gone.length === 1 ? 'was' : 'were'} not found. Use Locate on the workflow, then start the task.`)
  }

  /** The steps a task will run, or a human-readable reason why it cannot run now. */
  private async runnableWorkflow(project: Project): Promise<WorkflowDef> {
    this.assertReposFound(project)
    const workflow = await this.store.getWorkflow(project.id)
    if (!workflow) throw new StoreError('This workflow has no steps yet. Open the Workflow tab and add at least one step.')
    const issues = await this.validateFor(project, workflow)
    if (hasErrors(issues)) {
      const first = issues.find((i) => i.level === 'error')!
      throw new StoreError(`The workflow has problems and cannot run: ${first.message} Fix it in the Workflow tab.`)
    }
    // The name comes from the workflow's settings, which can change after the steps were saved.
    return { ...workflow, name: project.name }
  }

  async startRun(taskId: string): Promise<void> {
    const task = await this.store.getTask(taskId)
    const project = await this.store.getProject(task.projectId)
    if (await this.store.readRun(task.dir)) throw new StoreError('This task was already started. Open it to resume or review it.')
    const workflow = await this.runnableWorkflow(project)
    const state = newRunState(task, workflow)
    const holder = await this.findHolder(project, taskId)
    if (holder) {
      state.status = 'queued'
      state.queuedBehind = holder.id
    }
    await this.store.writeRun(task.dir, state)
    const c = await this.makeController(task, state)
    this.hooks.onUpdate(taskId, state)
    if (!holder) c.start()
  }

  /** Run a finished task again from the first step. The previous run is archived, not deleted. */
  async rerunTask(taskId: string): Promise<void> {
    const task = await this.store.getTask(taskId)
    const project = await this.store.getProject(task.projectId)
    const state = await this.getRun(taskId)
    if (!state) throw new StoreError('This task has not been started yet. Press Start.')
    if (!['done', 'failed', 'stopped', 'interrupted'].includes(state.status))
      throw new StoreError('This task is still active. Stop it or wait for it to finish before running it again.')
    const live = this.controllers.get(taskId)
    // The state says "finished" a moment before the drive loop has fully unwound. Give it a moment.
    for (let i = 0; live?.isDriving && i < 100; i++) await new Promise((r) => setTimeout(r, 20))
    if (live?.isDriving) throw new StoreError('This task is still working. Stop it before running it again.')

    // Check everything that could fail before touching the old results.
    await this.runnableWorkflow(project)

    await live?.flush()
    await this.store.archiveRun(task)
    this.controllers.delete(taskId)
    await this.startRun(taskId)
  }

  async stopRun(taskId: string): Promise<void> {
    const c = await this.controllerFor(taskId)
    await c.stop()
  }

  async resumeRun(taskId: string): Promise<void> {
    const task = await this.store.getTask(taskId)
    const project = await this.store.getProject(task.projectId)
    const c = await this.controllerFor(taskId)
    const holder = await this.findHolder(project, taskId)
    if (holder) throw new StoreError(`"${holder.name}" is using a repo of this workflow right now. Resume this task when it is finished or stopped.`)
    await c.resume()
  }

  async retryStep(taskId: string) {
    await (await this.controllerFor(taskId)).retryStep()
  }
  async answerQuestion(taskId: string, id: string, answers: Record<string, string>) {
    ;(await this.controllerFor(taskId)).answerQuestion(id, answers)
  }
  async decidePermission(taskId: string, id: string, allow: boolean) {
    ;(await this.controllerFor(taskId)).decidePermission(id, allow)
  }
  async reviewApprove(taskId: string, nodeId: string, edited?: string) {
    await (await this.controllerFor(taskId)).reviewApprove(nodeId, edited)
  }
  async reviewRedo(taskId: string, nodeId: string, feedback?: string) {
    await (await this.controllerFor(taskId)).reviewRedo(nodeId, feedback)
  }
  /** Run a finished step again with feedback; the steps after it run again too. */
  async redoStep(taskId: string, nodeId: string, feedback?: string) {
    const task = await this.store.getTask(taskId)
    const project = await this.store.getProject(task.projectId)
    const state = await this.getRun(taskId)
    if (!state) throw new StoreError('This task has not been started yet. Press Start.')
    if (!canRedoIn(state)) throw new StoreError('This task is still active. Stop it or wait for it to finish before redoing a step.')
    this.assertReposFound(project)
    const holder = await this.findHolder(project, taskId)
    if (holder) throw new StoreError(`"${holder.name}" is using a repo of this workflow right now. Redo the step when it is finished or stopped.`)
    const c = await this.controllerFor(taskId)
    // The state says "finished" a moment before the drive loop has fully unwound.
    for (let i = 0; c.isDriving && i < 100; i++) await new Promise((r) => setTimeout(r, 20))
    try {
      await c.redoStep(nodeId, feedback)
    } catch (e) {
      throw e instanceof StoreError ? e : new StoreError(e instanceof Error ? e.message : String(e))
    }
  }
  async loopLimit(taskId: string, action: 'continue' | 'stop') {
    await (await this.controllerFor(taskId)).loopLimit(action)
  }

  /**
   * The attempt whose folder is `attemptDir`, in the current run or in an earlier one, with what it belongs to.
   * Nothing outside the attempt folders of this task is ever matched.
   */
  async findAttempt(taskId: string, attemptDir: string): Promise<{ task: Task; project: Project; attempt: AttemptState; node: NodeDef; run: RunState; current: boolean }> {
    const task = await this.store.getTask(taskId)
    const project = await this.store.getProject(task.projectId)
    const want = resolve(attemptDir)
    const look = (run: RunState | null, current: boolean) => {
      for (const step of run?.steps ?? []) {
        const attempt = step.attempts.find((a) => resolve(a.dir) === want)
        const node = run!.workflow.nodes.find((n) => n.id === step.nodeId)
        if (attempt && node) return { task, project, attempt, node, run: run!, current }
      }
      return undefined
    }
    const found = look(await this.getRun(taskId), true)
    if (found) return found
    for (const id of (await this.store.listPastRunIds(task)).reverse()) {
      const past = look((await this.store.readPastRun(task, id)).run, false)
      if (past) return past
    }
    throw new StoreError('That attempt was not found. Its folder may have been moved or deleted.')
  }

  /** Read a file from inside a task folder only. */
  async readArtifact(taskId: string, absPath: string): Promise<string> {
    const task = await this.store.getTask(taskId)
    const rel = relative(task.dir, resolve(absPath))
    if (rel.startsWith('..') || isAbsolute(rel)) throw new StoreError('That file is outside the task folder, so it cannot be shown.')
    try {
      return await fs.readFile(resolve(absPath), 'utf8')
    } catch {
      throw new StoreError('That file no longer exists.')
    }
  }

  /** App is closing. Park live runs as interrupted. */
  async shutdown(): Promise<void> {
    await Promise.all([...this.controllers.values()].map((c) => c.interrupt()))
  }

  // ------------------------------------------------------------------ queue

  private async onIdle(project: Project, taskId: string, state: RunState): Promise<void> {
    if (['done', 'failed', 'stopped', 'interrupted'].includes(state.status)) await this.startNextQueued(taskId)
  }

  /** Starts queued tasks whose repos are free now, oldest first. A task needs all repos of its workflow. */
  private async startNextQueued(exceptTaskId: string): Promise<void> {
    // Every workflow counts: a task of a workflow that does not share a repo with the finished one can still be the one holding the other repo of a queued task.
    const projects = await this.store.listProjects()
    const held = new Set<string>()
    const queued: { task: TaskSummary; project: Project }[] = []
    for (const p of projects) {
      for (const t of (await this.listTasks(p.id)).filter((x) => x.id !== exceptTaskId)) {
        if (HOLDS_REPO.includes(t.status)) repoKeys(p).forEach((k) => held.add(k))
        else if (t.status === 'queued') queued.push({ task: t, project: p })
      }
    }
    queued.sort((a, b) => a.task.updatedAt.localeCompare(b.task.updatedAt))
    for (const { task, project: p } of queued) {
      if (repoKeys(p).some((k) => held.has(k))) continue
      repoKeys(p).forEach((k) => held.add(k))
      const c = this.controllers.get(task.id) ?? (await this.makeController(await this.store.getTask(task.id), (await this.getRun(task.id))!))
      c.state.queuedBehind = undefined
      c.start()
    }
  }
}
