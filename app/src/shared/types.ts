// Shared domain types. Imported by the engine, the main process and the renderer.
// This file must stay free of Node and Electron imports.

export type AgentId = 'claude' | 'codex' | 'copilot' | 'gemini' | 'opencode' | 'dsh'
export const AGENT_IDS: AgentId[] = ['claude', 'codex', 'copilot', 'gemini', 'opencode', 'dsh']
export const AGENT_LABELS: Record<AgentId, string> = {
  claude: 'Claude Code',
  codex: 'Codex',
  copilot: 'Copilot CLI',
  gemini: 'Gemini CLI',
  opencode: 'OpenCode',
  dsh: 'DeepSeek Harness'
}

/** Agents that choose their model themselves: the model of a step or workflow is not passed to them. */
const OWN_MODEL: AgentId[] = ['opencode', 'dsh']
export const agentUsesModel = (agent: AgentId): boolean => !OWN_MODEL.includes(agent)

export type GateMode = 'review' | 'auto' | 'auto_unless_blocked'
export type Permissions = 'read_only' | 'edit' | 'edit_and_run'

// ---------------------------------------------------------------- workflow

export type Check =
  /** The step produced a non-empty file. Defaults to output.md in the attempt folder. */
  | { kind: 'file_exists'; path?: string }
  /** A shell command exits with 0. It runs in the repo named by `repo`, or in the first repo when that is empty. */
  | { kind: 'command'; command: string; timeoutSec?: number; repo?: string }
  /** The step wrote a JSON verdict: {"verdict":"pass"|"fail","issues":[...]}. Defaults to verdict.json. */
  | { kind: 'verdict_file'; path?: string }

export interface NodeDef {
  /** Stable id, used in references such as steps.<id>.output. Lowercase letters, digits, dashes. */
  id: string
  name: string
  /**
   * Skill folder (contains SKILL.md). Optional. A path relative to the first repo ("skills/design"),
   * or "<repo name>:<path>" for a skill that lives in another repo of the workflow.
   */
  skill?: string
  /** Free text. Required when there is no skill. Supports {{task.input}} and {{steps.<id>.output}}. */
  prompt?: string
  /** References: "task.input" or "steps.<id>.output". Empty means the defaults. */
  inputs?: string[]
  agent?: AgentId
  model?: string
  gate: GateMode
  permissions: Permissions
  checks?: Check[]
  /** Loop back to an earlier node when checks fail in auto_unless_blocked. */
  onFail?: { goto: string; maxIterations: number }
}

export interface WorkflowDef {
  version: 1
  name: string
  nodes: NodeDef[]
}

export interface ValidationIssue {
  level: 'error' | 'warning'
  /** Node id the issue belongs to, if any. */
  nodeId?: string
  message: string
}

// ---------------------------------------------------------------- projects and tasks

/** Colors a workflow can be marked with in the sidebar. The UI maps each name to a concrete color. */
export const WORKFLOW_COLORS = ['blue', 'teal', 'green', 'amber', 'orange', 'red', 'pink', 'purple', 'slate'] as const
export type WorkflowColor = (typeof WORKFLOW_COLORS)[number]

/** A local git repository a workflow works in. */
export interface Repo {
  /** Short unique name inside the workflow (the folder name, made unique). Used in skill and file references. */
  name: string
  /** Absolute path of the repository root. */
  path: string
  /** True when the folder no longer exists. Computed on read, not stored. */
  missing?: boolean
}

/**
 * What the UI calls a "workflow": the steps plus the local setup they run with (repos, output folder, default agent).
 * Each one has exactly one workflow file. The first repo is the main one: agents start there, and relative
 * skill paths and check commands resolve against it. The other repos are extra context the agents can read and edit.
 */
export interface Project {
  id: string
  name: string
  /** At least one. The first is the main repo. */
  repos: Repo[]
  outputFolder: string
  defaultAgent: AgentId
  defaultModel?: string
  /** The category it is listed under in the sidebar, a name the user made up. Missing: not in a category. */
  category?: string
  /** A sample of what a task of this workflow is given. Shown in the New task dialog. Missing: no example. */
  exampleInput?: string
  /** The color of its icon in the sidebar. A new workflow gets the color that is used least so far. */
  color: WorkflowColor
  /** True when any repo folder is gone. Computed on read, not stored. */
  missing?: boolean
}

