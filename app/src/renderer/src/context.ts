import { createContext, useContext } from 'react'
import type { AgentInfo, Project } from '@shared/types'

export interface AppContextValue {
  projects: Project[]
  agents: AgentInfo[] | null
  refreshProjects: () => Promise<Project[]>
  refreshAgents: () => Promise<void>
  /** Runs `action` now, or after the user agrees to discard unsaved workflow changes. */
  guard: (action: () => void) => void
  setDirty: (dirty: boolean) => void
  /** The workflow editor registers its save function so Cmd/Ctrl+S can reach it. */
  registerSave: (fn: (() => void) | null) => void
  /** Opens the settings dialog of a workflow. */
  openProjectSettings: (projectId: string) => void
}

export const AppContext = createContext<AppContextValue | null>(null)

export function useApp(): AppContextValue {
  const v = useContext(AppContext)
  if (!v) throw new Error('AppContext is missing')
  return v
}
