import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { strToU8, zipSync } from 'fflate'
import { beforeEach, describe, expect, it } from 'vitest'
import type { AgentInfo, WorkflowDef } from '@shared/types'
import { hasErrors, validateWorkflowDef } from '@shared/workflow'
import { acpDecision } from '@engine/agents/acp'
import { toolDecision } from '@engine/agents/claude'
import { codexArgs } from '@engine/agents/codex'
import { FlowService } from '@engine/flowfile'
import { WORKFLOW_COLORS } from '@shared/types'
import { leastUsedColor } from '@shared/colors'
import { Store, parseWorkflowYaml, stringifyWorkflowYaml } from '@engine/store'
import { type Env, makeEnv, makeRepo, node, workflow } from './helpers'

let env: Env
beforeEach(async () => {
  env = await makeEnv()
})

describe('workflow validation', () => {
  const issues = (def: WorkflowDef) => validateWorkflowDef(def).filter((i) => i.level === 'error').map((i) => i.message)

  it('accepts a valid workflow', () => {
    expect(hasErrors(validateWorkflowDef(workflow(node('a'), node('b', { inputs: ['steps.a.output'] }))))).toBe(false)
  })
  it('requires a skill or a prompt', () => {
    expect(issues(workflow(node('a', { prompt: '' })))).toEqual([expect.stringContaining('no skill and no prompt')])
  })
  it('allows a node with only a skill, or only a prompt', () => {
    expect(issues(workflow(node('a', { prompt: undefined, skill: '.agent/skills/x' })))).toEqual([])
  })
  it('rejects duplicate ids, bad ids and an empty workflow', () => {
    expect(issues(workflow(node('a'), node('a')))).toEqual(expect.arrayContaining([expect.stringContaining('share the id')]))
    expect(issues(workflow(node('Bad Id')))).toEqual(expect.arrayContaining([expect.stringContaining('invalid id')]))
    expect(issues(workflow())).toEqual([expect.stringContaining('no steps')])
  })
  it('rejects references to later or unknown steps', () => {
    expect(issues(workflow(node('a', { inputs: ['steps.b.output'] }), node('b')))).toEqual([expect.stringContaining('does not run before')])
    expect(issues(workflow(node('a', { prompt: 'use {{steps.zz.output}}' })))).toEqual([expect.stringContaining('does not exist')])
  })
  it('only allows loop-back to an earlier step and bounds the limit', () => {
    expect(issues(workflow(node('a'), node('b', { onFail: { goto: 'b', maxIterations: 3 } })))).toEqual([expect.stringContaining('earlier step')])
    expect(issues(workflow(node('a'), node('b', { onFail: { goto: 'a', maxIterations: 0 } })))).toEqual([expect.stringContaining('1 to 20')])
  })
  it('warns when auto_unless_blocked has no checks', () => {
    const w = validateWorkflowDef(workflow(node('a', { gate: 'auto_unless_blocked' })))
    expect(w.some((i) => i.level === 'warning')).toBe(true)
    expect(hasErrors(w)).toBe(false)
  })
})

