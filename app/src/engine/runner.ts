// The run state machine for one task. It drives steps in order, applies gates, loops and checks,
// and only blocks on the user inside an agent run (questions, permissions). Every other wait
// (review, loop limit, error) is stored in the state and the drive loop returns, so a restart
// resumes exactly the same way as a click.
import { promises as fs, existsSync } from 'node:fs'
import { join } from 'node:path'
import type {
  AgentEvent,
  AgentQuestion,
  AttemptState,
  PermissionRequest,
  Project,
  RunEvent,
  RunState,
  StepState,
  Task,
  UserError,
  WorkflowDef
} from '@shared/types'
import { parseRef } from '@shared/workflow'
import type { AdapterRegistry, AgentHost, AgentResult } from './agents/types'
import { describeFailures, runChecks } from './checks'
import { agentExited, inputMissing, noOutput, outputNotWritable, repoConflicted, repoMissing, skillNotCopied, skillNotFound } from './errors'
import { isExternalSkill } from '@shared/repos'
import { SkillCopyError, snapshotSkill } from './skills'
import { changedAcross, isConflicted, snapshotAll } from './git'
import { buildPrompt, type PromptInput } from './prompt'
import type { Store } from './store'
import { deferred, type Deferred, ensureDir, fileHasContent, nowIso, uid } from './util'

export interface RunnerEnv {
  store: Store
  adapters: AdapterRegistry
  project: Project
  task: Task
  onUpdate: (state: RunState) => void
  onEvent: (event: RunEvent) => void
  /** Called whenever the drive loop stops (waiting, failed, stopped, interrupted or done). */
  onIdle: (state: RunState) => void
}

type Outcome = { kind: 'next' } | { kind: 'goto'; index: number } | { kind: 'wait' } | { kind: 'stop' }
type AttemptResult = 'ok' | 'failed' | 'stopped'

const pad = (n: number) => String(n).padStart(2, '0')

/** A finished step can be redone when the task is at rest: ended, or waiting for a review or loop-limit decision. */
export function canRedoIn(state: RunState): boolean {
  if (['done', 'failed', 'stopped', 'interrupted'].includes(state.status)) return true
  return state.status === 'waiting' && (state.pending?.kind === 'review' || state.pending?.kind === 'loop_limit')
}

export function newRunState(task: Task, workflow: WorkflowDef): RunState {
  const t = nowIso()
  return {
    taskId: task.id,
    status: 'running',
    workflow: structuredClone(workflow),
    steps: workflow.nodes.map((n): StepState => ({ nodeId: n.id, status: 'pending', attempts: [] })),
    currentIndex: 0,
    loops: {},
    carry: {},
    startedAt: t,
    updatedAt: t
  }
}

export class RunController {
  state: RunState
  private seq = 0
  private eventChain: Promise<void> = Promise.resolve()
  private abort: AbortController | null = null
  private waiters = new Map<string, Deferred<unknown>>()
  private driving = false
  private stopRequested = false
  private interrupting = false

  constructor(
    private env: RunnerEnv,
    state: RunState
  ) {
    this.state = state
  }

  get isDriving() {
    return this.driving
  }

  /** Wait until everything queued for disk has been written. */
  async flush(): Promise<void> {
    await this.persistChain
    await this.eventChain
  }

  async init(): Promise<void> {
    this.seq = await this.env.store.lastSeq(this.env.task.dir)
  }

  // ------------------------------------------------------------------ public controls

  /** Begin or continue driving from the current step. */
  start(): void {
    void this.drive()
  }

  async stop(): Promise<void> {
    this.stopRequested = true
    this.abort?.abort()
    for (const d of this.waiters.values()) d.resolve(null)
    if (!this.driving) {
      if (['waiting', 'running', 'queued', 'failed'].includes(this.state.status)) {
        this.state.status = 'stopped'
        const step = this.state.steps[this.state.currentIndex]
        // A review gate or loop-limit pause stays resumable: keep its pending state.
        if (step && step.status !== 'waiting_review') {
          this.state.pending = undefined
          if (['running', 'waiting_input'].includes(step.status)) step.status = 'stopped'
        }
        await this.persist()
        this.log('Run stopped.')
        this.env.onIdle(this.state)
      }
    }
  }

