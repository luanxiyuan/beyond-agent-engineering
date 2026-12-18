// In-memory implementation of the Api for running the UI in a browser or in tests.
// It behaves like the real main process: state changes are pushed through onRunUpdate / onRunEvent,
// failures reject with an Error that carries a human readable message, and a run is simulated with timers.
//
// Scenarios, picked by the task name (case-insensitive):
//   contains "crash" or "error"  the Implement step fails once with a UserError, then works on retry
//   contains "loop"              the local review never passes, so the run hits the loop limit
//   anything else                the review fails once, loops back to Implement, then passes
// URL switches: ?empty (no workflows), ?fast (timers 10x faster), ?missing (the main repo of the seed workflow is missing).

import type { Api, NewProjectInput } from '@shared/api'
import { formatRepoRef, uniqueRepoName } from '@shared/repos'
import type {
  AskMessage,
  AskThread,
  AgentInfo,
  AttemptState,
  CheckResult,
  ImportPreview,
  NodeDef,
  Pending,
  Project,
  Repo,
  RunEvent,
  RunSummary,
  RunState,
  SkillInfo,
  StepState,
  Task,
  TaskStatus,
  TaskSummary,
  UserError,
  ValidationIssue,
  WorkflowDef
} from '@shared/types'
import { AGENT_LABELS } from '@shared/types'
import { normalizeCategory } from '@shared/categories'
import { MAX_EXAMPLE_INPUT_LENGTH, normalizeExampleInput } from '@shared/exampleInput'
import { isWorkflowColor, leastUsedColor } from '@shared/colors'
import { safeFolderName, slugify, validateWorkflowDef } from '@shared/workflow'
import { baseName, defaultOutputFolder, joinPath } from './lib/format'
import { notify } from './lib/notify'
import { SEED_AGENTS, SEED_SKILLS, SEED_WORKFLOW, beatsFor, outputFor, verdictJson, type Beat, type BeatContext } from './mock/content'

// ------------------------------------------------------------------ helpers

type DistributiveOmit<T, K extends PropertyKey> = T extends unknown ? Omit<T, K> : never
type EventBody = DistributiveOmit<RunEvent, 'seq' | 'ts'>

const params = new URLSearchParams((globalThis as { location?: { search?: string } }).location?.search ?? '')
const SPEED = params.has('fast') ? 0.1 : 1
const STOP = Symbol('stop')

const clone = <T>(v: T): T => JSON.parse(JSON.stringify(v)) as T
const nowIso = () => new Date().toISOString()
const isoAgo = (minutes: number) => new Date(Date.now() - minutes * 60_000).toISOString()
const latency = (ms = 40) => new Promise<void>((r) => setTimeout(r, ms * SPEED))
let counter = 0
const newId = (prefix: string) => `${prefix}-${(++counter).toString(36)}${Math.random().toString(36).slice(2, 6)}`

interface Runtime {
  gen: number
  waiters: Map<string, (value: unknown) => void>
}

interface MockTask {
  task: Task
  run: RunState | null
  events: RunEvent[]
  rt: Runtime
  scenario: BeatContext['scenario']
  answers: Record<string, string>
  updatedAt: string
  queuedAt?: number
  /** Highest event number of earlier (archived) runs, so numbering keeps counting up. */
  seqBase?: number
  /** Runs kept by "Run again", oldest first. */
  past?: { id: string; run: RunState; events: RunEvent[] }[]
}

/** The mock keeps the stored shape of a workflow: repos without the computed `missing` flag. */
type StoredProject = Omit<Project, 'missing' | 'repos'> & { repos: Omit<Repo, 'missing'>[] }

interface State {
  projects: StoredProject[]
  /** Paths of repos whose folder is gone. */
  missingPaths: Set<string>
  /** The steps of each workflow, by workflow id. */
  workflows: Map<string, WorkflowDef>
  tasks: Map<string, MockTask>
  artifacts: Map<string, string>
  agents: AgentInfo[]
  previews: Map<string, ImportPreview>
  lastExport?: FlowSample
  pickCount: number
  importCount: number
  /** Counts the file picks made while adding a workflow (no workflow exists yet), to vary the sample files. */
  addImportCount: number
  updateCbs: Set<(taskId: string, state: RunState) => void>
  eventCbs: Set<(taskId: string, event: RunEvent) => void>
}

const PICK_FOLDERS = ['/Users/demo/code/notes-cli', '/Users/demo/code/docs-site', '/Users/demo/Documents/not-a-repo', '/Users/demo/code/billing-api']

function scenarioOf(name: string): BeatContext['scenario'] {
  const n = name.toLowerCase()
  if (n.includes('loop')) return 'loop'
  if (n.includes('crash') || n.includes('error')) return 'crash'
  return 'normal'
}

// ------------------------------------------------------------------ state

let state: State | undefined
const S = (): State => (state ??= seed())
const categoriesOf = (list: { category?: string }[]): string[] => [...new Set(list.flatMap((p) => (p.category ? [p.category] : [])))]

function seed(): State {
  const s: State = state = {
    projects: [],
    missingPaths: new Set(),
    workflows: new Map(),
    tasks: new Map(),
    artifacts: new Map(),
    agents: clone(SEED_AGENTS),
    previews: new Map(),
    pickCount: 0,
    importCount: 0,
    addImportCount: 0,
    updateCbs: new Set(),
    eventCbs: new Set()
  }
  if (params.has('empty')) return s

  const main = '/Users/demo/code/payments-service'
  const project: StoredProject = {
    id: 'p-payments',
    name: 'payments-service',
    // A backend and the web app in front of it: the agents see both.
    repos: [
      { name: 'payments-service', path: main },
      { name: 'payments-web', path: '/Users/demo/code/payments-web' }
    ],
    outputFolder: defaultOutputFolder(main),
    defaultAgent: 'claude',
    defaultModel: undefined,
    color: 'blue',
    category: 'Backend'
  }
  s.projects.push(project)
  if (params.has('missing')) s.missingPaths.add(main)
  s.workflows.set(project.id, clone(SEED_WORKFLOW))
  seedTasks(s, project)

  // A second workflow with one repo and a single step, so the sidebar shows more than one.
  const docs = '/Users/demo/code/docs-site'
  s.projects.push({ id: 'p-docs', name: 'docs-site', repos: [{ name: 'docs-site', path: docs }], outputFolder: defaultOutputFolder(docs), defaultAgent: 'claude', color: 'teal', category: 'Internal' })
  s.workflows.set('p-docs', {
    version: 1,
    name: 'Proofread',
    nodes: [{ id: 'proofread', name: 'Proofread', prompt: 'Proofread the pages named in {{task.input}} and fix typos.', inputs: ['task.input'], gate: 'review', permissions: 'edit' }]
  })
  return s
}

// ------------------------------------------------------------------ events and state pushes

function emit(t: MockTask, body: EventBody, ts = nowIso()): RunEvent {
  const ev = { ...body, seq: (t.events[t.events.length - 1]?.seq ?? t.seqBase ?? 0) + 1, ts } as RunEvent
  t.events.push(ev)
  for (const cb of S().eventCbs) cb(t.task.id, clone(ev))
  return ev
}

function commit(t: MockTask): void {
  if (!t.run) return
  t.run.updatedAt = nowIso()
  t.updatedAt = t.run.updatedAt
  const snap = clone(t.run)
  for (const cb of S().updateCbs) cb(t.task.id, snap)
}

function projectOf(t: MockTask): StoredProject {
  const p = S().projects.find((x) => x.id === t.task.projectId)
  if (!p) throw new Error('The workflow of this task no longer exists.')
  return p
}

function statusOf(t: MockTask): TaskStatus {
  return t.run?.status ?? 'not_started'
}

function summaryOf(t: MockTask): TaskSummary {
  const run = t.run
  const node = run?.workflow.nodes[run.currentIndex]
  return {
    ...clone(t.task),
    status: statusOf(t),
    currentStepName: run && run.status !== 'done' ? node?.name : undefined,
    updatedAt: t.updatedAt,
    runCount: (t.past?.length ?? 0) + (t.run ? 1 : 0)
  }
}

