import { describe, expect, it } from 'vitest'
import type { TaskStatus, TaskSummary } from '@shared/types'
import { countAttention, filterTasks, repoHolder, searchTasks, sortTasks, taskInputError, taskNameError } from '../../src/renderer/src/lib/tasks'

const t = (name: string, status: TaskStatus, updatedAt = '2026-01-01T00:00:00Z'): TaskSummary => ({
  id: `id-${name}`,
  projectId: 'p',
  name,
  slug: name,
  dir: `/out/${name}`,
  createdAt: updatedAt,
  inputFiles: [],
  status,
  updatedAt,
  runCount: 1
})

describe('taskNameError', () => {
  const tasks = [t('ABC-101', 'done'), t('Fix login', 'running')]
  it('requires a name', () => {
    expect(taskNameError('   ', tasks)).toMatch(/Enter a name/)
  })
  it('rejects duplicates by name or folder name, ignoring case', () => {
    expect(taskNameError('abc-101', tasks)).toMatch(/already exists/)
    expect(taskNameError('Fix login', tasks)).toMatch(/already exists/)
  })
  it('accepts new names, including free text', () => {
    expect(taskNameError('ABC-102', tasks)).toBeNull()
    expect(taskNameError('Login page: fix the bug?', tasks)).toBeNull()
  })
  it('rejects names with nothing usable', () => {
    expect(taskNameError('...', tasks)).toMatch(/no usable characters/)
  })
})

describe('repoHolder', () => {
  it('finds a running or waiting task other than itself', () => {
    const tasks = [t('a', 'running'), t('b', 'not_started'), t('c', 'waiting')]
    expect(repoHolder(tasks, 'id-b')?.name).toBe('a')
    expect(repoHolder(tasks, 'id-a')?.name).toBe('c')
  })
  it('ignores tasks that do not hold the repo', () => {
    expect(repoHolder([t('a', 'done'), t('b', 'failed'), t('c', 'stopped'), t('d', 'queued')], 'x')).toBeUndefined()
  })
})

describe('board helpers', () => {
  const tasks = [t('a', 'done', '2026-01-01T00:00:00Z'), t('b', 'waiting', '2026-01-03T00:00:00Z'), t('c', 'running', '2026-01-02T00:00:00Z'), t('d', 'failed')]
  it('sorts newest first without mutating', () => {
    expect(sortTasks(tasks).map((x) => x.name)).toEqual(['b', 'c', 'a', 'd'])
    expect(tasks[0].name).toBe('a')
  })
  it('filters', () => {
    expect(filterTasks(tasks, 'attention').map((x) => x.name)).toEqual(['b', 'd'])
    expect(filterTasks(tasks, 'running').map((x) => x.name)).toEqual(['c'])
    expect(filterTasks(tasks, 'done').map((x) => x.name)).toEqual(['a'])
    expect(filterTasks(tasks, 'all')).toHaveLength(4)
    expect(countAttention(tasks)).toBe(1)
  })
})

describe('taskInputError', () => {
  it('needs typed text, a file, or both', () => {
    expect(taskInputError([], '')).toMatch(/text box/)
    expect(taskInputError([], '  \n ')).toMatch(/text box/)
    expect(taskInputError([], 'Add dark mode')).toBeNull()
    expect(taskInputError(['/a/req.md'], '')).toBeNull()
    expect(taskInputError(['/a/req.md'], 'and a note')).toBeNull()
  })
})

describe('searchTasks', () => {
  const list = [
    t('ABC-123', 'done'),
    t('ABC-200', 'waiting'),
    { ...t('Login bug', 'running'), currentStepName: 'Implement' },
    t('Fix payments', 'failed')
  ]
  const names = (q: string) => searchTasks(list, q).map((x) => x.name)

  it('an empty or blank search keeps every task', () => {
    expect(names('')).toEqual(list.map((x) => x.name))
    expect(names('   ')).toEqual(list.map((x) => x.name))
  })
  it('matches part of the name, ignoring case', () => {
    expect(names('abc')).toEqual(['ABC-123', 'ABC-200'])
    expect(names('LOGIN')).toEqual(['Login bug'])
    expect(names('-2')).toEqual(['ABC-200'])
  })
  it('every word has to match, in any order', () => {
    expect(names('bug login')).toEqual(['Login bug'])
    expect(names('abc payments')).toEqual([])
  })
  it('also finds a task by the step it is at or by its status', () => {
    expect(names('implement')).toEqual(['Login bug'])
    expect(names('waiting')).toEqual(['ABC-200'])
    expect(names('abc done')).toEqual(['ABC-123'])
  })
  it('returns nothing when nothing matches, and works together with the status filters', () => {
    expect(names('zzz')).toEqual([])
    expect(filterTasks(searchTasks(list, 'abc'), 'done').map((x) => x.name)).toEqual(['ABC-123'])
  })
})
