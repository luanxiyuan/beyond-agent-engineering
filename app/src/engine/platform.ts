// Everything that differs between macOS, Linux and Windows when programs are found and started, kept in one place.
// The functions take the platform as an argument so that the Windows behaviour can be tested on any computer.
import { type ChildProcess, type SpawnOptions, spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import { win32 } from 'node:path'

export type Platform = NodeJS.Platform
export const isWindows = (platform: Platform = process.platform) => platform === 'win32'

type FileExists = (path: string) => boolean

/** The extensions Windows runs, in the order they are preferred: a real program before a script shim. */
export const WINDOWS_EXTENSIONS = ['.exe', '.com', '.cmd', '.bat'] as const

/** The folders of the PATH variable. On Windows the variable may be called "Path". */
function pathDirs(env: NodeJS.ProcessEnv, platform: Platform): string[] {
  const raw = env.PATH ?? env.Path ?? env.path ?? ''
  return raw
    .split(isWindows(platform) ? ';' : ':')
    .map((d) => d.trim().replace(/^"(.*)"$/, '$1'))
    .filter(Boolean)
}

/**
 * Finds a program on Windows the way the system does: every PATH folder, with the extensions that can be run.
 * (The extension-less files that npm puts next to its `.cmd` shims are scripts for other shells and cannot be started.)
 */
export function findOnWindowsPath(command: string, env: NodeJS.ProcessEnv = process.env, fileExists: FileExists = existsSync): string | undefined {
  const hasExt = /\.[A-Za-z0-9]+$/.test(command)
  const names = hasExt ? [command] : WINDOWS_EXTENSIONS.map((e) => command + e)
  if (win32.isAbsolute(command)) return names.find((n) => fileExists(n))
  for (const name of names) {
    for (const dir of pathDirs(env, 'win32')) {
      const full = win32.join(dir, name)
      if (fileExists(full)) return full
    }
  }
  return undefined
}

// ------------------------------------------------------------------ starting a program

/** A `.cmd` or `.bat` file is run by cmd.exe; it cannot be started directly (Node refuses to, for safety). */
export const isCmdScript = (file: string) => /\.(cmd|bat)$/i.test(file)

const META_CHARS = /([()\][%!^"`<>&|;, *?])/g

/** One argument as the Windows C runtime reads it back, then protected from cmd.exe (the method of the cross-spawn package). */
function quoteArg(arg: string, doubleEscape: boolean): string {
  let a = `${arg}`
  a = a.replace(/(\\*)"/g, '$1$1\\"') // backslashes before a quote are doubled, the quote is escaped
  a = a.replace(/(\\*)$/, '$1$1') // and so are the ones at the end, before the closing quote
  a = `"${a}"`
  a = a.replace(META_CHARS, '^$1')
  if (doubleEscape) a = a.replace(META_CHARS, '^$1') // a shim under node_modules\.bin passes the line on once more
  return a
}

export interface SpawnSpec {
  command: string
  args: string[]
  /** The arguments are one ready-made command line for cmd.exe and must be passed on as they are. */
  verbatim: boolean
}

/** What to start for `file args`. Anything but a `.cmd` or `.bat` file is started as it is. */
export function spawnSpec(file: string, args: string[], platform: Platform = process.platform, env: NodeJS.ProcessEnv = process.env): SpawnSpec {
  if (!isWindows(platform) || !isCmdScript(file)) return { command: file, args, verbatim: false }
  const doubleEscape = /node_modules[\\/]\.bin[\\/][^\\/]+\.cmd$/i.test(file)
  const line = [file.replace(META_CHARS, '^$1'), ...args.map((a) => quoteArg(a, doubleEscape))].join(' ')
  return { command: env.ComSpec || env.COMSPEC || 'cmd.exe', args: ['/d', '/s', '/c', `"${line}"`], verbatim: true }
}

/** Ends a program and everything it started. A shell wrapper on Windows does not pass a kill on to its children. */
export function killTree(child: ChildProcess, signal: NodeJS.Signals = 'SIGTERM'): void {
  if (isWindows() && child.pid) {
    try {
      spawn('taskkill', ['/pid', String(child.pid), '/t', '/f'], { stdio: 'ignore', windowsHide: true }).on('error', () => undefined)
      return
    } catch {
      /* fall through to the plain kill */
    }
  }
  child.kill(signal)
}

/** Starts a program. Like `spawn`, but a `.cmd` file works on Windows, no console window flashes up, and a kill ends the whole tree. */
export function spawnProgram(file: string, args: string[], options: SpawnOptions = {}): ChildProcess {
  const spec = spawnSpec(file, args)
  const child = spawn(spec.command, spec.args, { ...options, windowsHide: true, windowsVerbatimArguments: spec.verbatim || options.windowsVerbatimArguments })
  if (isWindows()) {
    const plainKill = child.kill.bind(child)
    child.kill = (signal?: NodeJS.Signals | number) => {
      killTree(child, typeof signal === 'string' ? signal : 'SIGTERM')
      return plainKill(0) // true while the process still exists
    }
  }
  return child
}

// ------------------------------------------------------------------ the shell for check commands

/**
 * The shell that runs a command line of a check. On macOS and Linux that is the login shell. On Windows it is the bash of
 * Git for Windows, which every computer that runs this app has (the app needs git): a check such as `test -f x && npm test`
 * then means the same on every computer, and a workflow that was shared keeps working. Without it, cmd.exe runs the line.
 */
export function shellSpec(command: string, platform: Platform = process.platform, env: NodeJS.ProcessEnv = process.env, fileExists: FileExists = existsSync): SpawnSpec & { env: NodeJS.ProcessEnv } {
  if (!isWindows(platform)) return { command: env.SHELL || '/bin/sh', args: ['-lc', command], verbatim: false, env }
  const bash = findGitBash(env, fileExists)
  // CHERE_INVOKING keeps the login shell of Git for Windows in the folder it was started in instead of the home folder.
  if (bash) return { command: bash, args: ['-lc', command], verbatim: false, env: { ...env, CHERE_INVOKING: '1' } }
  return { command: env.ComSpec || env.COMSPEC || 'cmd.exe', args: ['/d', '/s', '/c', `"${command}"`], verbatim: true, env }
}

let gitBash: string | null | undefined

/** `bash.exe` of Git for Windows: next to the git that is on the PATH, or where the installer puts it. */
export function findGitBash(env: NodeJS.ProcessEnv = process.env, fileExists: FileExists = existsSync): string | undefined {
  const cached = fileExists === existsSync && env === process.env
  if (cached && gitBash !== undefined) return gitBash ?? undefined
  const roots: string[] = []
  const git = findOnWindowsPath('git', env, fileExists)
  if (git) {
    // <root>\cmd\git.exe, <root>\bin\git.exe or <root>\mingw64\bin\git.exe
    let dir = win32.dirname(git)
    if (/^(mingw(32|64)|clangarm64)$/i.test(win32.basename(win32.dirname(dir)))) dir = win32.dirname(win32.dirname(dir))
    else dir = win32.dirname(dir)
    roots.push(dir)
  }
  for (const base of [env.ProgramFiles, env['ProgramFiles(x86)'], env.ProgramW6432, env.LOCALAPPDATA && win32.join(env.LOCALAPPDATA, 'Programs')]) if (base) roots.push(win32.join(base, 'Git'))
  const found = roots.map((r) => win32.join(r, 'bin', 'bash.exe')).find((p) => fileExists(p))
  if (cached) gitBash = found ?? null
  return found
}

// ------------------------------------------------------------------ finding an agent's command

/** The path of a command-line program, or undefined when it is not installed. */
export async function resolveCommand(
  command: string,
  runCommand: (cmd: string, args: string[]) => Promise<{ code: number | null; stdout: string }>,
  platform: Platform = process.platform
): Promise<string | undefined> {
  if (isWindows(platform)) return findOnWindowsPath(command)
  // The login shell knows the PATH of the user's terminal, which a program started from the Dock or a menu does not.
  const r = await runCommand('/bin/sh', ['-lc', `command -v ${command}`])
  const p = r.stdout.trim().split('\n')[0]
  return r.code === 0 && p ? p : undefined
}

/** True when `path` looks like a file Windows would run through cmd.exe. */
export const needsCmd = (path: string, platform: Platform = process.platform) => isWindows(platform) && isCmdScript(path)
