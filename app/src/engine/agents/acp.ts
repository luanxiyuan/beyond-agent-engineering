// Generic Agent Client Protocol adapter (JSON-RPC over stdio). Covers Copilot CLI and Gemini CLI,
// which both ship `--acp`, and any future ACP agent. It implements only the small part of the
// protocol needed here: initialize, session/new (or load), session/prompt, session/update,
// session/request_permission and session/cancel.
import type { ChildProcessWithoutNullStreams } from 'node:child_process'
import { appendFileSync, writeFileSync } from 'node:fs'
import { existsSync } from 'node:fs'
import { homedir } from 'node:os'
import { isAbsolute, join, relative, resolve } from 'node:path'
import type { AgentId, AgentInfo, Permissions } from '@shared/types'
import { AGENT_LABELS } from '@shared/types'
import { agentNotInstalled, classifyAgentFailure } from '../errors'
import { resolveCommand, spawnProgram } from '../platform'
import { run } from '../util'
import { type AgentAdapter, type AgentResult, type AgentRunOptions, summarizeTool } from './types'

export interface AcpConfig {
  id: AgentId
  command: string
  /** Arguments that start the agent in ACP mode. */
  args: (o: AgentRunOptions) => string[]
}

export const COPILOT_CONFIG: AcpConfig = {
  id: 'copilot',
  command: 'copilot',
  args: (o) => [
    '--acp',
    '--no-ask-user',
    ...(o.model ? ['--model', o.model] : []),
    ...[...o.writableDirs, ...o.extraDirs].flatMap((d) => ['--add-dir', d])
  ]
}

export const GEMINI_CONFIG: AcpConfig = {
  id: 'gemini',
  command: 'gemini',
  args: (o) => [
    '--acp',
    '--skip-trust',
    ...(o.model ? ['-m', o.model] : []),
    ...(o.writableDirs.length + o.extraDirs.length ? ['--include-directories', [...o.writableDirs, ...o.extraDirs].join(',')] : [])
  ]
}

export const DSH_CONFIG: AcpConfig = {
  id: 'dsh',
  command: 'dsh',
  args: () => ['--profile', 'acp']
}

/**
 * OpenCode. `opencode acp` has no model option: the model is the one in the user's own OpenCode configuration. The folder the
 * agent works in is the one given to session/new, and other repos are named in the prompt (OpenCode has no --add-dir; when it
 * wants to leave the folder it asks for permission, which is answered like any other request).
 */
export const OPENCODE_CONFIG: AcpConfig = {
  id: 'opencode',
  command: 'opencode',
  args: () => ['acp']
}

type Json = Record<string, any>

/** Minimal newline-delimited JSON-RPC 2.0 peer. */
export class JsonRpcPeer {
  private nextId = 1
  private pending = new Map<number, { resolve: (v: any) => void; reject: (e: Error) => void }>()
  private buf = ''
  closed = false

  constructor(
    private child: ChildProcessWithoutNullStreams,
    private onRequest: (method: string, params: Json) => Promise<unknown>,
    private onNotify: (method: string, params: Json) => void,
    private log: (line: string) => void
  ) {
    child.stdout.on('data', (d) => {
      this.buf += String(d)
      let i: number
      while ((i = this.buf.indexOf('\n')) >= 0) {
        const line = this.buf.slice(0, i).trim()
        this.buf = this.buf.slice(i + 1)
        if (line) this.handle(line)
      }
    })
    child.on('close', () => {
      this.closed = true
      for (const p of this.pending.values()) p.reject(new Error('The agent process ended before answering.'))
      this.pending.clear()
    })
  }

  private write(msg: Json) {
    if (this.closed) return
    const line = JSON.stringify({ jsonrpc: '2.0', ...msg })
    this.log(`> ${line.slice(0, 2000)}`)
    this.child.stdin.write(line + '\n')
  }

  private handle(line: string) {
    this.log(`< ${line.slice(0, 2000)}`)
    let m: Json
    try {
      m = JSON.parse(line)
    } catch {
      return
    }
    if (m.method && m.id !== undefined) {
      void this.onRequest(m.method, m.params ?? {}).then(
        (result) => this.write({ id: m.id, result: result ?? {} }),
        (e) => this.write({ id: m.id, error: { code: -32603, message: String((e as Error)?.message ?? e) } })
      )
    } else if (m.method) {
      this.onNotify(m.method, m.params ?? {})
    } else if (m.id !== undefined) {
      const p = this.pending.get(m.id)
      if (!p) return
      this.pending.delete(m.id)
      if (m.error) p.reject(Object.assign(new Error(String(m.error.message ?? 'Agent error')), { code: m.error.code, data: m.error.data }))
      else p.resolve(m.result)
    }
  }

  request(method: string, params: Json): Promise<any> {
    const id = this.nextId++
    return new Promise((resolveReq, reject) => {
      this.pending.set(id, { resolve: resolveReq, reject })
      this.write({ id, method, params })
    })
  }

