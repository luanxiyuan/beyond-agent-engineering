import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { BrowserWindow, Notification, app, dialog, ipcMain, shell } from 'electron'
import { EVENT_ASK_UPDATE, EVENT_RUN_EVENT, EVENT_RUN_UPDATE, INVOKE_METHODS } from '@shared/ipc'
import type { RunState } from '@shared/types'
import { createAdapters, detectAll } from '@engine/agents'
import { createFakeAdapters } from '@engine/agents/fake'
import { AskService } from '@engine/ask'
import { FlowService } from '@engine/flowfile'
import { RunManager } from '@engine/manager'
import { resolveCommand } from '@engine/platform'
import { Store } from '@engine/store'
import { run } from '@engine/util'
import { type Platform, createHandlers } from './api'
import { LEGACY_APP_NAME, migrateLegacyData } from './migrate'
import { ensureLoginPath } from './path'

const WINDOW_TITLE = 'AgentLanes — Put your daily work in lanes. Let AI run it.'

// Windows shows notifications only for an app that has an identity (the installer sets the same one).
if (process.platform === 'win32') app.setAppUserModelId('local.agentlanes.app')

// SWC_DATA_DIR and SWC_FAKE_AGENTS exist for automated end-to-end tests only.
if (process.env.SWC_DATA_DIR) app.setPath('userData', process.env.SWC_DATA_DIR)
// First start after the rename: bring the workflows of "Skill Workflow Client" along (a copy; the old folder stays).
else migrateLegacyData(join(app.getPath('appData'), LEGACY_APP_NAME), app.getPath('userData'))

let win: BrowserWindow | null = null
const stateFile = () => join(app.getPath('userData'), 'window-state.json')

function loadWindowState(): { width: number; height: number; x?: number; y?: number } {
  try {
    return JSON.parse(readFileSync(stateFile(), 'utf8'))
  } catch {
    return { width: 1280, height: 820 }
  }
}

function send(channel: string, ...args: unknown[]) {
  if (win && !win.isDestroyed()) win.webContents.send(channel, ...args)
}

// ---- desktop notification when a run needs the user and the window is in the background
const notified = new Map<string, string>()
function notifyIfNeeded(taskId: string, state: RunState) {
  const p = state.pending
  const key = p ? `${p.kind}:${'id' in p ? p.id : `${p.nodeId}:${p.attempt}`}` : ''
  if (!p || notified.get(taskId) === key) {
    if (!p) notified.delete(taskId)
    return
  }
  notified.set(taskId, key)
  if (win && win.isFocused()) return
  const step = state.workflow.nodes.find((n) => n.id === ('nodeId' in p ? p.nodeId : ''))?.name ?? 'A step'
  const text: Record<string, string> = {
    question: `${step} has a question for you.`,
    permission: `${step} needs your permission.`,
    review: `${step} is ready for review.`,
    loop_limit: `${step} reached its loop limit.`,
    error: `${step} failed.`
  }
  if (Notification.isSupported()) new Notification({ title: 'AgentLanes', body: text[p.kind] ?? 'A task needs you.' }).show()
}

