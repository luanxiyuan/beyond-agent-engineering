import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties } from 'react'
import type { ProjectPlacement } from '@shared/api'
import type { AgentInfo, Project } from '@shared/types'
import { api, usingMock } from './api'
import { ProjectDialog } from './components/ProjectDialog'
import { ProjectView } from './components/ProjectView'
import { FindBar } from './components/FindBar'
import { Sidebar } from './components/Sidebar'
import { PaneResizer } from './components/PaneResizer'
import { Banner, Button, ConfirmDialog, EmptyState, Spinner, Toasts } from './components/ui'
import { AppContext, type AppContextValue } from './context'
import { errorText } from './lib/format'
import { notify } from './lib/notify'
import { SIDEBAR } from './lib/panes'
import { usePaneWidth } from './usePaneWidth'
import { useSidebarCollapsed } from './useSidebarCollapsed'
import { SIDEBAR_STRIP, shouldSnapToStrip } from './lib/sidebar'
import { STORAGE_KEY, parseViewState, reconcileView, serializeViewState, type Tab, type ViewState } from './lib/viewState'

type ProjectDialogState = { mode: 'add' } | { mode: 'edit'; projectId: string } | null

function readStoredView(): ViewState {
  try {
    return parseViewState(window.localStorage.getItem(STORAGE_KEY))
  } catch {
    return parseViewState(null)
  }
}

