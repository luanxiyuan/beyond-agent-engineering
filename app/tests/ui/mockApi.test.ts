import { WORKFLOW_COLORS } from '@shared/types'
// The mock Api must behave like the real main process, because the whole UI is built against it.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Api } from '@shared/api'
import type { Pending, Project, RunEvent, RunState, WorkflowDef } from '@shared/types'
import { mockApi } from '../../src/renderer/src/mockApi'

const api: Api = mockApi

beforeEach(() => {
  vi.useFakeTimers()
})
afterEach(() => {
  vi.useRealTimers()
})

/** Lets an Api call resolve (the mock adds a little latency) and returns its result. */
async function call<T>(p: Promise<T>): Promise<T> {
  let settled = false
  let value: T | undefined
  let failure: unknown
  let failed = false
  p.then(
    (v) => {
      value = v
      settled = true
    },
    (e) => {
      failure = e
      failed = true
      settled = true
    }
  )
  for (let i = 0; i < 50 && !settled; i++) await vi.advanceTimersByTimeAsync(20)
  if (failed) throw failure
  return value as T
}

const states = new Map<string, RunState>()
const events = new Map<string, RunEvent[]>()
let wired = false
function wire() {
  if (wired) return
  wired = true
  api.onRunUpdate((id, s) => states.set(id, s))
  api.onRunEvent((id, e) => events.set(id, [...(events.get(id) ?? []), e]))
}

async function waitFor(taskId: string, pred: (s: RunState) => boolean, label: string, maxMs = 600_000): Promise<RunState> {
  for (let t = 0; t < maxMs; t += 100) {
    const s = states.get(taskId)
    if (s && pred(s)) return s
    await vi.advanceTimersByTimeAsync(100)
  }
  throw new Error(`timeout waiting for ${label}; last status ${states.get(taskId)?.status} pending ${states.get(taskId)?.pending?.kind}`)
}
const pendingIs = (kind: Pending['kind']) => (s: RunState) => s.pending?.kind === kind

const DELIVERY: WorkflowDef = {
  version: 1,
  name: 'Mini',
  nodes: [
    { id: 'tech-design', name: 'Tech design', prompt: 'design', gate: 'review', permissions: 'edit' },
    { id: 'implement', name: 'Implement', prompt: 'implement', gate: 'auto', permissions: 'edit_and_run' },
    {
      id: 'local-review',
      name: 'Local review',
      prompt: 'review',
      gate: 'auto_unless_blocked',
      permissions: 'read_only',
      checks: [{ kind: 'verdict_file' }],
      onFail: { goto: 'implement', maxIterations: 2 }
    }
  ]
}

let counter = 0
const newRepoPath = () => `/Users/demo/code/test-${++counter}-${Math.random().toString(36).slice(2, 6)}`

/** A workflow of its own, with repos of its own, so these runs never queue behind the seeded tasks. */
async function freshProject(repoPaths = [newRepoPath()]): Promise<Project> {
  const p = await call(api.addProject({ repoPaths, defaultAgent: 'claude' }))
  await call(api.saveWorkflow(p.id, DELIVERY))
  return p
}