// ------------------------------------------------------------------ workflows and checks

interface FlowSample {
  fileName: string
  workflow: WorkflowDef
  agents: AgentInfo['id'][]
  skills: string[]
  bundled: boolean
  repos?: string[]
}

/** A shared flow whose skill is not bundled and whose second step needs an agent that may be missing. */
const SECURITY_SAMPLE: FlowSample = {
  fileName: 'security-review.flow',
  workflow: {
    version: 1,
    name: 'Security review',
    nodes: [
      { id: 'threat-model', name: 'Threat model', skill: '.claude/skills/threat-model', gate: 'review', permissions: 'read_only' },
      { id: 'scan', name: 'Scan for issues', prompt: 'Scan the changed files for security problems.', agent: 'copilot', inputs: ['steps.threat-model.output'], gate: 'auto', permissions: 'read_only' },
      { id: 'report', name: 'Report', prompt: 'Write a short report.', gate: 'review', permissions: 'edit' }
    ]
  },
  agents: ['claude', 'copilot'],
  skills: ['.claude/skills/threat-model'],
  bundled: false
}

/** A shared flow with bundled skills that refers to a second repository called "backend". */
const CONTRACT_SAMPLE: FlowSample = {
  fileName: 'api-contract-change.flow',
  workflow: {
    version: 1,
    name: 'API contract change',
    nodes: [
      { id: 'contract', name: 'Draft the contract', skill: '.claude/skills/api-contract', gate: 'review', permissions: 'read_only' },
      { id: 'backend', name: 'Update the backend', prompt: 'Implement the contract in the backend.', inputs: ['steps.contract.output'], gate: 'auto', permissions: 'edit', checks: [{ kind: 'command', command: 'npm test', repo: 'backend' }] },
      { id: 'client', name: 'Update the client', skill: 'backend:.claude/skills/client-sdk', inputs: ['steps.contract.output'], gate: 'review', permissions: 'edit' }
    ]
  },
  agents: ['claude'],
  skills: ['.claude/skills/api-contract', 'backend:.claude/skills/client-sdk'],
  bundled: true,
  repos: ['backend']
}

/** Skills of every repo. A skill in the main repo is written without a prefix, one in another repo as "repo:path". */
function skillsOf(projectId: string): SkillInfo[] {
  const project = S().projects.find((p) => p.id === projectId)
  if (!project) return []
  return project.repos.flatMap((r, i): SkillInfo[] => {
    const found = i > 0 ? [{ path: '.claude/skills/ui-review', name: 'ui-review', description: 'Review UI changes against the design.' }] : projectId === 'p-payments' ? SEED_SKILLS : SEED_SKILLS.slice(0, 1)
    return found.map((k) => ({ ...k, path: formatRepoRef(project.repos, r.name, k.path), repo: r.name }))
  }).concat([{ path: '~/.claude/skills/summarize', repo: '~/.claude/skills', external: true, name: 'summarize', description: 'Summarize a long text.' }])
}

function validate(projectId: string, def: WorkflowDef): ValidationIssue[] {
  const issues = validateWorkflowDef(def)
  const known = new Set(skillsOf(projectId).map((k) => k.path))
  const agents = S().agents
  const project = S().projects.find((p) => p.id === projectId)
  for (const n of def.nodes ?? []) {
    const label = n.name?.trim() || n.id
    if (n.skill?.trim() && !known.has(n.skill.trim().replace(/\/+$/, ''))) {
      issues.push({ level: 'error', nodeId: n.id, message: `"${label}": the skill "${n.skill}" was not found in the repositories of this workflow. Pick one from the list or fix the path.` })
    }
    for (const c of n.checks ?? []) {
      if (c.kind === 'command' && c.repo && !project?.repos.some((r) => r.name === c.repo)) {
        issues.push({ level: 'error', nodeId: n.id, message: `"${label}": a check runs in the repository "${c.repo}", which this workflow does not have.` })
      }
    }
    const agentId = n.agent ?? project?.defaultAgent
    const info = agents.find((a) => a.id === agentId)
    if (agentId && info && !info.installed) {
      issues.push({ level: 'error', nodeId: n.id, message: `"${label}" uses ${info.label}, which is not installed on this machine. ${info.fix ?? ''}`.trim() })
    }
  }
  return issues
}

function evaluateChecks(node: NodeDef, att: AttemptState, reviewPasses: boolean): CheckResult[] {
  return (node.checks ?? []).map((check): CheckResult => {
    switch (check.kind) {
      case 'file_exists':
        return { check, passed: true, message: `${check.path ?? 'output.md'} exists in ${baseName(att.dir)}.` }
      case 'command': {
        const fails = check.command.includes('fail')
        return fails
          ? { check, passed: false, message: 'The command exited with code 1.', output: `> ${check.command}\nTests: 2 failed, 40 passed` }
          : { check, passed: true, message: 'The command exited with code 0.', output: `> ${check.command}\nTests: 42 passed, 42 total` }
      }
      case 'verdict_file':
        return reviewPasses
          ? { check, passed: true, message: 'Verdict: pass.', output: verdictJson(true) }
          : { check, passed: false, message: 'Verdict: fail, 2 blocking issues.', output: verdictJson(false) }
    }
  })
}

// ------------------------------------------------------------------ attempts

function makeAttempt(t: MockTask, node: NodeDef, step: StepState, feedback: string | undefined, startedAt = nowIso()): AttemptState {
  const project = projectOf(t)
  const n = step.attempts.length + 1
  const agent = node.agent ?? project.defaultAgent
  const info = S().agents.find((a) => a.id === agent)
  const att: AttemptState = {
    n,
    status: 'running',
    agent,
    model: node.model ?? project.defaultModel,
    startedAt,
    dir: joinPath(t.task.dir, node.id, `attempt-${n}`),
    feedback,
    assumptionsMode: info ? !info.questionsSupported : false
  }
  step.attempts.push(att)
  return att
}

function beatContext(t: MockTask, node: NodeDef, att: AttemptState, step: StepState): BeatContext {
  const run = t.run as RunState
  const looper = run.workflow.nodes.find((n) => n.onFail?.goto === node.id)
  return {
    taskName: t.task.name,
    nodeId: node.id,
    nodeName: node.name,
    attempt: att.n,
    earlierAttempts: step.attempts.length - 1,
    earlierDone: step.attempts.filter((a) => a.status === 'done').length,
    iteration: looper ? (run.loops[looper.id] ?? 0) : 0,
    feedback: att.feedback,
    outputPath: joinPath(att.dir, 'output.md'),
    attemptDir: att.dir,
    scenario: t.scenario,
    questionsSupported: !att.assumptionsMode
  }
}

/** Writes the output files of a finished attempt and returns its check results. */
function finishOutputs(t: MockTask, node: NodeDef, att: AttemptState): CheckResult[] {
  const run = t.run as RunState
  const reviewPasses = t.scenario !== 'loop' && (run.loops[node.id] ?? 0) >= 1
  const outputPath = joinPath(att.dir, 'output.md')
  S().artifacts.set(
    outputPath,
    outputFor({
      taskName: t.task.name,
      nodeId: node.id,
      nodeName: node.name,
      attempt: att.n,
      feedback: att.feedback,
      reviewPasses,
      answers: t.answers,
      assumptions: !!att.assumptionsMode
    })
  )
  if (node.id === 'local-review') S().artifacts.set(joinPath(att.dir, 'verdict.json'), verdictJson(reviewPasses))
  att.outputPath = outputPath
  att.outputSource = att.agent === 'gemini' ? 'final_message' : 'file'
  if (node.id === 'implement' || node.id === 'open-pr') {
    const { repos } = projectOf(t)
    att.changedFiles = ['src/refunds/RefundService.ts', 'src/refunds/refundRoutes.ts', 'src/refunds/__tests__/RefundService.test.ts']
    // Files in the other repos are written "repo:path".
    if (repos[1]) att.changedFiles.push(formatRepoRef(repos, repos[1].name, 'src/refunds/RefundButton.tsx'))
  }
  att.checkResults = evaluateChecks(node, att, reviewPasses)
  return att.checkResults
}