  /** App is closing: park the run as interrupted so it can be resumed. */
  async interrupt(): Promise<void> {
    if (!this.driving) return
    this.interrupting = true
    this.abort?.abort()
    for (const d of this.waiters.values()) d.resolve(null)
    // wait for the drive loop to settle
    for (let i = 0; i < 100 && this.driving; i++) await new Promise((r) => setTimeout(r, 50))
  }

  answerQuestion(id: string, answers: Record<string, string>): void {
    const w = this.waiters.get(`q:${id}`)
    if (!w) throw new Error('This question is no longer waiting for an answer.')
    w.resolve(answers)
  }

  decidePermission(id: string, allow: boolean): void {
    const w = this.waiters.get(`p:${id}`)
    if (!w) throw new Error('This permission request is no longer waiting for an answer.')
    w.resolve(allow)
  }

  async reviewApprove(nodeId: string, edited?: string): Promise<void> {
    const idx = this.requireReview(nodeId)
    await this.approve(idx, edited)
    this.state.currentIndex = idx + 1
    this.state.pending = undefined
    this.state.status = 'running'
    await this.persist()
    this.start()
  }

  async reviewRedo(nodeId: string, feedback?: string): Promise<void> {
    const idx = this.requireReview(nodeId)
    const step = this.state.steps[idx]
    const last = step.attempts[step.attempts.length - 1]
    last.status = 'done'
    step.status = 'pending'
    this.carry(nodeId, feedback?.trim() || 'The reviewer asked for another attempt. Improve the result.')
    this.state.pending = undefined
    this.state.status = 'running'
    this.gateEvent(`Redo requested${feedback?.trim() ? ` with feedback: ${feedback.trim()}` : ''}.`, nodeId, last.n)
    await this.persist()
    this.start()
  }

  /**
   * Run a step that is already finished once more, with the user's feedback. The steps after it ran on the old result,
   * so they run again after it. Every earlier attempt is kept.
   */
  async redoStep(nodeId: string, feedback?: string): Promise<void> {
    if (this.driving) throw new Error('This task is still working. Stop it before redoing a step.')
    if (!canRedoIn(this.state)) throw new Error('This task is still active. Stop it or wait for it to finish before redoing a step.')
    const idx = this.state.steps.findIndex((s) => s.nodeId === nodeId)
    const step = this.state.steps[idx]
    if (!step || step.status !== 'done') throw new Error('Only a finished step can be redone.')
    const last = step.attempts[step.attempts.length - 1]
    const text = feedback?.trim()
    const nodes = this.state.workflow.nodes
    for (let i = idx; i < nodes.length; i++) {
      delete this.state.loops[nodes[i].id] // a fresh pass has its own loop budget
      if (i > idx && this.state.carry) delete this.state.carry[nodes[i].id]
    }
    this.carry(nodeId, text || 'The user asked for another attempt. Improve the result.')
    // A step that was waiting for review is replaced by the new pass; its attempt stays as history.
    for (const later of this.state.steps.slice(idx + 1)) for (const a of later.attempts) if (a.status === 'waiting_review') a.status = 'done'
    this.stopRequested = false
    this.interrupting = false
    this.state.pending = undefined
    this.state.status = 'running'
    this.gateEvent(`Redo of a finished step requested${text ? ` with feedback: ${text}` : ''}.`, nodeId, last?.n ?? 1)
    this.rewind(idx, this.state.steps.length - 1)
    await this.persist()
    this.start()
  }

  async retryStep(): Promise<void> {
    const step = this.state.steps[this.state.currentIndex]
    if (!step || step.status !== 'failed') throw new Error('There is no failed step to retry.')
    const last = step.attempts[step.attempts.length - 1]
    if (last?.feedback) this.carry(step.nodeId, last.feedback)
    step.status = 'pending'
    this.state.pending = undefined
    this.state.status = 'running'
    await this.persist()
    this.start()
  }