describe('seed data', () => {
  it('has a workflow with two repos, a single-repo one, and tasks in different states', async () => {
    wire()
    const projects = await call(api.listProjects())
    expect(projects.map((p) => p.repos.length)).toEqual([2, 1])
    expect(projects[0].repos.map((r) => r.name)).toEqual(['payments-service', 'payments-web'])
    const wf = await call(api.getWorkflow(projects[0].id))
    expect(wf?.nodes).toHaveLength(5)
    expect(wf?.nodes.map((n) => n.gate)).toEqual(['review', 'auto', 'auto', 'auto_unless_blocked', 'review'])
    expect(wf?.nodes[3].onFail).toEqual({ goto: 'implement', maxIterations: 3 })
    const tasks = await call(api.listTasks(projects[0].id))
    const byName = Object.fromEntries(tasks.map((t) => [t.name, t.status]))
    expect(byName).toMatchObject({ 'ABC-101': 'done', 'ABC-102': 'waiting', 'ABC-103': 'failed', 'ABC-104': 'not_started', 'ABC-105': 'interrupted' })
  })
  it('lists changed files of the other repo as "repo:path"', async () => {
    const [p] = await call(api.listProjects())
    const done = (await call(api.listTasks(p.id))).find((t) => t.name === 'ABC-101')!
    const run = (await call(api.getRun(done.id)))!
    const files = run.steps.flatMap((st) => st.attempts.flatMap((a) => a.changedFiles ?? []))
    expect(files).toContain('src/refunds/RefundService.ts')
    expect(files).toContain('payments-web:src/refunds/RefundButton.tsx')
  })
  it('keeps events of finished tasks and lets artifacts be read', async () => {
    const [p] = await call(api.listProjects())
    const done = (await call(api.listTasks(p.id))).find((t) => t.name === 'ABC-101')!
    const run = await call(api.getRun(done.id))
    expect(run?.status).toBe('done')
    expect(run?.loops['local-review']).toBe(1)
    const evs = await call(api.getEvents(done.id))
    expect(evs.length).toBeGreaterThan(20)
    expect(evs.map((e) => e.seq)).toEqual(evs.map((_, i) => i + 1))
    expect((await call(api.getEvents(done.id, 10))).length).toBe(evs.length - 10)
    const text = await call(api.readArtifact(done.id, run!.finalOutputPath!))
    expect(text).toMatch(/Pull request/)
  })
})

describe('errors are human readable Error messages', () => {
  it('rejects a folder that is not a git repo', async () => {
    await expect(call(api.addProject({ repoPaths: ['/Users/demo/Documents/not-a-repo'], defaultAgent: 'claude' }))).rejects.toThrow(/not a git repository/)
  })
  it('rejects a duplicate task name before creating anything', async () => {
    const [p] = await call(api.listProjects())
    const before = (await call(api.listTasks(p.id))).length
    await expect(call(api.createTask(p.id, 'abc-101', [], { inputText: 'x' }))).rejects.toThrow(/already exists/)
    expect((await call(api.listTasks(p.id))).length).toBe(before)
  })
  it('rejects saving an invalid workflow and flags a missing skill when validating', async () => {
    const [p] = await call(api.listProjects())
    await expect(call(api.saveWorkflow(p.id, { version: 1, name: 'x', nodes: [] }))).rejects.toThrow(/errors/)
    const issues = await call(api.validateWorkflow(p.id, { ...DELIVERY, nodes: [{ ...DELIVERY.nodes[0], skill: '.claude/skills/nope' }] }))
    expect(issues.some((i) => i.level === 'error' && /not found/.test(i.message))).toBe(true)
  })
  it('refuses an answer to a question nobody asked', async () => {
    const [p] = await call(api.listProjects())
    const t = (await call(api.listTasks(p.id))).find((x) => x.name === 'ABC-104')!
    await expect(call(api.answerQuestion(t.id, 'nope', {}))).rejects.toThrow(/no longer waiting/)
    await expect(call(api.reviewApprove(t.id, 'tech-design'))).rejects.toThrow(/not waiting/)
    await expect(call(api.stopRun(t.id))).rejects.toThrow(/nothing to stop/)
  })
})

