// A scripted agent used only in tests. It lets the engine be tested without any real agent.
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { AgentId, AgentInfo } from '@shared/types'
import type { AgentAdapter, AgentResult, AgentRunOptions } from './types'

export type Behaviour = (o: AgentRunOptions, call: number) => Promise<Partial<AgentResult> | void> | Partial<AgentResult> | void

export class FakeAgent implements AgentAdapter {
  calls: AgentRunOptions[] = []
  constructor(
    public id: AgentId,
    public behave: Behaviour = () => undefined,
    public questionsSupported = true
  ) {}

  async detect(): Promise<AgentInfo> {
    return { id: this.id, label: this.id, installed: true, version: 'fake', questionsSupported: this.questionsSupported }
  }

  async run(o: AgentRunOptions): Promise<AgentResult> {
    this.calls.push(o)
    o.onEvent({ type: 'session', id: `fake-session-${this.calls.length}` })
    o.onEvent({ type: 'text', text: `working (call ${this.calls.length})` })
    const r = (await this.behave(o, this.calls.length)) ?? {}
    if (o.signal.aborted) return { ok: false, aborted: true, finalMessage: '' }
    return { ok: true, finalMessage: 'done', sessionId: `fake-session-${this.calls.length}`, ...r }
  }
}

/** Write the step's primary output where the prompt said. */
export const writeOut = (o: AgentRunOptions, text = '# Result\n\nDone.\n') => writeFileSync(join(o.logDir, 'output.md'), text)

export const writeVerdict = (o: AgentRunOptions, verdict: 'pass' | 'fail', issues: string[] = []) =>
  writeFileSync(join(o.logDir, 'verdict.json'), JSON.stringify({ verdict, issues }))

/**
 * Agents that behave deterministically, for end-to-end tests of the whole app (SWC_FAKE_AGENTS=1).
 * The first run of a step whose prompt mentions "design" asks a question. The first reviewer
 * verdict is "fail" and the second is "pass", which exercises the loop-back.
 */
export function createFakeAdapters(): (id: AgentId) => AgentAdapter {
  let verdicts = 0
  const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))
  const make = (id: AgentId) =>
    new FakeAgent(id, async (o, call) => {
      // A question about an output (see engine/ask.ts): a short answer that repeats the question. "slow" in it takes longer, so it can be stopped.
      if (/answering a question about the output/i.test(o.prompt)) {
        const question = o.prompt.split(/## Question[^\n]*\n/).pop()?.trim() ?? ''
        o.onEvent({ type: 'tool_call', id: 't1', name: 'Bash', summary: 'cat output.md' })
        for (let i = 0; i < (/slow/i.test(question) ? 40 : 2) && !o.signal.aborted; i++) await sleep(100)
        return { finalMessage: `**Short answer.** You asked: ${question}` }
      }
      if (/design/i.test(o.prompt) && call === 1) await o.host.askQuestions([{ key: 'scope', question: 'Which scope should the design cover?', options: [{ label: 'Small' }, { label: 'Large' }] }])
      await sleep(150)
      if (/verdict\.json/.test(o.prompt)) {
        verdicts++
        writeVerdict(o, verdicts === 1 ? 'fail' : 'pass', verdicts === 1 ? ['A null check is missing.'] : [])
      }
      writeOut(o, `# Result from ${id}\n\nStep finished (call ${call}).\n`)
    }, id === 'claude')
  const agents = new Map<AgentId, FakeAgent>()
  return (id) => {
    if (!agents.has(id)) agents.set(id, make(id))
    return agents.get(id)!
  }
}
