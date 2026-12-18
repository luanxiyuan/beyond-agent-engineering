// The only contract between the renderer and the main process.
// The renderer talks to `window.api`. In a browser (no Electron) it falls back to a mock.

import type {
  AgentInfo,
  AskThread,
  AgentId,
  AgentQuestion,
  ImportPreview,
  Project,
  RunEvent,
  RunState,
  RunSummary,
  SkillInfo,
  Task,
  TaskSummary,
  ValidationIssue,
  WorkflowColor,
  WorkflowDef
} from './types'

export interface NewProjectInput {
  /** Local git repositories, at least one. The first is the main repo. Each can be any folder inside the repo. */
  repoPaths: string[]
  /** Defaults to "<parent of the first repo>/<name of the first repo>-flow-output". */
  outputFolder?: string
  defaultAgent: AgentId
  defaultModel?: string
  /** Defaults to the name of the first repo. */
  name?: string
  /** Defaults to the color used least by the other workflows. */
  color?: WorkflowColor
  /** The category to list it under. A name that does not exist yet creates the category. Empty or missing: none. */
  category?: string
  /** A sample of what a task is given; shown in the New task dialog. Empty or missing: none. */
  exampleInput?: string
  /** Token of an `importPreview()` result: the new workflow starts with those steps (and the bundled skills are added to its repos). */
  fromFlow?: string
}

export interface ProjectPatch extends Partial<Pick<Project, 'name' | 'outputFolder' | 'defaultAgent' | 'defaultModel' | 'color'>> {
  /** A category name; an empty string takes the workflow out of its category. */
  category?: string
  /** The example input; an empty string removes it. */
  exampleInput?: string
  /** The full new list of repos, in order. Repos that are already in the workflow keep their name. */
  repoPaths?: string[]
}

/** Where a workflow goes in the sidebar. */
export interface ProjectPlacement {
  id: string
  /** Empty or missing: not in a category. */
  category?: string
}

export interface Api {
  // ---- environment
  detectAgents(): Promise<AgentInfo[]>
  /** Native folder picker. Null when cancelled. */
  pickFolder(title?: string): Promise<string | null>
  /** Native file picker (multi-select). Empty when cancelled. */
  pickFiles(title?: string): Promise<string[]>
  /** Absolute paths of files dropped onto the window. */
  pathsForFiles(files: File[]): string[]
  revealInFinder(path: string): Promise<void>
  /** Opens a folder in VS Code. Falls back to the file manager when VS Code is not installed. */
  openInEditor(path: string): Promise<void>
  openPath(path: string): Promise<void>
  /**
   * Opens the repositories of a workflow in VS Code: the folder itself for one repository, one window with all of them
   * (a multi-root workspace) for several. Repositories whose folder is missing are left out; rejects when none is found.
   */
  openProjectInEditor(projectId: string): Promise<void>

  // ---- workflows (internally "projects": a workflow file plus its repos, output folder and default agent)
  listProjects(): Promise<Project[]>
  /** Rejects with a readable message when a folder is not a git repo. */
  addProject(input: NewProjectInput): Promise<Project>
  updateProject(id: string, patch: ProjectPatch): Promise<Project>
  /**
   * Sets the order of the workflows in the sidebar and the category of each, in one step. `items` is the whole list in
   * the new order: category sections appear in the order of their first workflow, workflows without a category come first.
   * Workflows that are not listed keep their place at the end. Returns the workflows in their new order.
   */
  arrangeProjects(items: ProjectPlacement[]): Promise<Project[]>
  /** Removes the workflow from the app. Never deletes the repos or task folders. */
  removeProject(id: string): Promise<void>
  /** Points a repo of the workflow, found by its name, at a new folder. */
  relocateRepo(id: string, repoName: string, repoPath: string): Promise<Project>
  /** Skills found in all repos of the workflow, then those in the folders where agents keep a person's own skills (`external`). */
  listSkills(projectId: string): Promise<SkillInfo[]>
  /** A skill folder anywhere on this computer. Rejects when the folder has no SKILL.md. The result's `path` is what a step stores in `skill`. */
  inspectSkill(folder: string): Promise<SkillInfo>