describe('store', () => {
  it('rejects a folder that is not a git repo, with a clear message', async () => {
    const dir = join(env.root, 'plain')
    mkdirSync(dir)
    await expect(env.store.addProject({ repoPaths: [dir], defaultAgent: 'claude' })).rejects.toThrow(/not a git repository/)
  })
  it('does not list the same repo twice in one workflow', async () => {
    await expect(env.store.addProject({ repoPaths: [env.repo, env.repo], defaultAgent: 'claude' })).rejects.toThrow(/in the list twice/)
  })
  it('flags a missing repo and never deletes anything when a project is removed', async () => {
    await env.store.removeProject(env.project.id)
    expect(existsSync(env.repo)).toBe(true)
    expect(await env.store.listProjects()).toHaveLength(0)
  })
  it('creates a task folder with the input copied in and leaves the original', async () => {
    const t = await env.newTask('ABC-123', '# req\n')
    expect(readFileSync(join(t.dir, 'input', 'ABC-123-requirement.md'), 'utf8')).toBe('# req\n')
    expect(existsSync(join(env.root, 'ABC-123-requirement.md'))).toBe(true)
  })
  it('rejects duplicate names (case-insensitive), empty names and missing input', async () => {
    await env.newTask('ABC-1')
    await expect(env.newTask('abc-1')).rejects.toThrow(/already exists/)
    await expect(env.store.createTask(env.project.id, '  ', [join(env.root, 'x')])).rejects.toThrow(/name/)
    await expect(env.store.createTask(env.project.id, 'N-1', [])).rejects.toThrow(/Add an input/)
    await expect(env.store.createTask(env.project.id, 'N-1', [], { inputText: '   \n ' })).rejects.toThrow(/Add an input/)
    await expect(env.store.createTask(env.project.id, 'N-2', [join(env.root, 'nope.md')])).rejects.toThrow(/does not exist/)
  })
  it('stores typed input as input.md in the task folder, next to any files', async () => {
    const f = join(env.root, 'spec.md')
    writeFileSync(f, '# spec\n')
    const t = await env.store.createTask(env.project.id, 'TXT-1', [f], { inputText: '  # Requirement\r\nAdd dark mode.  \n\n' })
    expect(t.inputFiles).toEqual(['input.md', 'spec.md'])
    expect(readFileSync(join(t.dir, 'input', 'input.md'), 'utf8')).toBe('  # Requirement\nAdd dark mode.\n')
    expect(readFileSync(join(t.dir, 'input', 'spec.md'), 'utf8')).toBe('# spec\n')
  })
  it('accepts text with no files, and a task with only text can run', async () => {
    const t = await env.store.createTask(env.project.id, 'TXT-2', [], { inputText: 'Just words.' })
    expect(t.inputFiles).toEqual(['input.md'])
    await env.save(workflow(node('a')))
    await env.manager.startRun(t.id)
    await env.waitStatus(t.id, 'done')
    expect(env.agents.claude.calls[0].prompt).toContain(join(t.dir, 'input', 'input.md'))
  })
  it('does not overwrite typed input when a dropped file is also called input.md, and keeps duplicate names apart', async () => {
    const a = join(env.root, 'a'), b = join(env.root, 'b')
    mkdirSync(a); mkdirSync(b)
    writeFileSync(join(a, 'input.md'), 'file A')
    writeFileSync(join(b, 'input.md'), 'file B')
    const t = await env.store.createTask(env.project.id, 'TXT-3', [join(a, 'input.md'), join(b, 'input.md')], { inputText: 'typed' })
    expect(t.inputFiles).toEqual(['input.md', 'input-2.md', 'input-3.md'])
    expect(readFileSync(join(t.dir, 'input', 'input.md'), 'utf8')).toBe('typed\n')
    expect(readFileSync(join(t.dir, 'input', 'input-2.md'), 'utf8')).toBe('file A')
    expect(readFileSync(join(t.dir, 'input', 'input-3.md'), 'utf8')).toBe('file B')
  })
  it('leaves no half-made folder when a file disappears before copying', async () => {
    const f = join(env.root, 'gone.md')
    writeFileSync(f, 'x')
    const original = env.store.createTask.bind(env.store)
    const realCopy = (await import('node:fs')).promises.copyFile
    const fs = (await import('node:fs')).promises
    fs.copyFile = async () => { throw new Error('disk full') }
    try {
      await expect(original(env.project.id, 'TXT-4', [f], { inputText: 'text' })).rejects.toThrow(/could not be created/)
    } finally {
      fs.copyFile = realCopy
    }
    expect(existsSync(join(env.project.outputFolder, 'TXT-4'))).toBe(false)
    await expect(env.store.createTask(env.project.id, 'TXT-4', [], { inputText: 'again' })).resolves.toBeTruthy()
  })
  it('makes unsafe task names safe for use as a folder', async () => {
    const t = await env.newTask('fix: a/b?')
    expect(t.slug).not.toMatch(/[/:?]/)
  })
  it('lists tasks with their status', async () => {
    await env.save(workflow(node('a', { gate: 'review' })))
    const t = await env.newTask('L-1')
    expect((await env.manager.listTasks(env.project.id))[0]).toMatchObject({ status: 'not_started', runCount: 0 })
    await env.manager.startRun(t.id)
    await env.waitStatus(t.id, 'waiting', 'review')
    expect((await env.manager.listTasks(env.project.id))[0]).toMatchObject({ status: 'waiting', currentStepName: 'a' })
  })
  it('lists skills (folders with SKILL.md) and parses front matter', async () => {
    const d = join(env.repo, '.agent', 'skills', 'my-skill')
    mkdirSync(d, { recursive: true })
    writeFileSync(join(d, 'SKILL.md'), '---\nname: my-skill\ndescription: "Does a thing"\n---\nbody')
    const skills = await env.store.listSkills(env.project)
    expect(skills).toEqual([{ path: '.agent/skills/my-skill', repo: 'repo', name: 'my-skill', description: 'Does a thing' }])
  })
  it('refuses skill paths that leave the repo', () => {
    expect(env.store.resolveSkillDir(env.repo, '../outside')).toBeNull()
    expect(env.store.resolveSkillDir(env.repo, '/etc')).toBeNull()
    expect(env.store.resolveSkillDir(env.repo, '.agent/skills/x')).toBe(join(env.repo, '.agent/skills/x'))
  })
  it('round-trips a workflow through YAML', () => {
    const w = workflow(node('a', { skill: 's', checks: [{ kind: 'command', command: 'true', timeoutSec: 5 }], onFail: undefined }), node('b', { onFail: { goto: 'a', maxIterations: 2 } }))
    expect(parseWorkflowYaml(stringifyWorkflowYaml(w))).toEqual(JSON.parse(JSON.stringify(w)))
  })
})

