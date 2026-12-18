import { contextBridge, ipcRenderer, webUtils } from 'electron'
import type { Api } from '@shared/api'
import { EVENT_ASK_UPDATE, EVENT_RUN_EVENT, EVENT_RUN_UPDATE, INVOKE_METHODS } from '@shared/ipc'
import type { AskThread, RunEvent, RunState } from '@shared/types'

// Electron prefixes rejected invoke errors with "Error invoking remote method '...': Error: ". Strip it
// so the UI shows the human-readable message the main process wrote.
const clean = (e: unknown): Error => {
  const msg = String((e as Error)?.message ?? e).replace(/^Error invoking remote method '[^']*':\s*(Error:\s*)?/, '')
  return new Error(msg)
}

const api: Record<string, unknown> = {}
for (const name of INVOKE_METHODS) {
  api[name] = (...args: unknown[]) => ipcRenderer.invoke(`api:${name}`, ...args).catch((e) => { throw clean(e) })
}
api.pathsForFiles = (files: File[]) => files.map((f) => webUtils.getPathForFile(f)).filter(Boolean)
api.onRunUpdate = (cb: (taskId: string, state: RunState) => void) => {
  const h = (_: unknown, taskId: string, state: RunState) => cb(taskId, state)
  ipcRenderer.on(EVENT_RUN_UPDATE, h)
  return () => ipcRenderer.removeListener(EVENT_RUN_UPDATE, h)
}
api.onRunEvent = (cb: (taskId: string, event: RunEvent) => void) => {
  const h = (_: unknown, taskId: string, event: RunEvent) => cb(taskId, event)
  ipcRenderer.on(EVENT_RUN_EVENT, h)
  return () => ipcRenderer.removeListener(EVENT_RUN_EVENT, h)
}
api.onAskUpdate = (cb: (taskId: string, attemptDir: string, thread: AskThread) => void) => {
  const h = (_: unknown, taskId: string, attemptDir: string, thread: AskThread) => cb(taskId, attemptDir, thread)
  ipcRenderer.on(EVENT_ASK_UPDATE, h)
  return () => ipcRenderer.removeListener(EVENT_ASK_UPDATE, h)
}

contextBridge.exposeInMainWorld('api', api as unknown as Api)
