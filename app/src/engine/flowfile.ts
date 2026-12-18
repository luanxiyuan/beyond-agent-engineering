// Export and import of workflows as a single `.flow` file (a zip with workflow.yaml,
// manifest.json and optionally the skill folders). Paths inside are relative to a repo, never to this machine.
// Skills of repos other than the first are written "<repo name>:<path>".
import { promises as fs } from 'node:fs'
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate'
import type { AgentId, AgentInfo, FlowManifest, ImportPreview, Project, SkillDifference, WorkflowDef } from '@shared/types'
import { isExternalSkill } from '@shared/repos'
import { hasErrors, safeFolderName, validateWorkflowDef } from '@shared/workflow'
import { type Store, StoreError, parseWorkflowYaml, stringifyWorkflowYaml } from './store'
import { expandHome } from './skills'
import { ensureDir, exists, uid } from './util'

const MAX_BUNDLE_BYTES = 20 * 1024 * 1024
const FORMAT = 'skill-workflow/1'

/** Names of repos other than the main one that skills and checks refer to ("backend:skills/x", a check that runs in "backend"). */
export function otherRepoNames(def: WorkflowDef, mainRepo: string): string[] {
  const names = new Set<string>()
  for (const n of def.nodes) {
    const m = /^([^:/\\]+):./.exec(n.skill ?? '')
    if (m && m[1].length > 1) names.add(m[1])
    for (const c of n.checks ?? []) if (c.kind === 'command' && c.repo) names.add(c.repo)
  }
  names.delete(mainRepo)
  return [...names].sort()
}

export function manifestFor(def: WorkflowDef, bundled: boolean, mainRepo = '', exampleInput?: string): FlowManifest {
  const agents = [...new Set(def.nodes.map((n) => n.agent).filter((a): a is AgentId => !!a))]
  const skills = [...new Set(def.nodes.map((n) => n.skill).filter((s): s is string => !!s))]
  const repos = otherRepoNames(def, mainRepo)
  return { format: FORMAT, name: def.name, exportedAt: new Date().toISOString(), agents, skills, bundled, ...(repos.length ? { repos } : {}), ...(exampleInput ? { exampleInput } : {}) }
}

const safeRel = (p: string) => {
  const norm = p.replace(/\\/g, '/')
  return !isAbsolute(norm) && !norm.split('/').includes('..') && !norm.startsWith('/')
}

async function readTree(root: string, base = root, acc: Record<string, Uint8Array> = {}, size = { n: 0 }) {
  for (const e of await fs.readdir(root, { withFileTypes: true })) {
    const abs = join(root, e.name)
    if (e.isDirectory()) {
      if (e.name === 'node_modules' || e.name === '.git') continue
      await readTree(abs, base, acc, size)
    } else if (e.isFile()) {
      const data = await fs.readFile(abs)
      size.n += data.length
      if (size.n > MAX_BUNDLE_BYTES) throw new StoreError('The skill folders are too large to bundle (over 20 MB). Export without bundling.')
      acc[relative(base, abs).split(sep).join('/')] = new Uint8Array(data)
    }
  }
  return acc
}

/**
 * Skills that are folders on this computer are not written into a shared file as they are: a path on this computer means
 * nothing elsewhere. With the skills bundled they become `.agent/skills/<folder name>` in the main repo (their content goes
 * into the file). Without bundling, a folder under the home folder ("~/...") stays, since the person who gets the file may
 * have it, and any other path becomes the same repo path (which the person will then be told is missing).
 * `sources` maps the new path to the folder it came from.
 */
export function externalSkillsToRepoPaths(def: WorkflowDef, bundled: boolean): { def: WorkflowDef; sources: Map<string, string> } {
  const rename = new Map<string, string>()
  const sources = new Map<string, string>()
  const taken = new Set(def.nodes.map((n) => n.skill).filter((s): s is string => !!s))
  for (const skill of taken) {
    if (!isExternalSkill(skill) || (!bundled && /^~[\\/]/.test(skill))) continue
    const folder = resolve(expandHome(skill))
    const base = safeFolderName(basename(folder)) || 'skill'
    let name = `.agent/skills/${base}`
    for (let i = 2; taken.has(name) || sources.has(name); i++) name = `.agent/skills/${base}-${i}`
    rename.set(skill, name)
    sources.set(name, folder)
  }
  if (!rename.size) return { def, sources }
  return { def: { ...def, nodes: def.nodes.map((n) => (n.skill && rename.has(n.skill) ? { ...n, skill: rename.get(n.skill) } : n)) }, sources }
}

