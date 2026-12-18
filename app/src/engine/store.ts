// File-based storage. App-level data (projects, workflows) lives in the app data folder.
// Everything a person reads (inputs, outputs, transcripts) lives as plain files in the task folder.
import { promises as fs, existsSync } from 'node:fs'
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import YAML from 'yaml'
import type {
  Project,
  Repo,
  RunEvent,
  RunState,
  SkillInfo,
  Task,
  TaskStatus,
  TaskSummary,
  WorkflowColor,
  WorkflowDef
} from '@shared/types'
import type { NewProjectInput, ProjectPatch, ProjectPlacement } from '@shared/api'
import { normalizeCategory } from '@shared/categories'
import { isWorkflowColor as isColor, leastUsedColor } from '@shared/colors'
import { MAX_EXAMPLE_INPUT_LENGTH, normalizeExampleInput } from '@shared/exampleInput'
import { formatRepoRef, isExternalSkill, splitRepoRef, uniqueRepoName } from '@shared/repos'
import { safeFolderName } from '@shared/workflow'
import { ensureDir, exists, nowIso, readJson, uid, writeFileAtomic, writeJson } from './util'
import { outputNotWritable } from './errors'
import { isGitRepo, repoRoot } from './git'
import { expandHome, skillMeta } from './skills'

type StoredRepo = Omit<Repo, 'missing'>
type StoredProject = Omit<Project, 'missing' | 'repos'> & { repos: StoredRepo[] }

/** The shape of projects.json before a workflow could have several repos (one repo path, several workflow files). */
type LegacyProject = Omit<StoredProject, 'repos' | 'color'> & { color?: WorkflowColor; repoPath: string; activeWorkflow?: string }

/** A project record as found on disk: it has no color until the first read after an update. */
type UncoloredProject = Omit<StoredProject, 'color'> & { color?: WorkflowColor }

/** The category names in use, in the order they first appear. */
const categoriesOf = (list: { category?: string }[]): string[] => [...new Set(list.map((p) => p.category).filter((c): c is string => !!c))]

/** The single workflow file of a project. */
const WORKFLOW_FILE = 'default.yaml'

const SKIP_DIRS = new Set([
  'node_modules', '.git', 'build', 'dist', 'out', '.gradle', 'Pods', '.idea', '.next', 'vendor', 'target', '.venv', '__pycache__', 'DerivedData'
])

/** File name used for input typed into the new-task form. */
export const TEXT_INPUT_FILE = 'input.md'

/** Human-readable error thrown to the UI. */
export class StoreError extends Error {}

export class Store {
  private taskIndex = new Map<string, { projectId: string; dir: string }>()

  constructor(public readonly dataDir: string) {}

  // ------------------------------------------------------------------ projects
  // A "project" is what the UI calls a workflow: its steps plus the repos, output folder and agent it runs with.

  private migration?: Promise<void>

  private get projectsFile() {
    return join(this.dataDir, 'projects.json')
  }

  private async readProjects(): Promise<StoredProject[]> {
    this.migration ??= this.migrateLegacyProjects()
    await this.migration
    const list = (await readJson<UncoloredProject[]>(this.projectsFile)) ?? []
    // Workflows made before colors existed get one now, spread over the palette.
    if (list.some((p) => !isColor(p.color))) {
      const used: WorkflowColor[] = list.map((p) => p.color).filter(isColor)
      const colored: StoredProject[] = list.map((p) => {
        if (isColor(p.color)) return { ...p, color: p.color }
        const color = leastUsedColor(used)
        used.push(color)
        return { ...p, color }
      })
      await this.writeProjects(colored)
      return colored
    }
    return list as StoredProject[]
  }

  private writeProjects(list: UncoloredProject[]) {
    return writeJson(this.projectsFile, list)
  }