describe('export and import', () => {
  const agents = (installed: string[]): (() => Promise<AgentInfo[]>) => async () =>
    (['claude', 'codex', 'copilot', 'gemini', 'opencode', 'dsh'] as const).map((id) => ({ id, label: id, installed: installed.includes(id), questionsSupported: false }))

  const withSkill = () => {
    const d = join(env.repo, '.agent', 'skills', 'sk')
    mkdirSync(d, { recursive: true })
    writeFileSync(join(d, 'SKILL.md'), '---\nname: sk\n---\nbody')
    writeFileSync(join(d, 'extra.txt'), 'x')
  }
  const flow = (installed = ['claude', 'codex']) => new FlowService(env.store, agents(installed))
  const wf = () => workflow(node('a', { skill: '.agent/skills/sk', agent: 'codex' }), node('b'))

  it('exports and imports into a clean project and gives an identical workflow', async () => {
    withSkill()
    await env.store.saveWorkflow(env.project.id, wf())
    const file = join(env.root, 'out.flow')
    await flow().exportTo(env.project, false, file)

    const other = await makeEnv()
    mkdirSync(join(other.repo, '.agent', 'skills', 'sk'), { recursive: true })
    writeFileSync(join(other.repo, '.agent', 'skills', 'sk', 'SKILL.md'), 'x')
    const svc = new FlowService(other.store, agents(['claude', 'codex']))
    const preview = await svc.preview(other.project, file)
    expect(preview.missing).toEqual([])
    const res = await svc.apply(other.project, preview.token)
    expect(await other.store.getWorkflow(other.project.id)).toEqual(JSON.parse(JSON.stringify({ ...wf(), name: other.project.name })))
  })

  it('reports a missing skill and a missing agent with how to fix them, without changing anything', async () => {
    withSkill()
    await env.store.saveWorkflow(env.project.id, wf())
    const file = join(env.root, 'out.flow')
    await flow().exportTo(env.project, false, file)

    const other = await makeEnv()
    const svc = new FlowService(other.store, agents(['claude']))
    const p = await svc.preview(other.project, file)
    expect(p.missing.map((m) => m.kind).sort()).toEqual(['agent', 'skill'])
    expect(p.missing.every((m) => m.fix.length > 10)).toBe(true)
    expect(await other.store.getWorkflow(other.project.id)).toBeNull()
  })

  it('bundles skill folders, and adds them to the target repo on import', async () => {
    withSkill()
    await env.store.saveWorkflow(env.project.id, wf())
    const file = join(env.root, 'bundle.flow')
    await flow().exportTo(env.project, true, file)

    const other = await makeEnv()
    const svc = new FlowService(other.store, agents(['claude', 'codex']))
    const p = await svc.preview(other.project, file)
    expect(p.willAddSkills).toEqual(['.agent/skills/sk'])
    expect(p.missing).toEqual([])
    await svc.apply(other.project, p.token)
    expect(readFileSync(join(other.repo, '.agent/skills/sk/extra.txt'), 'utf8')).toBe('x')
  })

  it('importing replaces the steps of the workflow', async () => {
    withSkill()
    await env.store.saveWorkflow(env.project.id, wf())
    const file = join(env.root, 'o.flow')
    await flow().exportTo(env.project, false, file)
    await env.store.saveWorkflow(env.project.id, workflow(node('different')))
    const svc = flow()
    const p = await svc.preview(env.project, file)
    const r = await svc.apply(env.project, p.token)
    expect(r.name).toBe(env.project.name)
    expect((await env.store.getWorkflow(env.project.id))!.nodes.map((n) => n.id)).toEqual(['a', 'b'])
  })

  it('rejects damaged files, unknown formats and unsafe paths', async () => {
    const svc = flow()
    const bad = join(env.root, 'bad.flow')
    writeFileSync(bad, 'not a zip')
    await expect(svc.preview(env.project, bad)).rejects.toThrow(/not a valid .flow/)

    const wrong = join(env.root, 'wrong.flow')
    writeFileSync(wrong, zipSync({ 'workflow.yaml': strToU8(stringifyWorkflowYaml(wf())), 'manifest.json': strToU8(JSON.stringify({ format: 'other/9' })) }))
    await expect(svc.preview(env.project, wrong)).rejects.toThrow(/Unsupported flow format/)

    const evil = join(env.root, 'evil.flow')
    writeFileSync(evil, zipSync({ '../evil.txt': strToU8('x'), 'workflow.yaml': strToU8('x'), 'manifest.json': strToU8('{}') }))
    await expect(svc.preview(env.project, evil)).rejects.toThrow(/unsafe path/)
  })
})

