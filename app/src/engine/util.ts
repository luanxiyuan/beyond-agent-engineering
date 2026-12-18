// Small filesystem and process helpers used across the engine.
import { execFile } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { promises as fs, existsSync } from 'node:fs'
import { dirname, join } from 'node:path'
import type { UserError } from '@shared/types'
import { shellSpec, spawnProgram, spawnSpec } from './platform'

export const uid = () => randomUUID()
export const nowIso = () => new Date().toISOString()

export async function ensureDir(dir: string): Promise<void> {
  await fs.mkdir(dir, { recursive: true })
}

/** Write via a temp file and rename, so a crash never leaves a half-written file. */
export async function writeFileAtomic(path: string, data: string): Promise<void> {
  await ensureDir(dirname(path))
  const tmp = `${path}.${process.pid}.${Date.now()}.tmp`
  await fs.writeFile(tmp, data, 'utf8')
  await fs.rename(tmp, path)
}

export async function readJson<T>(path: string): Promise<T | null> {
  try {
    return JSON.parse(await fs.readFile(path, 'utf8')) as T
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') return null
    throw e
  }
}

export const writeJson = (path: string, value: unknown) => writeFileAtomic(path, JSON.stringify(value, null, 2) + '\n')

export async function exists(path: string): Promise<boolean> {
  try {
    await fs.access(path)
    return true
  } catch {
    return false
  }
}

export async function fileHasContent(path: string): Promise<boolean> {
  try {
    const st = await fs.stat(path)
    return st.isFile() && st.size > 0
  } catch {
    return false
  }
}

export interface ExecResult {
  code: number | null
  stdout: string
  stderr: string
  timedOut: boolean
}

/** Run a program without a shell and collect output. Never rejects for a non-zero exit. */
export function run(
  cmd: string,
  args: string[],
  opts: { cwd?: string; timeoutMs?: number; env?: NodeJS.ProcessEnv; input?: string } = {}
): Promise<ExecResult> {
  const spec = spawnSpec(cmd, args) // a .cmd file needs cmd.exe on Windows
  return new Promise((resolve) => {
    execFile(
      spec.command,
      spec.args,
      { cwd: opts.cwd, timeout: opts.timeoutMs, env: opts.env ?? process.env, maxBuffer: 32 * 1024 * 1024, windowsHide: true, windowsVerbatimArguments: spec.verbatim },
      (err, stdout, stderr) => {
        const e = err as (NodeJS.ErrnoException & { killed?: boolean; code?: number | string }) | null
        resolve({
          code: e ? (typeof e.code === 'number' ? e.code : null) : 0,
          stdout: String(stdout ?? ''),
          stderr: String(stderr ?? '') || (e && typeof e.code === 'string' ? e.message : ''),
          timedOut: !!(e && e.killed)
        })
      }
    ).stdin?.end(opts.input ?? '')
  })
}

/** Run a shell command line (used for user-defined check commands). */
export function runShell(
  command: string,
  opts: { cwd: string; timeoutMs: number; signal?: AbortSignal }
): Promise<ExecResult> {
  return new Promise((resolve) => {
    const sh = shellSpec(command)
    const child = spawnProgram(sh.command, sh.args, { cwd: opts.cwd, env: sh.env, stdio: ['ignore', 'pipe', 'pipe'], windowsVerbatimArguments: sh.verbatim })
    let stdout = ''
    let stderr = ''
    let timedOut = false
    const cap = (s: string) => (s.length > 2_000_000 ? s.slice(-1_000_000) : s)
    child.stdout?.on('data', (d) => (stdout = cap(stdout + String(d))))
    child.stderr?.on('data', (d) => (stderr = cap(stderr + String(d))))
    const timer = setTimeout(() => {
      timedOut = true
      child.kill('SIGKILL')
    }, opts.timeoutMs)
    const onAbort = () => child.kill('SIGKILL')
    opts.signal?.addEventListener('abort', onAbort, { once: true })
    child.on('close', (code) => {
      clearTimeout(timer)
      opts.signal?.removeEventListener('abort', onAbort)
      resolve({ code, stdout, stderr, timedOut })
    })
    child.on('error', (e) => {
      clearTimeout(timer)
      resolve({ code: null, stdout, stderr: stderr + String(e), timedOut })
    })
  })
}

export function tail(text: string, max = 4000): string {
  const t = text.trim()
  return t.length > max ? '…' + t.slice(-max) : t
}

/** An Error that carries a UserError for display. */
export class FlowError extends Error {
  constructor(public readonly userError: UserError) {
    super(`${userError.title}: ${userError.reason} ${userError.fix}`)
    this.name = 'FlowError'
  }
}

export function isDirectoryWithGit(dir: string): boolean {
  return existsSync(join(dir, '.git'))
}

/** A promise that can be settled from outside. */
export interface Deferred<T> {
  promise: Promise<T>
  resolve: (v: T) => void
}
export function deferred<T>(): Deferred<T> {
  let resolve!: (v: T) => void
  const promise = new Promise<T>((r) => (resolve = r))
  return { promise, resolve }
}