// ------------------------------------------------------------------ the simulated engine

type Decision = { kind: 'approve'; edited?: string } | { kind: 'redo'; feedback?: string } | { kind: 'continue' } | { kind: 'stop' }

interface ExecOpts {
  feedback?: string
  /** Re-enter at the pending gate of the current step instead of running it again. */
  atGate?: boolean
  preset?: Decision
}

/** A task holds every repo of its workflow. Another task that shares any of them has to wait. */
function holderOf(t: MockTask): MockTask | undefined {
  const mine = new Set(projectOf(t).repos.map((r) => r.path))
  for (const o of S().tasks.values()) {
    if (o === t || (o.run?.status !== 'running' && o.run?.status !== 'waiting')) continue
    if (projectOf(o).repos.some((r) => mine.has(r.path))) return o
  }
  return undefined
}

function begin(t: MockTask, opts: ExecOpts = {}): void {
  const run = t.run as RunState
  const holder = opts.atGate ? undefined : holderOf(t)
  if (holder) {
    run.status = 'queued'
    run.queuedBehind = holder.task.id
    t.queuedAt ??= Date.now()
    emit(t, { type: 'run', message: `Queued. Waiting for "${holder.task.name}" to release the repositories.` })
    commit(t)
    return
  }
  t.queuedAt = undefined
  run.queuedBehind = undefined
  run.status = 'running'
  const gen = ++t.rt.gen
  execute(t, gen, opts)
    .catch((e: unknown) => {
      if (t.rt.gen !== gen) return
      run.status = 'failed'
      run.pending = {
        kind: 'error',
        nodeId: run.workflow.nodes[run.currentIndex]?.id ?? '',
        attempt: 1,
        error: { title: 'The run stopped because of an internal error', reason: e instanceof Error ? e.message : String(e), fix: 'Retry the step. If it happens again, open the log.' }
      }
      commit(t)
    })
    .finally(() => drainQueue())
}

/** Starts queued tasks, oldest first, whose repos are free now. */
function drainQueue(): void {
  const queued = [...S().tasks.values()].filter((x) => x.run?.status === 'queued').sort((a, b) => (a.queuedAt ?? 0) - (b.queuedAt ?? 0))
  for (const next of queued) if (!holderOf(next)) begin(next)
}

/** Resolves false when the run was stopped meanwhile. */
function sleeper(t: MockTask, gen: number) {
  return (ms: number) =>
    new Promise<boolean>((resolve) => {
      setTimeout(() => resolve(t.rt.gen === gen), ms * SPEED)
    })
}

function waitFor<T>(t: MockTask, key: string): Promise<T | typeof STOP> {
  return new Promise((resolve) => {
    t.rt.waiters.set(key, (v) => {
      t.rt.waiters.delete(key)
      resolve(v as T | typeof STOP)
    })
  })
}

function failStep(t: MockTask, node: NodeDef, step: StepState, att: AttemptState, error: UserError): void {
  const run = t.run as RunState
  att.status = 'failed'
  att.endedAt = nowIso()
  att.error = error
  step.status = 'failed'
  run.status = 'failed'
  run.pending = { kind: 'error', nodeId: node.id, attempt: att.n, error }
  emit(t, { type: 'error', nodeId: node.id, attempt: att.n, error })
  commit(t)
}

async function runAttempt(t: MockTask, gen: number, node: NodeDef, step: StepState, feedback: string | undefined): Promise<'ok' | 'failed' | 'stopped'> {
  const run = t.run as RunState
  const sleep = sleeper(t, gen)
  const att = makeAttempt(t, node, step, feedback)
  step.status = 'running'
  run.status = 'running'
  run.pending = undefined
  emit(t, { type: 'run', nodeId: node.id, attempt: att.n, message: `Started "${node.name}" (attempt ${att.n}) with ${AGENT_LABELS[att.agent]}${att.model ? `, model ${att.model}` : ''}.` })
  commit(t)

  const scope = { nodeId: node.id, attempt: att.n }
  const info = S().agents.find((a) => a.id === att.agent)
  if (!info?.installed) {
    await sleep(500)
    failStep(t, node, step, att, {
      title: `${AGENT_LABELS[att.agent]} was not found`,
      reason: 'The command-line tool for this agent is not installed or is not on your PATH.',
      fix: info?.fix ?? 'Install the agent, then retry the step.',
      action: { label: 'Open workflow settings', kind: 'open_settings' }
    })
    return 'failed'
  }
  if (info.problem) {
    await sleep(500)
    failStep(t, node, step, att, {
      title: `${AGENT_LABELS[att.agent]} is not signed in`,
      reason: info.problem,
      fix: info.fix ?? 'Sign in with the agent in a terminal, then retry the step.',
      action: { label: 'Open workflow settings', kind: 'open_settings' }
    })
    return 'failed'
  }
  if (att.model && /invalid|unknown/i.test(att.model)) {
    await sleep(600)
    failStep(t, node, step, att, {
      title: `The model "${att.model}" is not available`,
      reason: `${AGENT_LABELS[att.agent]} does not know a model with this name, or your account cannot use it.`,
      fix: 'Clear the model in the step settings to use the default, or type a model your account can use.',
      action: { label: 'Edit the workflow', kind: 'edit_workflow', target: node.id }
    })
    return 'failed'
  }
  if (node.skill && !skillsOf(t.task.projectId).some((k) => k.path === node.skill)) {
    await sleep(400)
    failStep(t, node, step, att, {
      title: `The skill "${node.skill}" was not found`,
      reason: 'The skill folder does not exist in the repo (it may have been moved or deleted).',
      fix: 'Pick an existing skill in the workflow editor, then retry the step.',
      action: { label: 'Edit the workflow', kind: 'edit_workflow', target: node.id }
    })
    return 'failed'
  }

  const beats: Beat[] = beatsFor(beatContext(t, node, att, step))
  for (const beat of beats) {
    if (!(await sleep(beat.wait ?? 450))) return 'stopped'
    switch (beat.type) {
      case 'agent': {
        emit(t, { ...scope, type: 'agent', event: beat.event })
        break
      }
      case 'fail': {
        failStep(t, node, step, att, beat.error)
        return 'failed'
      }
      case 'ask': {
        const id = newId('q')
        step.status = 'waiting_input'
        run.status = 'waiting'
        run.pending = { kind: 'question', id, nodeId: node.id, attempt: att.n, questions: beat.questions }
        emit(t, { ...scope, type: 'question', id, questions: beat.questions })
        commit(t)
        const answers = await waitFor<Record<string, string>>(t, id)
        if (answers === STOP) return 'stopped'
        Object.assign(t.answers, answers)
        emit(t, { ...scope, type: 'answer', id, answers })
        step.status = 'running'
        run.status = 'running'
        run.pending = undefined
        commit(t)
        emit(t, { ...scope, type: 'agent', event: { type: 'text', text: 'Thanks, continuing with your answer. ' } })
        break
      }
      case 'permit': {
        const id = newId('perm')
        step.status = 'waiting_input'
        run.status = 'waiting'
        run.pending = { kind: 'permission', id, nodeId: node.id, attempt: att.n, request: beat.request }
        emit(t, { ...scope, type: 'permission', id, request: beat.request })
        commit(t)
        const allow = await waitFor<boolean>(t, id)
        if (allow === STOP) return 'stopped'
        emit(t, { ...scope, type: 'permission_decision', id, allow })
        step.status = 'running'
        run.status = 'running'
        run.pending = undefined
        commit(t)
        if (!allow) emit(t, { ...scope, type: 'agent', event: { type: 'notice', text: 'Permission denied. The agent continues without running that command.' } })
        break
      }
    }
  }
  if (!(await sleep(300))) return 'stopped'

  const results = finishOutputs(t, node, att)
  if (att.outputSource === 'final_message') {
    emit(t, { ...scope, type: 'agent', event: { type: 'notice', text: 'The agent did not write the output file, so its final message was used as the output.' } })
  }
  if (results.length) emit(t, { ...scope, type: 'check', results })
  att.costUsd = Math.round((0.04 + att.n * 0.03) * 100) / 100
  emit(t, { ...scope, type: 'agent', event: { type: 'usage', costUsd: att.costUsd } })
  att.status = 'done'
  att.endedAt = nowIso()
  commit(t)
  return 'ok'
}