describe('workflow colors', () => {
  it('a new workflow gets the color used least so far, so neighbours differ', async () => {
    const first = env.project.color
    const second = await env.store.addProject({ repoPaths: [makeRepo(env.root, 'c2')], outputFolder: join(env.root, 'c2-out'), defaultAgent: 'claude' })
    const third = await env.store.addProject({ repoPaths: [makeRepo(env.root, 'c3')], outputFolder: join(env.root, 'c3-out'), defaultAgent: 'claude' })
    expect(new Set([first, second.color, third.color]).size).toBe(3)
  })
  it('can be chosen on creation and changed later, and only palette colors are accepted', async () => {
    const p = await env.store.addProject({ repoPaths: [makeRepo(env.root, 'c4')], outputFolder: join(env.root, 'c4-out'), defaultAgent: 'claude', color: 'pink' })
    expect(p.color).toBe('pink')
    expect((await env.store.updateProject(p.id, { color: 'teal' })).color).toBe('teal')
    expect((await env.store.getProject(p.id)).color).toBe('teal')
    await expect(env.store.updateProject(p.id, { color: 'hotpink' as never })).rejects.toThrow(/not one of the colors/)
    await expect(env.store.addProject({ repoPaths: [makeRepo(env.root, 'c5')], defaultAgent: 'claude', color: 'x' as never })).rejects.toThrow(/not one of the colors/)
  })
  it('workflows saved before colors existed get one on the next start, and keep it', async () => {
    const data = join(env.root, 'old-data')
    mkdirSync(data, { recursive: true })
    const one = (id: string, extra = {}) => ({ id, name: id, repos: [{ name: 'repo', path: env.repo }], outputFolder: join(env.root, id), defaultAgent: 'claude', ...extra })
    writeFileSync(join(data, 'projects.json'), JSON.stringify([one('a'), one('b', { color: 'blue' }), one('c')]))
    const colors = (await new Store(data).listProjects()).map((p) => p.color)
    expect(colors[1]).toBe('blue')
    expect(new Set(colors).size).toBe(3)
    expect((await new Store(data).listProjects()).map((p) => p.color)).toEqual(colors)
  })
  it('leastUsedColor takes the first color of the palette on a tie', () => {
    expect(leastUsedColor([])).toBe(WORKFLOW_COLORS[0])
    expect(leastUsedColor([WORKFLOW_COLORS[0]])).toBe(WORKFLOW_COLORS[1])
  })
})

