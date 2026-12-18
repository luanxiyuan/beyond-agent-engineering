// Categories and the order of workflows in the sidebar, on the engine side.
import { join } from 'node:path'
import { beforeEach, describe, expect, it } from 'vitest'
import { MAX_CATEGORY_LENGTH, normalizeCategory } from '@shared/categories'
import { type Env, makeEnv, makeRepo } from './helpers'

describe('normalizeCategory', () => {
  it('trims, collapses spaces and treats empty as no category', () => {
    expect(normalizeCategory('  Mobile   apps ')).toBe('Mobile apps')
    expect(normalizeCategory('')).toBeUndefined()
    expect(normalizeCategory('   ')).toBeUndefined()
    expect(normalizeCategory(undefined)).toBeUndefined()
    expect(normalizeCategory(null)).toBeUndefined()
  })
  it('cuts a very long name', () => {
    expect(normalizeCategory('x'.repeat(100))).toHaveLength(MAX_CATEGORY_LENGTH)
  })
  it('reuses the spelling of a category that only differs in case', () => {
    expect(normalizeCategory('payments', ['Payments', 'Docs'])).toBe('Payments')
    expect(normalizeCategory('New one', ['Payments'])).toBe('New one')
  })
})

let env: Env
beforeEach(async () => {
  env = await makeEnv()
})

const add = (name: string, extra: { category?: string } = {}) =>
  env.store.addProject({ repoPaths: [makeRepo(env.root, `r-${name}`)], outputFolder: join(env.root, `o-${name}`), defaultAgent: 'claude', name, ...extra })

describe('categories of workflows', () => {
  it('a workflow can be added to a category the user makes up, and the name is kept as typed', async () => {
    const p = await add('A', { category: '  Client   work ' })
    expect(p.category).toBe('Client work')
    expect((await env.store.getProject(p.id)).category).toBe('Client work')
  })
  it('without a category it has none', async () => {
    expect((await add('B')).category).toBeUndefined()
    expect(env.project.category).toBeUndefined()
  })
  it('a name that differs only in case joins the existing category', async () => {
    await add('C', { category: 'Backend' })
    expect((await add('D', { category: 'backend' })).category).toBe('Backend')
  })
  it('the category can be changed and cleared', async () => {
    const p = await add('E', { category: 'Backend' })
    expect((await env.store.updateProject(p.id, { category: 'Web' })).category).toBe('Web')
    expect((await env.store.updateProject(p.id, { category: '' })).category).toBeUndefined()
    expect((await env.store.getProject(p.id)).category).toBeUndefined()
  })
  it('changing something else leaves the category alone', async () => {
    const p = await add('F', { category: 'Backend' })
    expect((await env.store.updateProject(p.id, { name: 'F2' })).category).toBe('Backend')
  })
})

describe('the order of workflows', () => {
  const names = async () => (await env.store.listProjects()).map((p) => p.name)

  it('new workflows go to the end', async () => {
    await add('A')
    await add('B')
    expect(await names()).toEqual([env.project.name, 'A', 'B'])
  })

  it('arranging sets the order and the categories in one step', async () => {
    const a = await add('A')
    const b = await add('B')
    const arranged = await env.store.arrangeProjects([
      { id: b.id, category: 'Second' },
      { id: env.project.id },
      { id: a.id, category: 'second' }
    ])
    expect(arranged.map((p) => [p.name, p.category])).toEqual([
      ['B', 'Second'],
      [env.project.name, undefined],
      ['A', 'Second']
    ])
    // stored for good
    expect((await new (await import('@engine/store')).Store(env.store.dataDir).listProjects()).map((p) => p.name)).toEqual(['B', env.project.name, 'A'])
  })

  it('workflows that are not listed follow in their old order, and unknown or repeated ids are ignored', async () => {
    const a = await add('A')
    const b = await add('B')
    const arranged = await env.store.arrangeProjects([{ id: 'nope' }, { id: b.id }, { id: b.id, category: 'Ignored' }])
    expect(arranged.map((p) => p.name)).toEqual(['B', env.project.name, 'A'])
    expect(arranged[0].category).toBeUndefined()
    expect(a.id).toBeTruthy()
  })

  it('arranging keeps everything else of the workflow (repos, color, steps)', async () => {
    const a = await add('A', { category: 'X' })
    await env.store.saveWorkflow(a.id, { version: 1, name: 'A', nodes: [] })
    const [moved] = await env.store.arrangeProjects([{ id: a.id, category: 'Y' }])
    expect(moved).toMatchObject({ id: a.id, repos: a.repos, color: a.color, outputFolder: a.outputFolder, category: 'Y' })
    expect(await env.store.getWorkflow(a.id)).not.toBeNull()
  })

  it('removing a workflow leaves the others in order', async () => {
    const a = await add('A')
    await add('B')
    await env.store.removeProject(a.id)
    expect(await names()).toEqual([env.project.name, 'B'])
  })
})