describe('a simulated run', () => {
  it('asks a question, gates on review, asks permission, loops back and finishes', async () => {
    wire()
    const p = await freshProject()
    const task = await call(api.createTask(p.id, 'RUN-1', ['/tmp/in.md']))
    expect(task.inputFiles[0]).toMatch(/RUN-1\/input\/in\.md$/)
    await call(api.startRun(task.id))

    const q = await waitFor(task.id, pendingIs('question'), 'question')
    expect(q.status).toBe('waiting')
    expect(q.steps[0].status).toBe('waiting_input')
    const pq = q.pending as Extract<Pending, { kind: 'question' }>
    await call(api.answerQuestion(task.id, pq.id, { api: 'v2', notes: 'none' }))

    const r = await waitFor(task.id, pendingIs('review'), 'review')
    expect(r.steps[0].status).toBe('waiting_review')
    await call(api.reviewApprove(task.id, 'tech-design', 'edited text'))

    const perm = await waitFor(task.id, pendingIs('permission'), 'permission')
    const pp = perm.pending as Extract<Pending, { kind: 'permission' }>
    await call(api.decidePermission(task.id, pp.id, false))

    const done = await waitFor(task.id, (s) => s.status === 'done', 'done')
    expect(done.loops['local-review']).toBe(1)
    expect(done.steps[1].attempts).toHaveLength(2)
    expect(done.steps[2].attempts).toHaveLength(2)
    expect(done.steps[0].attempts[0].edited).toBe(true)
    expect(await call(api.readArtifact(task.id, done.steps[0].attempts[0].approvedPath!))).toBe('edited text')
    expect(done.finalOutputPath).toBeTruthy()

    const evs = events.get(task.id) ?? []
    expect(evs.map((e) => e.seq)).toEqual(evs.map((_, i) => i + 1))
    expect(evs.some((e) => e.type === 'loop')).toBe(true)
    expect(evs.some((e) => e.type === 'permission_decision' && !e.allow)).toBe(true)
    expect(evs.some((e) => e.type === 'agent' && e.event.type === 'file_written')).toBe(true)
    // What the push stream said is what a late reader gets.
    expect((await call(api.getEvents(task.id))).length).toBe(evs.length)
  })

  it('redo creates a new attempt with the feedback and keeps the old one', async () => {
    const p = await freshProject()
    const task = await call(api.createTask(p.id, 'RUN-2', [], { inputText: 'text' }))
    await call(api.startRun(task.id))
    const pq = (await waitFor(task.id, pendingIs('question'), 'question')).pending as Extract<Pending, { kind: 'question' }>
    await call(api.answerQuestion(task.id, pq.id, { api: 'v1', notes: 'x' }))
    await waitFor(task.id, pendingIs('review'), 'review')
    await call(api.reviewRedo(task.id, 'tech-design', 'Add a rollout plan'))
    const s = await waitFor(task.id, (r) => r.pending?.kind === 'review' && r.pending.attempt === 2, 'second review')
    expect(s.steps[0].attempts.map((a) => a.n)).toEqual([1, 2])
    expect(s.steps[0].attempts[1].feedback).toBe('Add a rollout plan')
    const out = await call(api.readArtifact(task.id, s.steps[0].attempts[1].outputPath!))
    expect(out).toMatch(/Add a rollout plan/)
  })

  it('a failing step shows a UserError and Retry continues', async () => {
    const p = await freshProject()
    const task = await call(api.createTask(p.id, 'CRASH-1', [], { inputText: 'text' }))
    await call(api.startRun(task.id))
    const pq = (await waitFor(task.id, pendingIs('question'), 'question')).pending as Extract<Pending, { kind: 'question' }>
    await call(api.answerQuestion(task.id, pq.id, { api: 'v2', notes: 'x' }))
    await waitFor(task.id, pendingIs('review'), 'review')
    await call(api.reviewApprove(task.id, 'tech-design'))
    const failed = await waitFor(task.id, pendingIs('error'), 'error')
    expect(failed.status).toBe('failed')
    const err = (failed.pending as Extract<Pending, { kind: 'error' }>).error
    expect(err.title && err.reason && err.fix).toBeTruthy()
    expect(err.action?.kind).toBe('open_path')
    expect(failed.steps[1].status).toBe('failed')
    await call(api.retryStep(task.id))
    const perm = await waitFor(task.id, pendingIs('permission'), 'permission after retry')
    expect(perm.steps[1].attempts).toHaveLength(2)
  })

  it('stops, resumes with a new attempt, and reports loop limits', async () => {
    const p = await freshProject()
    const task = await call(api.createTask(p.id, 'LOOP-1', [], { inputText: 'text' }))
    await call(api.startRun(task.id))
    const pq = (await waitFor(task.id, pendingIs('question'), 'question')).pending as Extract<Pending, { kind: 'question' }>
    await call(api.stopRun(task.id))
    expect(states.get(task.id)?.status).toBe('stopped')
    expect(states.get(task.id)?.steps[0].status).toBe('stopped')
    await expect(call(api.answerQuestion(task.id, pq.id, {}))).rejects.toThrow()
    await call(api.resumeRun(task.id))
    const q2 = (await waitFor(task.id, (s) => s.pending?.kind === 'question' && s.pending.id !== pq.id, 'question again')).pending as Extract<Pending, { kind: 'question' }>
    await call(api.answerQuestion(task.id, q2.id, { api: 'v2', notes: 'x' }))
    await waitFor(task.id, pendingIs('review'), 'review')
    await call(api.reviewApprove(task.id, 'tech-design'))
    const perm = (await waitFor(task.id, pendingIs('permission'), 'permission')).pending as Extract<Pending, { kind: 'permission' }>
    await call(api.decidePermission(task.id, perm.id, true))
    const limit = await waitFor(task.id, pendingIs('loop_limit'), 'loop limit')
    expect(limit.loops['local-review']).toBe(2)
    expect(limit.pending).toMatchObject({ kind: 'loop_limit', goto: 'implement', iterations: 2 })
    await call(api.loopLimit(task.id, 'stop'))
    expect(states.get(task.id)?.status).toBe('stopped')
  })

  it('queues behind a task that holds the repos and starts when it is released', async () => {
    const [seedProject] = await call(api.listProjects())
    const tasks = await call(api.listTasks(seedProject.id))
    const waiting = tasks.find((t) => t.name === 'ABC-102')!
    const idle = tasks.find((t) => t.name === 'ABC-104')!
    await call(api.startRun(idle.id))
    const queued = await waitFor(idle.id, (s) => s.status === 'queued', 'queued')
    expect(queued.queuedBehind).toBe(waiting.id)
    await call(api.stopRun(idle.id))
    expect(states.get(idle.id)?.status).toBe('stopped')
  })
})