async function execute(t: MockTask, gen: number, opts: ExecOpts): Promise<void> {
  const run = t.run as RunState
  const nodes = run.workflow.nodes
  const alive = () => t.rt.gen === gen
  let feedback = opts.feedback
  let atGate = !!opts.atGate
  let preset = opts.preset

  if (run.currentIndex === 0 && run.steps.every((s) => s.attempts.length === 0)) {
    emit(t, { type: 'run', message: `Run started. Workflow "${run.workflow.name}" snapshot taken (${nodes.length} steps).` })
  } else if (!atGate) {
    emit(t, { type: 'run', message: 'Run resumed.' })
  }
  commit(t)

  while (run.currentIndex < nodes.length) {
    if (!alive()) return
    const node = nodes[run.currentIndex]
    const step = run.steps[run.currentIndex]

    if (!atGate) {
      const outcome = await runAttempt(t, gen, node, step, feedback)
      feedback = undefined
      if (outcome !== 'ok') return // failed: state already set. stopped: stopRun set it.
    }
    atGate = false
    const att = step.attempts[step.attempts.length - 1]
    const results = att.checkResults ?? []
    const checksFailed = results.some((r) => !r.passed)
    const scope = { nodeId: node.id, attempt: att.n }

    const needsReview = node.gate === 'review' || (node.gate === 'auto_unless_blocked' && checksFailed && !node.onFail)
    if (needsReview) {
      const reason: 'gate' | 'checks_failed' = node.gate === 'review' ? 'gate' : 'checks_failed'
      if (!preset) {
        step.status = 'waiting_review'
        run.status = 'waiting'
        run.pending = { kind: 'review', nodeId: node.id, attempt: att.n, reason }
        emit(t, { ...scope, type: 'gate', message: reason === 'gate' ? `"${node.name}" is waiting for your review.` : `Checks failed and there is no loop-back. "${node.name}" is waiting for your review.` })
        commit(t)
      }
      const decision = preset ?? (await waitFor<Decision>(t, 'review'))
      preset = undefined
      if (decision === STOP) return
      run.pending = undefined
      run.status = 'running'
      if (decision.kind === 'redo') {
        step.status = 'running'
        feedback = decision.feedback?.trim() || undefined
        emit(t, { ...scope, type: 'gate', message: feedback ? `Redo requested with feedback: ${feedback}` : 'Redo requested.' })
        commit(t)
        continue
      }
      if (decision.kind === 'approve') {
        if (decision.edited !== undefined) {
          const p = joinPath(att.dir, 'output.edited.md')
          S().artifacts.set(p, decision.edited)
          att.approvedPath = p
          att.edited = true
        } else att.approvedPath = att.outputPath
        step.status = 'done'
        emit(t, { ...scope, type: 'gate', message: att.edited ? 'Approved with your edits.' : 'Approved.' })
        run.currentIndex++
        commit(t)
        continue
      }
      return
    }

    if (node.gate === 'auto_unless_blocked' && checksFailed && node.onFail) {
      const max = node.onFail.maxIterations
      let used = run.loops[node.id] ?? 0
      if (used >= max) {
        if (!preset) {
          step.status = 'waiting_review'
          run.status = 'waiting'
          run.pending = { kind: 'loop_limit', nodeId: node.id, attempt: att.n, goto: node.onFail.goto, iterations: used }
          emit(t, { ...scope, type: 'gate', message: `Loop limit reached: ${used} of ${max} passes used.` })
          commit(t)
        }
        const decision = preset ?? (await waitFor<Decision>(t, 'loop'))
        preset = undefined
        if (decision === STOP) return
        run.pending = undefined
        if (decision.kind !== 'continue') {
          step.status = 'stopped'
          att.status = 'stopped'
          run.status = 'stopped'
          emit(t, { ...scope, type: 'run', message: 'Stopped at the loop limit.' })
          commit(t)
          return
        }
        run.loops[node.id] = 0
        used = 0
        run.status = 'running'
      }
      const target = nodes.findIndex((n) => n.id === node.onFail?.goto)
      run.loops[node.id] = used + 1
      const failures = results.filter((r) => !r.passed).map((r) => r.message)
      feedback = `Checks failed in "${node.name}": ${failures.join(' ')} Fix these and try again.`
      emit(t, { ...scope, type: 'loop', from: node.id, to: node.onFail.goto, iteration: used + 1, max })
      for (let j = target; j <= run.currentIndex; j++) run.steps[j].status = 'pending'
      run.currentIndex = target
      commit(t)
      continue
    }

    step.status = 'done'
    att.approvedPath = att.outputPath
    run.currentIndex++
    commit(t)
  }

  const last = run.steps[run.steps.length - 1]
  const lastAttempt = last?.attempts[last.attempts.length - 1]
  run.status = 'done'
  run.pending = undefined
  run.finalOutputPath = lastAttempt?.approvedPath ?? lastAttempt?.outputPath
  run.currentIndex = Math.max(0, nodes.length - 1)
  emit(t, { type: 'run', message: 'All steps finished.' })
  commit(t)
}

/** Delivers a user answer to the waiting engine, or re-enters the engine when the app was restarted. */
function deliver(t: MockTask, key: string, value: unknown, reenter?: ExecOpts): void {
  const waiter = t.rt.waiters.get(key)
  if (waiter) {
    waiter(value)
    return
  }
  if (!reenter) throw new Error('This request is no longer active. It may have been answered already.')
  begin(t, reenter)
}

function stopTask(t: MockTask): void {
  const run = t.run
  if (!run) return
  t.rt.gen++
  for (const w of [...t.rt.waiters.values()]) w(STOP)
  t.rt.waiters.clear()
  const node = run.workflow.nodes[run.currentIndex]
  const step = run.steps[run.currentIndex]
  const att = step?.attempts[step.attempts.length - 1]
  if (step && step.status !== 'done' && step.status !== 'pending') step.status = 'stopped'
  if (att && att.status === 'running') {
    att.status = 'stopped'
    att.endedAt = nowIso()
  }
  run.status = 'stopped'
  run.pending = undefined
  run.queuedBehind = undefined
  t.queuedAt = undefined
  emit(t, { type: 'run', nodeId: node?.id, attempt: att?.n, message: 'Stopped by you.' })
  commit(t)
  drainQueue()
}

// ------------------------------------------------------------------ seed data

function addTask(s: State, project: StoredProject, name: string, files: string[], createdMinAgo: number, fixedId?: string): MockTask {
  const slug = safeFolderName(name) || 'task'
  const dir = joinPath(project.outputFolder, slug)
  const inputFiles = files.map((f) => joinPath(dir, 'input', baseName(f)))
  inputFiles.forEach((p, i) =>
    s.artifacts.set(p, `# ${name}\n\nAs a support agent I want to refund a captured payment, so that customers get their money back without a manual transfer.\n\nOriginal file: ${files[i]}\n`)
  )
  const created = isoAgo(createdMinAgo)
  const t: MockTask = {
    task: { id: fixedId ?? newId('task'), projectId: project.id, name, slug, dir, createdAt: created, inputFiles },
    run: null,
    events: [],
    rt: { gen: 0, waiters: new Map() },
    scenario: scenarioOf(name),
    answers: {},
    updatedAt: created
  }
  s.tasks.set(t.task.id, t)
  return t
}