describe('agent policies', () => {
  const dirs = ['/task/attempt-1']
  it('claude: reads are free, writes in the attempt folder are free, commands need edit_and_run', () => {
    expect(toolDecision('Read', {}, 'read_only', dirs)).toBe('allow')
    expect(toolDecision('Write', { file_path: '/task/attempt-1/output.md' }, 'read_only', dirs)).toBe('allow')
    expect(toolDecision('Write', { file_path: '/repo/A.kt' }, 'read_only', dirs)).toBe('ask')
    expect(toolDecision('Edit', { file_path: '/repo/A.kt' }, 'edit', dirs)).toBe('allow')
    expect(toolDecision('Bash', { command: 'git status' }, 'edit', dirs)).toBe('ask')
    expect(toolDecision('Bash', { command: 'git status' }, 'edit_and_run', dirs)).toBe('allow')
  })
  it('acp: decides by tool kind', () => {
    expect(acpDecision('read', [], 'read_only', dirs)).toBe('allow')
    expect(acpDecision('edit', ['/repo/A.kt'], 'edit', dirs)).toBe('allow')
    expect(acpDecision('edit', ['/repo/A.kt'], 'read_only', dirs)).toBe('ask')
    expect(acpDecision('edit', ['/task/attempt-1/output.md'], 'read_only', dirs)).toBe('allow')
    expect(acpDecision('execute', [], 'edit', dirs)).toBe('ask')
    expect(acpDecision('execute', [], 'edit_and_run', dirs)).toBe('allow')
  })
  it('codex: maps permissions to sandbox modes and resumes by session id', () => {
    const base = { model: 'gpt-x', writableDirs: ['/a', '/b'], extraDirs: ['/other-repo'] }
    expect(codexArgs({ ...base, permissions: 'read_only' }).join(' ')).toContain('sandbox_mode="read-only"')
    const edit = codexArgs({ ...base, permissions: 'edit' }).join(' ')
    expect(edit).toContain('sandbox_mode="workspace-write"')
    expect(edit).toContain('writable_roots=["/a","/b","/other-repo"]')
    expect(edit).toContain('-m gpt-x')
    expect(codexArgs({ ...base, permissions: 'edit_and_run' }).join(' ')).toContain('danger-full-access')
    const resume = codexArgs({ ...base, permissions: 'edit', resumeSessionId: 'abc' })
    expect(resume.slice(0, 2)).toEqual(['exec', 'resume'])
    expect(resume).toContain('abc')
    expect(resume[resume.length - 1]).toBe('-')
  })
})

describe('rebaseRunPaths', () => {
  it('points attempt paths at the archive and leaves other text alone', async () => {
    const { rebaseRunPaths } = await import('@engine/store')
    const run = {
      steps: [{ attempts: [{ dir: '/old/task/steps/01-a/attempt-1', outputPath: '/old/task/steps/01-a/attempt-1/output.md', note: 'see /repo/steps/x', multi: 'a\n/old/task/steps/01-a/attempt-1' }] }],
      finalOutputPath: '/elsewhere/ABC/steps/02-b/attempt-2/approved.md'
    }
    const out = rebaseRunPaths(run, '/new/previous-runs/run-1-x')
    expect(out.steps[0].attempts[0].dir).toBe('/new/previous-runs/run-1-x/steps/01-a/attempt-1')
    expect(out.steps[0].attempts[0].outputPath).toBe('/new/previous-runs/run-1-x/steps/01-a/attempt-1/output.md')
    expect(out.finalOutputPath).toBe('/new/previous-runs/run-1-x/steps/02-b/attempt-2/approved.md')
    expect(out.steps[0].attempts[0].note).toBe('see /repo/steps/x')
    expect(out.steps[0].attempts[0].multi).toBe('a\n/old/task/steps/01-a/attempt-1')
  })
})