  async loopLimit(action: 'continue' | 'stop'): Promise<void> {
    const p = this.state.pending
    if (!p || p.kind !== 'loop_limit') throw new Error('The run is not waiting on a loop limit.')
    if (this.state.status !== 'waiting') throw new Error('This task is stopped. Resume it to get back to the question.')
    if (action === 'stop') {
      this.state.status = 'stopped'
      this.state.pending = undefined
      await this.persist()
      this.env.onIdle(this.state)
      return
    }
    this.state.loops[p.nodeId] = 0
    const from = this.state.steps.findIndex((s) => s.nodeId === p.nodeId)
    const last = this.state.steps[from].attempts.at(-1)!
    const node = this.state.workflow.nodes[from]
    const target = this.state.workflow.nodes.findIndex((n) => n.id === p.goto)
    this.carry(p.goto, describeFailures(node.name, last.checkResults ?? []) + `\n\nFull output of the failed step: ${last.outputPath}`)
    this.state.loops[p.nodeId] = 1
    this.state.pending = undefined
    this.state.status = 'running'
    this.rewind(target, from)
    await this.persist()
    this.start()
  }

  /** Continue a run that was interrupted or stopped. */
  async resume(): Promise<void> {
    if (!['interrupted', 'stopped'].includes(this.state.status)) throw new Error('Only a stopped or interrupted run can be resumed.')
    this.stopRequested = false
    this.interrupting = false
    this.state.status = 'running'
    await this.persist()
    this.start()
  }

  // ------------------------------------------------------------------ drive loop

  private async drive(): Promise<void> {
    if (this.driving) return
    this.driving = true
    this.stopRequested = false
    this.abort = null
    try {
      this.state.status = 'running'
      await this.persist()
      const nodes = this.state.workflow.nodes
      while (this.state.currentIndex < nodes.length) {
        const idx = this.state.currentIndex
        const outcome = await this.runStep(idx)
        if (outcome.kind === 'wait') return
        if (outcome.kind === 'stop') {
          this.state.status = this.interrupting ? 'interrupted' : 'stopped'
          this.state.pending = undefined
          await this.persist()
          this.log(this.interrupting ? 'Run interrupted.' : 'Run stopped.')
          return
        }
        this.state.currentIndex = outcome.kind === 'goto' ? outcome.index : idx + 1
        await this.persist()
      }
      const last = this.state.steps[this.state.steps.length - 1]
      this.state.status = 'done'
      this.state.pending = undefined
      this.state.finalOutputPath = last?.attempts.at(-1)?.approvedPath
      await this.persist()
      this.log('Run finished.')
    } catch (e) {
      const error = agentExited('claude', String((e as Error)?.stack ?? e))
      error.title = 'The run stopped because of an internal error'
      error.reason = String((e as Error)?.message ?? e)
      error.fix = 'Retry the step. If it repeats, open the log and report the message.'
      error.action = { label: 'Retry step', kind: 'retry' }
      this.state.status = 'failed'
      const step = this.state.steps[this.state.currentIndex]
      if (step) step.status = 'failed'
      this.state.pending = { kind: 'error', nodeId: step?.nodeId ?? '', attempt: step?.attempts.length ?? 0, error }
      await this.persist().catch(() => undefined)
      this.event({ type: 'error', error })
    } finally {
      this.driving = false
      await this.eventChain
      this.env.onIdle(this.state)
    }
  }

  private async runStep(idx: number): Promise<Outcome> {
    const step = this.state.steps[idx]
    const node = this.state.workflow.nodes[idx]
    if (step.status === 'done') return { kind: 'next' }
    if (step.status === 'waiting_review' && (this.state.pending?.kind === 'review' || this.state.pending?.kind === 'loop_limit')) {
      this.state.status = 'waiting'
      await this.persist()
      return { kind: 'wait' }
    }
    const last = step.attempts.at(-1)
    const canResume =
      !!last?.sessionId && ['running', 'interrupted', 'stopped', 'waiting_input'].includes(step.status) && last.status !== 'done'
    const result = await this.executeAttempt(idx, canResume)
    if (result === 'stopped') return { kind: 'stop' }
    if (result === 'failed') return { kind: 'wait' }
    return this.gate(idx, node.name)
  }

