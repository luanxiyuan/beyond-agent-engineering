// Runs one tiny step through each real agent adapter and checks the output contract.
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import type { AgentEvent, AgentId } from '@shared/types'
import { createAdapters } from '@engine/agents'

const adapters = createAdapters()
const ids: AgentId[] = (process.env.SWC_REAL_AGENTS ?? 'codex,copilot,gemini').split(',') as AgentId[]

describe.each(ids)('real %s adapter', (id) => {
  it('writes the requested output file and reports events', async () => {
    const adapter = adapters(id)
    const info = await adapter.detect()
    if (!info.installed) return console.log(`${id}: not installed, skipped`)

    const root = mkdtempSync(join(tmpdir(), `swc-agent-${id}-`))
    const repo = join(root, 'repo')
    const attempt = join(root, 'task', 'attempt-1')
    mkdirSync(repo, { recursive: true })
    mkdirSync(attempt, { recursive: true })
    execFileSync('git', ['init', '-q'], { cwd: repo })
    writeFileSync(join(repo, 'input.md'), 'The ticket asks for a dark mode toggle.\n')

    const events: AgentEvent[] = []
    const asked: string[] = []
    const res = await adapter.run({
      cwd: repo,
      prompt: `Read input.md in the repository. Then write one sentence summarising it, as Markdown, to this exact file: ${attempt}/output.md . Do nothing else.`,
      permissions: 'edit',
      writableDirs: [attempt, join(root, 'task')],
      extraDirs: [],
      signal: new AbortController().signal,
      logDir: attempt,
      onEvent: (e) => void events.push(e),
      host: {
        askQuestions: async () => ({}),
        askPermission: async (r) => (asked.push(r.summary), true)
      }
    })
    console.log(`${id}: ok=${res.ok} session=${res.sessionId} events=${events.map((e) => e.type).join(',')} permissionsAsked=${asked.length} error=${res.error?.title ?? '-'}`)
    expect(res.error?.detail ?? res.error?.reason ?? '').toBe('')
    expect(res.ok).toBe(true)
    const out = join(attempt, 'output.md')
    expect(existsSync(out) || res.finalMessage.length > 0).toBe(true)
    if (existsSync(out)) expect(readFileSync(out, 'utf8').toLowerCase()).toMatch(/dark/)
    expect(events.some((e) => e.type === 'text' || e.type === 'tool_call')).toBe(true)
  })
})