  /**
   * Older versions kept one repo per project and several workflow files per project. Each workflow file becomes a
   * project of its own, with the same repo, output folder and agent, and its tasks move with it. Nothing is deleted:
   * the old workflow files stay where they were.
   */
  private async migrateLegacyProjects(): Promise<void> {
    const raw = (await readJson<Array<UncoloredProject | LegacyProject>>(this.projectsFile)) ?? []
    if (raw.every((p) => Array.isArray((p as UncoloredProject).repos))) return
    const out: UncoloredProject[] = []
    for (const entry of raw) {
      if (Array.isArray((entry as UncoloredProject).repos)) {
        out.push(entry as UncoloredProject)
        continue
      }
      const { repoPath, activeWorkflow, ...rest } = entry as LegacyProject
      const repos: StoredRepo[] = [{ name: uniqueRepoName(repoPath, []), path: repoPath }]
      const active = activeWorkflow || 'default'
      const legacyDir = this.workflowsDir(rest.id)
      const names = (await fs.readdir(legacyDir).catch(() => [] as string[])).filter((f) => f.endsWith('.yaml')).map((f) => f.slice(0, -5))
      const movedTasks = new Map<string, string>()
      out.push({ ...rest, repos })
      for (const w of names.filter((n) => n !== active)) {
        const id = uid()
        await ensureDir(this.workflowsDir(id))
        await fs.copyFile(join(legacyDir, `${w}.yaml`), join(this.workflowsDir(id), WORKFLOW_FILE))
        out.push({ ...rest, id, name: `${rest.name} (${w})`, repos })
        movedTasks.set(w, id)
      }
      // The workflow that was in use becomes this project's workflow (after the others were copied away).
      if (active !== 'default' && names.includes(active)) await fs.copyFile(join(legacyDir, `${active}.yaml`), join(legacyDir, WORKFLOW_FILE))
      if (movedTasks.size) {
        for (const dir of await this.taskDirs(rest.outputFolder)) {
          const t = await readJson<Task & { workflow?: string }>(join(dir, 'task.json'))
          const to = t?.workflow ? movedTasks.get(t.workflow) : undefined
          if (t && to) await writeJson(join(dir, 'task.json'), { ...t, projectId: to })
        }
      }
    }
    await this.writeProjects(out)
  }

  private withMissing(p: StoredProject): Project {
    const repos = p.repos.map((r) => ({ ...r, missing: !existsSync(r.path) }))
    return { ...p, repos, missing: repos.some((r) => r.missing) }
  }

  async listProjects(): Promise<Project[]> {
    return (await this.readProjects()).map((p) => this.withMissing(p))
  }

  async getProject(id: string): Promise<Project> {
    const p = (await this.readProjects()).find((x) => x.id === id)
    if (!p) throw new StoreError('This workflow no longer exists. It may have been removed.')
    return this.withMissing(p)
  }

  /** The repo root of a folder, or a readable error. */
  private async checkRepo(dir: string): Promise<string> {
    const repo = dir.trim()
    if (!repo || !existsSync(repo)) throw new StoreError(`The folder "${repo}" does not exist.`)
    if (!(await isGitRepo(repo)))
      throw new StoreError(`"${repo}" is not a git repository. Choose the folder that contains your repo (the one with a .git folder).`)
    return (await repoRoot(repo)) ?? repo
  }

  /** Validates a list of repo folders. A repo that is already in `current` keeps its name. */
  private async buildRepos(paths: string[], current: StoredRepo[]): Promise<StoredRepo[]> {
    if (!paths.length) throw new StoreError('Add at least one repository.')
    const repos: StoredRepo[] = []
    for (const p of paths) {
      const root = await this.checkRepo(p)
      if (repos.some((r) => resolve(r.path) === resolve(root))) throw new StoreError(`"${root}" is in the list twice. Remove one of them.`)
      const kept = current.find((r) => resolve(r.path) === resolve(root))?.name
      repos.push({ name: kept && !repos.some((r) => r.name === kept) ? kept : uniqueRepoName(root, repos.map((r) => r.name)), path: root })
    }
    return repos
  }

  async addProject(input: NewProjectInput): Promise<Project> {
    const repos = await this.buildRepos(input.repoPaths, [])
    const main = repos[0]
    const outputFolder = input.outputFolder?.trim() || join(dirname(main.path), `${basename(main.path)}-flow-output`)
    await this.ensureWritable(outputFolder)
    if (input.color !== undefined && !isColor(input.color)) throw new StoreError(`"${String(input.color)}" is not one of the colors a workflow can have.`)
    const existing = await this.readProjects()
    const project: StoredProject = {
      id: uid(),
      name: input.name?.trim() || main.name,
      repos,
      outputFolder,
      defaultAgent: input.defaultAgent,
      defaultModel: input.defaultModel?.trim() || undefined,
      color: input.color ?? leastUsedColor(existing.map((p) => p.color)),
      category: normalizeCategory(input.category, categoriesOf(existing)),
      exampleInput: this.checkExample(input.exampleInput)
    }
    await this.writeProjects([...existing, project])
    return this.withMissing(project)
  }