  // ------------------------------------------------------------------ one attempt

  private async executeAttempt(idx: number, resuming: boolean): Promise<AttemptResult> {
    const { project, task, store } = this.env
    const node = this.state.workflow.nodes[idx]
    const step = this.state.steps[idx]
    const previous = step.attempts.at(-1)

    const fail = async (error: UserError, attempt?: AttemptState): Promise<AttemptResult> => {
      if (attempt) {
        attempt.status = 'failed'
        attempt.endedAt = nowIso()
        attempt.error = error
      }
      step.status = 'failed'
      this.state.status = 'failed'
      this.state.pending = { kind: 'error', nodeId: node.id, attempt: attempt?.n ?? step.attempts.length, error }
      await this.persist()
      this.event({ type: 'error', error }, node.id, attempt?.n)
      return 'failed'
    }

    // ---- pre-flight checks
    for (const repo of project.repos) {
      if (!existsSync(repo.path)) return fail(repoMissing(repo.path))
      if (await isConflicted(repo.path)) return fail(repoConflicted(repo.path))
    }
    const mainRepo = project.repos[0].path
    let skillDir: string | undefined
    let skillExternal = false
    if (node.skill) {
      skillDir = store.resolveSkill(project, node.skill) ?? undefined
      if (!skillDir || !existsSync(join(skillDir, 'SKILL.md'))) return fail(skillNotFound(node.skill, node.name, isExternalSkill(node.skill)))
      skillExternal = isExternalSkill(node.skill)
    }
    const inputs = this.resolveInputs(idx)
    if ('error' in inputs) return fail(inputs.error)

    // ---- create the attempt
    const n = step.attempts.length + 1
    const dir = join(task.dir, 'steps', `${pad(idx + 1)}-${node.id}`, `attempt-${n}`)
    try {
      await ensureDir(dir)
    } catch (e) {
      return fail(outputNotWritable(task.dir, String(e)))
    }
    // A skill outside the repos is copied into the attempt folder: the agent can always read it there, and the version that was used is kept with the attempt.
    if (skillExternal && skillDir) {
      try {
        await snapshotSkill(skillDir, join(dir, 'skill'))
      } catch (e) {
        return fail(skillNotCopied(node.name, e instanceof SkillCopyError ? e.message : String((e as Error)?.message ?? e)))
      }
      skillDir = join(dir, 'skill')
    }
    const agentId = node.agent ?? project.defaultAgent
    const model = node.model?.trim() || project.defaultModel
    const adapter = this.env.adapters(agentId)
    const feedback = this.takeCarry(node.id)
    const attempt: AttemptState = {
      n,
      status: 'running',
      agent: agentId,
      model,
      startedAt: nowIso(),
      dir,
      feedback,
      assumptionsMode: !adapter.questionsSupported
    }
    step.attempts.push(attempt)
    step.status = 'running'
    this.state.status = 'running'
    this.state.pending = undefined
    await this.persist()
    this.event({ type: 'run', message: `Step "${node.name}" started with ${agentId}${model ? ` (${model})` : ''}.` }, node.id, n)
    if (!adapter.questionsSupported)
      this.event({ type: 'agent', event: { type: 'notice', text: `${agentId} cannot ask questions here. It will proceed on stated assumptions.` } }, node.id, n)

    const prevWithOutput = [...step.attempts].reverse().find((a) => a.outputPath && a !== attempt)
    const prompt = buildPrompt({
      node,
      repos: project.repos,
      attemptDir: dir,
      skillDir,
      skillExternal,
      inputs: inputs.list,
      resolveRef: (r) => this.resolveRef(r),
      needsVerdict: (node.checks ?? []).some((c) => c.kind === 'verdict_file'),
      questionsSupported: adapter.questionsSupported,
      feedback,
      previousOutputPath: prevWithOutput?.approvedPath ?? prevWithOutput?.outputPath,
      resuming
    })
    await fs.writeFile(join(dir, 'prompt.md'), prompt, 'utf8')

    const before = await snapshotAll(project.repos)
    this.abort = new AbortController()
    const signal = this.abort.signal

    const host: AgentHost = {
      askQuestions: (questions) => this.waitQuestion(idx, attempt, questions),
      askPermission: (request) => this.waitPermission(idx, attempt, request)
    }

    let result: AgentResult
    try {
      result = await adapter.run({
        cwd: mainRepo,
        prompt: resuming && previous?.sessionId ? 'Continue the interrupted step and finish it. Remember to write the output file(s) described in the original task.' : prompt,
        model,
        permissions: node.permissions,
        writableDirs: [dir, task.dir],
        extraDirs: project.repos.slice(1).map((r) => r.path),
        resumeSessionId: resuming ? previous?.sessionId : undefined,
        host,
        signal,
        logDir: dir,
        onEvent: (e: AgentEvent) => {
          if (e.type === 'session') {
            attempt.sessionId = e.id
            void this.persist()
          }
          if (e.type === 'usage' && e.costUsd !== undefined) attempt.costUsd = (attempt.costUsd ?? 0) + e.costUsd
          if (e.type !== 'session') this.event({ type: 'agent', event: e }, node.id, n)
        }
      })
    } catch (e) {
      result = { ok: false, finalMessage: '', error: agentExited(agentId, String((e as Error)?.stack ?? e), join(dir, 'agent.log')) }
    }
    if (result.sessionId) attempt.sessionId = result.sessionId
    if (result.costUsd !== undefined) attempt.costUsd = result.costUsd
    this.abort = null

    if (this.stopRequested || this.interrupting || result.aborted) {
      attempt.status = this.interrupting ? 'interrupted' : 'stopped'
      attempt.endedAt = nowIso()
      step.status = attempt.status
      await this.persist()
      return 'stopped'
    }
    if (!result.ok) {
      return fail(result.error ?? agentExited(agentId, result.finalMessage || 'The agent reported a failure.', join(dir, 'agent.log')), attempt)
    }

    // ---- capture the output
    const outputPath = join(dir, 'output.md')
    if (await fileHasContent(outputPath)) {
      attempt.outputPath = outputPath
      attempt.outputSource = 'file'
    } else if (result.finalMessage.trim()) {
      await fs.writeFile(outputPath, result.finalMessage.trim() + '\n', 'utf8')
      attempt.outputPath = outputPath
      attempt.outputSource = 'final_message'
      this.event({ type: 'agent', event: { type: 'notice', text: 'The agent did not write output.md, so its final message was used as the output.' } }, node.id, n)
    } else {
      return fail(noOutput(node.name, join(dir, 'agent.log')), attempt)
    }

    // ---- changed files and checks
    const after = await snapshotAll(project.repos)
    attempt.changedFiles = changedAcross(before, after, project.repos)
    attempt.checkResults = await runChecks(node.checks, { repos: project.repos, attemptDir: dir, signal })
    if (attempt.checkResults.length) this.event({ type: 'check', results: attempt.checkResults }, node.id, n)
    attempt.endedAt = nowIso()
    await this.persist()
    return 'ok'
  }

