// The part of the UI state that survives a restart (last workflow and view).

export type Tab = 'tasks' | 'workflow'

export interface ViewState {
  projectId?: string
  tab: Tab
  taskId?: string
}

export const STORAGE_KEY = 'swc.view.v1'

export const defaultView: ViewState = { tab: 'tasks' }

/** Parses stored JSON defensively. Anything unexpected falls back to the default view. */
export function parseViewState(raw: string | null | undefined): ViewState {
  if (!raw) return { ...defaultView }
  try {
    const v = JSON.parse(raw) as unknown
    if (!v || typeof v !== 'object') return { ...defaultView }
    const o = v as Record<string, unknown>
    return {
      projectId: typeof o.projectId === 'string' && o.projectId ? o.projectId : undefined,
      tab: o.tab === 'workflow' ? 'workflow' : 'tasks',
      taskId: typeof o.taskId === 'string' && o.taskId ? o.taskId : undefined
    }
  } catch {
    return { ...defaultView }
  }
}

export function serializeViewState(v: ViewState): string {
  return JSON.stringify({ projectId: v.projectId, tab: v.tab, taskId: v.taskId })
}

/** Makes a restored view consistent with what exists now. */
export function reconcileView(v: ViewState, projectIds: string[]): ViewState {
  if (!projectIds.length) return { tab: 'tasks' }
  if (!v.projectId || !projectIds.includes(v.projectId)) return { tab: 'tasks', projectId: projectIds[0] }
  return v
}