describe('import and export', () => {
  it('previews missing skills and agents, replaces the steps on apply, and the preview is single use', async () => {
    const p = await freshProject()
    const preview = await call(api.importPreview(p.id))
    expect(preview).not.toBeNull()
    expect(preview!.missing.some((m) => m.kind === 'skill')).toBe(true)
    expect(preview!.missing.some((m) => m.kind === 'agent')).toBe(true)
    const res = await call(api.importApply(p.id, preview!.token))
    expect(res.name).toBe(preview!.workflow.name)
    expect(await call(api.getWorkflow(p.id))).toEqual(preview!.workflow)
    await expect(call(api.importApply(p.id, preview!.token))).rejects.toThrow(/no longer valid/)
  })
  it('export then import gives the same workflow', async () => {
    const [p] = await call(api.listProjects())
    const original = await call(api.getWorkflow(p.id))
    const path = await call(api.exportWorkflow(p.id, { bundleSkills: true }))
    expect(path).toMatch(/\.flow$/)
    const preview = await call(api.importPreview(p.id))
    expect(preview!.workflow).toEqual(original)
    expect(preview!.manifest.bundled).toBe(true)
    expect(preview!.missing).toEqual([])
  })
})

describe('creating a workflow from a shared file', () => {
  it('previews a file before any workflow exists: agents are checked, skills are not', async () => {
    const preview = await call(api.importPreview())
    expect(preview).not.toBeNull()
    expect(preview!.workflow.nodes.length).toBeGreaterThan(0)
    expect(preview!.manifest.skills.length).toBeGreaterThan(0)
    expect(preview!.missing.some((m) => m.kind === 'skill')).toBe(false)
    expect(preview!.willAddSkills ?? []).toEqual([])
  })

  it('the sample files include one with bundled skills that names a second repository', async () => {
    const seen = []
    for (let i = 0; i < 3; i++) seen.push((await call(api.importPreview()))!.manifest)
    const withRepos = seen.find((m) => m.repos?.length)
    expect(withRepos).toBeTruthy()
    expect(withRepos!.bundled).toBe(true)
    expect(seen.some((m) => !m.bundled)).toBe(true)
  })

  it('addProject with the token starts the workflow with those steps and its own name', async () => {
    const preview = (await call(api.importPreview()))!
    const p = await call(api.addProject({ repoPaths: [newRepoPath()], defaultAgent: 'claude', name: 'My copy', fromFlow: preview.token }))
    const wf = await call(api.getWorkflow(p.id))
    expect(wf).toEqual({ ...preview.workflow, name: 'My copy' })
    // it is a normal workflow afterwards: the steps can be changed and saved
    await call(api.saveWorkflow(p.id, { ...wf!, nodes: wf!.nodes.map((n, i) => (i === 0 ? { ...n, name: 'Renamed' } : n)) }))
    expect((await call(api.getWorkflow(p.id)))!.nodes[0].name).toBe('Renamed')
  })

  it('a token works once and an unknown token is refused before anything is created', async () => {
    const preview = (await call(api.importPreview()))!
    await call(api.addProject({ repoPaths: [newRepoPath()], defaultAgent: 'claude', fromFlow: preview.token }))
    const before = (await call(api.listProjects())).length
    await expect(call(api.addProject({ repoPaths: [newRepoPath()], defaultAgent: 'claude', fromFlow: preview.token }))).rejects.toThrow(/preview has expired/)
    await expect(call(api.addProject({ repoPaths: [newRepoPath()], defaultAgent: 'claude', fromFlow: 'nope' }))).rejects.toThrow(/Choose the file again/)
    expect((await call(api.listProjects())).length).toBe(before)
  })

  it('without a token the new workflow has no steps yet', async () => {
    const p = await call(api.addProject({ repoPaths: [newRepoPath()], defaultAgent: 'claude' }))
    expect(await call(api.getWorkflow(p.id))).toBeNull()
  })
})