  private checkExample(raw: string | undefined): string | undefined {
    const text = normalizeExampleInput(raw)
    if (text && text.length > MAX_EXAMPLE_INPUT_LENGTH)
      throw new StoreError(`The example input is ${text.length} characters long. The most it can have is ${MAX_EXAMPLE_INPUT_LENGTH}.`)
    return text
  }

  private async ensureWritable(folder: string) {
    try {
      await ensureDir(folder)
      const probe = join(folder, `.write-test-${process.pid}`)
      await fs.writeFile(probe, 'x')
      await fs.rm(probe)
    } catch (e) {
      throw new StoreError(outputNotWritable(folder, String(e)).title + `: "${folder}" is not writable. Choose a different output folder.`)
    }
  }

  async updateProject(id: string, patch: ProjectPatch): Promise<Project> {
    const list = await this.readProjects()
    const i = list.findIndex((p) => p.id === id)
    if (i < 0) throw new StoreError('This workflow no longer exists.')
    const next = { ...list[i] }
    if (patch.name !== undefined) next.name = patch.name.trim() || next.name
    if (patch.outputFolder !== undefined && patch.outputFolder.trim() !== next.outputFolder) {
      await this.ensureWritable(patch.outputFolder.trim())
      next.outputFolder = patch.outputFolder.trim()
      this.taskIndex.clear()
    }
    if (patch.repoPaths !== undefined) next.repos = await this.buildRepos(patch.repoPaths, next.repos)
    if (patch.defaultAgent !== undefined) next.defaultAgent = patch.defaultAgent
    if ('defaultModel' in patch) next.defaultModel = patch.defaultModel?.trim() || undefined
    if (patch.category !== undefined) next.category = normalizeCategory(patch.category, categoriesOf(list.filter((_, n) => n !== i)))
    if (patch.exampleInput !== undefined) next.exampleInput = this.checkExample(patch.exampleInput)
    if (patch.color !== undefined) {
      if (!isColor(patch.color)) throw new StoreError(`"${String(patch.color)}" is not one of the colors a workflow can have.`)
      next.color = patch.color
    }
    list[i] = next
    await this.writeProjects(list)
    return this.withMissing(next)
  }

  /** Puts the workflows in the given order with the given categories. Workflows that are not listed follow, in their old order. */
  async arrangeProjects(items: ProjectPlacement[]): Promise<Project[]> {
    const list = await this.readProjects()
    const byId = new Map(list.map((p) => [p.id, p]))
    const seen = new Set<string>()
    const categories: string[] = []
    const arranged: StoredProject[] = []
    for (const item of items) {
      const p = byId.get(item.id)
      if (!p || seen.has(item.id)) continue
      seen.add(item.id)
      const category = normalizeCategory(item.category, categories)
      if (category && !categories.includes(category)) categories.push(category)
      arranged.push({ ...p, category })
    }
    for (const p of list) if (!seen.has(p.id)) arranged.push(p)
    await this.writeProjects(arranged)
    return arranged.map((p) => this.withMissing(p))
  }

  async removeProject(id: string): Promise<void> {
    // Only forgets the workflow. The repos, the task folders and the saved steps stay on disk.
    await this.writeProjects((await this.readProjects()).filter((p) => p.id !== id))
    this.taskIndex.clear()
  }

  async relocateRepo(id: string, repoName: string, repoPath: string): Promise<Project> {
    const root = await this.checkRepo(repoPath)
    const list = await this.readProjects()
    const i = list.findIndex((p) => p.id === id)
    if (i < 0) throw new StoreError('This workflow no longer exists.')
    const at = list[i].repos.findIndex((r) => r.name === repoName)
    if (at < 0) throw new StoreError(`This workflow has no repository called "${repoName}".`)
    if (list[i].repos.some((r, n) => n !== at && resolve(r.path) === resolve(root))) throw new StoreError(`"${root}" is already one of the repositories of this workflow.`)
    const repos = list[i].repos.map((r, n) => (n === at ? { ...r, path: root } : r))
    list[i] = { ...list[i], repos }
    await this.writeProjects(list)
    return this.withMissing(list[i])
  }

