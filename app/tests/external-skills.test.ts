// Skills that are folders anywhere on this computer: choosing them, copying them into each attempt, sharing them.
import { existsSync, mkdirSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { strFromU8, unzipSync, zipSync, strToU8 } from 'fflate'
import { beforeEach, describe, expect, it } from 'vitest'
import { isExternalSkill } from '@shared/repos'
import { FlowService, externalSkillsToRepoPaths } from '@engine/flowfile'
import { GLOBAL_SKILL_DIRS, MACHINE_LABEL, contractHome, expandHome, inspectSkillFolder, listMachineSkills, skillMeta, snapshotSkill } from '@engine/skills'
import { type Env, makeEnv, makeRepo, node, workflow } from './helpers'

let env: Env
beforeEach(async () => {
  env = await makeEnv()
})

/** A skill folder outside the repo, with a helper file next to SKILL.md. */
function makeSkill(name = 'my-skill', body = 'Do it the careful way.') {
  const dir = join(env.root, 'elsewhere', name)
  mkdirSync(join(dir, 'refs'), { recursive: true })
  writeFileSync(join(dir, 'SKILL.md'), `---\nname: ${name}\ndescription: A test skill\n---\n${body}\n`)
  writeFileSync(join(dir, 'refs', 'rules.md'), 'rule one')
  return dir
}

describe('what counts as a skill outside the repos', () => {
  it('recognises absolute paths and paths under the home folder, but not repo paths', () => {
    expect(isExternalSkill('/Users/me/skills/x')).toBe(true)
    expect(isExternalSkill('~/skills/x')).toBe(true)
    expect(isExternalSkill('C:\\skills\\x')).toBe(true)
    expect(isExternalSkill('C:/skills/x')).toBe(true)
    expect(isExternalSkill('.claude/skills/x')).toBe(false)
    expect(isExternalSkill('backend:skills/x')).toBe(false)
    expect(isExternalSkill('skills/x')).toBe(false)
  })
  it('writes a folder under the home folder as ~/ and reads it back', () => {
    expect(contractHome('/home/me/skills/x', '/home/me')).toBe('~/skills/x')
    expect(contractHome('/opt/skills/x', '/home/me')).toBe('/opt/skills/x')
    expect(contractHome('/home/me2/x', '/home/me')).toBe('/home/me2/x') // not a prefix match on the name
    expect(expandHome('~/skills/x', '/home/me')).toBe(join('/home/me', 'skills/x'))
    expect(expandHome('/opt/x', '/home/me')).toBe('/opt/x')
  })
})

describe('choosing a folder', () => {
  it('reads the name and description, and stores a path that resolves back to the folder', async () => {
    const dir = makeSkill()
    const info = await inspectSkillFolder(dir)
    expect(info).toMatchObject({ name: 'my-skill', description: 'A test skill', external: true, repo: MACHINE_LABEL })
    expect(env.store.resolveSkill(env.project, info.path)).toBe(dir)
  })
  it('rejects a folder without SKILL.md and a folder that does not exist', async () => {
    mkdirSync(join(env.root, 'empty'))
    await expect(inspectSkillFolder(join(env.root, 'empty'))).rejects.toThrow(/no SKILL.md/)
    await expect(inspectSkillFolder(join(env.root, 'gone'))).rejects.toThrow(/no SKILL.md/)
  })
  it('lists the skills in the folders where agents keep them, including linked folders, and ignores the rest', async () => {
    const home = join(env.root, 'home')
    const mk = (rel: string, name: string) => {
      mkdirSync(join(home, rel, name), { recursive: true })
      writeFileSync(join(home, rel, name, 'SKILL.md'), `---\nname: ${name}\n---\n`)
    }
    mk(GLOBAL_SKILL_DIRS[0], 'alpha')
    mk(GLOBAL_SKILL_DIRS[1], 'beta')
    const real = makeSkill('linked')
    symlinkSync(real, join(home, GLOBAL_SKILL_DIRS[0], 'linked'))
    mkdirSync(join(home, GLOBAL_SKILL_DIRS[0], 'not-a-skill'), { recursive: true })
    const found = await listMachineSkills(home)
    expect(found.map((s) => s.name).sort()).toEqual(['alpha', 'beta', 'linked'])
    expect(found.every((s) => s.external)).toBe(true)
    expect(found.find((s) => s.name === 'alpha')!.path).toBe(`~/${GLOBAL_SKILL_DIRS[0]}/alpha`)
    expect(await listMachineSkills(join(env.root, 'no-home'))).toEqual([])
  })
  it('the skills of a repo are listed without those of this computer, which the app adds after them', async () => {
    mkdirSync(join(env.repo, '.claude/skills/in-repo'), { recursive: true })
    writeFileSync(join(env.repo, '.claude/skills/in-repo/SKILL.md'), '---\nname: in-repo\n---\n')
    const list = await env.store.listSkills(env.project)
    expect(list.map((s) => s.name)).toEqual(['in-repo'])
    expect(list[0].external).toBeUndefined()
  })
  it('a relative path still cannot leave the repo', () => {
    expect(env.store.resolveSkill(env.project, '../outside')).toBeNull()
    expect(env.store.resolveSkill(env.project, 'skills/x')).toBe(join(env.project.repos[0].path, 'skills/x'))
  })
})

describe('copying a skill', () => {
  it('copies the files, leaves out node_modules, .git and links', async () => {
    const src = makeSkill()
    mkdirSync(join(src, 'node_modules/pkg'), { recursive: true })
    writeFileSync(join(src, 'node_modules/pkg/i.js'), 'x')
    mkdirSync(join(src, '.git'))
    writeFileSync(join(src, '.git/HEAD'), 'ref')
    try {
      symlinkSync(join(src, 'SKILL.md'), join(src, 'link'))
    } catch {
      /* Windows only allows a link for an administrator or in developer mode; the rest of the test still holds */
    }
    const dest = join(env.root, 'copy')
    await snapshotSkill(src, dest)
    expect(readFileSync(join(dest, 'refs/rules.md'), 'utf8')).toBe('rule one')
    expect(existsSync(join(dest, 'SKILL.md'))).toBe(true)
    expect(existsSync(join(dest, 'node_modules'))).toBe(false)
    expect(existsSync(join(dest, '.git'))).toBe(false)
    expect(existsSync(join(dest, 'link'))).toBe(false)
  })
  it('refuses a folder with too many files', async () => {
    const src = makeSkill()
    for (let i = 0; i < 2001; i++) writeFileSync(join(src, `f${i}.txt`), '')
    await expect(snapshotSkill(src, join(env.root, 'copy'))).rejects.toThrow(/too large/)
  })
})

describe('running a step with a skill from outside the repos', () => {
  const run = async (skill: string) => {
    await env.save(workflow(node('a', { skill })))
    const task = await env.newTask('T-skill')
    await env.manager.startRun(task.id)
    return task
  }

  it('gives the agent a copy inside the attempt folder, and keeps that copy when the original changes', async () => {
    const src = makeSkill('careful', 'Version one.')
    const task = await run(src)
    const done = await env.waitStatus(task.id, 'done')
    const attempt = done.steps[0].attempts[0]
    const copy = join(attempt.dir, 'skill')
    expect(readFileSync(join(copy, 'SKILL.md'), 'utf8')).toContain('Version one.')
    expect(readFileSync(join(copy, 'refs/rules.md'), 'utf8')).toBe('rule one')
    const prompt = env.agents.claude.calls[0].prompt
    expect(prompt).toContain(`${copy}/SKILL.md`)
    expect(prompt).not.toContain(src)
    expect(prompt).toContain('Relative paths in the skill refer to the folder that contains SKILL.md.')
    expect(env.agents.claude.calls[0].extraDirs).toEqual([]) // no extra access was needed

    // the skill changes; a redo uses the new version in its own attempt, and the old attempt keeps what it used
    writeFileSync(join(src, 'SKILL.md'), '---\nname: careful\n---\nVersion two.\n')
    await env.manager.redoStep(task.id, 'a', 'again')
    const again = await until2(() => env.run(task.id), (r) => r?.status === 'done' && r.steps[0].attempts.length === 2)
    expect(readFileSync(join(again!.steps[0].attempts[1].dir, 'skill/SKILL.md'), 'utf8')).toContain('Version two.')
    expect(readFileSync(join(copy, 'SKILL.md'), 'utf8')).toContain('Version one.')
  })

  it('a skill inside a repo is used where it is, as before', async () => {
    mkdirSync(join(env.repo, 'skills/local'), { recursive: true })
    writeFileSync(join(env.repo, 'skills/local/SKILL.md'), '---\nname: local\n---\n')
    const task = await run('skills/local')
    const done = await env.waitStatus(task.id, 'done')
    const prompt = env.agents.claude.calls[0].prompt
    expect(prompt).toContain(`${join(env.project.repos[0].path, 'skills/local')}/SKILL.md`)
    expect(prompt).not.toContain('Relative paths in the skill')
    expect(existsSync(join(done.steps[0].attempts[0].dir, 'skill'))).toBe(false)
  })

  it('says so before the run when the folder is gone', async () => {
    await env.save(workflow(node('a', { skill: join(env.root, 'gone') })))
    const issues = await env.manager.validateFor(env.project, (await env.store.getWorkflow(env.project.id))!)
    expect(issues.some((i) => i.level === 'error' && /on this computer/.test(i.message))).toBe(true)
    const task = await env.newTask('T-gone')
    await expect(env.manager.startRun(task.id)).rejects.toThrow(/on this computer/)
  })

  it('fails the step with a clear message when the skill is too large to copy', async () => {
    const src = makeSkill()
    for (let i = 0; i < 2001; i++) writeFileSync(join(src, `f${i}.txt`), '')
    const task = await run(src)
    const failed = await env.waitStatus(task.id, 'failed')
    expect(failed.pending).toMatchObject({ kind: 'error' })
    expect(JSON.stringify(failed.pending)).toMatch(/could not be copied/)
    expect(env.agents.claude.calls).toHaveLength(0)
  })
})

async function until2<T>(get: () => Promise<T>, ok: (v: T) => boolean): Promise<T> {
  for (let i = 0; i < 200; i++) {
    const v = await get()
    if (ok(v)) return v
    await new Promise((r) => setTimeout(r, 25))
  }
  throw new Error('timed out')
}

describe('sharing a workflow that uses such a skill', () => {
  const flow = () => new FlowService(env.store, async () => [])

  it('with the skills bundled the skill travels as content and as a repo path, with no path of this computer', async () => {
    const src = makeSkill('careful')
    await env.save(workflow(node('a', { skill: src })))
    const file = join(env.root, 'out.flow')
    await flow().exportTo(env.project, true, file)
    const files = unzipSync(new Uint8Array(readFileSync(file)))
    const yaml = strFromU8(files['workflow.yaml'])
    expect(yaml).toContain('.agent/skills/careful')
    expect(yaml).not.toContain(src)
    expect(Object.keys(files)).toEqual(expect.arrayContaining(['skills/.agent/skills/careful/SKILL.md', 'skills/.agent/skills/careful/refs/rules.md']))
    for (const [name, data] of Object.entries(files)) expect(strFromU8(data), name).not.toContain(env.root)

    // and the person who gets it has the skill added to their main repo
    const other = makeRepo(join(env.root, 'other'), 'web')
    const target = await env.store.addProject({ repoPaths: [other], outputFolder: join(env.root, 'o'), defaultAgent: 'claude', name: 'Copy' })
    const svc = flow()
    const preview = await svc.preview(target, file)
    expect(preview.willAddSkills).toEqual(['.agent/skills/careful'])
    await svc.apply(target, preview.token)
    expect(readFileSync(join(other, '.agent/skills/careful/refs/rules.md'), 'utf8')).toBe('rule one')
    expect((await env.store.getWorkflow(target.id))!.nodes[0].skill).toBe('.agent/skills/careful')
  })

  it('without bundling a path of this computer is not written either; the person is told the skill is missing', async () => {
    const src = makeSkill('careful')
    await env.save(workflow(node('a', { skill: src })))
    const file = join(env.root, 'plain.flow')
    await flow().exportTo(env.project, false, file)
    const files = unzipSync(new Uint8Array(readFileSync(file)))
    expect(strFromU8(files['workflow.yaml'])).not.toContain(env.root)
    expect(Object.keys(files).some((k) => k.startsWith('skills/'))).toBe(false)
    const other = makeRepo(join(env.root, 'other'), 'web')
    const target = await env.store.addProject({ repoPaths: [other], outputFolder: join(env.root, 'o'), defaultAgent: 'claude', name: 'Copy' })
    const preview = await flow().preview(target, file)
    expect(preview.missing.map((m) => [m.kind, m.name])).toEqual([['skill', '.agent/skills/careful']])
  })

  it('a folder under the home folder stays as ~/ without bundling, and is bundled as a repo path with it', () => {
    const def = workflow(node('a', { skill: '~/.claude/skills/nice' }), node('b', { skill: '/opt/shared/skills/other' }), node('c', { skill: 'local/skill' }))
    const kept = externalSkillsToRepoPaths(def, false)
    expect(kept.def.nodes.map((n) => n.skill)).toEqual(['~/.claude/skills/nice', '.agent/skills/other', 'local/skill'])
    const bundled = externalSkillsToRepoPaths(def, true)
    expect(bundled.def.nodes.map((n) => n.skill)).toEqual(['.agent/skills/nice', '.agent/skills/other', 'local/skill'])
    expect(bundled.sources.get('.agent/skills/nice')).toBe(join(homedir(), '.claude/skills/nice'))
  })

  it('two skills with the same folder name get different names', () => {
    const def = workflow(node('a', { skill: '/x/one/review' }), node('b', { skill: '/y/two/review' }))
    expect(externalSkillsToRepoPaths(def, true).def.nodes.map((n) => n.skill)).toEqual(['.agent/skills/review', '.agent/skills/review-2'])
  })

  it('a file that names a folder of another computer is rejected, and a crafted file cannot write outside the repos', async () => {
    const other = makeRepo(join(env.root, 'other'), 'web')
    const target = await env.store.addProject({ repoPaths: [other], outputFolder: join(env.root, 'o'), defaultAgent: 'claude', name: 'Copy' })
    const make = (skill: string, manifestSkills: string[], extra: Record<string, string> = {}) => {
      const yaml = `version: 1\nname: X\nnodes:\n  - id: a\n    name: A\n    gate: auto\n    permissions: edit\n    skill: "${skill}"\n`
      const manifest = { format: 'skill-workflow/1', name: 'X', exportedAt: '', agents: [], skills: manifestSkills, bundled: true }
      const files: Record<string, Uint8Array> = { 'workflow.yaml': strToU8(yaml), 'manifest.json': strToU8(JSON.stringify(manifest)) }
      for (const [k, v] of Object.entries(extra)) files[k] = strToU8(v)
      const path = join(env.root, `${Math.random().toString(36).slice(2)}.flow`)
      writeFileSync(path, zipSync(files))
      return path
    }
    await expect(flow().preview(target, make('/Users/someone/skills/x', []))).rejects.toThrow(/another computer/)
    await expect(flow().preview(target, make('C:\\\\skills\\\\x', []))).rejects.toThrow(/another computer/)

    // a "~/" skill that has bundled content in the file: nothing is written under the home folder
    const marker = `swc-test-${Math.random().toString(36).slice(2)}`
    const crafted = make(`~/${marker}`, [`~/${marker}`], { [`skills/~/${marker}/SKILL.md`]: 'x' })
    const svc = flow()
    const preview = await svc.preview(target, crafted)
    expect(preview.willAddSkills).toEqual([])
    await svc.apply(target, preview.token)
    expect(existsSync(join(homedir(), marker))).toBe(false)
  })
})

describe('the name and description of a skill', () => {
  const fm = (body: string) => `---\n${body}\n---\nText`
  it('reads plain and quoted values', () => {
    expect(skillMeta(fm('name: plain\ndescription: Does a thing'))).toEqual({ name: 'plain', description: 'Does a thing' })
    expect(skillMeta(fm('name: "quoted"\ndescription: \'Does: a thing\''))).toEqual({ name: 'quoted', description: 'Does: a thing' })
  })
  it('reads a description written over several lines, which is not just the ">" or "|" that starts it', () => {
    expect(skillMeta(fm('name: x\ndescription: >\n  First line\n  and the second.\nother: 1')).description).toBe('First line and the second.')
    expect(skillMeta(fm('name: x\ndescription: >-\n  Folded\n  text')).description).toBe('Folded text')
    expect(skillMeta(fm('name: x\ndescription: |\n  Kept\n  lines')).description).toBe('Kept lines')
  })
  it('falls back to plain lines when the YAML cannot be read, and never returns a block marker as the description', () => {
    expect(skillMeta(fm('name: x\ndescription: Use when: something happens, then: act')).description).toBe('Use when: something happens, then: act')
    expect(skillMeta(fm('name: x\ndescription: >\n\t bad: [tab')).description).not.toBe('>')
  })
  it('has nothing for a file without front matter, and cuts a very long description', () => {
    expect(skillMeta('# Just text')).toEqual({ name: undefined, description: undefined })
    expect(skillMeta(fm(`description: ${'word '.repeat(200)}`)).description!.length).toBeLessThanOrEqual(220)
  })
  it('the list of a repo shows that description', async () => {
    mkdirSync(join(env.repo, '.agent/skills/multi'), { recursive: true })
    writeFileSync(join(env.repo, '.agent/skills/multi/SKILL.md'), '---\nname: multi\ndescription: >\n  Line one\n  line two\n---\n')
    expect((await env.store.listSkills(env.project)).find((x) => x.name === 'multi')!.description).toBe('Line one line two')
  })
})