describe('workflows with several repos', () => {
  it('names repos from their folders and keeps the order, the first is the main repo', async () => {
    const dirA = `/Users/demo/code/${++counter}`
    const a = `${dirA}/api`
    const b = `/Users/demo/code/${++counter}/api`
    const p = await call(api.addProject({ repoPaths: [a, b, '/Users/demo/code/web'], defaultAgent: 'claude' }))
    expect(p.repos.map((r) => r.path)).toEqual([a, b, '/Users/demo/code/web'])
    expect(p.repos.map((r) => r.name)).toEqual(['api', 'api-2', 'web'])
    // name and output folder follow the main repo
    expect(p.name).toBe('api')
    expect(p.outputFolder).toBe(`${dirA}/api-flow-output`)
  })
  it('rejects an empty list, a repo listed twice and a folder that is not a repo', async () => {
    await expect(call(api.addProject({ repoPaths: [], defaultAgent: 'claude' }))).rejects.toThrow(/at least one/)
    const r = newRepoPath()
    await expect(call(api.addProject({ repoPaths: [r, r], defaultAgent: 'claude' }))).rejects.toThrow(/twice/)
    await expect(call(api.addProject({ repoPaths: [newRepoPath(), '/Users/demo/Documents/not-a-repo'], defaultAgent: 'claude' }))).rejects.toThrow(/not a git repository/)
  })
  it('lets the same repo be part of two workflows', async () => {
    const shared = newRepoPath()
    const one = await freshProject([shared])
    const two = await freshProject([newRepoPath(), shared])
    expect(one.repos[0].path).toBe(two.repos[1].path)
  })
  it('updates the list of repos: kept repos keep their names, reordering changes the main repo', async () => {
    const first = newRepoPath()
    const second = newRepoPath()
    const p = await freshProject([first, second])
    const [a, b] = p.repos
    const swapped = await call(api.updateProject(p.id, { repoPaths: [second, first] }))
    expect(swapped.repos.map((r) => r.name)).toEqual([b.name, a.name])
    const third = newRepoPath()
    const grown = await call(api.updateProject(p.id, { repoPaths: [second, first, third] }))
    expect(grown.repos.map((r) => r.path)).toEqual([second, first, third])
    expect(grown.repos.slice(0, 2).map((r) => r.name)).toEqual([b.name, a.name])
    await expect(call(api.updateProject(p.id, { repoPaths: [] }))).rejects.toThrow(/at least one/)
    // an update without repoPaths leaves the list alone
    expect((await call(api.updateProject(p.id, { name: 'Renamed' }))).repos).toHaveLength(3)
  })
  it('lists the skills of every repo: the main repo plain, the others as "repo:path"', async () => {
    const p = await freshProject([newRepoPath(), newRepoPath()])
    const skills = await call(api.listSkills(p.id))
    const [main, other] = p.repos
    expect(skills.filter((k) => k.repo === main.name).every((k) => !k.path.includes(':'))).toBe(true)
    const extra = skills.find((k) => k.repo === other.name)!
    expect(extra.path).toBe(`${other.name}:.claude/skills/ui-review`)
    const issues = await call(api.validateWorkflow(p.id, { ...DELIVERY, nodes: [{ ...DELIVERY.nodes[0], skill: extra.path }] }))
    expect(issues.filter((i) => i.level === 'error')).toEqual([])
  })
  it('relocates a repo by name and refuses a folder that is not a repo or already in the list', async () => {
    const p = await freshProject([newRepoPath(), newRepoPath()])
    const [a, b] = p.repos
    await expect(call(api.relocateRepo(p.id, 'nope', '/Users/demo/code/x'))).rejects.toThrow(/no repository named/)
    await expect(call(api.relocateRepo(p.id, a.name, '/Users/demo/Documents/not-a-repo'))).rejects.toThrow(/not a git repository/)
    await expect(call(api.relocateRepo(p.id, a.name, b.path))).rejects.toThrow(/already in this workflow/)
    const moved = await call(api.relocateRepo(p.id, a.name, '/Users/demo/code/moved'))
    expect(moved.repos.map((r) => r.path)).toEqual(['/Users/demo/code/moved', b.path])
    expect(moved.repos[0].name).toBe(a.name)
  })
  it('flags a command check that runs in a repo the workflow does not have', async () => {
    const p = await freshProject([newRepoPath(), newRepoPath()])
    const node = { ...DELIVERY.nodes[1], checks: [{ kind: 'command' as const, command: 'npm test', repo: p.repos[1].name }] }
    expect((await call(api.validateWorkflow(p.id, { ...DELIVERY, nodes: [DELIVERY.nodes[0], node] }))).filter((i) => i.level === 'error')).toEqual([])
    const bad = { ...node, checks: [{ kind: 'command' as const, command: 'npm test', repo: 'ghost' }] }
    expect((await call(api.validateWorkflow(p.id, { ...DELIVERY, nodes: [DELIVERY.nodes[0], bad] }))).some((i) => /does not have/.test(i.message))).toBe(true)
  })
  it('queues a task of another workflow that shares a repo, and starts it when the first one lets go', async () => {
    wire()
    const shared = newRepoPath()
    const one = await freshProject([newRepoPath(), shared])
    const two = await freshProject([shared])
    const alone = await freshProject([newRepoPath()])
    const first = await call(api.createTask(one.id, 'SHARE-1', [], { inputText: 'x' }))
    const second = await call(api.createTask(two.id, 'SHARE-2', [], { inputText: 'x' }))
    const third = await call(api.createTask(alone.id, 'SHARE-3', [], { inputText: 'x' }))
    await call(api.startRun(first.id))
    await waitFor(first.id, pendingIs('question'), 'first waits for an answer')

    await call(api.startRun(second.id))
    const queued = await waitFor(second.id, (st) => st.status === 'queued', 'second queued')
    expect(queued.queuedBehind).toBe(first.id)
    // a workflow with other repos is not held up
    await call(api.startRun(third.id))
    expect((await waitFor(third.id, pendingIs('question'), 'third runs')).status).toBe('waiting')

    await call(api.stopRun(first.id))
    expect((await waitFor(second.id, (st) => st.status !== 'queued', 'second starts')).status).toBe('running')
  })
})