  // ------------------------------------------------------------------ skills

  /** Resolve a repo-relative skill folder, refusing paths that leave the repo. */
  resolveSkillDir(repoPath: string, skill: string): string | null {
    if (isAbsolute(skill)) return null
    const abs = resolve(repoPath, skill)
    const rel = relative(repoPath, abs)
    if (rel.startsWith('..') || isAbsolute(rel)) return null
    return abs
  }

  /** The folder a step's `skill` points to ("path" in the main repo, or "<repo>:path"), or null when it is not valid. */
  resolveSkill(project: Pick<Project, 'repos'>, skill: string): string | null {
    // A folder anywhere on this computer ("~/..." or an absolute path).
    if (isExternalSkill(skill)) return resolve(expandHome(skill))
    const hit = splitRepoRef(skill, project.repos)
    return hit ? this.resolveSkillDir(hit.repo.path, hit.rel) : null
  }

  async listSkills(project: Pick<Project, 'repos'>): Promise<SkillInfo[]> {
    const found: SkillInfo[] = []
    for (const repo of project.repos) {
      const walk = async (dir: string, depth: number) => {
        if (found.length >= 500 || depth > 7) return
        let entries
        try {
          entries = await fs.readdir(dir, { withFileTypes: true })
        } catch {
          return
        }
        if (entries.some((e) => e.isFile() && e.name === 'SKILL.md') && dir !== repo.path) {
          const text = await fs.readFile(join(dir, 'SKILL.md'), 'utf8').catch(() => '')
          const meta = skillMeta(text)
          found.push({
            path: formatRepoRef(project.repos, repo.name, relative(repo.path, dir).split(sep).join('/')),
            repo: repo.name,
            name: meta.name ?? basename(dir),
            description: meta.description
          })
        }
        for (const e of entries) {
          if (!e.isDirectory() || SKIP_DIRS.has(e.name)) continue
          if (e.name.startsWith('.') && !['.agent', '.claude', '.codex', '.github', '.agents', '.gemini'].includes(e.name)) continue
          await walk(join(dir, e.name), depth + 1)
        }
      }
      await walk(repo.path, 0)
    }
    return found.sort((a, b) => a.repo.localeCompare(b.repo) || a.path.localeCompare(b.path))
  }

  // ------------------------------------------------------------------ the steps of a workflow

  workflowsDir(projectId: string) {
    return join(this.dataDir, 'workflows', projectId)
  }

  private workflowFile(projectId: string) {
    return join(this.workflowsDir(projectId), WORKFLOW_FILE)
  }

  async getWorkflow(projectId: string): Promise<WorkflowDef | null> {
    const file = this.workflowFile(projectId)
    if (!(await exists(file))) return null
    const text = await fs.readFile(file, 'utf8')
    try {
      return parseWorkflowYaml(text)
    } catch (e) {
      throw new StoreError(`The workflow file ${file} is not valid: ${(e as Error).message}`)
    }
  }

  async saveWorkflow(projectId: string, def: WorkflowDef): Promise<void> {
    await writeFileAtomic(this.workflowFile(projectId), stringifyWorkflowYaml(def))
  }

  // ------------------------------------------------------------------ tasks

  private async rebuildIndex() {
    this.taskIndex.clear()
    for (const p of await this.readProjects()) {
      for (const dir of await this.taskDirs(p.outputFolder)) {
        const t = await readJson<Task>(join(dir, 'task.json'))
        if (t) this.taskIndex.set(t.id, { projectId: p.id, dir })
      }
    }
  }

  private async taskDirs(outputFolder: string): Promise<string[]> {
    try {
      const entries = await fs.readdir(outputFolder, { withFileTypes: true })
      return entries.filter((e) => e.isDirectory()).map((e) => join(outputFolder, e.name))
    } catch {
      return []
    }
  }

  async getTask(taskId: string): Promise<Task> {
    let hit = this.taskIndex.get(taskId)
    if (!hit) {
      await this.rebuildIndex()
      hit = this.taskIndex.get(taskId)
    }
    const t = hit && (await readJson<Task>(join(hit.dir, 'task.json')))
    if (!t) throw new StoreError('This task was not found. Its folder may have been moved or deleted.')
    return { ...t, dir: hit!.dir }
  }