  // ------------------------------------------------------------------ gates

  private async gate(idx: number, name: string): Promise<Outcome> {
    const node = this.state.workflow.nodes[idx]
    const step = this.state.steps[idx]
    const attempt = step.attempts[step.attempts.length - 1]
    const results = attempt.checkResults ?? []
    const allPass = results.every((r) => r.passed)

    if (node.gate === 'auto') {
      await this.approve(idx)
      this.gateEvent(`Auto gate: "${name}" continued${allPass ? '' : ' although some checks failed'}.`, node.id, attempt.n)
      return { kind: 'next' }
    }

    if (node.gate === 'auto_unless_blocked') {
      if (allPass) {
        await this.approve(idx)
        this.gateEvent(`Checks passed: "${name}" continued automatically.`, node.id, attempt.n)
        return { kind: 'next' }
      }
      if (node.onFail) {
        const target = this.state.workflow.nodes.findIndex((x) => x.id === node.onFail!.goto)
        const used = this.state.loops[node.id] ?? 0
        if (used >= node.onFail.maxIterations) {
          step.status = 'waiting_review'
          attempt.status = 'waiting_review'
          this.state.status = 'waiting'
          this.state.pending = { kind: 'loop_limit', nodeId: node.id, attempt: attempt.n, goto: node.onFail.goto, iterations: used }
          await this.persist()
          this.gateEvent(`Loop limit reached (${used}). Waiting for you.`, node.id, attempt.n)
          return { kind: 'wait' }
        }
        this.state.loops[node.id] = used + 1
        this.carry(
          node.onFail.goto,
          describeFailures(name, results) + `\n\nFull output of the failed step: ${attempt.outputPath}`
        )
        attempt.status = 'done'
        this.event({ type: 'loop', from: node.id, to: node.onFail.goto, iteration: used + 1, max: node.onFail.maxIterations }, node.id, attempt.n)
        this.rewind(target, idx)
        return { kind: 'goto', index: target }
      }
    }

    // review gate, or checks failed with nothing to loop to
    step.status = 'waiting_review'
    attempt.status = 'waiting_review'
    this.state.status = 'waiting'
    this.state.pending = { kind: 'review', nodeId: node.id, attempt: attempt.n, reason: allPass ? 'gate' : 'checks_failed' }
    await this.persist()
    this.gateEvent(allPass ? `"${name}" is ready for your review.` : `"${name}" failed its checks and needs your decision.`, node.id, attempt.n)
    return { kind: 'wait' }
  }