async function bootstrap() {
  ensureLoginPath()
  const store = new Store(app.getPath('userData'))
  const adapters = process.env.SWC_FAKE_AGENTS ? createFakeAdapters() : createAdapters()
  const manager = new RunManager(store, adapters, {
    onUpdate: (taskId, state) => {
      send(EVENT_RUN_UPDATE, taskId, state)
      notifyIfNeeded(taskId, state)
    },
    onEvent: (taskId, ev) => send(EVENT_RUN_EVENT, taskId, ev)
  })
  const flow = new FlowService(store, () => detectAll(adapters))
  const ask = new AskService(manager, adapters, (taskId, attemptDir, thread) => send(EVENT_ASK_UPDATE, taskId, attemptDir, thread))

  const platform: Platform = {
    pickFolder: async (title) => {
      const r = await dialog.showOpenDialog(win!, { title, properties: ['openDirectory', 'createDirectory'] })
      return r.canceled ? null : r.filePaths[0]
    },
    pickFiles: async (title) => {
      const r = await dialog.showOpenDialog(win!, { title, properties: ['openFile', 'multiSelections'] })
      return r.canceled ? [] : r.filePaths
    },
    saveFile: async (defaultName) => {
      const r = await dialog.showSaveDialog(win!, { defaultPath: defaultName, filters: [{ name: 'Workflow', extensions: ['flow'] }] })
      return r.canceled ? null : (r.filePath ?? null)
    },
    openFile: async () => {
      const r = await dialog.showOpenDialog(win!, { properties: ['openFile'], filters: [{ name: 'Shared workflow', extensions: ['flow', 'zip'] }] })
      return r.canceled ? null : r.filePaths[0]
    },
    reveal: async (p) => {
      if (existsSync(p)) shell.showItemInFolder(p)
      else await shell.openPath(join(p, '..'))
    },
    editor: async (p) => {
      // VS Code first (the app on macOS, the "code" command elsewhere); the file manager when it is not installed.
      const tryRun = async (cmd: string, args: string[]) => (await run(cmd, args, { timeoutMs: 20000 })).code === 0
      const tryCode = async () => {
        const code = await resolveCommand('code', run) // on Windows this is code.cmd, which run() starts through cmd.exe
        return code ? tryRun(code, [p]) : false
      }
      const opened = process.platform === 'darwin' ? (await tryRun('open', ['-a', 'Visual Studio Code', p])) || (await tryCode()) : await tryCode()
      if (!opened) {
        const err = await shell.openPath(p)
        if (err) throw new Error(`Could not open "${p}": ${err}`)
      }
    },
    open: async (p) => {
      const err = await shell.openPath(p)
      if (err) throw new Error(`Could not open "${p}": ${err}`)
    }
  }

  const handlers = createHandlers(store, manager, flow, adapters, platform, ask) as unknown as Record<string, (...a: unknown[]) => unknown>
  for (const name of INVOKE_METHODS) ipcMain.handle(`api:${name}`, (_e, ...args) => handlers[name](...args))

  // Quitting asks first when the editor has unsaved changes, and only then parks running tasks. Without this the
  // window refuses to close (its "unsaved changes" guard) and the app silently never quits.
  app.on('before-quit', (e) => {
    if (quitting) return
    e.preventDefault()
    void (async () => {
      const unsaved = win && !win.isDestroyed() ? await win.webContents.executeJavaScript('window.__swcHasUnsavedChanges === true').catch(() => false) : false
      if (unsaved && win && !win.isDestroyed()) {
        const { response } = await dialog.showMessageBox(win, UNSAVED_PROMPT)
        if (response !== 0) return
      }
      quitting = true
      ask.stopAll()
      await manager.shutdown().catch(() => undefined)
      app.quit()
    })()
  })
}

/** True once the user confirmed quitting (or there was nothing to lose): the window must then close without asking again. */
let quitting = false

const UNSAVED_PROMPT = {
  type: 'warning' as const,
  buttons: ['Discard changes and quit', 'Keep editing'],
  defaultId: 1,
  cancelId: 1,
  title: 'Unsaved changes',
  message: 'The workflow has changes that are not saved.',
  detail: 'If you quit now, they are lost.'
}

function createWindow() {
  const s = loadWindowState()
  win = new BrowserWindow({
    ...s,
    minWidth: 900,
    minHeight: 600,
    show: false,
    autoHideMenuBar: process.platform === 'win32', // the File/Edit/View menu bar of Windows is not used; Alt shows it
    // Only the title bar carries the tagline. The name of the app (Dock, menu bar, search) stays "AgentLanes".
    title: WINDOW_TITLE,
    backgroundColor: '#1b1b1f',
    webPreferences: { preload: join(__dirname, '../preload/index.js'), contextIsolation: true, nodeIntegration: false, sandbox: true }
  })
  win.once('ready-to-show', () => win?.show())
  win.on('close', () => {
    if (!win) return
    const b = win.getNormalBounds()
    try {
      writeFileSync(stateFile(), JSON.stringify(b))
    } catch {
      /* not critical */
    }
  })
  // Closing the window while the editor has unsaved changes: ask, instead of silently refusing to close.
  win.webContents.on('will-prevent-unload', (event) => {
    if (!win) return
    if (quitting) return event.preventDefault()
    if (dialog.showMessageBoxSync(win, { ...UNSAVED_PROMPT, buttons: ['Discard changes and close', 'Keep editing'] }) === 0) event.preventDefault()
  })
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^(https?|mailto):/.test(url)) void shell.openExternal(url)
    return { action: 'deny' }
  })
  if (process.env.ELECTRON_RENDERER_URL) void win.loadURL(process.env.ELECTRON_RENDERER_URL)
  else void win.loadFile(join(__dirname, '../renderer/index.html'))
}

const gotLock = app.requestSingleInstanceLock()
if (!gotLock) app.quit()
else {
  app.on('second-instance', () => {
    if (win) {
      if (win.isMinimized()) win.restore()
      win.focus()
    }
  })
  void app.whenReady().then(async () => {
    await bootstrap()
    createWindow()
    app.on('activate', () => {
      if (BrowserWindow.getAllWindows().length === 0) createWindow()
    })
  })
  app.on('window-all-closed', () => {
    if (process.platform !== 'darwin') app.quit()
  })
}