function initRun(t: MockTask, def: WorkflowDef, status: RunState['status'], startedMinAgo: number): RunState {
  const run: RunState = {
    taskId: t.task.id,
    status,
    workflow: clone(def),
    steps: def.nodes.map((n) => ({ nodeId: n.id, status: 'pending', attempts: [] })),
    currentIndex: 0,
    loops: {},
    startedAt: isoAgo(startedMinAgo),
    updatedAt: isoAgo(startedMinAgo)
  }
  t.run = run
  return run
}

interface SynthOpts {
  status: AttemptState['status']
  feedback?: string
  passes?: boolean
  error?: UserError
  /** Minutes ago the attempt started. */
  at: number
  /** Cut the script short, as when the app was closed mid-step. */
  truncate?: boolean
}

/** Builds a finished (or cut off) attempt and its events without running timers. */
function synthAttempt(t: MockTask, node: NodeDef, step: StepState, o: SynthOpts): AttemptState {
  const run = t.run as RunState
  const startMs = Date.now() - o.at * 60_000
  const att = makeAttempt(t, node, step, o.feedback, new Date(startMs).toISOString())
  const scope = { nodeId: node.id, attempt: att.n }
  let k = 0
  const ts = () => new Date(startMs + 2000 * ++k).toISOString()
  emit(t, { ...scope, type: 'run', message: `Started "${node.name}" (attempt ${att.n}) with ${AGENT_LABELS[att.agent]}.` }, ts())

  let beats = beatsFor(beatContext(t, node, att, step)).filter((b) => b.type !== 'fail')
  if (o.truncate) beats = beats.slice(0, Math.max(2, Math.floor(beats.length * 0.55)))
  for (const b of beats) {
    if (b.type === 'agent') emit(t, { ...scope, type: 'agent', event: b.event }, ts())
    else if (b.type === 'ask') {
      const id = newId('q')
      emit(t, { ...scope, type: 'question', id, questions: b.questions }, ts())
      t.answers = { api: 'v2', notes: 'Keep the v1 endpoint untouched.' }
      emit(t, { ...scope, type: 'answer', id, answers: t.answers }, ts())
    } else if (b.type === 'permit') {
      const id = newId('perm')
      emit(t, { ...scope, type: 'permission', id, request: b.request }, ts())
      emit(t, { ...scope, type: 'permission_decision', id, allow: true }, ts())
    }
  }

  if (o.error) {
    att.status = 'failed'
    att.error = o.error
    att.endedAt = new Date(startMs + 2000 * ++k).toISOString()
    emit(t, { ...scope, type: 'error', error: o.error }, ts())
    return att
  }
  if (o.truncate) {
    att.status = 'interrupted'
    return att
  }
  const loopsBefore = run.loops[node.id]
  if (o.passes !== undefined) run.loops[node.id] = o.passes ? 1 : 0
  const results = finishOutputs(t, node, att)
  if (o.passes !== undefined) {
    if (loopsBefore === undefined) delete run.loops[node.id]
    else run.loops[node.id] = loopsBefore
  }
  if (results.length) emit(t, { ...scope, type: 'check', results }, ts())
  att.costUsd = Math.round((0.04 + att.n * 0.03) * 100) / 100
  att.status = o.status
  att.endedAt = new Date(startMs + 2000 * ++k).toISOString()
  return att
}

function seedTasks(s: State, project: StoredProject): void {
  const def = s.workflows.get(project.id) as WorkflowDef
  const [design, plan, implement, review, pr] = def.nodes

  // ABC-101: done, with one loop-back and an edited design.
  {
    const t = addTask(s, project, 'ABC-101', ['/Users/demo/Downloads/ABC-101.md'], 600, 'task-abc-101')
    const run = initRun(t, def, 'running', 590)
    const done = (node: NodeDef, o: Partial<SynthOpts> & { at: number }) => {
      const step = run.steps.find((x) => x.nodeId === node.id) as StepState
      const att = synthAttempt(t, node, step, { status: 'done', ...o })
      att.approvedPath = att.outputPath
      return { step, att }
    }
    const d = done(design, { at: 580 })
    const edited = joinPath(d.att.dir, 'output.edited.md')
    s.artifacts.set(edited, `${s.artifacts.get(d.att.outputPath as string)}\n\n## Added by you\n\n- Keep the old endpoint working for one more release.`)
    d.att.approvedPath = edited
    d.att.edited = true
    d.step.status = 'done'
    emit(t, { type: 'gate', nodeId: design.id, attempt: 1, message: 'Approved with your edits.' }, isoAgo(575))
    done(plan, { at: 570 }).step.status = 'done'
    done(implement, { at: 560 }).step.status = 'done'
    const r1 = done(review, { at: 550, passes: false })
    emit(t, { type: 'loop', nodeId: review.id, attempt: 1, from: review.id, to: implement.id, iteration: 1, max: 3 }, isoAgo(549))
    run.loops[review.id] = 1
    r1.step.status = 'pending'
    done(implement, { at: 545, feedback: 'Checks failed in "Local review": Verdict: fail, 2 blocking issues. Fix these and try again.' }).step.status = 'done'
    const r2 = done(review, { at: 535, passes: true })
    r2.step.status = 'done'
    const p = done(pr, { at: 525 })
    p.step.status = 'done'
    emit(t, { type: 'gate', nodeId: pr.id, attempt: 1, message: 'Approved.' }, isoAgo(520))
    run.currentIndex = 4
    run.status = 'done'
    run.finalOutputPath = p.att.approvedPath
    emit(t, { type: 'run', message: 'All steps finished.' }, isoAgo(519))
    t.updatedAt = isoAgo(519)
    run.updatedAt = t.updatedAt
  }

  // ABC-102: waiting for review of the second design attempt.
  {
    const t = addTask(s, project, 'ABC-102', ['/Users/demo/Downloads/ABC-102.md'], 50, 'task-abc-102')
    const run = initRun(t, def, 'waiting', 45)
    const step = run.steps[0]
    const a1 = synthAttempt(t, design, step, { status: 'done', at: 44 })
    emit(t, { type: 'gate', nodeId: design.id, attempt: 1, message: 'Redo requested with feedback: Add a rollout section and call out the risks.' }, isoAgo(36))
    const a2 = synthAttempt(t, design, step, { status: 'done', at: 35, feedback: 'Add a rollout section and call out the risks.' })
    void a1
    step.status = 'waiting_review'
    run.pending = { kind: 'review', nodeId: design.id, attempt: a2.n, reason: 'gate' }
    emit(t, { type: 'gate', nodeId: design.id, attempt: a2.n, message: `"${design.name}" is waiting for your review.` }, isoAgo(30))
    t.updatedAt = isoAgo(30)
    run.updatedAt = t.updatedAt
  }

  // ABC-103: failed at Implement.
  {
    const t = addTask(s, project, 'ABC-103', ['/Users/demo/Downloads/ABC-103.md'], 200, 'task-abc-103')
    const run = initRun(t, def, 'failed', 190)
    const d = synthAttempt(t, design, run.steps[0], { status: 'done', at: 185 })
    d.approvedPath = d.outputPath
    run.steps[0].status = 'done'
    const p = synthAttempt(t, plan, run.steps[1], { status: 'done', at: 175 })
    p.approvedPath = p.outputPath
    run.steps[1].status = 'done'
    const error: UserError = {
      title: 'The agent stopped unexpectedly',
      reason: 'The Claude Code process exited with code 1 while editing files. This usually means it lost its login or ran out of quota.',
      fix: 'Check that "claude" works in a terminal, then retry this step. Nothing from earlier steps is lost.',
      action: { label: 'Open the attempt folder', kind: 'open_path', target: joinPath(t.task.dir, implement.id, 'attempt-1') },
      detail: 'claude: error: authentication required\n  at refresh (cli.js:1042)\nexit code 1'
    }
    const a = synthAttempt(t, implement, run.steps[2], { status: 'failed', at: 170, error })
    run.steps[2].status = 'failed'
    run.currentIndex = 2
    run.pending = { kind: 'error', nodeId: implement.id, attempt: a.n, error }
    t.updatedAt = isoAgo(168)
    run.updatedAt = t.updatedAt
  }

  // ABC-104: not started.
  addTask(s, project, 'ABC-104', ['/Users/demo/Downloads/ABC-104.md'], 20, 'task-abc-104')

  // ABC-105: interrupted when the app was closed.
  {
    const t = addTask(s, project, 'ABC-105', ['/Users/demo/Downloads/ABC-105.md'], 1500, 'task-abc-105')
    const run = initRun(t, def, 'interrupted', 1490)
    const d = synthAttempt(t, design, run.steps[0], { status: 'done', at: 1480 })
    d.approvedPath = d.outputPath
    run.steps[0].status = 'done'
    const p = synthAttempt(t, plan, run.steps[1], { status: 'done', at: 1470 })
    p.approvedPath = p.outputPath
    run.steps[1].status = 'done'
    synthAttempt(t, implement, run.steps[2], { status: 'interrupted', at: 1460, truncate: true })
    run.steps[2].status = 'interrupted'
    run.currentIndex = 2
    t.updatedAt = isoAgo(1458)
    run.updatedAt = t.updatedAt
  }
}

