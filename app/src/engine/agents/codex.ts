// Codex through `codex exec --json`. Spike S1 showed the app-server question tool is not used in
// default mode, so this adapter reports questionsSupported = false and the prompt asks the agent to
// proceed on stated assumptions. Permissions map to Codex sandbox modes.
import type { ChildProcessWithoutNullStreams } from 'node:child_process'
import { appendFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { AgentInfo, Permissions } from '@shared/types'
import { agentNotInstalled, classifyAgentFailure } from '../errors'
import { spawnProgram, resolveCommand } from '../platform'
import { run } from '../util'
import { type AgentAdapter, type AgentResult, type AgentRunOptions, summarizeTool } from './types'

const SANDBOX: Record<Permissions, string> = {
  read_only: 'read-only',
  edit: 'workspace-write',
  // Running commands such as git push or gh pr create needs network access, which the
  // workspace-write sandbox blocks. The user opted in per node by choosing edit_and_run.
  edit_and_run: 'danger-full-access'
}

export function codexArgs(o: Pick<AgentRunOptions, 'model' | 'permissions' | 'writableDirs' | 'extraDirs' | 'resumeSessionId'>): string[] {
  const args = ['exec']
  if (o.resumeSessionId) args.push('resume')
  args.push('--json', '--skip-git-repo-check')
  args.push('-c', `sandbox_mode="${SANDBOX[o.permissions]}"`)
  if (o.permissions === 'edit') {
    const roots = JSON.stringify([...o.writableDirs, ...o.extraDirs])
    args.push('-c', `sandbox_workspace_write.writable_roots=${roots}`)
  }
  if (o.model) args.push('-m', o.model)
  if (o.resumeSessionId) args.push(o.resumeSessionId)
  args.push('-')
  return args
}

export class CodexAdapter implements AgentAdapter {
  id = 'codex' as const
  questionsSupported = false
  private binary?: string

  constructor(private command = 'codex') {}

  private async resolveBinary(): Promise<string | undefined> {
    if (this.binary) return this.binary
    this.binary = await resolveCommand(this.command, run)
    return this.binary
  }

  async detect(): Promise<AgentInfo> {
    const path = await this.resolveBinary()
    const base = { id: 'codex' as const, label: 'Codex', questionsSupported: false }
    if (!path) return { ...base, installed: false, problem: 'The "codex" command was not found.', fix: 'Install the Codex CLI, then restart this app.' }
    const v = await run(path, ['--version'], { timeoutMs: 15000 })
    return { ...base, installed: true, path, version: v.stdout.trim().replace(/^codex-cli\s*/, '') || undefined }
  }

  async run(o: AgentRunOptions): Promise<AgentResult> {
    const binary = await this.resolveBinary()
    if (!binary) return { ok: false, finalMessage: '', error: agentNotInstalled('codex') }

    const logFile = join(o.logDir, 'agent.log')
    writeFileSync(logFile, `# codex ${new Date().toISOString()}\n`)
    const log = (line: string) => appendFileSync(logFile, line.endsWith('\n') ? line : line + '\n')

    return new Promise<AgentResult>((resolveRun) => {
      const child = spawnProgram(binary, codexArgs(o), { cwd: o.cwd, stdio: ['pipe', 'pipe', 'pipe'], env: process.env }) as ChildProcessWithoutNullStreams
      let sessionId: string | undefined
      let finalMessage = ''
      let failure = ''
      let stderrText = ''
      let buf = ''
      let usage: { in?: number; out?: number } = {}

      const onAbort = () => child.kill('SIGTERM')
      o.signal.addEventListener('abort', onAbort, { once: true })

      const handle = (line: string) => {
        if (!line.trim()) return
        log(line.slice(0, 4000))
        let ev: any
        try {
          ev = JSON.parse(line)
        } catch {
          return
        }
        switch (ev.type) {
          case 'thread.started':
            sessionId = ev.thread_id
            o.onEvent({ type: 'session', id: ev.thread_id })
            break
          case 'item.started':
            if (ev.item?.type === 'command_execution')
              o.onEvent({ type: 'tool_call', id: ev.item.id, name: 'shell', summary: summarizeTool('shell', { command: ev.item.command }) })
            break
          case 'item.completed': {
            const it = ev.item ?? {}
            if (it.type === 'agent_message' && it.text) {
              finalMessage = it.text
              o.onEvent({ type: 'text', text: it.text })
            } else if (it.type === 'reasoning' && (it.text || it.summary)) {
              o.onEvent({ type: 'reasoning', text: String(it.text ?? it.summary) })
            } else if (it.type === 'command_execution') {
              o.onEvent({
                type: 'tool_result',
                id: it.id,
                ok: it.exit_code === 0,
                summary: String(it.aggregated_output ?? '').replace(/\s+/g, ' ').slice(0, 200) || `exit ${it.exit_code}`
              })
            } else if (it.type === 'file_change') {
              for (const c of it.changes ?? []) if (c.path) o.onEvent({ type: 'file_written', path: String(c.path) })
            } else if (it.type === 'error') {
              failure ||= String(it.message ?? 'The agent reported an error.')
            }
            break
          }
          case 'turn.completed':
            usage = { in: ev.usage?.input_tokens, out: ev.usage?.output_tokens }
            o.onEvent({ type: 'usage', inputTokens: usage.in, outputTokens: usage.out })
            break
          case 'turn.failed':
            failure ||= String(ev.error?.message ?? 'The turn failed.')
            break
          case 'error':
            failure ||= String(ev.message ?? 'The agent reported an error.')
            break
        }
      }

      child.stdout.on('data', (d) => {
        buf += String(d)
        let i: number
        while ((i = buf.indexOf('\n')) >= 0) {
          handle(buf.slice(0, i))
          buf = buf.slice(i + 1)
        }
      })
      child.stderr.on('data', (d) => {
        const t = String(d)
        stderrText = (stderrText + t).slice(-8000)
        log(`[stderr] ${t}`)
      })
      child.on('error', (e) => {
        o.signal.removeEventListener('abort', onAbort)
        resolveRun({ ok: false, finalMessage, sessionId, error: classifyAgentFailure('codex', o.model, String(e), logFile) })
      })
      child.on('close', (code) => {
        o.signal.removeEventListener('abort', onAbort)
        if (buf.trim()) handle(buf)
        if (o.signal.aborted) return resolveRun({ ok: false, aborted: true, finalMessage, sessionId })
        if (code !== 0 || failure) {
          const text = failure || stderrText || `codex exited with code ${code}`
          return resolveRun({ ok: false, finalMessage, sessionId, error: classifyAgentFailure('codex', o.model, text, logFile) })
        }
        resolveRun({ ok: true, finalMessage, sessionId })
      })

      child.stdin.write(o.prompt)
      child.stdin.end()
    })
  }
}