describe('run again', () => {
  it('restarts a finished task from the first step with a clean live view and rising event numbers', async () => {
    const [p] = await call(api.listProjects())
    const tasks = await call(api.listTasks(p.id))
    const done = tasks.find((t) => t.status === 'done')!
    const before = await call(api.getEvents(done.id))
    const lastSeq = before[before.length - 1].seq
    const oldStart = (await call(api.getRun(done.id)))!.startedAt

    await call(api.rerunTask(done.id))
    const run = (await call(api.getRun(done.id)))!
    expect(run.startedAt).not.toBe(oldStart)
    expect(['running', 'queued']).toContain(run.status)
    expect(run.steps.every((s) => s.attempts.length <= 1)).toBe(true)
    await vi.advanceTimersByTimeAsync(2000)
    const events = await call(api.getEvents(done.id))
    expect(events.length).toBeGreaterThan(0)
    expect(events[0].seq).toBeGreaterThan(lastSeq)
  })
  it('refuses an active or never-started task', async () => {
    const [p] = await call(api.listProjects())
    const fresh = await call(api.createTask(p.id, 'RERUN-NEW', [], { inputText: 'x' }))
    await expect(call(api.rerunTask(fresh.id))).rejects.toThrow(/has not been started/)
  })
})

describe('history of runs', () => {
  it('lists the runs of a task and opens an earlier one, read-only content', async () => {
    const [p] = await call(api.listProjects())
    const done = (await call(api.listTasks(p.id))).find((t) => ['done', 'failed', 'stopped', 'interrupted'].includes(t.status) && !t.name.startsWith('RERUN'))!
    expect(done).toBeTruthy()
    const before = await call(api.listRuns(done.id))
    expect(before[before.length - 1].current).toBe(true)
    const first = (await call(api.getRun(done.id)))!

    await call(api.rerunTask(done.id))
    await vi.advanceTimersByTimeAsync(2000)
    const runs = await call(api.listRuns(done.id))
    expect(runs.length).toBe(before.length + 1)
    expect((await call(api.listTasks(p.id))).find((t) => t.id === done.id)?.runCount).toBe(runs.length)
    expect(runs.filter((r) => r.current)).toHaveLength(1)
    const archivedNow = runs[runs.length - 2]
    expect(archivedNow.current).toBe(false)
    const past = await call(api.getPastRun(done.id, archivedNow.id))
    expect(past.run.startedAt).toBe(first.startedAt)
    expect(past.run.steps.length).toBe(first.steps.length)
    expect(past.events.length).toBeGreaterThan(0)
    await expect(call(api.getPastRun(done.id, 'run-7-x'))).rejects.toThrow(/not found/)
  })
})