// ------------------------------------------------------------------ the Api

function taskOrThrow(id: string): MockTask {
  const t = S().tasks.get(id)
  if (!t) throw new Error('This task no longer exists.')
  return t
}

function projectOrThrow(id: string): StoredProject {
  const p = S().projects.find((x) => x.id === id)
  if (!p) throw new Error('This workflow no longer exists.')
  return p
}

function withMissing(p: StoredProject): Project {
  const repos = p.repos.map((r): Repo => ({ ...r, missing: S().missingPaths.has(r.path) || undefined }))
  return { ...clone(p), repos, missing: repos.some((r) => r.missing) || undefined }
}

const notAGit = (path: string) =>
  new Error(`"${baseName(path)}" is not a git repository, so it cannot be used. Choose the folder that contains the .git folder.`)

/** Checks a list of repo paths and gives each one a name. Names of repos that stay are kept. */
function repoList(paths: string[], keep: Omit<Repo, 'missing'>[] = []): Omit<Repo, 'missing'>[] {
  const clean = paths.map((p) => p.trim()).filter(Boolean)
  if (!clean.length) throw new Error('Add at least one git repository.')
  const dup = clean.find((p, i) => clean.indexOf(p) !== i)
  if (dup) throw new Error(`"${baseName(dup)}" is in the list twice. Each repository can be added once.`)
  for (const p of clean) if (p.includes('not-a-repo')) throw notAGit(p)
  const taken: string[] = []
  return clean.map((path) => {
    const kept = keep.find((r) => r.path === path)
    const name = kept && !taken.includes(kept.name) ? kept.name : uniqueRepoName(path, [...taken, ...keep.map((r) => r.name)])
    taken.push(name)
    return { name, path }
  })
}

function checkFolderWritable(path: string): void {
  if (/^\/(System|usr|bin|sbin)\b/.test(path) || /readonly|read-only/i.test(path)) {
    throw new Error(`The output folder "${path}" is not writable. Choose a folder inside your home folder.`)
  }
}

function checkExample(raw: string | undefined): string | undefined {
  const text = normalizeExampleInput(raw)
  if (text && text.length > MAX_EXAMPLE_INPUT_LENGTH) throw new Error(`The example input is ${text.length} characters long. The most it can have is ${MAX_EXAMPLE_INPUT_LENGTH}.`)
  return text
}

const askThreads = new Map<string, AskThread[]>()
const askTimers = new Map<string, ReturnType<typeof setInterval>>()
const askCbs = new Set<(taskId: string, attemptDir: string, thread: AskThread) => void>()

