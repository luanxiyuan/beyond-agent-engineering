// Creating a workflow from a file somebody shared: the preview before any repo is chosen, the steps and bundled
// skills landing in the new workflow, and that a failed import leaves nothing behind.
import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { beforeEach, describe, expect, it } from 'vitest'
import type { AgentInfo } from '@shared/types'
import { FlowService, otherRepoNames } from '@engine/flowfile'
import { createHandlers } from '../src/main/api'
import { type Env, makeEnv, makeRepo, node, workflow } from './helpers'

let env: Env
beforeEach(async () => {
  env = await makeEnv()
})

const agents = (installed: string[]): (() => Promise<AgentInfo[]>) => async () =>
  (['claude', 'codex', 'copilot', 'gemini', 'opencode', 'dsh'] as const).map((id) => ({ id, label: id, installed: installed.includes(id), questionsSupported: false }))

const addSkill = (repo: string, rel: string) => {
  mkdirSync(join(repo, rel), { recursive: true })
  writeFileSync(join(repo, rel, 'SKILL.md'), '---\nname: sk\n---\nbody')
  writeFileSync(join(repo, rel, 'notes.txt'), 'bundled')
}

/** Exports a workflow with a skill in each of two repos and returns the file. */
async function sharedFile(bundle: boolean) {
  const api = makeRepo(env.root, 'api')
  addSkill(env.repo, '.agent/skills/design')
  addSkill(api, '.agent/skills/api-review')
  const source = await env.store.addProject({ repoPaths: [env.repo, api], outputFolder: join(env.root, 'src-out'), defaultAgent: 'claude', name: 'Source' })
  await env.store.saveWorkflow(
    source.id,
    workflow(
      node('design', { skill: '.agent/skills/design', prompt: undefined, agent: 'codex' }),
      node('review', { skill: 'api:.agent/skills/api-review', checks: [{ kind: 'command', command: 'true', repo: 'api' }] })
    )
  )
  const file = join(env.root, 'shared.flow')
  await new FlowService(env.store, agents(['claude', 'codex'])).exportTo(source, bundle, file)
  return file
}

const handlers = (installed = ['claude', 'codex']) => {
  const flow = new FlowService(env.store, agents(installed))
  let picked: string | null = null
  const h = createHandlers(env.store, env.manager, flow, (id) => env.agents[id], {
    pickFolder: async () => null,
    pickFiles: async () => [],
    saveFile: async () => null,
    openFile: async () => picked,
    reveal: async () => undefined,
    editor: async () => undefined,
    open: async () => undefined
  }, env.ask)
  return { h, pick: (p: string | null) => void (picked = p) }
}

describe('previewing a shared file before the workflow exists', () => {
  it('shows the steps, the agents that are missing and which other repos it refers to, without checking skills', async () => {
    const file = await sharedFile(false)
    const { h, pick } = handlers(['claude'])
    pick(file)
    const preview = (await h.importPreview(undefined))!
    expect(preview.workflow.nodes.map((n) => n.id)).toEqual(['design', 'review'])
    expect(preview.manifest.repos).toEqual(['api'])
    expect(preview.manifest.skills).toEqual(['.agent/skills/design', 'api:.agent/skills/api-review'])
    expect(preview.missing.map((m) => [m.kind, m.name])).toEqual([['agent', 'codex']]) // skills are checked once the repos are chosen
    expect(preview.willAddSkills ?? []).toEqual([])
  })

  it('returns null when the file dialog is cancelled', async () => {
    const { h, pick } = handlers()
    pick(null)
    expect(await h.importPreview(undefined)).toBeNull()
  })

  it('also reads a file that was renamed to .zip', async () => {
    const file = await sharedFile(false)
    const zip = join(env.root, 'renamed.zip')
    copyFileSync(file, zip)
    const { h, pick } = handlers()
    pick(zip)
    expect((await h.importPreview(undefined))!.workflow.nodes).toHaveLength(2)
  })

  it('records the other repos a workflow needs when it is exported', () => {
    const def = workflow(node('a', { skill: 'backend:skills/x' }), node('b', { checks: [{ kind: 'command', command: 'ls', repo: 'mobile' }, { kind: 'command', command: 'ls', repo: 'web' }] }), node('c', { skill: 'skills/local' }))
    expect(otherRepoNames(def, 'web')).toEqual(['backend', 'mobile'])
    expect(otherRepoNames(workflow(node('c')), 'web')).toEqual([])
  })
})