  private async approve(idx: number, edited?: string): Promise<void> {
    const step = this.state.steps[idx]
    const attempt = step.attempts[step.attempts.length - 1]
    const approved = join(attempt.dir, 'approved.md')
    if (edited !== undefined) {
      await fs.writeFile(approved, edited.endsWith('\n') ? edited : edited + '\n', 'utf8')
      attempt.edited = true
    } else if (attempt.outputPath) {
      await fs.copyFile(attempt.outputPath, approved)
    }
    attempt.approvedPath = approved
    attempt.status = 'done'
    attempt.endedAt = attempt.endedAt ?? nowIso()
    step.status = 'done'
    this.state.pending = undefined
    await this.persist()
  }

  /** Reset steps from `target` up to and including `from` so they run again. Attempts are kept. */
  private rewind(target: number, from: number) {
    for (let i = target; i <= from; i++) {
      const s = this.state.steps[i]
      if (s.status !== 'pending') s.status = 'pending'
    }
    this.state.currentIndex = target
  }

  private requireReview(nodeId: string): number {
    const p = this.state.pending
    if (!p || p.kind !== 'review' || p.nodeId !== nodeId) throw new Error('This step is not waiting for review.')
    if (this.state.status !== 'waiting') throw new Error('This task is stopped. Resume it to get back to the review.')
    return this.state.steps.findIndex((s) => s.nodeId === nodeId)
  }

  // ------------------------------------------------------------------ questions and permissions

  private async waitQuestion(idx: number, attempt: AttemptState, questions: AgentQuestion[]): Promise<Record<string, string>> {
    const id = uid()
    const node = this.state.workflow.nodes[idx]
    const step = this.state.steps[idx]
    const d = deferred<Record<string, string> | null>()
    this.waiters.set(`q:${id}`, d as Deferred<unknown>)
    step.status = 'waiting_input'
    attempt.status = 'waiting_input'
    this.state.status = 'waiting'
    this.state.pending = { kind: 'question', id, nodeId: node.id, attempt: attempt.n, questions }
    await this.persist()
    this.event({ type: 'question', id, questions }, node.id, attempt.n)
    const answers = await d.promise
    this.waiters.delete(`q:${id}`)
    this.resumeRunning(step, attempt)
    if (!answers) return {}
    this.event({ type: 'answer', id, answers }, node.id, attempt.n)
    await this.persist()
    return answers
  }