describe('workflow colors', () => {
  it('every workflow has one, a new one gets the least used, and it can be chosen and changed', async () => {
    const before = await call(api.listProjects())
    expect(before.every((p) => !!p.color)).toBe(true)
    const added = await call(api.addProject({ repoPaths: ['/Users/demo/code/colors-1'], defaultAgent: 'claude' }))
    expect(before.filter((p) => p.color === added.color).length).toBe(Math.min(...WORKFLOW_COLORS.map((c) => before.filter((p) => p.color === c).length)))
    const chosen = await call(api.addProject({ repoPaths: ['/Users/demo/code/colors-2'], defaultAgent: 'claude', color: 'pink' }))
    expect(chosen.color).toBe('pink')
    expect((await call(api.updateProject(chosen.id, { color: 'purple' }))).color).toBe('purple')
    expect((await call(api.listProjects())).find((p) => p.id === chosen.id)?.color).toBe('purple')
  })
  it('refuses a color that is not in the palette', async () => {
    const p = (await call(api.listProjects()))[0]
    await expect(call(api.updateProject(p.id, { color: 'hotpink' as never }))).rejects.toThrow(/not one of the colors/)
    await expect(call(api.addProject({ repoPaths: ['/Users/demo/code/colors-3'], defaultAgent: 'claude', color: 'x' as never }))).rejects.toThrow(/not one of the colors/)
  })
})

