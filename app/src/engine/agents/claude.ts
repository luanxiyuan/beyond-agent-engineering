// Claude Code through the Claude Agent SDK. Verified in spike S1: the host receives
// AskUserQuestion and permission requests through `canUseTool`, and sessions resume by id.
import { appendFileSync, writeFileSync } from 'node:fs'
import { isAbsolute, join, relative, resolve } from 'node:path'
import { query } from '@anthropic-ai/claude-agent-sdk'
import type { AgentInfo, AgentQuestion, Permissions } from '@shared/types'
import { agentNotInstalled, classifyAgentFailure } from '../errors'
import { needsCmd, resolveCommand, spawnProgram } from '../platform'
import { run } from '../util'
import { type AgentAdapter, type AgentResult, type AgentRunOptions, summarizeTool } from './types'

const READ_TOOLS = new Set([
  'Read', 'Glob', 'Grep', 'LS', 'NotebookRead', 'TodoWrite', 'Task', 'Agent', 'Skill', 'SlashCommand',
  'WebFetch', 'WebSearch', 'ExitPlanMode', 'BashOutput', 'ListMcpResources', 'ReadMcpResource'
])
const WRITE_TOOLS = new Set(['Write', 'Edit', 'MultiEdit', 'NotebookEdit'])

const under = (dirs: string[], file: string) =>
  dirs.some((d) => {
    const rel = relative(resolve(d), resolve(file))
    return !rel.startsWith('..') && !isAbsolute(rel)
  })

/** Decide whether a tool call needs the user. Exported for tests. */
export function toolDecision(
  tool: string,
  input: Record<string, unknown>,
  permissions: Permissions,
  writableDirs: string[]
): 'allow' | 'ask' {
  if (READ_TOOLS.has(tool)) return 'allow'
  if (WRITE_TOOLS.has(tool)) {
    const p = (input.file_path ?? input.notebook_path ?? input.path) as string | undefined
    if (p && under(writableDirs, p)) return 'allow'
    return permissions === 'read_only' ? 'ask' : 'allow'
  }
  return permissions === 'edit_and_run' ? 'allow' : 'ask'
}

export class ClaudeAdapter implements AgentAdapter {
  id = 'claude' as const
  questionsSupported = true
  private binary?: string

  constructor(private command = 'claude') {}

  private async resolveBinary(): Promise<string | undefined> {
    if (this.binary) return this.binary
    this.binary = await resolveCommand(this.command, run)
    return this.binary
  }

  async detect(): Promise<AgentInfo> {
    const path = await this.resolveBinary()
    const base = { id: 'claude' as const, label: 'Claude Code', questionsSupported: true }
    if (!path) return { ...base, installed: false, problem: 'The "claude" command was not found.', fix: 'Install Claude Code, then restart this app.' }
    const v = await run(path, ['--version'], { timeoutMs: 15000 })
    return { ...base, installed: true, path, version: v.stdout.trim().split('\n')[0] || undefined }
  }