export function App() {
  const [projects, setProjects] = useState<Project[] | null>(null)
  const [agents, setAgents] = useState<AgentInfo[] | null>(null)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [view, setView] = useState<ViewState>(readStoredView)
  const [dialog, setDialog] = useState<ProjectDialogState>(null)
  const [pendingLeave, setPendingLeave] = useState<(() => void) | null>(null)
  const [newTaskSignal, setNewTaskSignal] = useState(0)
  const [sidebarWidth, setSidebarWidth] = usePaneWidth(SIDEBAR)
  const sidebar = useSidebarCollapsed()
  const sidebarToggle = sidebar.toggle
  // Dragging the edge past the narrowest width shows the strip, and letting go there keeps it. The width from before the drag is kept for the way back.
  const widthBeforeDrag = useRef<number | null>(null)
  const [snapPreview, setSnapPreview] = useState(false)
  // The width changes smoothly when the sidebar is collapsed or expanded, but not while its edge is dragged.
  const [sidebarAnim, setSidebarAnim] = useState(false)
  const toggleSidebar = useCallback(() => {
    setSidebarAnim(true)
    window.setTimeout(() => setSidebarAnim(false), 220)
    sidebarToggle()
  }, [sidebarToggle])
  const dirty = useRef(false)
  const saveFn = useRef<(() => void) | null>(null)

  // ---- loading
  const resizeSidebar = (px: number, remember: boolean) => {
    if (widthBeforeDrag.current === null) widthBeforeDrag.current = sidebarWidth
    const snap = shouldSnapToStrip(px, SIDEBAR.min)
    if (!remember) {
      setSnapPreview(snap)
      setSidebarWidth(px, false)
      return
    }
    const before = widthBeforeDrag.current
    widthBeforeDrag.current = null
    setSnapPreview(false)
    if (snap && !sidebar.collapsed) {
      setSidebarWidth(before, true)
      toggleSidebar()
    } else {
      setSidebarWidth(px, true)
    }
  }

  const refreshProjects = useCallback(async () => {
    const list = await api.listProjects()
    setProjects(list)
    return list
  }, [])

  /** Saves a new order and categories for the sidebar. False when it could not be saved (the list is reloaded then). */
  const arrangeProjects = useCallback(
    async (items: ProjectPlacement[]): Promise<boolean> => {
      try {
        setProjects(await api.arrangeProjects(items))
        return true
      } catch (e) {
        notify(`Could not change the order: ${errorText(e)}`, 'error')
        await refreshProjects().catch(() => undefined)
        return false
      }
    },
    [refreshProjects]
  )

  const refreshAgents = useCallback(async () => {
    try {
      setAgents(await api.detectAgents())
    } catch {
      setAgents([])
    }
  }, [])

  useEffect(() => {
    let alive = true
    api
      .listProjects()
      .then((list) => {
        if (!alive) return
        setProjects(list)
        setView((v) => reconcileView(v, list.map((p) => p.id)))
      })
      .catch((e) => alive && setLoadError(errorText(e)))
    // Agent detection can be slow. The window is usable before it finishes.
    void refreshAgents()
    return () => {
      alive = false
    }
  }, [refreshAgents])

  useEffect(() => {
    try {
      window.localStorage.setItem(STORAGE_KEY, serializeViewState(view))
    } catch {
      /* storage can be unavailable. The view is simply not remembered. */
    }
  }, [view])

  // ---- unsaved changes guard
  const guard = useCallback((action: () => void) => {
    if (dirty.current) setPendingLeave(() => action)
    else action()
  }, [])
  const setDirty = useCallback((d: boolean) => {
    dirty.current = d
  }, [])
  // The main process asks this before quitting, so it can warn instead of losing the changes.
  useEffect(() => {
    Object.defineProperty(window, '__swcHasUnsavedChanges', { get: () => dirty.current, configurable: true })
    return () => void delete (window as unknown as Record<string, unknown>).__swcHasUnsavedChanges
  }, [])
  const registerSave = useCallback((fn: (() => void) | null) => {
    saveFn.current = fn
  }, [])

  useEffect(() => {
    const onBefore = (e: BeforeUnloadEvent) => {
      if (dirty.current) {
        e.preventDefault()
        e.returnValue = ''
      }
    }
    window.addEventListener('beforeunload', onBefore)
    return () => window.removeEventListener('beforeunload', onBefore)
  }, [])

  // ---- navigation
  const project = projects?.find((p) => p.id === view.projectId)

  const selectProject = (id: string) => {
    if (id === view.projectId) return
    guard(() => {
      dirty.current = false
      setView({ projectId: id, tab: 'tasks' })
    })
  }
  const navigate = useCallback((patch: Partial<ViewState>) => setView((v) => ({ ...v, ...patch })), [])
  const openWorkflowTab = (id: string) => {
    if (id === view.projectId) return navigate({ tab: 'workflow' })
    guard(() => {
      dirty.current = false
      setView({ projectId: id, tab: 'workflow' })
    })
  }

  const startAdd = () => setDialog({ mode: 'add' })

  const openProjectSettings = useCallback((projectId: string) => setDialog({ mode: 'edit', projectId }), [])

  // ---- keyboard shortcuts
  const [find, setFind] = useState<{ open: boolean; signal: number; seed?: string }>({ open: false, signal: 0 })
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const mod = e.metaKey || e.ctrlKey
      if (!mod || e.altKey) return
      const key = e.key.toLowerCase()
      if (key === 'f' && !e.shiftKey) {
        // Find on this page. Text that is selected becomes the search text.
        e.preventDefault()
        const picked = window.getSelection()?.toString().trim() ?? ''
        setFind((f) => ({ open: true, signal: f.signal + 1, seed: picked && picked.length <= 120 && !picked.includes('\n') ? picked : undefined }))
      } else if (key === 'b' && !e.shiftKey) {
        e.preventDefault()
        toggleSidebar()
      } else if (key === 'n' && project) {
        e.preventDefault()
        if (project.missing) return
        setView((v) => ({ ...v, tab: 'tasks', taskId: undefined }))
        setNewTaskSignal((n) => n + 1)
      } else if (key === 's') {
        e.preventDefault()
        saveFn.current?.()
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [project, toggleSidebar])

  const ctx = useMemo<AppContextValue>(
    () => ({ projects: projects ?? [], agents, refreshProjects, refreshAgents, guard, setDirty, registerSave, openProjectSettings }),
    [projects, agents, refreshProjects, refreshAgents, guard, setDirty, registerSave, openProjectSettings]
  )

  const editing = dialog?.mode === 'edit' ? projects?.find((p) => p.id === dialog.projectId) : undefined

  return (
    <AppContext.Provider value={ctx}>
      <a className="skip-link" href="#main">
        Skip to content
      </a>
      <div className={`app${sidebarAnim ? ' sidebar-anim' : ''}`} style={{ '--sidebar-w': `${sidebar.collapsed || snapPreview ? SIDEBAR_STRIP : sidebarWidth}px` } as CSSProperties}>
        <Sidebar projects={projects ?? []} selectedId={project?.id} agents={agents} onSelect={selectProject} onOpenWorkflow={openWorkflowTab} onAdd={startAdd} onArrange={arrangeProjects} onRefreshAgents={refreshAgents} collapsed={sidebar.collapsed || snapPreview} onToggleCollapsed={toggleSidebar} />
        {!sidebar.collapsed && <PaneResizer label="Sidebar width" spec={SIDEBAR} width={sidebarWidth} grows="right" fromPointer={(x) => x} onResize={resizeSidebar} className="is-sidebar" />}
        <main className="main" id="main" tabIndex={-1}>
          {usingMock && (
            <div className="mock-bar" role="note">
              Demo mode: no Electron backend found. Everything shown is simulated in memory.
            </div>
          )}
          {loadError && (
            <div className="pad">
              <Banner tone="danger" title="Could not load your workflows" actions={<Button onClick={() => window.location.reload()}>Reload</Button>}>
                {loadError}
              </Banner>
            </div>
          )}
          {projects === null && !loadError ? (
            <div className="pad">
              <Spinner label="Loading workflows" />
            </div>
          ) : projects !== null && !project ? (
            <WelcomeScreen hasProjects={projects.length > 0} agents={agents} onAdd={startAdd} />
          ) : project ? (
            <ProjectView
              key={project.id}
              project={project}
              tab={view.tab}
              taskId={view.taskId}
              newTaskSignal={newTaskSignal}
              onTab={(tab: Tab) => navigate({ tab })}
              onOpenTask={(taskId) => navigate({ tab: 'tasks', taskId })}
              onProjectChanged={async () => {
                await refreshProjects()
              }}
            />
          ) : null}
        </main>
        {find.open && <FindBar focusSignal={find.signal} seed={find.seed} onClose={() => setFind((f) => ({ ...f, open: false, seed: undefined }))} />}
      </div>

      {dialog?.mode === 'add' && (
        <ProjectDialog
          mode="add"
          defaultCategory={project?.category}
          onClose={() => setDialog(null)}
          onSaved={async (p) => {
            setDialog(null)
            await refreshProjects()
            guard(() => {
              dirty.current = false
              // A new workflow has no steps yet, so the editor is the next step.
              setView({ projectId: p.id, tab: 'workflow' })
            })
          }}
        />
      )}
      {editing && (
        <ProjectDialog
          mode="edit"
          project={editing}
          onClose={() => setDialog(null)}
          onSaved={async () => {
            setDialog(null)
            await refreshProjects()
          }}
          onRemoved={async (id) => {
            setDialog(null)
            const list = await refreshProjects()
            dirty.current = false
            setView(reconcileView(id === view.projectId ? { tab: 'tasks' } : view, list.map((p) => p.id)))
          }}
        />
      )}
      {pendingLeave && (
        <ConfirmDialog
          title="Discard unsaved changes?"
          confirmLabel="Discard changes"
          cancelLabel="Keep editing"
          danger
          onCancel={() => setPendingLeave(null)}
          onConfirm={() => {
            const go = pendingLeave
            setPendingLeave(null)
            dirty.current = false
            go()
          }}
        >
          <p>The workflow has changes that are not saved. If you continue, they are lost.</p>
        </ConfirmDialog>
      )}
      <Toasts />
    </AppContext.Provider>
  )
}