describe('workflow categories and order', () => {
  const add = (n: string, category?: string) => call(api.addProject({ repoPaths: [`/Users/demo/code/cat-${n}`], defaultAgent: 'claude', name: n, ...(category !== undefined ? { category } : {}) }))

  it('the demo workflows start in the categories Backend and Internal', async () => {
    const list = await call(api.listProjects())
    expect(list.find((p) => p.id === 'p-payments')?.category).toBe('Backend')
    expect(list.find((p) => p.id === 'p-docs')?.category).toBe('Internal')
  })

  it('a new workflow can have a category; spaces are tidied and an existing spelling is reused', async () => {
    expect((await add('c1', '  Mobile   apps ')).category).toBe('Mobile apps')
    expect((await add('c2', 'mobile APPS')).category).toBe('Mobile apps')
    expect((await add('c3')).category).toBeUndefined()
    expect((await add('c4', '   ')).category).toBeUndefined()
  })

  it('a change of category can set, rename and clear it', async () => {
    const p = await add('c5', 'Temp')
    expect((await call(api.updateProject(p.id, { category: 'Other' }))).category).toBe('Other')
    expect((await call(api.updateProject(p.id, { category: 'backend' }))).category).toBe('Backend') // same category as the demo one, spelled as it is there
    expect((await call(api.updateProject(p.id, { category: '' }))).category).toBeUndefined()
    expect((await call(api.updateProject(p.id, { name: 'c5 renamed' }))).category).toBeUndefined() // other changes leave it alone
  })

  it('arrangeProjects keeps the given order and categories, and workflows that are not listed follow', async () => {
    const before = await call(api.listProjects())
    const ids = before.map((p) => p.id)
    const [first, second, ...rest] = ids
    const out = await call(api.arrangeProjects([{ id: second, category: 'Zed' }, { id: first }]))
    expect(out.map((p) => p.id)).toEqual([second, first, ...rest])
    expect(out[0].category).toBe('Zed')
    expect(out[1].category).toBeUndefined()
    expect((await call(api.listProjects())).map((p) => p.id)).toEqual([second, first, ...rest])
  })

  it('arrangeProjects ignores unknown and repeated ids and merges categories that differ in case', async () => {
    const [a, b, c] = (await call(api.listProjects())).map((p) => p.id)
    const out = await call(api.arrangeProjects([{ id: a, category: 'Team' }, { id: 'nope' }, { id: a }, { id: b, category: 'team' }, { id: c }]))
    expect(out.slice(0, 3).map((p) => [p.id, p.category])).toEqual([[a, 'Team'], [b, 'Team'], [c, undefined]])
  })
})