/** The files of a bundled skill, by their path inside the skill folder. */
function bundledFiles(files: Record<string, Uint8Array>, skill: string): Map<string, Uint8Array> {
  const prefix = `skills/${skill}/`
  const out = new Map<string, Uint8Array>()
  for (const [k, data] of Object.entries(files)) if (k.startsWith(prefix) && k.length > prefix.length) out.set(k.slice(prefix.length), data)
  return out
}

/** Which bundled files are missing in `dir` or have other content there. Files that only exist in `dir` do not count. */
async function differingFiles(dir: string, bundled: Map<string, Uint8Array>): Promise<string[]> {
  const out: string[] = []
  for (const [rel, data] of bundled) {
    const target = resolve(dir, rel)
    const inside = relative(dir, target)
    if (inside.startsWith('..') || isAbsolute(inside)) continue
    const local = await fs.readFile(target).catch(() => null)
    if (!local || !Buffer.from(data).equals(local)) out.push(rel)
  }
  return out.sort((a, b) => (a === 'SKILL.md' ? -1 : b === 'SKILL.md' ? 1 : a.localeCompare(b)))
}

export class FlowService {
  private previews = new Map<string, { files: Record<string, Uint8Array>; preview: ImportPreview }>()

  constructor(
    private store: Store,
    private detectAgents: () => Promise<AgentInfo[]>
  ) {}

  async exportTo(project: Project, bundleSkills: boolean, targetPath: string): Promise<void> {
    const saved = await this.store.getWorkflow(project.id)
    if (!saved) throw new StoreError('This workflow has no saved steps to export. Save it first.')
    const issues = validateWorkflowDef({ ...saved, name: project.name })
    if (hasErrors(issues)) throw new StoreError(`The workflow has problems, so it cannot be exported: ${issues.find((i) => i.level === 'error')!.message}`)
    const { def, sources } = externalSkillsToRepoPaths({ ...saved, name: project.name }, bundleSkills)

    const files: Record<string, Uint8Array> = {
      'workflow.yaml': strToU8(stringifyWorkflowYaml(def)),
      'manifest.json': strToU8(JSON.stringify(manifestFor(def, bundleSkills, project.repos[0]?.name, project.exampleInput), null, 2))
    }
    if (bundleSkills) {
      for (const skill of new Set(def.nodes.map((n) => n.skill).filter((s): s is string => !!s))) {
        const dir = sources.get(skill) ?? this.store.resolveSkill(project, skill)
        if (!dir || !(await exists(dir))) throw new StoreError(`The skill "${sources.get(skill) ?? skill}" was not found, so it cannot be bundled.`)
        const tree = await readTree(dir)
        for (const [rel, data] of Object.entries(tree)) files[`skills/${skill}/${rel}`] = data
      }
    }
    await ensureDir(dirname(targetPath))
    await fs.writeFile(targetPath, zipSync(files, { level: 6 }))
  }

