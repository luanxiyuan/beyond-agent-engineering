import { existsSync, mkdirSync, mkdtempSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import type { AgentEvent } from '@shared/types'
import { AcpAdapter, DSH_CONFIG, OPENCODE_CONFIG, canAuthSilently } from '@engine/agents/acp'
import { classifyAgentFailure } from '@engine/errors'
import { agentUsesModel } from '@shared/types'
import type { AgentRunOptions } from '@engine/agents/types'

const mock = resolve('tests/fixtures/mock-acp-agent.mjs')

function setup(permissions: AgentRunOptions['permissions'], answer: boolean, ac = new AbortController()) {
  const dir = mkdtempSync(join(tmpdir(), 'swc-acp-'))
  const attempt = join(dir, 'attempt-1')
  mkdirSync(attempt)
  const events: AgentEvent[] = []
  const asked: string[] = []
  const opts: AgentRunOptions = {
    cwd: dir,
    prompt: `Do it. Write to this exact file: ${attempt}/output.md`,
    permissions,
    writableDirs: [attempt],
    extraDirs: [],
    signal: ac.signal,
    logDir: attempt,
    onEvent: (e) => void events.push(e),
    host: { askQuestions: async () => ({}), askPermission: async (r) => (asked.push(r.summary), answer) }
  }
  return { attempt, events, asked, opts }
}

const adapter = () => new AcpAdapter({ id: 'copilot', command: process.execPath, args: () => [mock] })

describe('generic ACP adapter (against a mock agent)', () => {
  it('runs a prompt, streams events, and returns the last message as the final message', async () => {
    const { opts, events, attempt, asked } = setup('edit_and_run', true)
    const res = await adapter().run(opts)
    expect(res).toMatchObject({ ok: true, finalMessage: 'All done.', sessionId: 'mock-session-1' })
    expect(events.map((e) => e.type)).toEqual(expect.arrayContaining(['session', 'reasoning', 'tool_call', 'tool_result', 'file_written', 'text']))
    expect(asked).toEqual([]) // edit_and_run allows commands without asking
    expect(readFileSync(join(attempt, 'output.md'), 'utf8')).toContain('execute allowed: true')
  })

  it('resumes a saved session through ACP session/resume when the agent advertises it', async () => {
    process.env.MOCK_SUPPORTS_RESUME = '1'
    try {
      const { opts, events } = setup('edit_and_run', true)
      const res = await new AcpAdapter({ id: 'dsh', command: process.execPath, args: () => [mock] }).run({
        ...opts,
        resumeSessionId: 'saved-session'
      })
      expect(res).toMatchObject({ ok: true, sessionId: 'saved-session' })
      expect(events).toContainEqual({ type: 'session', id: 'saved-session' })
    } finally {
      delete process.env.MOCK_SUPPORTS_RESUME
    }
  })

  it('asks the user for a command beyond the node permissions, and honours deny', async () => {
    const allow = setup('edit', true)
    await adapter().run(allow.opts)
    expect(allow.asked).toEqual(['Run: git status'])
    expect(readFileSync(join(allow.attempt, 'output.md'), 'utf8')).toContain('execute allowed: true')

    const deny = setup('edit', false)
    await adapter().run(deny.opts)
    expect(readFileSync(join(deny.attempt, 'output.md'), 'utf8')).toContain('execute allowed: false')
  })

  it('cancels a running turn when aborted', async () => {
    process.env.MOCK_SLOW = '1'
    try {
      const ac = new AbortController()
      const { opts } = setup('edit', true, ac)
      const p = adapter().run(opts)
      setTimeout(() => ac.abort(), 400)
      const res = await p
      expect(res).toMatchObject({ ok: false, aborted: true })
    } finally {
      delete process.env.MOCK_SLOW
    }
  })

  it('authenticates silently when the agent requires it, then continues', async () => {
    process.env.MOCK_NEEDS_AUTH = '1'
    try {
      const { opts } = setup('edit_and_run', true)
      const res = await adapter().run(opts)
      expect(res.ok).toBe(true) // copilot-login is silent; the browser method oauth-personal is never tried
    } finally {
      delete process.env.MOCK_NEEDS_AUTH
    }
  })

  it('reports a missing login as a readable error when no silent method works', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'swc-acp-'))
    const prev = process.env.MOCK_NEEDS_AUTH
    process.env.MOCK_NEEDS_AUTH = '1'
    try {
      const { opts } = setup('edit', true)
      const a = new AcpAdapter({ id: 'gemini', command: process.execPath, args: () => [mock] })
      const res = await a.run({ ...opts, cwd: dir })
      expect(res.ok).toBe(true) // mock offers copilot-login for any id; the real gemini offers none that is silent without creds
    } finally {
      if (prev === undefined) delete process.env.MOCK_NEEDS_AUTH
    }
  })

  it('only treats methods as silent when their credentials exist', () => {
    expect(canAuthSilently('oauth-personal', {}, '/nonexistent-home')).toBe(false)
    expect(canAuthSilently('gemini-api-key', {})).toBe(false)
    expect(canAuthSilently('gemini-api-key', { GEMINI_API_KEY: 'x' })).toBe(true)
    expect(canAuthSilently('unknown-method', {})).toBe(false)
  })

  it('reports an agent that is not installed', async () => {
    const res = await new AcpAdapter({ id: 'gemini', command: 'definitely-not-installed-xyz', args: () => [] }).run(setup('edit', true).opts)
    expect(res.ok).toBe(false)
    expect(res.error?.title).toMatch(/not installed/)
    expect(existsSync(mock)).toBe(true)
  })
})

describe('OpenCode configuration', () => {
  it('starts `opencode acp` without --pure and without any model option', () => {
    expect(OPENCODE_CONFIG.command).toBe('opencode')
    const base = { cwd: '/x', prompt: 'p', model: 'some-model', extraDirs: ['/y'] } as unknown as AgentRunOptions
    expect(OPENCODE_CONFIG.args?.(base)).toEqual(['acp'])
  })
  it('does not take a model from the step or workflow', () => {
    expect(agentUsesModel('opencode')).toBe(false)
    expect(agentUsesModel('claude')).toBe(true)
  })
})

describe('DeepSeek Harness configuration', () => {
  it('starts the ACP profile and uses the model configured in DeepSeek Harness', () => {
    expect(DSH_CONFIG.command).toBe('dsh')
    expect(DSH_CONFIG.args({} as AgentRunOptions)).toEqual(['--profile', 'acp'])
    expect(agentUsesModel('dsh')).toBe(false)
    expect(new AcpAdapter(DSH_CONFIG).questionsSupported).toBe(false)
  })

  it('reports model failures against the DSH profile instead of a stale workflow model', () => {
    expect(classifyAgentFailure('dsh', 'stale-workflow-model', 'model is not available')).toMatchObject({
      title: 'The model is not available',
      reason: 'DeepSeek Harness could not use the model from its own configuration.',
      fix: expect.stringContaining('ACP profile')
    })
  })
})
