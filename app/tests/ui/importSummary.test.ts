import { describe, expect, it } from 'vitest'
import { otherReposNote, skillsLine, stepsLine } from '../../src/renderer/src/lib/importSummary'

describe('import summary lines', () => {
  it('says nothing about skills when no step uses one', () => {
    expect(skillsLine({ skills: [], bundled: false })).toBeNull()
    expect(skillsLine({ skills: [], bundled: true })).toBeNull()
  })
  it('bundled skills are copied; skills that are not bundled must exist and are checked after creating', () => {
    expect(skillsLine({ skills: ['a'], bundled: true })).toMatch(/bundled in the file.*copied into your repositories/)
    const line = skillsLine({ skills: ['a'], bundled: false })!
    expect(line).toMatch(/not bundled/)
    expect(line).toMatch(/checked once the workflow is created/)
  })
  it('never claims that skills are fine', () => {
    for (const bundled of [true, false]) expect(skillsLine({ skills: ['a'], bundled })).not.toMatch(/\b(found|ok|available|all good)\b/i)
  })
  it('names the other repositories the steps refer to', () => {
    expect(otherReposNote({})).toBeNull()
    expect(otherReposNote({ repos: [] })).toBeNull()
    expect(otherReposNote({ repos: ['backend', 'mobile'] })).toBe(
      'The steps refer to other repositories by name: backend, mobile. Add repositories whose folder names match, otherwise skills in them will not be found.'
    )
  })
  it('counts steps', () => {
    expect(stepsLine(1)).toBe('1 step')
    expect(stepsLine(3)).toBe('3 steps')
    expect(stepsLine(0)).toBe('0 steps')
  })
})
