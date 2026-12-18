// Pure helpers for the task board and the new task dialog.

import type { TaskStatus, TaskSummary } from '@shared/types'
import { safeFolderName } from '@shared/workflow'
import { TASK_STATUS } from './status'

/** Task statuses that hold the repos, so no other task of the workflow can run at the same time. */
const HOLDING: TaskStatus[] = ['running', 'waiting']

export function repoHolder(tasks: TaskSummary[], selfId: string): TaskSummary | undefined {
  return tasks.find((t) => t.id !== selfId && HOLDING.includes(t.status))
}

/** Inline error for the task name field, or null when the name is fine. */
export function taskNameError(name: string, tasks: Pick<TaskSummary, 'name' | 'slug'>[]): string | null {
  const trimmed = name.trim()
  if (!trimmed) return 'Enter a name for the task, for example a ticket number.'
  const slug = safeFolderName(trimmed)
  if (!slug) return 'This name has no usable characters. Use letters or digits.'
  const clash = tasks.find((t) => t.slug.toLowerCase() === slug.toLowerCase() || t.name.trim().toLowerCase() === trimmed.toLowerCase())
  if (clash) return `A task named "${clash.name}" already exists in this workflow. Choose another name.`
  return null
}

/** A task needs some input: typed text, at least one file, or both. */
export function taskInputError(files: string[], text: string): string | null {
  return files.length || text.trim() ? null : 'Write the input in the text box, or add at least one file.'
}

export type TaskFilter = 'all' | 'attention' | 'running' | 'done'

export const FILTER_LABELS: Record<TaskFilter, string> = {
  all: 'All',
  attention: 'Needs attention',
  running: 'Running',
  done: 'Done'
}

const ATTENTION: TaskStatus[] = ['waiting', 'failed', 'interrupted', 'stopped']

export function filterTasks(tasks: TaskSummary[], filter: TaskFilter): TaskSummary[] {
  switch (filter) {
    case 'all':
      return tasks
    case 'attention':
      return tasks.filter((t) => ATTENTION.includes(t.status))
    case 'running':
      return tasks.filter((t) => t.status === 'running' || t.status === 'queued')
    case 'done':
      return tasks.filter((t) => t.status === 'done')
  }
}

/**
 * Tasks that match a search. Every word must appear (in any order, ignoring case) in the task's name, in the name of the
 * step it is at, or in its status ("waiting for you", "done"...). An empty search matches everything.
 */
export function searchTasks(tasks: TaskSummary[], query: string): TaskSummary[] {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean)
  if (!words.length) return tasks
  return tasks.filter((t) => {
    const haystack = `${t.name} ${t.slug} ${t.currentStepName ?? ''} ${TASK_STATUS[t.status].label}`.toLowerCase()
    return words.every((w) => haystack.includes(w))
  })
}

/** Newest activity first. */
export function sortTasks(tasks: TaskSummary[]): TaskSummary[] {
  return [...tasks].sort((a, b) => (a.updatedAt < b.updatedAt ? 1 : a.updatedAt > b.updatedAt ? -1 : 0))
}

export function countAttention(tasks: TaskSummary[]): number {
  return tasks.filter((t) => t.status === 'waiting').length
}