export interface SkillInfo {
  /** The value to store in a step's `skill`: a path relative to the first repo, or "<repo name>:<path>" for other repos. */
  path: string
  /** Name of the repo the skill lives in. For a skill outside the repos: where it was found ("On this computer", or the folder). */
  repo: string
  /** The skill is a folder on this computer, not a path in a repo. Its `path` is absolute, or "~/..." under the home folder. */
  external?: boolean
  name: string
  description?: string
}

export type TaskStatus =
  | 'not_started'
  | 'queued'
  | 'running'
  | 'waiting'
  | 'failed'
  | 'stopped'
  | 'interrupted'
  | 'done'

export interface Task {
  id: string
  projectId: string
  name: string
  /** Folder name under the output folder. */
  slug: string
  dir: string
  createdAt: string
  inputFiles: string[]
}

export interface TaskSummary extends Task {
  status: TaskStatus
  currentStepName?: string
  updatedAt: string
  /** How many times the task has run (past runs plus the current one). */
  runCount: number
}

// ---------------------------------------------------------------- errors

export interface UserError {
  /** What happened. */
  title: string
  /** The likely reason. */
  reason: string
  /** What to do about it. */
  fix: string
  action?: {
    label: string
    kind: 'open_path' | 'open_log' | 'open_settings' | 'retry' | 'edit_workflow'
    target?: string
  }
  /** Raw detail (stderr, stack) for the log. */
  detail?: string
}

// ---------------------------------------------------------------- agents

export interface AgentInfo {
  id: AgentId
  label: string
  installed: boolean
  version?: string
  path?: string
  /** Whether the app can surface this agent's clarifying questions in the UI. */
  questionsSupported: boolean
  /** Set when installed but unusable (for example not logged in). */
  problem?: string
  fix?: string
}

/** A live event from an agent, shown in the run stream. */
export type AgentEvent =
  | { type: 'session'; id: string }
  | { type: 'text'; text: string }
  | { type: 'reasoning'; text: string }
  | { type: 'tool_call'; id: string; name: string; summary: string }
  | { type: 'tool_result'; id: string; ok: boolean; summary: string }
  | { type: 'file_written'; path: string }
  | { type: 'usage'; costUsd?: number; inputTokens?: number; outputTokens?: number }
  | { type: 'notice'; text: string }

export interface QuestionOption {
  label: string
  description?: string
}
export interface AgentQuestion {
  /** Stable key within one ask. Used as the answer key. */
  key: string
  header?: string
  question: string
  options?: QuestionOption[]
  multiSelect?: boolean
}
// ---------------------------------------------------------------- questions about an output

export type AskStatus = 'streaming' | 'done' | 'stopped' | 'error'

export interface AskMessage {
  id: string
  role: 'user' | 'assistant'
  text: string
  at: string
  /** Assistant messages only. */
  status?: AskStatus
  /** What the agent is doing right now (for example the command it runs), while the answer is being written. */
  activity?: string
  error?: string
  costUsd?: number
  /** Files that changed in the repos while the answer was written. A question must not change any, so this is a warning. */
  changedFiles?: string[]
}

/** A conversation about the output of one attempt. */
export interface AskThread {
  id: string
  createdAt: string
  updatedAt: string
  /** The passage of the output the first question was about. */
  quote?: string
  agent: AgentId
  /** Fingerprint of the output text when the thread started. */
  outputHash: string
  /** True when the output was edited after the thread started. Set when the threads are listed. */
  outputChanged?: boolean
  messages: AskMessage[]
}

export interface PermissionRequest {
  tool: string
  /** One-line human description, for example "Run: git status". */
  summary: string
  detail?: string
}

// ---------------------------------------------------------------- run state

export type StepStatus =
  | 'pending'
  | 'running'
  | 'waiting_input'
  | 'waiting_review'
  | 'done'
  | 'failed'
  | 'stopped'
  | 'interrupted'

export type RunStatus =
  | 'queued'
  | 'running'
  | 'waiting'
  | 'failed'
  | 'stopped'
  | 'interrupted'
  | 'done'

export interface CheckResult {
  check: Check
  passed: boolean
  message: string
  /** Command output, trimmed. */
  output?: string
}

