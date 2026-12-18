// Workflows that work in more than one repo: setup, what the agent gets, changed files, skills, checks,
// queueing across workflows that share a repo, and the migration of the older one-repo-per-project data.
import { existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { beforeEach, describe, expect, it } from 'vitest'
import { writeOut } from '@engine/agents/fake'
import { Store } from '@engine/store'
import { type Env, makeEnv, makeRepo, node, workflow } from './helpers'

let env: Env
let main: string // the repo of the env, as git reports it (macOS temp folders are symlinks)
let api: string // the second repo
beforeEach(async () => {
  env = await makeEnv()
  main = realpathSync(env.repo)
  api = realpathSync(makeRepo(env.root, 'api'))
})

/** A workflow with two repos: the repo of the env first, then the api repo. */
async function twoRepoWorkflow() {
  return env.store.addProject({ repoPaths: [env.repo, api], outputFolder: join(env.root, 'out-two'), defaultAgent: 'claude', name: 'Full stack' })
}

async function newTaskIn(projectId: string, name: string) {
  const f = join(env.root, `${name}.md`)
  writeFileSync(f, '# Requirement\n')
  return env.store.createTask(projectId, name, [f])
}

describe('setting up repos', () => {
  it('keeps the order, names the repos by folder and makes the first one the main repo', async () => {
    const p = await twoRepoWorkflow()
    expect(p.repos.map((r) => r.name)).toEqual(['repo', 'api'])
    expect(p.repos.map((r) => r.path)).toEqual([main, api])
    expect(p.missing).toBe(false)
    expect(p.name).toBe('Full stack')
  })

  it('gives repos with the same folder name different names', async () => {
    const first = makeRepo(join(env.root, 'a'), 'shared-name')
    const second = makeRepo(join(env.root, 'b'), 'shared-name')
    const p = await env.store.addProject({ repoPaths: [first, second], defaultAgent: 'claude', outputFolder: join(env.root, 'o2') })
    expect(p.repos.map((r) => r.name)).toEqual(['shared-name', 'shared-name-2'])
  })

  it('rejects an empty list, a folder that is not a repo, and the same repo twice', async () => {
    await expect(env.store.addProject({ repoPaths: [], defaultAgent: 'claude' })).rejects.toThrow(/at least one/i)
    const plain = join(env.root, 'plain')
    mkdirSync(plain)
    await expect(env.store.addProject({ repoPaths: [env.repo, plain], defaultAgent: 'claude' })).rejects.toThrow(/not a git repository/)
    await expect(env.store.addProject({ repoPaths: [api, api], defaultAgent: 'claude' })).rejects.toThrow(/twice/)
  })

  it('the same repo may be part of several workflows', async () => {
    const a = await twoRepoWorkflow()
    const b = await env.store.addProject({ repoPaths: [api], defaultAgent: 'claude', outputFolder: join(env.root, 'out-api') })
    expect((await env.store.listProjects()).map((p) => p.id)).toEqual(expect.arrayContaining([a.id, b.id, env.project.id]))
  })

  it('updating the repos keeps the names of repos that stay, and can reorder and remove', async () => {
    const p = await twoRepoWorkflow()
    const third = makeRepo(env.root, 'mobile')
    const next = await env.store.updateProject(p.id, { repoPaths: [api, env.repo, third] })
    expect(next.repos.map((r) => r.name)).toEqual(['api', 'repo', 'mobile'])
    const fewer = await env.store.updateProject(p.id, { repoPaths: [third] })
    expect(fewer.repos.map((r) => r.name)).toEqual(['mobile'])
    await expect(env.store.updateProject(p.id, { repoPaths: [] })).rejects.toThrow(/at least one/i)
  })

  it('flags a missing repo and relocates it by name', async () => {
    const p = await twoRepoWorkflow()
    const moved = realpathSync(makeRepo(env.root, 'api-moved'))
    const gone = new Store(env.store.dataDir)
    // the repo folder disappears
    const { rmSync } = await import('node:fs')
    rmSync(api, { recursive: true, force: true })
    const flagged = await gone.getProject(p.id)
    expect(flagged.missing).toBe(true)
    expect(flagged.repos.map((r) => r.missing)).toEqual([false, true])

    const fixed = await gone.relocateRepo(p.id, 'api', moved)
    expect(fixed.missing).toBe(false)
    expect(fixed.repos[1]).toMatchObject({ name: 'api', path: moved })
    await expect(gone.relocateRepo(p.id, 'nope', moved)).rejects.toThrow(/no repository called "nope"/)
    await expect(gone.relocateRepo(p.id, 'api', env.repo)).rejects.toThrow(/already one of the repositories/)
  })

  it('refuses to start while a repo is missing and names it', async () => {
    const p = await twoRepoWorkflow()
    await env.store.saveWorkflow(p.id, workflow(node('a')))
    const task = await newTaskIn(p.id, 'M-1')
    const { rmSync } = await import('node:fs')
    rmSync(api, { recursive: true, force: true })
    await expect(env.manager.startRun(task.id)).rejects.toThrow(/"api".*not found/)
  })
})

describe('running in several repos', () => {
  it('starts the agent in the main repo, hands over the others and tells it about all of them', async () => {
    const p = await twoRepoWorkflow()
    await env.store.saveWorkflow(p.id, workflow(node('a')))
    const task = await newTaskIn(p.id, 'R-1')
    await env.manager.startRun(task.id)
    await env.waitStatus(task.id, 'done')
    const call = env.agents.claude.calls[0]
    expect(call.cwd).toBe(main)
    expect(call.extraDirs).toEqual([api])
    expect(call.prompt).toContain('spans 2 repositories')
    expect(call.prompt).toContain(`- repo (main): ${main}`)
    expect(call.prompt).toContain(`- api: ${api}`)
  })

  it('a run carries the name of the workflow from its settings, not the one saved in the steps file', async () => {
    await env.save({ ...workflow(node('a')), name: 'Old name' })
    await env.store.updateProject(env.project.id, { name: 'Renamed' })
    const task = await env.newTask('N-1')
    await env.manager.startRun(task.id)
    expect((await env.waitStatus(task.id, 'done')).workflow.name).toBe('Renamed')
  })

  it('a single-repo workflow keeps the old prompt and passes no extra folders', async () => {
    await env.save(workflow(node('a')))
    const task = await env.newTask('R-2')
    await env.manager.startRun(task.id)
    await env.waitStatus(task.id, 'done')
    const call = env.agents.claude.calls[0]
    expect(call.extraDirs).toEqual([])
    expect(call.prompt).toContain(`The repository you work in is ${main}.`)
    expect(call.prompt).not.toContain('## Repositories')
  })

  it('reports changed files of every repo; those of the other repos are written "<repo>:<path>"', async () => {
    const p = await twoRepoWorkflow()
    await env.store.saveWorkflow(p.id, workflow(node('a')))
    env.agents.claude.behave = (o) => {
      writeOut(o)
      writeFileSync(join(env.repo, 'web.txt'), 'x')
      writeFileSync(join(api, 'server.txt'), 'y')
    }
    const task = await newTaskIn(p.id, 'R-3')
    await env.manager.startRun(task.id)
    const done = await env.waitStatus(task.id, 'done')
    expect(done.steps[0].attempts[0].changedFiles).toEqual(['web.txt', 'api:server.txt'])
  })

  it('stops with a clear error when any of the repos is in the middle of a merge', async () => {
    const p = await twoRepoWorkflow()
    await env.store.saveWorkflow(p.id, workflow(node('a')))
    writeFileSync(join(api, '.git', 'MERGE_HEAD'), 'abc')
    const task = await newTaskIn(p.id, 'R-4')
    await env.manager.startRun(task.id)
    const failed = await env.waitStatus(task.id, 'failed')
    expect(failed.pending).toMatchObject({ kind: 'error' })
    expect(env.agents.claude.calls).toHaveLength(0)
  })
})

describe('skills and checks across repos', () => {
  const skill = (repo: string, rel: string, name = 'sk') => {
    mkdirSync(join(repo, rel), { recursive: true })
    writeFileSync(join(repo, rel, 'SKILL.md'), `---\nname: ${name}\ndescription: from ${repo}\n---\nbody`)
  }

  it('lists the skills of all repos; the ones of other repos carry the repo name', async () => {
    skill(env.repo, '.agent/skills/design', 'design')
    skill(api, '.agent/skills/api-review', 'api-review')
    const p = await twoRepoWorkflow()
    const skills = await env.store.listSkills(p)
    expect(skills.map((s) => [s.repo, s.path, s.name])).toEqual([
      ['api', 'api:.agent/skills/api-review', 'api-review'],
      ['repo', '.agent/skills/design', 'design']
    ])
  })

  it('runs a step with a skill from the other repo', async () => {
    skill(api, '.agent/skills/api-review')
    const p = await twoRepoWorkflow()
    await env.store.saveWorkflow(p.id, workflow(node('a', { skill: 'api:.agent/skills/api-review', prompt: undefined })))
    const task = await newTaskIn(p.id, 'S-1')
    await env.manager.startRun(task.id)
    await env.waitStatus(task.id, 'done')
    expect(env.agents.claude.calls[0].prompt).toContain(`${api}/.agent/skills/api-review/SKILL.md`)
  })

  it('validation flags a skill that is in none of the repos and a check that names an unknown repo', async () => {
    const p = await twoRepoWorkflow()
    const issues = await env.manager.validateFor(
      p,
      workflow(node('a', { skill: 'api:.agent/skills/gone' }), node('b', { checks: [{ kind: 'command', command: 'true', repo: 'mobile' }] }))
    )
    const errors = issues.filter((i) => i.level === 'error').map((i) => `${i.nodeId}: ${i.message}`)
    expect(errors.some((e) => e.startsWith('a:') && /no SKILL.md/.test(e))).toBe(true)
    expect(errors.some((e) => e.startsWith('b:') && /"mobile"/.test(e))).toBe(true)
  })

  it('a command check runs in the repo it names, and in the main repo by default', async () => {
    const p = await twoRepoWorkflow()
    writeFileSync(join(api, 'only-in-api.txt'), '1')
    await env.store.saveWorkflow(
      p.id,
      workflow(
        node('a', {
          gate: 'review',
          checks: [
            { kind: 'command', command: 'test -f only-in-api.txt', repo: 'api' },
            { kind: 'command', command: 'test -f README.md' },
            { kind: 'command', command: 'test -f only-in-api.txt' }
          ]
        })
      )
    )
    const task = await newTaskIn(p.id, 'C-1')
    await env.manager.startRun(task.id)
    // the last check looks for the api file in the main repo, so it fails
    const run = await env.waitStatus(task.id, 'waiting', 'review')
    expect(run.steps[0].attempts[0].checkResults!.map((r) => r.passed)).toEqual([true, true, false])
  })
})

describe('one task at a time per repo, across workflows', () => {
  it('a task in another workflow that shares a repo queues, then starts when the first lets go', async () => {
    const a = env.project // repo
    const b = await env.store.addProject({ repoPaths: [api, env.repo], outputFolder: join(env.root, 'out-b'), defaultAgent: 'claude' })
    await env.store.saveWorkflow(a.id, workflow(node('a', { gate: 'review' })))
    await env.store.saveWorkflow(b.id, workflow(node('b')))
    const first = await newTaskIn(a.id, 'Q-1')
    const second = await newTaskIn(b.id, 'Q-2')
    await env.manager.startRun(first.id)
    await env.waitStatus(first.id, 'waiting', 'review')
    await env.manager.startRun(second.id)
    const queued = (await env.run(second.id))!
    expect(queued.status).toBe('queued')
    expect(queued.queuedBehind).toBe(first.id)

    await env.manager.reviewApprove(first.id, 'a')
    await env.waitStatus(first.id, 'done')
    await env.waitStatus(second.id, 'done')
  })

  it('workflows with different repos do not wait for each other', async () => {
    const other = makeRepo(env.root, 'other')
    const b = await env.store.addProject({ repoPaths: [other], outputFolder: join(env.root, 'out-c'), defaultAgent: 'claude' })
    await env.store.saveWorkflow(env.project.id, workflow(node('a', { gate: 'review' })))
    await env.store.saveWorkflow(b.id, workflow(node('b')))
    const first = await env.newTask('Q-3')
    const second = await newTaskIn(b.id, 'Q-4')
    await env.manager.startRun(first.id)
    await env.waitStatus(first.id, 'waiting', 'review')
    await env.manager.startRun(second.id)
    await env.waitStatus(second.id, 'done')
  })

  it('a queued task that needs two repos waits until both are free', async () => {
    const b = await env.store.addProject({ repoPaths: [api, env.repo], outputFolder: join(env.root, 'out-d'), defaultAgent: 'claude' })
    const onlyApi = await env.store.addProject({ repoPaths: [api], outputFolder: join(env.root, 'out-e'), defaultAgent: 'claude' })
    await env.store.saveWorkflow(env.project.id, workflow(node('a', { gate: 'review' })))
    await env.store.saveWorkflow(onlyApi.id, workflow(node('x', { gate: 'review' })))
    await env.store.saveWorkflow(b.id, workflow(node('b')))
    const t1 = await env.newTask('Q-5') // holds repo
    const t2 = await newTaskIn(onlyApi.id, 'Q-6') // holds api
    const t3 = await newTaskIn(b.id, 'Q-7') // needs both
    await env.manager.startRun(t1.id)
    await env.manager.startRun(t2.id)
    await env.waitStatus(t1.id, 'waiting', 'review')
    await env.waitStatus(t2.id, 'waiting', 'review')
    await env.manager.startRun(t3.id)
    expect((await env.run(t3.id))!.status).toBe('queued')

    await env.manager.reviewApprove(t1.id, 'a')
    await env.waitStatus(t1.id, 'done')
    expect((await env.run(t3.id))!.status).toBe('queued') // api is still held by Q-6
    await env.manager.reviewApprove(t2.id, 'x')
    await env.waitStatus(t3.id, 'done')
  })
})

describe('older data (one repo per project, several workflow files)', () => {
  it('turns every workflow file into a workflow of its own and moves the tasks with it', async () => {
    const data = join(env.root, 'legacy-data')
    const out = join(env.root, 'legacy-out')
    mkdirSync(join(data, 'workflows', 'p1'), { recursive: true })
    const yaml = (name: string) => `version: 1\nname: ${name}\nnodes:\n  - id: s\n    name: S\n    prompt: do\n    gate: auto\n    permissions: edit\n`
    writeFileSync(join(data, 'workflows', 'p1', 'default.yaml'), yaml('Old default'))
    writeFileSync(join(data, 'workflows', 'p1', 'fast.yaml'), yaml('Fast one'))
    writeFileSync(
      join(data, 'projects.json'),
      JSON.stringify([{ id: 'p1', name: 'Shop', repoPath: env.repo, outputFolder: out, defaultAgent: 'claude', activeWorkflow: 'fast' }])
    )
    const task = (slug: string, workflow?: string) => {
      mkdirSync(join(out, slug, 'input'), { recursive: true })
      writeFileSync(
        join(out, slug, 'task.json'),
        JSON.stringify({ id: `id-${slug}`, projectId: 'p1', name: slug, slug, dir: join(out, slug), createdAt: '2026-01-01T00:00:00Z', inputFiles: [], ...(workflow ? { workflow } : {}) })
      )
    }
    task('T-fast', 'fast')
    task('T-old', 'default')
    task('T-none')

    const store = new Store(data)
    const list = await store.listProjects()
    expect(list.map((p) => p.name)).toEqual(['Shop', 'Shop (default)'])
    const [mainWf, split] = list
    expect(mainWf.id).toBe('p1')
    expect(mainWf.repos).toMatchObject([{ name: 'repo', path: env.repo }])
    expect(split.repos).toEqual(mainWf.repos)
    expect(split.outputFolder).toBe(out)
    // the workflow that was in use stays with the original; the other one is now its own workflow
    expect((await store.getWorkflow('p1'))!.name).toBe('Fast one')
    expect((await store.getWorkflow(split.id))!.name).toBe('Old default')
    // tasks follow their workflow; tasks without a choice stay with the one that was in use
    expect((await store.listTasks('p1')).map((t) => t.slug).sort()).toEqual(['T-fast', 'T-none'])
    expect((await store.listTasks(split.id)).map((t) => t.slug)).toEqual(['T-old'])
    // nothing was deleted, and a second start does not migrate again
    expect(existsSync(join(data, 'workflows', 'p1', 'default.yaml'))).toBe(true)
    const again = await new Store(data).listProjects()
    expect(again.map((p) => p.id)).toEqual(list.map((p) => p.id))
    expect(JSON.parse(readFileSync(join(data, 'projects.json'), 'utf8'))[0].repoPath).toBeUndefined()
  })
})
