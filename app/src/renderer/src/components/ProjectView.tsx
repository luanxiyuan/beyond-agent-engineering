import { useCallback, useEffect, useRef, useState, type KeyboardEvent } from 'react'
import { AGENT_LABELS, type Project, type Repo, type TaskSummary } from '@shared/types'
import { api } from '../api'
import { useApp } from '../context'
import { colorClass } from '../lib/colors'
import { errorText, shortPath } from '../lib/format'
import { notify } from '../lib/notify'
import { countAttention } from '../lib/tasks'
import type { Tab } from '../lib/viewState'
import { NewTaskDialog } from './NewTaskDialog'
import { RunView } from './RunView'
import { TaskBoard } from './TaskBoard'
import { WorkflowEditor } from './WorkflowEditor'
import { Banner, Button, Icon, Spinner, useAction } from './ui'

interface Props {
  project: Project
  tab: Tab
  taskId?: string
  newTaskSignal: number
  onTab: (tab: Tab) => void
  onOpenTask: (taskId: string | undefined) => void
  onProjectChanged: () => Promise<void>
}

export function ProjectView({ project, tab, taskId, newTaskSignal, onTab, onOpenTask, onProjectChanged }: Props) {
  const { openProjectSettings } = useApp()
  const [tasks, setTasks] = useState<TaskSummary[] | null>(null)
  const [tasksError, setTasksError] = useState<string | null>(null)
  const [newTaskOpen, setNewTaskOpen] = useState(false)
  const [editorVisited, setEditorVisited] = useState(tab === 'workflow')
  const [focusNode, setFocusNode] = useState<{ nodeId?: string; n: number }>({ n: 0 })
  const locate = useAction()
  const lastSignal = useRef(newTaskSignal)

  const reloadTasks = useCallback(async () => {
    try {
      setTasks(await api.listTasks(project.id))
      setTasksError(null)
    } catch (e) {
      setTasksError(errorText(e))
    }
  }, [project.id])

  useEffect(() => {
    void reloadTasks()
    let timer: number | undefined
    const off = api.onRunUpdate(() => {
      window.clearTimeout(timer)
      timer = window.setTimeout(() => void reloadTasks(), 200)
    })
    return () => {
      off()
      window.clearTimeout(timer)
    }
  }, [reloadTasks])

  useEffect(() => {
    if (tab === 'workflow') setEditorVisited(true)
  }, [tab])

  useEffect(() => {
    if (newTaskSignal !== lastSignal.current) {
      lastSignal.current = newTaskSignal
      if (!project.missing) setNewTaskOpen(true)
    }
  }, [newTaskSignal, project.missing])

  // A restored task that no longer exists falls back to the board.
  useEffect(() => {
    if (taskId && tasks && !tasks.some((t) => t.id === taskId)) onOpenTask(undefined)
  }, [taskId, tasks, onOpenTask])

  const task = taskId ? tasks?.find((t) => t.id === taskId) : undefined
  const attention = tasks ? countAttention(tasks) : 0

  const onTabKey = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight' && e.key !== 'Home' && e.key !== 'End') return
    e.preventDefault()
    const next: Tab = e.key === 'Home' || e.key === 'ArrowLeft' ? 'tasks' : 'workflow'
    onTab(next)
    document.getElementById(`tab-${next}`)?.focus()
  }

  const missingRepos = project.repos.filter((r) => r.missing)
  const doLocate = (repo: Repo) =>
    locate.run(async () => {
      const p = await api.pickFolder(`Locate "${repo.name}"`)
      if (!p) return
      await api.relocateRepo(project.id, repo.name, p)
      notify('Repository located.', 'ok')
      await onProjectChanged()
    })

  return (
    <div className="project-view">
      <header className="project-head">
        <div className="project-title">
          <h1>
            <Icon name="workflow" size={20} className={`title-icon ${colorClass(project.color)}`} />
            {project.name}
          </h1>
          {/* A task has its own header, so the setup line is only shown on the board and the Workflow tab. */}
          {!task && (
            <div className="project-meta small">
              <ul className="meta-repos" aria-label="Repositories of this workflow">
                {project.repos.map((r, i) => (
                  <li key={r.name} title={r.path}>
                    <Icon name={r.missing ? 'alert' : 'folder'} size={13} />
                    <strong>{r.name}</strong>
                    {i === 0 && project.repos.length > 1 && <span className="meta-main">main</span>}
                    {r.missing && <span className="meta-missing">not found</span>}
                  </li>
                ))}
              </ul>
              <span className="meta-sep" aria-hidden="true">
                ·
              </span>
              <span className="mono meta-out" title={project.outputFolder}>
                {shortPath(project.outputFolder, 40)}
              </span>
              <span className="meta-sep" aria-hidden="true">
                ·
              </span>
              <span>
                {AGENT_LABELS[project.defaultAgent]}
                {project.defaultModel ? <span className="muted"> ({project.defaultModel})</span> : null}
              </span>
            </div>
          )}
        </div>
        <div className="row wrap">
          <Button
            small
            icon="code"
            disabled={project.repos.every((r) => r.missing)}
            onClick={() => void api.openProjectInEditor(project.id).catch((e) => notify(errorText(e), 'error'))}
            title={project.repos.length > 1 ? `Open all ${project.repos.length} repositories of this workflow in one window` : 'Open the repository of this workflow'}
          >
            {project.repos.length > 1 ? 'Open repos' : 'Open repo'}
          </Button>
          <Button small icon="sliders" onClick={() => openProjectSettings(project.id)} title="Repositories, output folder and default agent of this workflow">
            Edit settings…
          </Button>
        </div>
      </header>

      {missingRepos.length > 0 && (
        <div className="pad-x">
          <Banner tone="warn" icon="alert" title={missingRepos.length === 1 ? "A repository of this workflow is missing" : `${missingRepos.length} repositories of this workflow are missing`}>
            <p>You can still read your tasks and their results. To run anything, point each missing repository to its new location.</p>
            <ul className="missing-list">
              {missingRepos.map((r) => (
                <li key={r.name} className="row wrap">
                  <span>
                    <strong>{r.name}</strong> <span className="mono small">{r.path}</span>
                  </span>
                  <Button small variant="primary" icon="folder" onClick={() => void doLocate(r)} busy={locate.busy}>
                    Locate…
                  </Button>
                </li>
              ))}
            </ul>
            {locate.error && <div className="field-error">{locate.error}</div>}
          </Banner>
        </div>
      )}

      <div className="tabs" role="tablist" aria-label="Workflow sections" onKeyDown={onTabKey}>
        <button id="tab-tasks" role="tab" type="button" aria-selected={tab === 'tasks'} aria-controls="panel-tasks" tabIndex={tab === 'tasks' ? 0 : -1} className={`tab ${tab === 'tasks' ? 'active' : ''}`} onClick={() => onTab('tasks')}>
          <Icon name="list" /> Tasks
          {attention > 0 && <span className="badge" aria-label={`${attention} waiting for you`}>{attention} waiting for you</span>}
        </button>
        <button id="tab-workflow" role="tab" type="button" aria-selected={tab === 'workflow'} aria-controls="panel-workflow" tabIndex={tab === 'workflow' ? 0 : -1} className={`tab ${tab === 'workflow' ? 'active' : ''}`} onClick={() => onTab('workflow')}>
          <Icon name="branch" /> Workflow
        </button>
      </div>

      <div id="panel-tasks" role="tabpanel" aria-labelledby="tab-tasks" className="panel" hidden={tab !== 'tasks'}>
        {tasksError && (
          <div className="pad">
            <Banner tone="danger" title="Could not load the tasks" actions={<Button onClick={reloadTasks}>Try again</Button>}>
              {tasksError}
            </Banner>
          </div>
        )}
        {tasks === null && !tasksError ? (
          <div className="pad">
            <Spinner label="Loading tasks" />
          </div>
        ) : task && tasks ? (
          <RunView
            key={task.id}
            project={project}
            task={task}
            tasks={tasks}
            onBack={() => onOpenTask(undefined)}
            onOpenTask={(id) => onOpenTask(id)}
            onEditWorkflow={(nodeId) => {
              setFocusNode((f) => ({ nodeId, n: f.n + 1 }))
              onTab('workflow')
            }}
            onChanged={reloadTasks}
          />
        ) : tasks ? (
          <TaskBoard project={project} tasks={tasks} onOpen={(id) => onOpenTask(id)} onNew={() => setNewTaskOpen(true)} onGoWorkflow={() => onTab('workflow')} />
        ) : null}
      </div>

      <div id="panel-workflow" role="tabpanel" aria-labelledby="tab-workflow" className="panel" hidden={tab !== 'workflow'}>
        {editorVisited && <WorkflowEditor project={project} active={tab === 'workflow'} focus={focusNode} />}
      </div>

      {newTaskOpen && (
        <NewTaskDialog
          project={project}
          tasks={tasks ?? []}
          onClose={() => setNewTaskOpen(false)}
          onCreated={async (t) => {
            setNewTaskOpen(false)
            await reloadTasks()
            onOpenTask(t.id)
          }}
        />
      )}
    </div>
  )
}