  // ---- the steps of a workflow
  /** Null when the workflow has no steps saved yet. */
  getWorkflow(projectId: string): Promise<WorkflowDef | null>
  saveWorkflow(projectId: string, def: WorkflowDef): Promise<void>
  validateWorkflow(projectId: string, def: WorkflowDef): Promise<ValidationIssue[]>
  /** Opens a save dialog. Returns the saved path, or null when cancelled. */
  exportWorkflow(projectId: string, opts: { bundleSkills: boolean }): Promise<string | null>
  /**
   * Opens a file dialog (.flow or .zip) and validates the chosen file without changing anything. Null when cancelled.
   * Without `projectId` (the workflow does not exist yet) skills are not checked and `willAddSkills` is empty;
   * pass the token as `fromFlow` to `addProject` to create a workflow from the file.
   */
  importPreview(projectId?: string): Promise<ImportPreview | null>
  /**
   * Replaces the steps of the workflow with the previewed ones. Bundled skills that are not in the repos yet are added. Those that
   * are there with other content (`differingSkills` of the preview) are kept, unless they are named in `replaceSkills`: then the
   * bundled files are written over the files with the same names.
   */
  importApply(projectId: string, token: string, options?: { replaceSkills?: string[] }): Promise<{ name: string }>

  // ---- tasks and runs
  listTasks(projectId: string): Promise<TaskSummary[]>
  /** Needs at least one of `inputFiles` or non-empty `options.inputText` (stored as input/input.md in the task folder). */
  createTask(projectId: string, name: string, inputFiles: string[], options?: { inputText?: string }): Promise<Task>
  getRun(taskId: string): Promise<RunState | null>
  /** Every run of the task (the current one and the ones kept by "Run again"), oldest first. */
  listRuns(taskId: string): Promise<RunSummary[]>
  /** The full content of an earlier run: steps, attempts, outputs and the activity log. Read-only. */
  getPastRun(taskId: string, runId: string): Promise<{ run: RunState; events: RunEvent[] }>
  getEvents(taskId: string, sinceSeq?: number): Promise<RunEvent[]>
  startRun(taskId: string): Promise<void>
  /**
   * Starts a finished (done, failed, stopped or interrupted) task again from the first step with the same input.
   * The previous run's results are kept in the task folder under previous-runs/. It always uses the same workflow;
   * to use another workflow, create a new task in it.
   */
  rerunTask(taskId: string): Promise<void>
  /** Stops the running step. The step becomes "stopped". */
  stopRun(taskId: string): Promise<void>
  /** Continues an interrupted or stopped run from its current step. */
  resumeRun(taskId: string): Promise<void>
  /** Retries the failed step with a new attempt. */
  retryStep(taskId: string): Promise<void>
  answerQuestion(taskId: string, id: string, answers: Record<string, string>): Promise<void>
  decidePermission(taskId: string, id: string, allow: boolean): Promise<void>
  /** Approves the step. If `editedContent` is given, it replaces the output and is labelled edited. */
  reviewApprove(taskId: string, nodeId: string, editedContent?: string): Promise<void>
  reviewRedo(taskId: string, nodeId: string, feedback?: string): Promise<void>
  /** Runs a finished step again with feedback. The steps after it run again too. */
  redoStep(taskId: string, nodeId: string, feedback?: string): Promise<void>
  /** Answers a loop-limit pause. */
  loopLimit(taskId: string, action: 'continue' | 'stop'): Promise<void>
  readArtifact(taskId: string, absPath: string): Promise<string>

  // ---- questions about the output of an attempt. The agent only answers; it changes nothing.
  /** The conversations about this attempt (`attemptDir` is the `dir` of the attempt), oldest first. */
  askList(taskId: string, attemptDir: string): Promise<AskThread[]>
  /**
   * Asks a question about the output of the attempt, in a new conversation or (with `threadId`) as a follow-up.
   * Returns at once with the conversation; the answer is written in the background and arrives through `onAskUpdate`.
   */
  askSend(taskId: string, attemptDir: string, input: { threadId?: string; question: string; quote?: string }): Promise<AskThread>
  /** Stops the answer that is being written. What was written so far is kept. */
  askStop(taskId: string, attemptDir: string, threadId: string): Promise<void>
  askDelete(taskId: string, attemptDir: string, threadId: string): Promise<void>

  // ---- push events from the main process. Return an unsubscribe function.
  onRunUpdate(cb: (taskId: string, state: RunState) => void): () => void
  onRunEvent(cb: (taskId: string, event: RunEvent) => void): () => void
  onAskUpdate(cb: (taskId: string, attemptDir: string, thread: AskThread) => void): () => void
}

declare global {
  interface Window {
    api?: Api
  }
}

export type { AgentQuestion }