  /** Checks a shared file. Without a project (the workflow is not created yet) skills cannot be checked. */
  async preview(project: Project | null, filePath: string): Promise<ImportPreview> {
    let files: Record<string, Uint8Array>
    try {
      files = unzipSync(new Uint8Array(await fs.readFile(filePath)))
    } catch {
      throw new StoreError('This file is not a valid .flow file. It may be damaged or from a different tool.')
    }
    for (const k of Object.keys(files)) if (!safeRel(k)) throw new StoreError(`The file contains an unsafe path ("${k}") and was rejected.`)
    if (!files['workflow.yaml'] || !files['manifest.json']) throw new StoreError('This .flow file is missing workflow.yaml or manifest.json.')

    let manifest: FlowManifest
    let workflow: WorkflowDef
    try {
      manifest = JSON.parse(strFromU8(files['manifest.json'])) as FlowManifest
      workflow = parseWorkflowYaml(strFromU8(files['workflow.yaml']))
    } catch (e) {
      throw new StoreError(`The workflow in this file could not be read: ${(e as Error).message}`)
    }
    if (manifest.format !== FORMAT) throw new StoreError(`Unsupported flow format "${String(manifest.format)}". Update this app or ask for a newer export.`)
    // A path on the computer of whoever shared the file means nothing here, and must never make this app read or write there.
    for (const n of workflow.nodes) {
      if (n.skill && isExternalSkill(n.skill) && !/^~[\\/]/.test(n.skill.trim())) throw new StoreError(`A step of this file refers to a folder on another computer ("${n.skill}"). The file was rejected; ask for an export with "bundle skills".`)
    }
    const issues = validateWorkflowDef(workflow)
    if (hasErrors(issues)) throw new StoreError(`The workflow in this file is invalid: ${issues.find((i) => i.level === 'error')!.message}`)

    const missing: ImportPreview['missing'] = []
    const willAddSkills: string[] = []
    const differingSkills: SkillDifference[] = []
    for (const skill of project ? (manifest.skills ?? []) : []) {
      const dir = this.store.resolveSkill(project!, skill)
      const present = !!dir && (await exists(join(dir, 'SKILL.md')))
      const bundled = !isExternalSkill(skill) && Object.keys(files).some((k) => k.startsWith(`skills/${skill}/`))
      if (!present && bundled) willAddSkills.push(skill)
      else if (present && bundled) {
        const diff = await differingFiles(dir!, bundledFiles(files, skill))
        if (diff.length) differingSkills.push({ skill, files: diff.slice(0, 8), count: diff.length })
      } else if (!present)
        missing.push({
          kind: 'skill',
          name: skill,
          fix: isExternalSkill(skill)
            ? `Put the skill folder at "${skill}" on this computer (ask the person who shared the workflow), or choose another skill for that step.`
            : `Add the skill folder "${skill}" to the repos of this workflow (ask the person who shared the workflow, or ask them to export with "bundle skills"), or choose another skill for that step.`
        })
    }
    const installed = new Map((await this.detectAgents()).map((a) => [a.id, a]))
    for (const agent of manifest.agents ?? []) {
      if (!installed.get(agent)?.installed)
        missing.push({ kind: 'agent', name: agent, fix: `Install the ${agent} command line tool, or choose another agent for the steps that use it.` })
    }

    const preview: ImportPreview = { token: uid(), fileName: filePath.split(/[\\/]/).pop() ?? filePath, workflow, manifest, missing, willAddSkills, ...(project ? { differingSkills } : {}) }
    this.previews.set(preview.token, { files, preview })
    return preview
  }

  /** Replaces the steps of the workflow with the previewed ones. */
  async apply(project: Project, token: string, options: { replaceSkills?: string[] } = {}): Promise<{ name: string }> {
    const held = this.previews.get(token)
    if (!held) throw new StoreError('This import preview has expired. Choose the file again.')
    const { files, preview } = held

    // Bundled skills that the repos of this workflow do not have yet are added. This is decided now, not when the file was
    // previewed: a workflow created from a file is previewed before its repos exist.
    for (const skill of preview.manifest.skills ?? []) {
      if (isExternalSkill(skill)) continue // never written to: it is outside the repos
      const dir = this.store.resolveSkill(project, skill)
      // A skill that is there already is kept, unless the person chose to replace it with the bundled one.
      if (!dir || ((await exists(join(dir, 'SKILL.md'))) && !options.replaceSkills?.includes(skill))) continue
      for (const [k, data] of Object.entries(files)) {
        const prefix = `skills/${skill}/`
        if (!k.startsWith(prefix)) continue
        const target = resolve(dir, k.slice(prefix.length))
        const rel = relative(dir, target)
        if (rel.startsWith('..') || isAbsolute(rel)) continue
        await ensureDir(dirname(target))
        await fs.writeFile(target, data)
      }
    }
    // The steps join this workflow, so they take its name.
    await this.store.saveWorkflow(project.id, { ...preview.workflow, name: project.name })
    this.previews.delete(token)
    return { name: project.name }
  }
}
