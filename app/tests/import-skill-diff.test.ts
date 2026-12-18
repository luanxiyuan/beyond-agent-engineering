// Importing a workflow with bundled skills into repos that already have a skill at the same path:
// the person is told when the content differs, and chooses to keep their version or take the packaged one.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { beforeEach, describe, expect, it } from 'vitest'
import { FlowService } from '@engine/flowfile'
import { type Env, makeEnv, makeRepo, node, workflow } from './helpers'

let env: Env
beforeEach(async () => {
  env = await makeEnv()
})

const SKILL = '.agent/skills/design'
const put = (repo: string, rel: string, text: string) => {
  mkdirSync(join(repo, SKILL, rel, '..'), { recursive: true })
  writeFileSync(join(repo, SKILL, rel), text)
}

/** A bundled export of a workflow whose step uses the skill, and a second workflow in other repos to import it into. */
async function setup() {
  put(env.repo, 'SKILL.md', 'Packaged instructions')
  put(env.repo, 'notes.txt', 'same notes')
  await env.store.saveWorkflow(env.project.id, workflow(node('design', { skill: SKILL })))
  const svc = new FlowService(env.store, async () => [])
  const file = join(env.root, 'shared.flow')
  await svc.exportTo(env.project, true, file)
  const mine = makeRepo(join(env.root, 'mine'), 'web')
  const target = await env.store.addProject({ repoPaths: [mine], outputFolder: join(env.root, 'o'), defaultAgent: 'claude', name: 'Mine' })
  return { svc, file, mine, target }
}

describe('a skill that is there already', () => {
  it('is not listed when its content is the same, even if the person has more files in the folder', async () => {
    const { svc, file, mine, target } = await setup()
    put(mine, 'SKILL.md', 'Packaged instructions')
    put(mine, 'notes.txt', 'same notes')
    put(mine, 'extra.md', 'only mine')
    const preview = await svc.preview(target, file)
    expect(preview.differingSkills).toEqual([])
    expect(preview.willAddSkills).toEqual([])
    expect(preview.missing).toEqual([])
  })

  it('is listed with the files that differ or are missing, and is kept by default', async () => {
    const { svc, file, mine, target } = await setup()
    put(mine, 'SKILL.md', 'My own instructions') // differs
    // notes.txt is missing here
    const preview = await svc.preview(target, file)
    expect(preview.differingSkills).toEqual([{ skill: SKILL, files: ['SKILL.md', 'notes.txt'], count: 2 }])
    await svc.apply(target, preview.token)
    expect(readFileSync(join(mine, SKILL, 'SKILL.md'), 'utf8')).toBe('My own instructions')
    expect(() => readFileSync(join(mine, SKILL, 'notes.txt'))).toThrow() // nothing was written
  })

  it('is replaced by the packaged one when the person chooses, and files only they have stay', async () => {
    const { svc, file, mine, target } = await setup()
    put(mine, 'SKILL.md', 'My own instructions')
    put(mine, 'extra.md', 'only mine')
    const preview = await svc.preview(target, file)
    await svc.apply(target, preview.token, { replaceSkills: [SKILL] })
    expect(readFileSync(join(mine, SKILL, 'SKILL.md'), 'utf8')).toBe('Packaged instructions')
    expect(readFileSync(join(mine, SKILL, 'notes.txt'), 'utf8')).toBe('same notes')
    expect(readFileSync(join(mine, SKILL, 'extra.md'), 'utf8')).toBe('only mine')
  })

  it('a name that is not a skill of the file is ignored when replacing', async () => {
    const { svc, file, mine, target } = await setup()
    put(mine, 'SKILL.md', 'My own instructions')
    const preview = await svc.preview(target, file)
    await svc.apply(target, preview.token, { replaceSkills: ['.agent/skills/other', '../../etc'] })
    expect(readFileSync(join(mine, SKILL, 'SKILL.md'), 'utf8')).toBe('My own instructions')
  })

  it('a skill the repos do not have is added as before, and is not reported as different', async () => {
    const { svc, file, mine, target } = await setup()
    const preview = await svc.preview(target, file)
    expect(preview.willAddSkills).toEqual([SKILL])
    expect(preview.differingSkills).toEqual([])
    await svc.apply(target, preview.token)
    expect(readFileSync(join(mine, SKILL, 'SKILL.md'), 'utf8')).toBe('Packaged instructions')
  })

  it('without a workflow to compare with (creating one from the file) there is nothing to compare yet', async () => {
    const { svc, file } = await setup()
    const preview = await svc.preview(null, file)
    expect(preview.differingSkills).toBeUndefined()
  })
})