function WelcomeScreen({ hasProjects, agents, onAdd }: { hasProjects: boolean; agents: AgentInfo[] | null; onAdd: () => void }) {
  const usable = agents?.filter((a) => a.installed && !a.problem) ?? []
  return (
    <div className="welcome">
      <p className="tagline">Put your daily work in lanes. Let AI run it.</p>
      <EmptyState
        icon="folder"
        title={hasProjects ? 'Choose a workflow' : 'Add your first workflow'}
        actions={
          <Button variant="primary" icon="plus" onClick={onAdd}>
            Add a workflow
          </Button>
        }
      >
        {hasProjects
          ? 'Pick a workflow in the sidebar, or add another one.'
          : 'A workflow is a list of agent steps plus the local git repositories they work in. You define it once, then run it for each ticket.'}
      </EmptyState>
      {!hasProjects && (
        <ol className="quickstart">
          <li>
            <strong>Add a workflow.</strong> Choose one or more git repositories, for example the app and its backend, so the agents see all of them. You can also start from a workflow file somebody shared with you.
          </li>
          <li>
            <strong>Build the steps.</strong> Add the steps, bind a skill to each and pick how each one continues. A workflow made from a shared file already has its steps, and you can change them.
          </li>
          <li>
            <strong>Create a task per ticket.</strong> Drop in the input file and press Start.
          </li>
        </ol>
      )}
      {agents && agents.length > 0 && usable.length === 0 && (
        <Banner tone="warn" title="No coding agent is ready">
          Install and sign in to at least one agent (see the list in the sidebar), then press the refresh button.
        </Banner>
      )}
    </div>
  )
}