  private async waitPermission(idx: number, attempt: AttemptState, request: PermissionRequest): Promise<boolean> {
    const id = uid()
    const node = this.state.workflow.nodes[idx]
    const step = this.state.steps[idx]
    const d = deferred<boolean | null>()
    this.waiters.set(`p:${id}`, d as Deferred<unknown>)
    step.status = 'waiting_input'
    attempt.status = 'waiting_input'
    this.state.status = 'waiting'
    this.state.pending = { kind: 'permission', id, nodeId: node.id, attempt: attempt.n, request }
    await this.persist()
    this.event({ type: 'permission', id, request }, node.id, attempt.n)
    const allow = await d.promise
    this.waiters.delete(`p:${id}`)
    this.resumeRunning(step, attempt)
    if (allow === null) return false
    this.event({ type: 'permission_decision', id, allow }, node.id, attempt.n)
    await this.persist()
    return allow
  }

  private resumeRunning(step: StepState, attempt: AttemptState) {
    step.status = 'running'
    attempt.status = 'running'
    this.state.status = 'running'
    this.state.pending = undefined
  }

  // ------------------------------------------------------------------ inputs

  private carry(nodeId: string, text: string) {
    this.state.carry ??= {}
    this.state.carry[nodeId] = text
  }

  private takeCarry(nodeId: string): string | undefined {
    const v = this.state.carry?.[nodeId]
    if (this.state.carry) delete this.state.carry[nodeId]
    return v
  }

  private resolveRef(ref: string): string[] {
    const r = parseRef(ref)
    if (!r) return []
    if (r.kind === 'task') {
      return this.env.task.inputFiles.map((f) => join(this.env.store.taskInputDir(this.env.task), f))
    }
    const step = this.state.steps.find((s) => s.nodeId === r.id)
    const approved = [...(step?.attempts ?? [])].reverse().find((a) => a.approvedPath)?.approvedPath
    return approved ? [approved] : []
  }

  private resolveInputs(idx: number): { list: PromptInput[] } | { error: UserError } {
    const nodes = this.state.workflow.nodes
    const node = nodes[idx]
    const refs = node.inputs?.length ? node.inputs : ['task.input', ...(idx > 0 ? [`steps.${nodes[idx - 1].id}.output`] : [])]
    const list: PromptInput[] = []
    for (const ref of refs) {
      const r = parseRef(ref)
      if (!r) return { error: inputMissing(node.name, ref) }
      const paths = this.resolveRef(ref)
      if (!paths.length) return { error: inputMissing(node.name, ref) }
      const label = r.kind === 'task' ? 'Task input' : `Output of "${nodes.find((x) => x.id === r.id)?.name ?? r.id}"`
      for (const p of paths) list.push({ label, path: p })
    }
    return { list }
  }

  // ------------------------------------------------------------------ persistence and events

  private persistChain: Promise<void> = Promise.resolve()

  private persist(): Promise<void> {
    this.state.updatedAt = nowIso()
    const snapshot = structuredClone(this.state)
    this.persistChain = this.persistChain
      .then(() => this.env.store.writeRun(this.env.task.dir, snapshot))
      .catch(() => undefined)
    this.env.onUpdate(snapshot)
    return this.persistChain
  }

  private event(body: Omit<RunEvent, 'seq' | 'ts' | 'nodeId' | 'attempt'> & Record<string, unknown>, nodeId?: string, attempt?: number) {
    const ev = { seq: ++this.seq, ts: nowIso(), nodeId, attempt, ...body } as RunEvent
    this.eventChain = this.eventChain.then(() => this.env.store.appendEvent(this.env.task.dir, ev)).catch(() => undefined)
    this.env.onEvent(ev)
  }

  private gateEvent(message: string, nodeId: string, attempt: number) {
    this.event({ type: 'gate', message }, nodeId, attempt)
  }

  private log(message: string) {
    this.event({ type: 'run', message })
  }
}
