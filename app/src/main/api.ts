// Implements the Api contract on top of the engine. Electron-specific pieces (dialogs, shell)
// are injected so the rest stays testable.
import { join } from 'node:path'
import type { Api, NewProjectInput } from '@shared/api'
import type { InvokeMethod } from '@shared/ipc'
import { hasErrors, safeFolderName, validateWorkflowDef } from '@shared/workflow'
import type { AgentInfo, WorkflowDef } from '@shared/types'
import { detectAll } from '@engine/agents'
import type { AdapterRegistry } from '@engine/agents/types'
import type { AskService } from '@engine/ask'
import type { FlowService } from '@engine/flowfile'
import type { RunManager } from '@engine/manager'
import { inspectSkillFolder, listMachineSkills } from '@engine/skills'
import { type Store, StoreError } from '@engine/store'
import { ensureDir, writeJson } from '@engine/util'

export interface Platform {
  pickFolder(title?: string): Promise<string | null>
  pickFiles(title?: string): Promise<string[]>
  saveFile(defaultName: string): Promise<string | null>
  openFile(): Promise<string | null>
  reveal(path: string): Promise<void>
  editor(path: string): Promise<void>
  open(path: string): Promise<void>
}

export type Handlers = { [K in InvokeMethod]: Api[K] }

export function createHandlers(
  store: Store,
  manager: RunManager,
  flow: FlowService,
  adapters: AdapterRegistry,
  platform: Platform,
  ask: AskService
): Handlers {
  const project = (id: string) => store.getProject(id)
  return {
    detectAgents: (): Promise<AgentInfo[]> => detectAll(adapters),
    pickFolder: (title) => platform.pickFolder(title),
    pickFiles: (title) => platform.pickFiles(title),
    revealInFinder: (p) => platform.reveal(p),
    openInEditor: (p) => platform.editor(p),
    openPath: (p) => platform.open(p),
    openProjectInEditor: async (id) => {
      const p = await project(id)
      const repos = p.repos.filter((r) => !r.missing)
      if (!repos.length) throw new StoreError('No repository folder of this workflow was found. Use Locate on the workflow first.')
      if (repos.length === 1) return platform.editor(repos[0].path)
      // Several repositories go into one window as a multi-root workspace. The file lives with the workflow, not in a repo,
      // and is written again each time so it follows changes to the repositories.
      const dir = store.workflowsDir(id)
      const file = join(dir, `${safeFolderName(p.name) || 'workflow'}.code-workspace`)
      await ensureDir(dir)
      await writeJson(file, { folders: repos.map((r) => ({ name: r.name, path: r.path })) })
      return platform.editor(file)
    },

    listProjects: () => store.listProjects(),
    addProject: async (input: NewProjectInput) => {
      const { fromFlow, ...rest } = input
      const created = await store.addProject(rest)
      if (!fromFlow) return created
      // A workflow made from a shared file: the steps (and bundled skills) go in right away. If that fails, nothing is left behind.
      try {
        await flow.apply(created, fromFlow)
      } catch (e) {
        await store.removeProject(created.id)
        throw e
      }
      return store.getProject(created.id)
    },
    updateProject: (id, patch) => store.updateProject(id, patch),
    arrangeProjects: (items) => store.arrangeProjects(items),
    removeProject: (id) => store.removeProject(id),
    relocateRepo: (id, repoName, repoPath) => store.relocateRepo(id, repoName, repoPath),
    // The skills of the repos, then the person's own skills on this computer.
    listSkills: async (id) => [...(await store.listSkills(await project(id))), ...(await listMachineSkills())],
    inspectSkill: (folder) => inspectSkillFolder(folder).catch((e) => { throw new StoreError(e instanceof Error ? e.message : String(e)) }),

    getWorkflow: (id) => store.getWorkflow(id),
    saveWorkflow: async (id, def: WorkflowDef) => {
      const issues = validateWorkflowDef(def)
      if (hasErrors(issues)) throw new StoreError(`The workflow has problems and was not saved: ${issues.find((i) => i.level === 'error')!.message}`)
      await store.saveWorkflow(id, def)
    },
    validateWorkflow: async (id, def) => manager.validateFor(await project(id), def),
    exportWorkflow: async (id, opts) => {
      const p = await project(id)
      const target = await platform.saveFile(`${p.name}.flow`)
      if (!target) return null
      await flow.exportTo(p, opts.bundleSkills, target)
      return target
    },
    importPreview: async (id) => {
      const file = await platform.openFile()
      return file ? flow.preview(id ? await project(id) : null, file) : null
    },
    importApply: async (id, token, options) => flow.apply(await project(id), token, options),

    listTasks: (id) => manager.listTasks(id),
    createTask: (id, name, files, options) => store.createTask(id, name, files, options),
    getRun: (taskId) => manager.getRun(taskId),
    listRuns: (taskId) => manager.listRuns(taskId),
    getPastRun: (taskId, runId) => manager.getPastRun(taskId, runId),
    getEvents: (taskId, since) => manager.getEvents(taskId, since),
    startRun: (taskId) => manager.startRun(taskId),
    rerunTask: (taskId) => manager.rerunTask(taskId),
    stopRun: (taskId) => manager.stopRun(taskId),
    resumeRun: (taskId) => manager.resumeRun(taskId),
    retryStep: (taskId) => manager.retryStep(taskId),
    answerQuestion: (taskId, id, answers) => manager.answerQuestion(taskId, id, answers),
    decidePermission: (taskId, id, allow) => manager.decidePermission(taskId, id, allow),
    reviewApprove: (taskId, nodeId, edited) => manager.reviewApprove(taskId, nodeId, edited),
    reviewRedo: (taskId, nodeId, feedback) => manager.reviewRedo(taskId, nodeId, feedback),
    redoStep: (taskId, nodeId, feedback) => manager.redoStep(taskId, nodeId, feedback),
    loopLimit: (taskId, action) => manager.loopLimit(taskId, action),
    readArtifact: (taskId, p) => manager.readArtifact(taskId, p),

    askList: (taskId, dir) => ask.list(taskId, dir),
    askSend: (taskId, dir, input) => ask.send(taskId, dir, input),
    askStop: (taskId, dir, threadId) => ask.stop(taskId, dir, threadId),
    askDelete: (taskId, dir, threadId) => ask.remove(taskId, dir, threadId)
  }
}
