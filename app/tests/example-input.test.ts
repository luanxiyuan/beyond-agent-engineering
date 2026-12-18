// The example input of a workflow: set when creating or editing it, kept clean, carried by an exported file.
import { join } from 'node:path'
import { beforeEach, describe, expect, it } from 'vitest'
import { MAX_EXAMPLE_INPUT_LENGTH, normalizeExampleInput } from '@shared/exampleInput'
import { FlowService } from '@engine/flowfile'
import { createHandlers } from '../src/main/api'
import { type Env, makeEnv, makeRepo, node, workflow } from './helpers'

let env: Env
beforeEach(async () => {
  env = await makeEnv()
})

describe('normalizeExampleInput', () => {
  it('keeps the text as written, with plain line breaks and no trailing spaces', () => {
    expect(normalizeExampleInput('# Req\r\nAdd a toggle.  \n\n')).toBe('# Req\nAdd a toggle.')
    expect(normalizeExampleInput('\n\n  indented line')).toBe('  indented line')
  })
  it('treats empty text as no example', () => {
    expect(normalizeExampleInput('')).toBeUndefined()
    expect(normalizeExampleInput('  \n \n')).toBeUndefined()
    expect(normalizeExampleInput(undefined)).toBeUndefined()
  })
})

describe('the example input of a workflow', () => {
  const add = (extra: object = {}) =>
    env.store.addProject({ repoPaths: [makeRepo(join(env.root, 'ex'), `r${Math.random().toString(36).slice(2, 6)}`)], defaultAgent: 'claude', outputFolder: join(env.root, `o${Math.random().toString(36).slice(2, 6)}`), ...extra })

  it('is set when the workflow is created, and a workflow without one has none', async () => {
    const withExample = await add({ exampleInput: '# Requirement\r\nAdd a dark mode toggle.\n' })
    expect(withExample.exampleInput).toBe('# Requirement\nAdd a dark mode toggle.')
    expect((await add()).exampleInput).toBeUndefined()
    expect((await env.store.getProject(withExample.id)).exampleInput).toBe('# Requirement\nAdd a dark mode toggle.')
  })

  it('can be changed and removed when the workflow is edited, and other edits leave it alone', async () => {
    const p = await add({ exampleInput: 'first' })
    expect((await env.store.updateProject(p.id, { exampleInput: 'second\nline' })).exampleInput).toBe('second\nline')
    expect((await env.store.updateProject(p.id, { name: 'Renamed' })).exampleInput).toBe('second\nline')
    expect((await env.store.updateProject(p.id, { exampleInput: '' })).exampleInput).toBeUndefined()
    expect((await env.store.getProject(p.id)).exampleInput).toBeUndefined()
  })

  it('has a size limit', async () => {
    const tooLong = 'x'.repeat(MAX_EXAMPLE_INPUT_LENGTH + 1)
    await expect(add({ exampleInput: tooLong })).rejects.toThrow(/characters long/)
    const p = await add()
    await expect(env.store.updateProject(p.id, { exampleInput: tooLong })).rejects.toThrow(/characters long/)
    expect((await add({ exampleInput: 'x'.repeat(MAX_EXAMPLE_INPUT_LENGTH) })).exampleInput).toHaveLength(MAX_EXAMPLE_INPUT_LENGTH)
  })

  it('travels in an exported file, and shows in the preview of a workflow that is created from it', async () => {
    const source = await add({ exampleInput: 'Ticket ABC-1: add a toggle.', name: 'Source' })
    await env.store.saveWorkflow(source.id, workflow(node('a')))
    const file = join(env.root, 'with-example.flow')
    const flow = new FlowService(env.store, async () => [])
    await flow.exportTo(await env.store.getProject(source.id), false, file)

    const h = createHandlers(env.store, env.manager, flow, (id) => env.agents[id], {
      pickFolder: async () => null,
      pickFiles: async () => [],
      saveFile: async () => null,
      openFile: async () => file,
      reveal: async () => undefined,
      editor: async () => undefined,
      open: async () => undefined
    }, env.ask)
    const preview = (await h.importPreview(undefined))!
    expect(preview.manifest.exampleInput).toBe('Ticket ABC-1: add a toggle.')

    // a workflow without an example writes none into the file
    const plain = await add({ name: 'Plain' })
    await env.store.saveWorkflow(plain.id, workflow(node('a')))
    const plainFile = join(env.root, 'plain.flow')
    await flow.exportTo(await env.store.getProject(plain.id), false, plainFile)
    const noExample = createHandlers(env.store, env.manager, flow, (id) => env.agents[id], {
      pickFolder: async () => null,
      pickFiles: async () => [],
      saveFile: async () => null,
      openFile: async () => plainFile,
      reveal: async () => undefined,
      editor: async () => undefined,
      open: async () => undefined
    }, env.ask)
    expect(((await noExample.importPreview(undefined))!.manifest as { exampleInput?: string }).exampleInput).toBeUndefined()
  })
})
