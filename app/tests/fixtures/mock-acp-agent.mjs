// A tiny ACP agent for tests. Speaks newline-delimited JSON-RPC on stdio.
import { createInterface } from 'node:readline'
import { writeFileSync } from 'node:fs'
const send = (m) => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...m }) + '\n')
let nextId = 1000
const waiting = new Map()
const request = (method, params) => new Promise((res) => { const id = nextId++; waiting.set(id, res); send({ id, method, params }) })
let authed = !process.env.MOCK_NEEDS_AUTH
let cancelled = false
let activeSessionId = 'mock-session-1'
createInterface({ input: process.stdin }).on('line', async (line) => {
  const m = JSON.parse(line)
  if (m.method === undefined && waiting.has(m.id)) return waiting.get(m.id)(m.result)
  switch (m.method) {
    case 'initialize':
      return send({
        id: m.id,
        result: {
          protocolVersion: 1,
          agentCapabilities: {
            loadSession: false,
            ...(process.env.MOCK_SUPPORTS_RESUME ? { sessionCapabilities: { resume: {} } } : {})
          },
          authMethods: [{ id: 'copilot-login', name: 'Login' }, { id: 'oauth-personal', name: 'Browser' }]
        }
      })
    case 'authenticate':
      if (m.params.methodId !== 'copilot-login') return send({ id: m.id, error: { code: -32000, message: 'wrong method' } })
      authed = true
      return send({ id: m.id, result: {} })
    case 'session/new':
      if (!authed) return send({ id: m.id, error: { code: -32000, message: 'Authentication required' } })
      activeSessionId = 'mock-session-1'
      return send({ id: m.id, result: { sessionId: activeSessionId } })
    case 'session/resume':
      activeSessionId = m.params.sessionId
      return send({ id: m.id, result: { configOptions: {} } })
    case 'session/cancel':
      cancelled = true
      return
    case 'session/prompt': {
      const text = m.params.prompt[0].text
      const file = /exact file: (\S+)/.exec(text)?.[1]
      const upd = (u) => send({ method: 'session/update', params: { sessionId: activeSessionId, update: u } })
      upd({ sessionUpdate: 'agent_thought_chunk', content: { type: 'text', text: 'thinking about it' } })
      upd({ sessionUpdate: 'tool_call', toolCallId: 't1', title: 'Edit output', kind: 'edit', status: 'pending', locations: [{ path: file }] })
      if (process.env.MOCK_SLOW) { await new Promise((r) => { const t = setInterval(() => { if (cancelled) { clearInterval(t); r() } }, 20) }); return send({ id: m.id, result: { stopReason: 'cancelled' } }) }
      const perm = await request('session/request_permission', {
        sessionId: activeSessionId,
        toolCall: { toolCallId: 't2', title: 'Run: git status', kind: 'execute', rawInput: { command: 'git status' } },
        options: [{ optionId: 'allow', name: 'Allow', kind: 'allow_once' }, { optionId: 'deny', name: 'Deny', kind: 'reject_once' }]
      })
      const allowed = perm.outcome.outcome === 'selected' && perm.outcome.optionId === 'allow'
      if (file) writeFileSync(file, `# Mock output\nexecute allowed: ${allowed}\n`)
      upd({ sessionUpdate: 'tool_call_update', toolCallId: 't1', status: 'completed' })
      upd({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'All ' } })
      upd({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'done.' } })
      return send({ id: m.id, result: { stopReason: 'end_turn' } })
    }
  }
})