describe('creating a workflow from the file', () => {
  it('the new workflow has the steps, its own name and the chosen repos, and can be changed like any other', async () => {
    const file = await sharedFile(true)
    const { h, pick } = handlers()
    pick(file)
    const preview = (await h.importPreview(undefined))!

    const web = makeRepo(join(env.root, 'mine'), 'web-new')
    const api = makeRepo(join(env.root, 'mine'), 'api')
    const made = await h.addProject({ repoPaths: [web, api], outputFolder: join(env.root, 'new-out'), defaultAgent: 'claude', name: 'My copy', fromFlow: preview.token })
    expect(made.name).toBe('My copy')
    expect(made.repos.map((r) => r.name)).toEqual(['web-new', 'api'])

    const steps = (await env.store.getWorkflow(made.id))!
    expect(steps.name).toBe('My copy')
    expect(steps.nodes.map((n) => n.id)).toEqual(['design', 'review'])
    // the bundled skills were put into the matching repos
    expect(readFileSync(join(web, '.agent/skills/design/notes.txt'), 'utf8')).toBe('bundled')
    expect(readFileSync(join(api, '.agent/skills/api-review/notes.txt'), 'utf8')).toBe('bundled')
    // and it is valid for this setup, so nothing blocks running it
    const errors = (await env.manager.validateFor(made, steps)).filter((i) => i.level === 'error')
    expect(errors).toEqual([])

    // editing and saving works as for any workflow, and the source workflow is untouched
    await env.store.saveWorkflow(made.id, { ...steps, nodes: [...steps.nodes, node('extra')] })
    expect((await env.store.getWorkflow(made.id))!.nodes).toHaveLength(3)
    const source = (await env.store.listProjects()).find((p) => p.name === 'Source')!
    expect((await env.store.getWorkflow(source.id))!.nodes).toHaveLength(2)
  })

  it('does not overwrite a skill the repo already has', async () => {
    const file = await sharedFile(true)
    const { h, pick } = handlers()
    pick(file)
    const preview = (await h.importPreview(undefined))!
    const web = makeRepo(join(env.root, 'mine'), 'web-new')
    mkdirSync(join(web, '.agent/skills/design'), { recursive: true })
    writeFileSync(join(web, '.agent/skills/design/SKILL.md'), 'my own version')
    await h.addProject({ repoPaths: [web, makeRepo(join(env.root, 'mine'), 'api')], defaultAgent: 'claude', outputFolder: join(env.root, 'o'), fromFlow: preview.token })
    expect(readFileSync(join(web, '.agent/skills/design/SKILL.md'), 'utf8')).toBe('my own version')
    expect(existsSync(join(web, '.agent/skills/design/notes.txt'))).toBe(false)
  })

  it('without bundled skills it still creates the workflow, and the missing skills show up as errors to fix', async () => {
    const file = await sharedFile(false)
    const { h, pick } = handlers()
    pick(file)
    const preview = (await h.importPreview(undefined))!
    // no "api" repo: the name the steps refer to does not exist here
    const made = await h.addProject({ repoPaths: [makeRepo(join(env.root, 'mine'), 'web-new')], defaultAgent: 'claude', outputFolder: join(env.root, 'o2'), fromFlow: preview.token })
    const errors = (await env.manager.validateFor(made, (await env.store.getWorkflow(made.id))!)).filter((i) => i.level === 'error').map((i) => i.message)
    expect(errors.some((e) => /no SKILL.md was found at ".agent\/skills\/design"/.test(e))).toBe(true)
    expect(errors.some((e) => /"api"/.test(e))).toBe(true)
  })

  it('a preview that expired fails and leaves no half-created workflow behind', async () => {
    const { h } = handlers()
    const before = (await env.store.listProjects()).length
    await expect(
      h.addProject({ repoPaths: [makeRepo(join(env.root, 'mine'), 'web-new')], defaultAgent: 'claude', outputFolder: join(env.root, 'o3'), fromFlow: 'no-such-token' })
    ).rejects.toThrow(/expired/)
    expect((await env.store.listProjects()).length).toBe(before)
  })

  it('a token can only be used once', async () => {
    const file = await sharedFile(false)
    const { h, pick } = handlers()
    pick(file)
    const preview = (await h.importPreview(undefined))!
    const input = { defaultAgent: 'claude' as const, fromFlow: preview.token }
    await h.addProject({ ...input, repoPaths: [makeRepo(join(env.root, 'm1'), 'one')], outputFolder: join(env.root, 'o4') })
    await expect(h.addProject({ ...input, repoPaths: [makeRepo(join(env.root, 'm2'), 'two')], outputFolder: join(env.root, 'o5') })).rejects.toThrow(/expired/)
  })

  it('without a file, addProject behaves as before', async () => {
    const { h } = handlers()
    const made = await h.addProject({ repoPaths: [makeRepo(join(env.root, 'm3'), 'plain')], defaultAgent: 'claude', outputFolder: join(env.root, 'o6') })
    expect(await env.store.getWorkflow(made.id)).toBeNull()
  })
})