  notify(method: string, params: Json) {
    this.write({ method, params })
  }
}

/** Auth methods that can succeed without opening a browser or asking the user for anything. */
export function canAuthSilently(methodId: string, env: NodeJS.ProcessEnv = process.env, home = homedir()): boolean {
  switch (methodId) {
    case 'copilot-login':
      return true
    case 'oauth-personal':
      return existsSync(join(home, '.gemini', 'oauth_creds.json'))
    case 'gemini-api-key':
      return !!env.GEMINI_API_KEY
    case 'vertex-ai':
      return !!(env.GOOGLE_API_KEY || env.GOOGLE_CLOUD_PROJECT)
    default:
      return false
  }
}

const withTimeout = <T>(p: Promise<T>, ms: number): Promise<T> =>
  new Promise((res, rej) => {
    const t = setTimeout(() => rej(new Error('Authentication timed out.')), ms)
    p.then((v) => (clearTimeout(t), res(v)), (e) => (clearTimeout(t), rej(e)))
  })

const under = (dirs: string[], file: string) =>
  dirs.some((d) => {
    const rel = relative(resolve(d), resolve(file))
    return !rel.startsWith('..') && !isAbsolute(rel)
  })

/** Decide whether a tool call (by ACP kind) can proceed without asking. Exported for tests. */
export function acpDecision(kind: string | undefined, paths: string[], permissions: Permissions, writableDirs: string[]): 'allow' | 'ask' {
  switch (kind) {
    case 'read':
    case 'search':
    case 'think':
    case 'fetch':
      return 'allow'
    case 'edit':
    case 'delete':
    case 'move':
      if (paths.length && paths.every((p) => under(writableDirs, p))) return 'allow'
      return permissions === 'read_only' ? 'ask' : 'allow'
    default:
      return permissions === 'edit_and_run' ? 'allow' : 'ask'
  }
}

export class AcpAdapter implements AgentAdapter {
  questionsSupported = false
  private binary?: string

  constructor(private cfg: AcpConfig) {}

  get id() {
    return this.cfg.id
  }

  private async resolveBinary(): Promise<string | undefined> {
    if (this.binary) return this.binary
    this.binary = await resolveCommand(this.cfg.command, run)
    return this.binary
  }

  async detect(): Promise<AgentInfo> {
    const path = await this.resolveBinary()
    const base = { id: this.cfg.id, label: AGENT_LABELS[this.cfg.id], questionsSupported: false }
    if (!path)
      return { ...base, installed: false, problem: `The "${this.cfg.command}" command was not found.`, fix: `Install the ${base.label}, then restart this app.` }
    const v = await run(path, ['--version'], { timeoutMs: 15000 })
    return { ...base, installed: true, path, version: v.stdout.trim().split('\n').find((l) => /\d/.test(l))?.trim() }
  }

