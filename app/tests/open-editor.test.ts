// Opening the repositories of a workflow in VS Code: one folder, or one window with all of them.
import { readFileSync, renameSync } from 'node:fs'
import { join } from 'node:path'
import { beforeEach, describe, expect, it } from 'vitest'
import { FlowService } from '@engine/flowfile'
import { createHandlers } from '../src/main/api'
import { type Env, makeEnv, makeRepo } from './helpers'

let env: Env
beforeEach(async () => {
  env = await makeEnv()
})

function handlers() {
  const opened: string[] = []
  const h = createHandlers(env.store, env.manager, new FlowService(env.store, async () => []), (id) => env.agents[id], {
    pickFolder: async () => null,
    pickFiles: async () => [],
    saveFile: async () => null,
    openFile: async () => null,
    reveal: async () => undefined,
    editor: async (p) => void opened.push(p),
    open: async () => undefined
  }, env.ask)
  return { h, opened }
}

describe('open a workflow in VS Code', () => {
  it('opens the folder of a workflow with one repository, and writes no workspace file', async () => {
    const { h, opened } = handlers()
    await h.openProjectInEditor(env.project.id)
    expect(opened).toEqual([env.project.repos[0].path])
  })

  it('opens all repositories in one window through a workspace file that lives with the workflow, not in a repo', async () => {
    const api = makeRepo(join(env.root, 'more'), 'api')
    const multi = await env.store.addProject({ repoPaths: [env.repo, api], outputFolder: join(env.root, 'o'), defaultAgent: 'claude', name: 'Web and API' })
    const { h, opened } = handlers()
    await h.openProjectInEditor(multi.id)
    expect(opened).toHaveLength(1)
    const file = opened[0]
    expect(file).toBe(join(env.store.workflowsDir(multi.id), 'Web and API.code-workspace'))
    const ws = JSON.parse(readFileSync(file, 'utf8'))
    expect(ws.folders).toEqual(multi.repos.map((r) => ({ name: r.name, path: r.path })))
    expect(ws.folders).toHaveLength(2)
  })

  it('the workspace follows changes to the repositories of the workflow', async () => {
    const a = makeRepo(join(env.root, 'more'), 'a')
    const b = makeRepo(join(env.root, 'more'), 'b')
    const multi = await env.store.addProject({ repoPaths: [env.repo, a], outputFolder: join(env.root, 'o'), defaultAgent: 'claude', name: 'Pair' })
    const { h, opened } = handlers()
    await h.openProjectInEditor(multi.id)
    await env.store.updateProject(multi.id, { repoPaths: [env.repo, a, b] })
    await h.openProjectInEditor(multi.id)
    expect(JSON.parse(readFileSync(opened[1], 'utf8')).folders.map((f: { name: string }) => f.name)).toEqual(['repo', 'a', 'b'])
  })

  it('leaves out a repository whose folder is gone, and refuses when none is left', async () => {
    const gone = makeRepo(join(env.root, 'more'), 'gone')
    const multi = await env.store.addProject({ repoPaths: [env.repo, gone], outputFolder: join(env.root, 'o'), defaultAgent: 'claude', name: 'Half' })
    renameSync(gone, `${gone}-moved`)
    const { h, opened } = handlers()
    await h.openProjectInEditor(multi.id)
    expect(opened).toEqual([multi.repos[0].path]) // only the one that is there, as a plain folder

    renameSync(env.repo, `${env.repo}-moved`)
    await expect(h.openProjectInEditor(multi.id)).rejects.toThrow(/No repository folder/)
  })
})
