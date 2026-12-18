import { useMemo, useState } from 'react'
import type { Project, TaskSummary } from '@shared/types'
import { timeWithAgo } from '../lib/format'
import { TASK_STATUS, taskLine } from '../lib/status'
import { FILTER_LABELS, filterTasks, searchTasks, sortTasks, type TaskFilter } from '../lib/tasks'
import { shortcut } from './shortcuts'
import { Button, EmptyState, Icon, StatusChip } from './ui'

interface Props {
  project: Project
  tasks: TaskSummary[]
  onOpen: (id: string) => void
  onNew: () => void
  onGoWorkflow: () => void
}

const FILTERS: TaskFilter[] = ['all', 'attention', 'running', 'done']

export function TaskBoard({ project, tasks, onOpen, onNew, onGoWorkflow }: Props) {
  const [filter, setFilter] = useState<TaskFilter>('all')
  const [query, setQuery] = useState('')
  const sorted = useMemo(() => sortTasks(tasks), [tasks])
  const found = useMemo(() => searchTasks(sorted, query), [sorted, query])
  const shown = useMemo(() => filterTasks(found, filter), [found, filter])
  const searching = query.trim() !== ''

  if (tasks.length === 0) {
    return (
      <EmptyState
        icon="list"
        title="No tasks yet"
        actions={
          <>
            <Button variant="primary" icon="plus" onClick={onNew} disabled={project.missing}>
              New task
            </Button>
            <Button onClick={onGoWorkflow}>Open the Workflow tab</Button>
          </>
        }
      >
        A task is one ticket. Give it a name, drop in the input file, and the steps of this workflow run on it one after another.
      </EmptyState>
    )
  }

  return (
    <section className="board" aria-label="Tasks">
      <div className="board-bar">
        <div className="segmented" role="group" aria-label="Filter tasks">
          {FILTERS.map((f) => {
            const n = filterTasks(found, f).length
            return (
              <button key={f} type="button" className={`seg ${filter === f ? 'active' : ''}`} aria-pressed={filter === f} onClick={() => setFilter(f)}>
                {FILTER_LABELS[f]} <span className="seg-count">{n}</span>
              </button>
            )
          })}
        </div>
        <label className="search">
          <Icon name="search" size={15} />
          <input
            type="search"
            className="input search-input"
            placeholder="Search tasks"
            aria-label="Search tasks"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Escape' && query) {
                e.preventDefault()
                e.stopPropagation()
                setQuery('')
              }
            }}
          />
        </label>
        <Button variant="primary" icon="plus" onClick={onNew} disabled={project.missing} title={project.missing ? 'Locate the missing repository first' : `New task (${shortcut('N')})`}>
          New task <kbd>{shortcut('N')}</kbd>
        </Button>
      </div>

      {shown.length === 0 ? (
        <p className="muted pad" role="status">
          {searching ? `No tasks match "${query.trim()}"${filter === 'all' ? '' : ` in ${FILTER_LABELS[filter].toLowerCase()}`}.` : 'No tasks match this filter.'}{' '}
          {searching && (
            <Button small variant="ghost" onClick={() => setQuery('')}>
              Clear search
            </Button>
          )}
        </p>
      ) : (
        <ul className="task-list">
          {shown.map((t) => (
            <li key={t.id}>
              <button type="button" className="task-row" onClick={() => onOpen(t.id)} aria-label={`${t.name}, ${TASK_STATUS[t.status].label}. Open`}>
                <StatusChip info={TASK_STATUS[t.status]} />
                <span className="task-main">
                  <span className="task-name">
                    {t.name}
                    {t.runCount > 1 && (
                      <span className="run-count" title={`This task has run ${t.runCount} times`}>
                        {t.runCount} runs
                      </span>
                    )}
                  </span>
                  <span className="task-sub muted">{taskLine(t.status, t.currentStepName)}</span>
                </span>
                <span className="task-time muted small" title={`Last change: ${t.updatedAt}`}>{timeWithAgo(t.updatedAt, Date.now(), false)}</span>
                <Icon name="chevron-right" />
              </button>
            </li>
          ))}
        </ul>
      )}
    </section>
  )
}