  async run(o: AgentRunOptions): Promise<AgentResult> {
    const binary = await this.resolveBinary()
    if (!binary) return { ok: false, finalMessage: '', error: agentNotInstalled(this.cfg.id) }

    const logFile = join(o.logDir, 'agent.log')
    writeFileSync(logFile, `# ${this.cfg.id} (acp) ${new Date().toISOString()}\n`)
    const log = (line: string) => appendFileSync(logFile, line.endsWith('\n') ? line : line + '\n')

    const child = spawnProgram(binary, this.cfg.args(o), { cwd: o.cwd, stdio: ['pipe', 'pipe', 'pipe'], env: process.env }) as ChildProcessWithoutNullStreams
    let stderrText = ''
    child.stderr.on('data', (d) => {
      stderrText = (stderrText + String(d)).slice(-8000)
      log(`[stderr] ${String(d)}`)
    })
    let spawnError: Error | undefined
    child.on('error', (e) => (spawnError = e))

    let sessionId: string | undefined
    let message = ''
    let finalText = ''
    const flush = () => {
      if (message.trim()) {
        finalText = message
        o.onEvent({ type: 'text', text: message })
      }
      message = ''
    }
    const toolPaths = new Map<string, string[]>()
    const toolKinds = new Map<string, string>()

    const peer = new JsonRpcPeer(
      child,
      async (method, params) => {
        if (method === 'session/request_permission') {
          const tc = (params.toolCall ?? {}) as Json
          const paths = ((tc.locations ?? []) as Json[]).map((l) => String(l.path)).filter(Boolean)
          const options = (params.options ?? []) as { optionId: string; kind: string; name: string }[]
          const allowOpt = options.find((x) => x.kind === 'allow_once') ?? options.find((x) => x.kind.startsWith('allow'))
          const rejectOpt = options.find((x) => x.kind === 'reject_once') ?? options.find((x) => x.kind.startsWith('reject'))
          let allow = acpDecision(tc.kind, paths, o.permissions, o.writableDirs) === 'allow'
          if (!allow) {
            allow = await o.host.askPermission({
              tool: String(tc.kind ?? 'tool'),
              summary: String(tc.title ?? summarizeTool('tool', tc.rawInput)),
              detail: tc.rawInput ? JSON.stringify(tc.rawInput, null, 2).slice(0, 4000) : undefined
            })
          }
          const chosen = allow ? allowOpt : rejectOpt
          return chosen ? { outcome: { outcome: 'selected', optionId: chosen.optionId } } : { outcome: { outcome: 'cancelled' } }
        }
        throw new Error(`Unsupported request: ${method}`)
      },
      (method, params) => {
        if (method !== 'session/update') return
        const u = (params.update ?? {}) as Json
        switch (u.sessionUpdate) {
          case 'agent_message_chunk':
            if (u.content?.type === 'text') message += String(u.content.text ?? '')
            break
          case 'agent_thought_chunk':
            if (u.content?.type === 'text' && u.content.text?.trim()) o.onEvent({ type: 'reasoning', text: String(u.content.text) })
            break
          case 'tool_call': {
            flush()
            const id = String(u.toolCallId)
            const paths = ((u.locations ?? []) as Json[]).map((l) => String(l.path)).filter(Boolean)
            toolPaths.set(id, paths)
            toolKinds.set(id, String(u.kind ?? ''))
            o.onEvent({ type: 'tool_call', id, name: String(u.kind ?? 'tool'), summary: String(u.title ?? summarizeTool('tool', u.rawInput)) })
            break
          }
          case 'tool_call_update':
            if (u.status === 'completed' || u.status === 'failed') {
              const id = String(u.toolCallId)
              o.onEvent({ type: 'tool_result', id, ok: u.status === 'completed', summary: String(u.title ?? u.status) })
              if (u.status === 'completed' && ['edit', 'delete', 'move'].includes(String(u.kind ?? toolKinds.get(id))))
                for (const p of toolPaths.get(id) ?? []) o.onEvent({ type: 'file_written', path: p })
            }
            break
        }
      },
      log
    )

    const onAbort = () => {
      try {
        if (sessionId) peer.notify('session/cancel', { sessionId })
      } catch {
        /* ignore */
      }
      setTimeout(() => child.kill('SIGTERM'), 3000).unref()
    }
    o.signal.addEventListener('abort', onAbort, { once: true })

    const finish = (r: AgentResult): AgentResult => {
      o.signal.removeEventListener('abort', onAbort)
      child.kill('SIGTERM')
      return r
    }

    try {
      const init = await peer.request('initialize', {
        protocolVersion: 1,
        clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false },
        clientInfo: { name: 'agentlanes', version: '0.1.0' }
      })
      let created: Json
      if (o.resumeSessionId && init?.agentCapabilities?.loadSession) {
        await peer.request('session/load', { sessionId: o.resumeSessionId, cwd: o.cwd, mcpServers: [] })
        created = { sessionId: o.resumeSessionId }
      } else if (o.resumeSessionId && init?.agentCapabilities?.sessionCapabilities?.resume) {
        await peer.request('session/resume', { sessionId: o.resumeSessionId, cwd: o.cwd, mcpServers: [] })
        created = { sessionId: o.resumeSessionId }
      } else {
        const newSession = () => peer.request('session/new', { cwd: o.cwd, mcpServers: [] })
        try {
          created = await newSession()
        } catch (e) {
          // Some agents (Gemini) need an explicit authenticate call first. Only use methods that
          // work silently, so the app never opens a browser by surprise.
          const methods = ((init?.authMethods ?? []) as { id: string }[]).filter((m) => canAuthSilently(m.id))
          let authed = false
          for (const m of methods) {
            try {
              await withTimeout(peer.request('authenticate', { methodId: m.id }), 20000)
              authed = true
              break
            } catch (authErr) {
              log(`[authenticate ${m.id}] ${String((authErr as Error)?.message ?? authErr)}`)
            }
          }
          if (!authed) throw e
          created = await newSession()
        }
      }
      sessionId = String(created.sessionId)
      o.onEvent({ type: 'session', id: sessionId })
      const res = await peer.request('session/prompt', { sessionId, prompt: [{ type: 'text', text: o.prompt }] })
      flush()
      if (o.signal.aborted || res?.stopReason === 'cancelled') return finish({ ok: false, aborted: true, finalMessage: finalText, sessionId })
      return finish({ ok: true, finalMessage: finalText, sessionId })
    } catch (e) {
      flush()
      if (o.signal.aborted) return finish({ ok: false, aborted: true, finalMessage: '', sessionId })
      const text = spawnError ? String(spawnError) : [String((e as Error)?.message ?? e), stderrText].filter(Boolean).join('\n')
      log(`[exception] ${text}`)
      return finish({ ok: false, finalMessage: '', sessionId, error: classifyAgentFailure(this.cfg.id, o.model, text, logFile) })
    }
  }
}