  async createTask(projectId: string, name: string, inputFiles: string[], options: { inputText?: string } = {}): Promise<Task> {
    const { inputText } = options
    const project = await this.getProject(projectId)
    const folder = safeFolderName(name)
    const text = inputText?.trim() ? inputText.replace(/\r\n/g, '\n').trimEnd() + '\n' : ''
    if (!name.trim() || !folder) throw new StoreError('Give the task a name, for example a ticket number.')
    if (!inputFiles.length && !text) throw new StoreError('Add an input: write it in the text box, or add at least one file such as requirement.md.')
    for (const f of inputFiles) if (!existsSync(f)) throw new StoreError(`The input file "${f}" does not exist.`)
    await this.ensureWritable(project.outputFolder)

    const existing = (await this.taskDirs(project.outputFolder)).map((d) => basename(d).toLowerCase())
    if (existing.includes(folder.toLowerCase()) || existsSync(join(project.outputFolder, folder)))
      throw new StoreError(`A task named "${folder}" already exists in this output folder. Use a different name.`)

    const dir = join(project.outputFolder, folder)
    const inputDir = join(dir, 'input')
    await ensureDir(inputDir)
    try {
      const copied: string[] = []
      const used = new Set<string>()
      // Typed input is stored as input.md next to any files, so everything is in one place.
      if (text) {
        await fs.writeFile(join(inputDir, TEXT_INPUT_FILE), text, 'utf8')
        used.add(TEXT_INPUT_FILE)
        copied.push(TEXT_INPUT_FILE)
      }
      for (const f of inputFiles) {
        const original = basename(f)
        const dot = original.lastIndexOf('.')
        const [stem, ext] = dot > 0 ? [original.slice(0, dot), original.slice(dot)] : [original, '']
        let target = original
        for (let n = 2; used.has(target); n++) target = `${stem}-${n}${ext}`
        used.add(target)
        await fs.copyFile(f, join(inputDir, target))
        copied.push(target)
      }
      const task: Task = { id: uid(), projectId, name: name.trim(), slug: folder, dir, createdAt: nowIso(), inputFiles: copied }
      await writeJson(join(dir, 'task.json'), task)
      this.taskIndex.set(task.id, { projectId, dir })
      return task
    } catch (e) {
      // Do not leave a half-made task folder behind (this folder was created a moment ago by this call).
      await fs.rm(dir, { recursive: true, force: true }).catch(() => undefined)
      throw e instanceof StoreError ? e : new StoreError(`The task could not be created: ${(e as Error).message}`)
    }
  }

  taskInputDir(task: Task) {
    return join(task.dir, 'input')
  }

  async listTasks(projectId: string): Promise<TaskSummary[]> {
    const project = (await this.readProjects()).find((p) => p.id === projectId)
    if (!project) return []
    const out: TaskSummary[] = []
    for (const dir of await this.taskDirs(project.outputFolder)) {
      const t = await readJson<Task>(join(dir, 'task.json'))
      if (!t || t.projectId !== projectId) continue
      this.taskIndex.set(t.id, { projectId, dir })
      const run = await this.readRun(dir)
      out.push({
        ...t,
        dir,
        status: statusOf(run),
        currentStepName: run ? run.workflow.nodes[run.currentIndex]?.name : undefined,
        updatedAt: run?.updatedAt ?? t.createdAt,
        runCount: (await this.listPastRunIds({ ...t, dir })).length + (run ? 1 : 0)
      })
    }
    return out.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
  }

  // ------------------------------------------------------------------ run state

  readRun(taskDir: string): Promise<RunState | null> {
    return readJson<RunState>(join(taskDir, 'run.json'))
  }

  writeRun(taskDir: string, state: RunState): Promise<void> {
    return writeJson(join(taskDir, 'run.json'), state)
  }

  async appendEvent(taskDir: string, event: RunEvent): Promise<void> {
    await fs.appendFile(join(taskDir, 'events.jsonl'), JSON.stringify(event) + '\n', 'utf8')
  }