  async run(o: AgentRunOptions): Promise<AgentResult> {
    const binary = await this.resolveBinary()
    if (!binary) return { ok: false, finalMessage: '', error: agentNotInstalled('claude') }

    const logFile = join(o.logDir, 'agent.log')
    writeFileSync(logFile, `# claude ${new Date().toISOString()}\n`)
    const log = (line: string) => appendFileSync(logFile, line.endsWith('\n') ? line : line + '\n')

    const abort = new AbortController()
    o.signal.addEventListener('abort', () => abort.abort(), { once: true })

    let sessionId: string | undefined
    let finalMessage = ''
    let costUsd: number | undefined
    let failure: string | undefined
    const toolNames = new Map<string, string>()

    const canUseTool = async (tool: string, input: Record<string, unknown>) => {
      if (tool === 'AskUserQuestion') {
        const raw = (input.questions ?? []) as {
          question: string
          header?: string
          multiSelect?: boolean
          options?: { label: string; description?: string }[]
        }[]
        const questions: AgentQuestion[] = raw.map((q) => ({
          key: q.question,
          header: q.header,
          question: q.question,
          multiSelect: q.multiSelect,
          options: q.options?.map((x) => ({ label: x.label, description: x.description }))
        }))
        const answers = await o.host.askQuestions(questions)
        return { behavior: 'allow' as const, updatedInput: { ...input, answers } }
      }
      if (toolDecision(tool, input, o.permissions, o.writableDirs) === 'allow') return { behavior: 'allow' as const, updatedInput: input }
      const ok = await o.host.askPermission({
        tool,
        summary: `${tool}: ${summarizeTool(tool, input)}`,
        detail: JSON.stringify(input, null, 2).slice(0, 4000)
      })
      return ok
        ? { behavior: 'allow' as const, updatedInput: input }
        : { behavior: 'deny' as const, message: 'The user did not allow this action. Continue without it, or explain what you could not do.' }
    }

    try {
      const q = query({
        prompt: o.prompt,
        options: {
          cwd: o.cwd,
          model: o.model,
          additionalDirectories: [...o.writableDirs, ...o.extraDirs],
          permissionMode: 'default',
          pathToClaudeCodeExecutable: binary,
          // Claude Code installed with npm on Windows is a .cmd file, which only cmd.exe can start.
          ...(needsCmd(binary)
            ? {
                spawnClaudeCodeProcess: (s: { command: string; args: string[]; cwd?: string; env: Record<string, string | undefined> }) => {
                  const child = spawnProgram(s.command, s.args, { cwd: s.cwd, env: s.env as NodeJS.ProcessEnv, stdio: ['pipe', 'pipe', 'pipe'] })
                  child.stderr?.on('data', (d) => log(`[stderr] ${d}`)) // nothing else reads it here, and a full pipe would stop the process
                  return child
                }
              }
            : {}),
          resume: o.resumeSessionId,
          abortController: abort,
          settingSources: ['user', 'project', 'local'],
          systemPrompt: { type: 'preset', preset: 'claude_code' },
          canUseTool: canUseTool as never,
          stderr: (d: string) => log(`[stderr] ${d}`)
        } as never
      })

      for await (const m of q as AsyncIterable<Record<string, any>>) {
        log(JSON.stringify(m).slice(0, 4000))
        if (m.type === 'system' && m.subtype === 'init') {
          sessionId = m.session_id
          o.onEvent({ type: 'session', id: m.session_id })
        } else if (m.type === 'assistant') {
          for (const b of m.message?.content ?? []) {
            if (b.type === 'text' && b.text?.trim()) o.onEvent({ type: 'text', text: b.text })
            else if (b.type === 'thinking' && b.thinking?.trim()) o.onEvent({ type: 'reasoning', text: b.thinking })
            else if (b.type === 'tool_use') {
              toolNames.set(b.id, b.name)
              o.onEvent({ type: 'tool_call', id: b.id, name: b.name, summary: summarizeTool(b.name, b.input) })
              if (WRITE_TOOLS.has(b.name) && b.input?.file_path) o.onEvent({ type: 'file_written', path: String(b.input.file_path) })
            }
          }
        } else if (m.type === 'user') {
          const content = m.message?.content
          if (Array.isArray(content))
            for (const b of content)
              if (b.type === 'tool_result') {
                const text = Array.isArray(b.content) ? b.content.map((c: any) => c.text ?? '').join(' ') : String(b.content ?? '')
                o.onEvent({ type: 'tool_result', id: b.tool_use_id, ok: !b.is_error, summary: text.replace(/\s+/g, ' ').slice(0, 200) })
              }
        } else if (m.type === 'result') {
          costUsd = m.total_cost_usd
          o.onEvent({ type: 'usage', costUsd: m.total_cost_usd, inputTokens: m.usage?.input_tokens, outputTokens: m.usage?.output_tokens })
          if (m.is_error || m.subtype !== 'success') failure = String(m.result ?? m.errors?.join('; ') ?? m.subtype)
          else finalMessage = String(m.result ?? '')
        }
      }
    } catch (e) {
      if (o.signal.aborted) return { ok: false, aborted: true, finalMessage, sessionId }
      const text = String((e as Error)?.message ?? e)
      log(`[exception] ${(e as Error)?.stack ?? text}`)
      return { ok: false, finalMessage, sessionId, error: classifyAgentFailure('claude', o.model, text, logFile) }
    }

    if (o.signal.aborted) return { ok: false, aborted: true, finalMessage, sessionId }
    if (failure) return { ok: false, finalMessage, sessionId, costUsd, error: classifyAgentFailure('claude', o.model, failure, logFile) }
    return { ok: true, finalMessage, sessionId, costUsd }
  }
}