export interface AttemptState {
  n: number
  status: StepStatus
  agent: AgentId
  model?: string
  startedAt: string
  endedAt?: string
  /** Absolute folder of this attempt. */
  dir: string
  sessionId?: string
  /** Absolute path of the primary output, once it exists. */
  outputPath?: string
  outputSource?: 'file' | 'final_message'
  /** Absolute path of the version that flows to the next step. */
  approvedPath?: string
  edited?: boolean
  feedback?: string
  checkResults?: CheckResult[]
  changedFiles?: string[]
  assumptionsMode?: boolean
  error?: UserError
  costUsd?: number
}

export interface StepState {
  nodeId: string
  status: StepStatus
  attempts: AttemptState[]
}

export type Pending =
  | { kind: 'question'; id: string; nodeId: string; attempt: number; questions: AgentQuestion[] }
  | { kind: 'permission'; id: string; nodeId: string; attempt: number; request: PermissionRequest }
  | { kind: 'review'; nodeId: string; attempt: number; reason: 'gate' | 'checks_failed' }
  | { kind: 'loop_limit'; nodeId: string; attempt: number; goto: string; iterations: number }
  | { kind: 'error'; nodeId: string; attempt: number; error: UserError }

export interface RunState {
  taskId: string
  status: RunStatus
  /** Snapshot taken at start. Later edits to the workflow do not affect this run. */
  workflow: WorkflowDef
  steps: StepState[]
  /** Index of the current step in workflow.nodes. */
  currentIndex: number
  /** Loop iterations used, keyed by the id of the node that loops back. */
  loops: Record<string, number>
  /** Feedback waiting for the next attempt of a node (from a redo or a loop-back), keyed by node id. */
  carry?: Record<string, string>
  pending?: Pending
  /** Set while status is queued: id of the task holding the repo. */
  queuedBehind?: string
  /** Absolute path of the final output once the run is done. */
  finalOutputPath?: string
  startedAt: string
  updatedAt: string
}

/** Everything that happens in a run, appended to events.jsonl. */
export type RunEvent = {
  seq: number
  ts: string
  nodeId?: string
  attempt?: number
} & (
  | { type: 'run'; message: string }
  | { type: 'agent'; event: AgentEvent }
  | { type: 'question'; id: string; questions: AgentQuestion[] }
  | { type: 'answer'; id: string; answers: Record<string, string> }
  | { type: 'permission'; id: string; request: PermissionRequest }
  | { type: 'permission_decision'; id: string; allow: boolean }
  | { type: 'check'; results: CheckResult[] }
  | { type: 'gate'; message: string }
  | { type: 'loop'; from: string; to: string; iteration: number; max: number }
  | { type: 'error'; error: UserError }
)

/** One line per run of a task (a task can run many times). Oldest first, the current run last. */
export interface RunSummary {
  /** "current" for the live run, otherwise the folder name under previous-runs/. */
  id: string
  /** 1 for the first run of the task. */
  number: number
  current: boolean
  status: RunStatus
  workflow: string
  startedAt: string
  endedAt?: string
  stepsTotal: number
  stepsDone: number
  attempts: number
  costUsd?: number
}

// ---------------------------------------------------------------- export / import

export interface FlowManifest {
  format: 'skill-workflow/1'
  name: string
  exportedAt: string
  agents: AgentId[]
  /** Skill folders the workflow needs (see NodeDef.skill). */
  skills: string[]
  /** True when the skill folders are bundled in the file. */
  bundled: boolean
  /** Names of repos other than the main one that the steps refer to (in skills or checks). The importing workflow needs repos with these names. */
  repos?: string[]
  /** The example input of the exported workflow. */
  exampleInput?: string
}

export interface ImportPreview {
  token: string
  fileName: string
  workflow: WorkflowDef
  manifest: FlowManifest
  /** Anything that blocks running the imported workflow. Skills are only checked when the preview was made for an existing workflow. */
  missing: { kind: 'skill' | 'agent'; name: string; fix: string }[]
  /** Bundled skill folders that are not in the target repos yet and will be added on import. */
  willAddSkills?: string[]
  /**
   * Bundled skills whose folder already exists in the target repos with other content. They are kept as they are unless the
   * person chooses to replace them (`importApply` option `replaceSkills`). Only set when the preview was made for an existing workflow.
   */
  differingSkills?: SkillDifference[]
}

export interface SkillDifference {
  /** The skill, as the steps name it. */
  skill: string
  /** Files of the bundled skill that are missing here or have other content here (at most 8). */
  files: string[]
  /** How many files differ in all. */
  count: number
}