export const mockApi: Api = {
  async detectAgents() {
    await latency(200)
    return clone(S().agents)
  },
  async pickFolder() {
    await latency(80)
    return PICK_FOLDERS[S().pickCount++ % PICK_FOLDERS.length]
  },
  async pickFiles() {
    await latency(80)
    return [`/Users/demo/Downloads/TICKET-${100 + Math.floor(Math.random() * 900)}.md`]
  },
  pathsForFiles(files) {
    return files.map((f) => `/Users/demo/Downloads/${f.name}`)
  },
  async revealInFinder(path) {
    await latency()
    notify(`Would reveal in Finder: ${path}`)
  },
  async openInEditor(path) {
    await latency()
    notify(`Would open in the editor: ${path}`)
  },
  async openProjectInEditor(projectId) {
    await latency()
    const p = projectOrThrow(projectId)
    notify(`Would open in the editor: ${p.repos.map((r) => r.name).join(', ')}${p.repos.length > 1 ? ' (one window)' : ''}`)
  },
  async openPath(path) {
    await latency()
    notify(`Would open: ${path}`)
  },

  async listProjects() {
    await latency()
    return S().projects.map(withMissing)
  },
  async addProject(input: NewProjectInput) {
    await latency(150)
    const s = S()
    const repos = repoList(input.repoPaths)
    const outputFolder = input.outputFolder?.trim() || defaultOutputFolder(repos[0].path)
    checkFolderWritable(outputFolder)
    const fromFlow = input.fromFlow ? s.previews.get(input.fromFlow) : undefined
    if (input.fromFlow && !fromFlow) throw new Error('This import preview has expired. Choose the file again.')
    const project: StoredProject = {
      id: newId('p'),
      name: input.name?.trim() || baseName(repos[0].path),
      repos,
      outputFolder,
      defaultAgent: input.defaultAgent,
      defaultModel: input.defaultModel?.trim() || undefined,
      color: input.color ?? leastUsedColor(s.projects.map((p) => p.color)),
      category: normalizeCategory(input.category, categoriesOf(s.projects)),
      exampleInput: checkExample(input.exampleInput)
    }
    if (!isWorkflowColor(project.color)) throw new Error(`"${String(project.color)}" is not one of the colors a workflow can have.`)
    s.projects.push(project)
    if (fromFlow && input.fromFlow) {
      // The steps join the new workflow, which keeps its own name.
      s.workflows.set(project.id, { ...clone(fromFlow.workflow), name: project.name })
      s.previews.delete(input.fromFlow)
    }
    return withMissing(project)
  },
  async updateProject(id, patch) {
    await latency()
    const p = projectOrThrow(id)
    if (patch.outputFolder !== undefined) checkFolderWritable(patch.outputFolder)
    if (patch.name !== undefined && !patch.name.trim()) throw new Error('The workflow needs a name.')
    if (patch.color !== undefined && !isWorkflowColor(patch.color)) throw new Error(`"${String(patch.color)}" is not one of the colors a workflow can have.`)
    if (patch.repoPaths) p.repos = repoList(patch.repoPaths, p.repos)
    const { defaultModel, repoPaths: _repoPaths, category, exampleInput, ...rest } = patch
    Object.assign(p, rest)
    if (exampleInput !== undefined) p.exampleInput = checkExample(exampleInput)
    if (category !== undefined) p.category = normalizeCategory(category, categoriesOf(S().projects.filter((o) => o !== p)))
    if ('defaultModel' in patch) p.defaultModel = defaultModel?.trim() || undefined
    return withMissing(p)
  },
  async arrangeProjects(items) {
    await latency(60)
    const s = S()
    const byId = new Map(s.projects.map((p) => [p.id, p]))
    const seen = new Set<string>()
    const categories: string[] = []
    const arranged: StoredProject[] = []
    for (const item of items) {
      const p = byId.get(item.id)
      if (!p || seen.has(item.id)) continue
      seen.add(item.id)
      p.category = normalizeCategory(item.category, categories)
      if (p.category && !categories.includes(p.category)) categories.push(p.category)
      arranged.push(p)
    }
    s.projects = [...arranged, ...s.projects.filter((p) => !seen.has(p.id))]
    return s.projects.map(withMissing)
  },
  async removeProject(id) {
    await latency()
    const s = S()
    projectOrThrow(id)
    for (const [tid, t] of s.tasks) {
      if (t.task.projectId === id) {
        t.rt.gen++
        for (const w of t.rt.waiters.values()) w(STOP)
        s.tasks.delete(tid)
      }
    }
    s.projects = s.projects.filter((p) => p.id !== id)
    s.workflows.delete(id)
    drainQueue()
  },
  async relocateRepo(id, repoName, repoPath) {
    await latency(120)
    const p = projectOrThrow(id)
    const repo = p.repos.find((r) => r.name === repoName)
    if (!repo) throw new Error(`This workflow has no repository named "${repoName}".`)
    if (repoPath.includes('not-a-repo')) throw notAGit(repoPath)
    if (p.repos.some((r) => r !== repo && r.path === repoPath)) throw new Error(`"${baseName(repoPath)}" is already in this workflow.`)
    S().missingPaths.delete(repo.path)
    repo.path = repoPath
    return withMissing(p)
  },
  async listSkills(projectId) {
    await latency()
    projectOrThrow(projectId)
    return clone(skillsOf(projectId))
  },

  async inspectSkill(folder) {
    await latency()
    if (/no-skill/.test(folder)) throw new Error(`There is no SKILL.md in "${folder}". Choose the folder that contains SKILL.md.`)
    return { path: folder, repo: 'On this computer', external: true, name: baseName(folder) }
  },

  async getWorkflow(projectId) {
    await latency()
    projectOrThrow(projectId)
    const w = S().workflows.get(projectId)
    return w ? clone(w) : null
  },
  async saveWorkflow(projectId, def) {
    await latency(100)
    projectOrThrow(projectId)
    const errors = validateWorkflowDef(def).filter((i) => i.level === 'error')
    if (errors.length) throw new Error(`The workflow was not saved because it has errors. ${errors[0].message}`)
    S().workflows.set(projectId, clone(def))
  },
  async validateWorkflow(projectId, def) {
    await latency(60)
    return validate(projectId, def)
  },
  async exportWorkflow(projectId, opts) {
    await latency(150)
    const def = S().workflows.get(projectId)
    if (!def) throw new Error('This workflow has no saved steps to export. Save them first.')
    const fileName = `${slugify(def.name, 'workflow')}.flow`
    S().lastExport = {
      fileName,
      workflow: clone(def),
      agents: [...new Set(def.nodes.map((n) => n.agent ?? projectOrThrow(projectId).defaultAgent))],
      skills: [...new Set(def.nodes.map((n) => n.skill).filter((x): x is string => !!x))],
      bundled: opts.bundleSkills
    }
    return `/Users/demo/Downloads/${fileName}`
  },
  async importPreview(projectId) {
    await latency(200)
    const s = S()
    if (projectId) projectOrThrow(projectId)
    let src: FlowSample
    if (projectId) {
      s.importCount++
      // Alternates between a sample flow with a missing skill and agent, and the last exported flow.
      src = s.lastExport && s.importCount % 2 === 0 ? s.lastExport : SECURITY_SAMPLE
    } else {
      // Adding a workflow: cycles through a sample without bundled skills, one with bundled skills that
      // refers to a second repository, and the last exported flow.
      s.addImportCount++
      const n = s.addImportCount % 3
      src = n === 1 ? SECURITY_SAMPLE : n === 2 ? CONTRACT_SAMPLE : (s.lastExport ?? CONTRACT_SAMPLE)
    }
    const missing: ImportPreview['missing'] = []
    // Skills can only be checked against the repos of an existing workflow.
    if (projectId && !src.bundled) {
      const known = new Set(skillsOf(projectId).map((k) => k.path))
      for (const sk of src.skills) {
        if (!known.has(sk)) missing.push({ kind: 'skill', name: sk, fix: `Add the skill folder "${sk}" to one of the repositories, or open the workflow and pick another skill for that step.` })
      }
    }
    for (const a of src.agents) {
      const info = s.agents.find((x) => x.id === a)
      if (info && !info.installed) missing.push({ kind: 'agent', name: info.label, fix: info.fix ?? `Install ${info.label}.` })
    }
    const preview: ImportPreview = {
      token: newId('imp'),
      fileName: src.fileName,
      workflow: clone(src.workflow),
      manifest: {
        format: 'skill-workflow/1',
        name: src.workflow.name,
        exportedAt: nowIso(),
        agents: src.agents,
        skills: src.skills,
        bundled: src.bundled,
        ...(src.repos?.length ? { repos: src.repos } : {})
      },
      missing,
      ...(projectId ? { willAddSkills: [] } : {})
    }
    s.previews.set(preview.token, preview)
    return clone(preview)
  },
  async importApply(projectId, token, _options) {
    await latency(150)
    const s = S()
    projectOrThrow(projectId)
    const preview = s.previews.get(token)
    if (!preview) throw new Error('This import is no longer valid. Choose the file again.')
    s.workflows.set(projectId, clone(preview.workflow))
    s.previews.delete(token)
    return { name: preview.workflow.name }
  },

  async listTasks(projectId) {
    await latency()
    projectOrThrow(projectId)
    return [...S().tasks.values()].filter((t) => t.task.projectId === projectId).map(summaryOf)
  },
  async createTask(projectId, name, inputFiles, options) {
    const inputText = options?.inputText
    await latency(120)
    const project = projectOrThrow(projectId)
    const trimmed = name.trim()
    if (!trimmed) throw new Error('Enter a name for the task.')
    const slug = safeFolderName(trimmed)
    if (!slug) throw new Error('This name has no usable characters. Use letters or digits.')
    for (const t of S().tasks.values()) {
      if (t.task.projectId === projectId && (t.task.slug.toLowerCase() === slug.toLowerCase() || t.task.name.toLowerCase() === trimmed.toLowerCase())) {
        throw new Error(`A task named "${t.task.name}" already exists in this workflow. Choose another name.`)
      }
    }
    const hasText = !!inputText?.trim()
    if (!inputFiles.length && !hasText) throw new Error('Add an input: write it in the text box, or add at least one file such as requirement.md.')
    checkFolderWritable(project.outputFolder)
    const t = addTask(S(), project, trimmed, hasText ? ['/input.md', ...inputFiles] : inputFiles, 0)
    return clone(t.task)
  },
  async getRun(taskId) {
    await latency(20)
    const t = taskOrThrow(taskId)
    return t.run ? clone(t.run) : null
  },
  async listRuns(taskId) {
    await latency(30)
    const t = taskOrThrow(taskId)
    const sum = (run: RunState, id: string, number: number, current: boolean): RunSummary => {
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
    const out = (t.past ?? []).map((p, i) => sum(p.run, p.id, i + 1, false))
    if (t.run) out.push(sum(t.run, 'current', out.length + 1, true))
    return clone(out)
  },
  async getPastRun(taskId, runId) {
    await latency(40)
    const p = taskOrThrow(taskId).past?.find((x) => x.id === runId)
    if (!p) throw new Error('That earlier run was not found. Its folder may have been moved or deleted.')
    return clone({ run: p.run, events: p.events })
  },
  async getEvents(taskId, sinceSeq = 0) {
    await latency(20)
    return clone(taskOrThrow(taskId).events.filter((e) => e.seq > sinceSeq))
  },
  async startRun(taskId) {
    await latency(80)
    const t = taskOrThrow(taskId)
    const project = projectOrThrow(t.task.projectId)
    if (t.run) throw new Error('This task was already started. Use Resume or Retry instead.')
    const gone = withMissing(project).repos.find((r) => r.missing)
    if (gone) throw new Error(`The repository folder "${gone.path}" was not found. Locate it first.`)
    const def = S().workflows.get(project.id)
    if (!def) throw new Error('This workflow has no steps yet. Add the steps in the Workflow tab first.')
    const errors = validate(project.id, def).filter((i) => i.level === 'error')
    if (errors.length) throw new Error(`The workflow cannot run yet. ${errors[0].message}`)
    initRun(t, def, 'running', 0)
    begin(t)
  },
  async rerunTask(taskId) {
    await latency(80)
    const t = taskOrThrow(taskId)
    if (!t.run) throw new Error('This task has not been started yet. Press Start.')
    if (!['done', 'failed', 'stopped', 'interrupted'].includes(t.run.status))
      throw new Error('This task is still active. Stop it or wait for it to finish before running it again.')
    // archive: the old results leave the live view, the task starts clean
    const number = (t.past?.length ?? 0) + 1
    ;(t.past ??= []).push({ id: `run-${number}-${t.run.startedAt.replace(/[:.]/g, '-')}`, run: clone(t.run), events: t.events })
    t.rt.gen++
    for (const w of [...t.rt.waiters.values()]) w(STOP)
    t.rt.waiters.clear()
    t.seqBase = t.events[t.events.length - 1]?.seq ?? t.seqBase ?? 0
    t.events = []
    t.run = null
    t.answers = {}
    await mockApi.startRun(taskId)
  },
  async stopRun(taskId) {
    await latency(40)
    const t = taskOrThrow(taskId)
    const run = t.run
    if (!run || !['running', 'waiting', 'queued'].includes(run.status)) throw new Error('This task is not running, so there is nothing to stop.')
    if (run.pending?.kind === 'review' || run.pending?.kind === 'loop_limit') {
      throw new Error('This step is waiting for your decision. Use the buttons on the card instead of Stop.')
    }
    stopTask(t)
  },
  async resumeRun(taskId) {
    await latency(60)
    const t = taskOrThrow(taskId)
    const run = t.run
    if (!run || !['stopped', 'interrupted'].includes(run.status)) throw new Error('Only a stopped or interrupted run can be resumed.')
    if (withMissing(projectOrThrow(t.task.projectId)).missing) throw new Error('A repository folder was not found. Locate it first.')
    begin(t)
  },
  async retryStep(taskId) {
    await latency(60)
    const t = taskOrThrow(taskId)
    const run = t.run
    if (!run || run.status !== 'failed' || run.pending?.kind !== 'error') throw new Error('There is no failed step to retry.')
    run.pending = undefined
    begin(t)
  },
  async answerQuestion(taskId, id, answers) {
    await latency(40)
    const t = taskOrThrow(taskId)
    if (t.run?.pending?.kind !== 'question' || t.run.pending.id !== id) throw new Error('This question is no longer waiting for an answer.')
    deliver(t, id, answers)
  },
  async decidePermission(taskId, id, allow) {
    await latency(40)
    const t = taskOrThrow(taskId)
    if (t.run?.pending?.kind !== 'permission' || t.run.pending.id !== id) throw new Error('This permission request is no longer waiting.')
    deliver(t, id, allow)
  },
  async reviewApprove(taskId, nodeId, editedContent) {
    await latency(60)
    const t = taskOrThrow(taskId)
    const p = t.run?.pending as Pending | undefined
    if (p?.kind !== 'review' || p.nodeId !== nodeId) throw new Error('This step is not waiting for a review.')
    deliver(t, 'review', { kind: 'approve', edited: editedContent } satisfies Decision, { atGate: true, preset: { kind: 'approve', edited: editedContent } })
  },
  async reviewRedo(taskId, nodeId, feedback) {
    await latency(60)
    const t = taskOrThrow(taskId)
    const p = t.run?.pending as Pending | undefined
    if (p?.kind !== 'review' || p.nodeId !== nodeId) throw new Error('This step is not waiting for a review.')
    deliver(t, 'review', { kind: 'redo', feedback } satisfies Decision, { atGate: true, preset: { kind: 'redo', feedback } })
  },
  async redoStep(taskId, nodeId, feedback) {
    await latency(60)
    taskOrThrow(taskId)
    notify(`Would redo "${nodeId}"${feedback ? ` with feedback: ${feedback}` : ''}, then the steps after it.`)
  },
  async loopLimit(taskId, action) {
    await latency(60)
    const t = taskOrThrow(taskId)
    if (t.run?.pending?.kind !== 'loop_limit') throw new Error('The loop limit is not waiting for an answer.')
    const d: Decision = action === 'continue' ? { kind: 'continue' } : { kind: 'stop' }
    deliver(t, 'loop', d, { atGate: true, preset: d })
  },
  async readArtifact(_taskId, absPath) {
    await latency(30)
    const text = S().artifacts.get(absPath)
    if (text === undefined) throw new Error(`The file "${absPath}" was not found. It may have been moved or deleted.`)
    return text
  },

  // Questions about an output: a short canned answer that repeats the question, written word by word so it can be stopped.
  async askList(_taskId, attemptDir) {
    await latency(30)
    return clone(askThreads.get(attemptDir) ?? [])
  },
  async askSend(taskId, attemptDir, input) {
    const question = input.question.trim()
    if (!question) throw new Error('Type a question first.')
    const list = askThreads.get(attemptDir) ?? []
    askThreads.set(attemptDir, list)
    let thread = input.threadId ? list.find((t) => t.id === input.threadId) : undefined
    if (input.threadId && !thread) throw new Error('That conversation no longer exists.')
    if (thread && askTimers.has(thread.id)) throw new Error('The last question is still being answered. Wait for it, or stop it first.')
    const now = new Date().toISOString()
    const answer: AskMessage = { id: `a-${Math.random().toString(36).slice(2)}`, role: 'assistant', text: '', at: now, status: 'streaming' }
    const user = { id: `u-${Math.random().toString(36).slice(2)}`, role: 'user' as const, text: question, at: now }
    if (!thread) {
      thread = { id: `t-${Math.random().toString(36).slice(2)}`, createdAt: now, updatedAt: now, quote: input.quote?.trim() || undefined, agent: 'claude', outputHash: 'mock', messages: [] }
      list.push(thread)
    }
    thread.messages.push(user, answer)
    thread.updatedAt = now
    const t = thread
    const push = () => askCbs.forEach((cb) => cb(taskId, attemptDir, clone(t)))
    const words = `**Short answer.** You asked: ${question}. This is an example answer, written by the sample data.`.split(' ')
    let i = 0
    push()
    askTimers.set(
      t.id,
      setInterval(() => {
        if (i < words.length) {
          answer.text = words.slice(0, ++i).join(' ')
        } else {
          answer.status = 'done'
          clearInterval(askTimers.get(t.id))
          askTimers.delete(t.id)
        }
        push()
      }, 90)
    )
    return clone(t)
  },
  async askStop(taskId, attemptDir, threadId) {
    const t = askThreads.get(attemptDir)?.find((x) => x.id === threadId)
    if (!t || !askTimers.has(threadId)) return
    clearInterval(askTimers.get(threadId))
    askTimers.delete(threadId)
    const last = t.messages[t.messages.length - 1]
    if (last) last.status = 'stopped'
    askCbs.forEach((cb) => cb(taskId, attemptDir, clone(t)))
  },
  async askDelete(_taskId, attemptDir, threadId) {
    if (askTimers.has(threadId)) clearInterval(askTimers.get(threadId))
    askTimers.delete(threadId)
    askThreads.set(attemptDir, (askThreads.get(attemptDir) ?? []).filter((t) => t.id !== threadId))
  },
  onAskUpdate(cb) {
    askCbs.add(cb)
    return () => askCbs.delete(cb)
  },

  onRunUpdate(cb) {
    S().updateCbs.add(cb)
    return () => S().updateCbs.delete(cb)
  },
  onRunEvent(cb) {
    S().eventCbs.add(cb)
    return () => S().eventCbs.delete(cb)
  }
}