  async readEvents(taskDir: string, since = 0): Promise<RunEvent[]> {
    let text: string
    try {
      text = await fs.readFile(join(taskDir, 'events.jsonl'), 'utf8')
    } catch {
      return []
    }
    const out: RunEvent[] = []
    for (const line of text.split('\n')) {
      if (!line.trim()) continue
      try {
        const ev = JSON.parse(line) as RunEvent
        if (ev.seq > since) out.push(ev)
      } catch {
        /* a torn last line after a crash is ignored */
      }
    }
    return out
  }

  /** Folder names of the archived runs, oldest first. */
  async listPastRunIds(task: Task): Promise<string[]> {
    try {
      return (await fs.readdir(join(task.dir, 'previous-runs')))
        .filter((d) => /^run-\d+-/.test(d))
        .sort((a, b) => Number(a.split('-')[1]) - Number(b.split('-')[1]))
    } catch {
      return []
    }
  }

  /** Read an archived run. Its file paths are pointed at the archive so every file can be opened. */
  async readPastRun(task: Task, runId: string): Promise<{ run: RunState; events: RunEvent[] }> {
    if (!/^run-\d+-[\w.-]+$/.test(runId)) throw new StoreError('That run was not found.')
    const dir = join(task.dir, 'previous-runs', runId)
    const run = await this.readRun(dir)
    if (!run) throw new StoreError('That earlier run was not found. Its folder may have been moved or deleted.')
    return { run: rebaseRunPaths(run, dir), events: await this.readEvents(dir) }
  }

  /** Highest event number used so far. It keeps counting up after a run is archived, so a live view never mixes runs up. */
  async lastSeq(taskDir: string): Promise<number> {
    const evs = await this.readEvents(taskDir)
    if (evs.length) return evs[evs.length - 1].seq
    try {
      return Number((await fs.readFile(join(taskDir, 'seq-base'), 'utf8')).trim()) || 0
    } catch {
      return 0
    }
  }

  /**
   * Move the finished run (steps, run.json, events.jsonl) into previous-runs/run-<n>-<time>/ so the task can run again.
   * The input and task.json stay in place. Nothing is deleted.
   */
  async archiveRun(task: Task): Promise<string> {
    const run = await this.readRun(task.dir)
    if (!run) throw new StoreError('This task has no run to archive.')
    const base = join(task.dir, 'previous-runs')
    await ensureDir(base)
    const count = (await fs.readdir(base)).filter((d) => /^run-\d+/.test(d)).length
    const dest = join(base, `run-${count + 1}-${run.startedAt.replace(/[:.]/g, '-')}`)
    await ensureDir(dest)
    const seq = await this.lastSeq(task.dir)
    for (const name of ['steps', 'run.json', 'events.jsonl']) {
      if (await exists(join(task.dir, name))) await fs.rename(join(task.dir, name), join(dest, name))
    }
    await writeFileAtomic(join(task.dir, 'seq-base'), String(seq))
    return dest
  }
}

/**
 * An archived run.json still holds the paths from before it was moved. Point every path that goes into a
 * step's attempt folder at the archive instead, so the files can be opened.
 */
export function rebaseRunPaths<T>(value: T, archiveDir: string): T {
  const fix = (v: unknown): unknown => {
    if (typeof v === 'string') {
      // The path may have been written with either kind of separator (a task made on Windows has backslashes).
      const m = /^.*?[\\/]steps[\\/](\d+-[^\\/]+[\\/]attempt-\d+(?:[\\/][^\n]*)?)$/.exec(v)
      return m ? join(archiveDir, 'steps', ...m[1].split(/[\\/]/)) : v
    }
    if (Array.isArray(v)) return v.map(fix)
    if (v && typeof v === 'object') return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, fix(x)]))
    return v
  }
  return fix(value) as T
}

export function statusOf(run: RunState | null): TaskStatus {
  if (!run) return 'not_started'
  return run.status
}

// ---------------------------------------------------------------------- workflow YAML

export function stringifyWorkflowYaml(def: WorkflowDef): string {
  return YAML.stringify(def, { indent: 2, lineWidth: 100 })
}

export function parseWorkflowYaml(text: string): WorkflowDef {
  const raw = YAML.parse(text) as WorkflowDef | null
  if (!raw || typeof raw !== 'object') throw new Error('the file is empty or not a workflow')
  if (!Array.isArray(raw.nodes)) throw new Error('"nodes" must be a list')
  return { ...raw, version: 1, name: String(raw.name ?? 'Workflow'), nodes: raw.nodes }
}
