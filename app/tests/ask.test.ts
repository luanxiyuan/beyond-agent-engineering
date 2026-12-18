// Questions about the output of an attempt: the agent only answers, the conversation is kept, the answer can be stopped.
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { beforeEach, describe, expect, it } from 'vitest'
import type { AskThread } from '@shared/types'
import { AskService, MAX_LIVE, buildAskPrompt, questionLanguage } from '@engine/ask'
import { type Env, makeEnv, node, sleep, until, workflow } from './helpers'

let env: Env
beforeEach(async () => {
  env = await makeEnv()
})

/** A finished task whose first step wrote an output. Returns what is needed to ask about it. */
async function finished(output = '# Design\n\nUse a queue.\n') {
  await env.save(workflow(node('design')))
  env.agents.claude.behave = (o) => void writeFileSync(join(o.logDir, 'output.md'), output)
  const task = await env.newTask('T-ask')
  await env.manager.startRun(task.id)
  const run = await env.waitStatus(task.id, 'done')
  const attempt = run.steps[0].attempts[0]
  // from now on the agent answers questions
  env.agents.claude.behave = () => ({ finalMessage: 'It uses a queue.' })
  return { task, attempt, dir: attempt.dir }
}

const answered = (id: string) => until(() => env.askUpdates.filter((t) => t.id === id).at(-1)?.messages.at(-1)?.status !== 'streaming' && env.askUpdates.filter((t) => t.id === id).at(-1), 'the answer')

describe('asking about an output', () => {
  it('answers in a new conversation that is kept next to the attempt', async () => {
    const { task, dir } = await finished()
    const started = await env.ask.send(task.id, dir, { question: 'Why a queue?', quote: 'Use a queue.' })
    expect(started.messages.map((m) => [m.role, m.status])).toEqual([['user', undefined], ['assistant', 'streaming']])
    const done = await answered(started.id)
    expect(done.messages.at(-1)).toMatchObject({ role: 'assistant', status: 'done', text: 'It uses a queue.' })
    expect(done.quote).toBe('Use a queue.')

    // it is on disk, and a new service (the app was restarted) reads it back
    expect(existsSync(join(dir, 'qa.json'))).toBe(true)
    const fresh = new AskService(env.manager, (id) => env.agents[id], () => undefined)
    const [read] = await fresh.list(task.id, dir)
    expect(read.messages.map((m) => m.text)).toEqual(['Why a queue?', 'It uses a queue.'])
  })

  it('asks the agent of the attempt to only read: read-only, nothing writable, no session to resume', async () => {
    const { task, dir } = await finished()
    const t = await env.ask.send(task.id, dir, { question: 'What is this?' })
    await answered(t.id)
    const call = env.agents.claude.calls.at(-1)!
    expect(call).toMatchObject({ permissions: 'read_only', writableDirs: [], cwd: env.project.repos[0].path })
    expect(call.resumeSessionId).toBeUndefined()
    expect(call.logDir).not.toBe(dir)
    expect(call.prompt).toContain('Use a queue.') // the output is in the prompt
    expect(call.prompt).toContain('Do not modify, create, delete or move any file')
    expect(call.prompt.endsWith('## Question (answer in English)\nWhat is this?')).toBe(true)
  })

  it('writes are refused, commands and reads are allowed, and the agent cannot ask the person anything', async () => {
    const { task, dir } = await finished()
    const seen: Record<string, boolean> = {}
    env.agents.claude.behave = async (o) => {
      for (const tool of ['Write', 'Edit', 'edit', 'delete', 'Bash', 'execute', 'Read', 'fetch']) seen[tool] = await o.host.askPermission({ tool, summary: tool })
      expect(await o.host.askQuestions([{ key: 'k', question: 'q?' }])).toEqual({})
      return { finalMessage: 'ok' }
    }
    await answered((await env.ask.send(task.id, dir, { question: 'x' })).id)
    expect(seen).toEqual({ Write: false, Edit: false, edit: false, delete: false, Bash: true, execute: true, Read: true, fetch: true })
  })

  it('a follow-up repeats the conversation so far and the output', async () => {
    const { task, dir } = await finished()
    const first = await env.ask.send(task.id, dir, { question: 'First?' })
    await answered(first.id)
    env.agents.claude.behave = () => ({ finalMessage: 'Second answer.' })
    const again = await env.ask.send(task.id, dir, { threadId: first.id, question: 'And then?' })
    expect(again.messages).toHaveLength(4)
    await until(() => env.askUpdates.filter((t) => t.id === first.id).at(-1)?.messages.at(-1)?.text === 'Second answer.', 'the second answer')
    const prompt = env.agents.claude.calls.at(-1)!.prompt
    expect(prompt).toContain('Question: First?')
    expect(prompt).toContain('Answer: It uses a queue.')
    expect(prompt).toContain('Use a queue.')
    expect(prompt.endsWith('## Question (answer in English)\nAnd then?')).toBe(true)
    expect(await env.ask.list(task.id, dir)).toHaveLength(1) // the same conversation
  })

  it('can be stopped at any time: it stops at once and keeps what was written', async () => {
    const { task, dir } = await finished()
    env.agents.claude.behave = async (o) => {
      o.onEvent({ type: 'text', text: 'Partial thought' })
      await sleep(3000)
      return { finalMessage: 'never shown' }
    }
    const t = await env.ask.send(task.id, dir, { question: 'slow one' })
    await until(() => env.askUpdates.some((u) => u.id === t.id && u.messages.at(-1)?.text === 'Partial thought'), 'the partial text')
    const at = Date.now()
    await env.ask.stop(task.id, dir, t.id)
    const done = await answered(t.id)
    expect(Date.now() - at).toBeLessThan(1500)
    expect(done.messages.at(-1)).toMatchObject({ status: 'stopped', text: 'Partial thought' })
    // the conversation is free for the next question
    env.agents.claude.behave = () => ({ finalMessage: 'Fine.' })
    await expect(env.ask.send(task.id, dir, { threadId: t.id, question: 'again' })).resolves.toBeDefined()
  })

  it('shows an agent failure on the answer, and a later question still works', async () => {
    const { task, dir } = await finished()
    env.agents.claude.behave = () => ({ ok: false, finalMessage: '', error: { title: 'Claude Code is not signed in', reason: 'No login.', fix: 'Sign in.' } })
    const t = await env.ask.send(task.id, dir, { question: 'x' })
    const done = await answered(t.id)
    expect(done.messages.at(-1)).toMatchObject({ status: 'error' })
    expect(done.messages.at(-1)!.error).toContain('not signed in')
    env.agents.claude.behave = () => ({ finalMessage: 'Back.' })
    const next = await env.ask.send(task.id, dir, { threadId: t.id, question: 'retry' })
    expect((await answered(next.id)).messages.at(-1)!.text).toBe('Back.')
  })

  it('warns when a file in a repo changed while the answer was written', async () => {
    const { task, dir } = await finished()
    env.agents.claude.behave = () => {
      writeFileSync(join(env.repo, 'oops.txt'), 'changed')
      return { finalMessage: 'Done.' }
    }
    const done = await answered((await env.ask.send(task.id, dir, { question: 'x' })).id)
    expect(done.messages.at(-1)!.changedFiles).toEqual(['oops.txt'])
  })

  it('does not warn when nothing changed', async () => {
    const { task, dir } = await finished()
    const done = await answered((await env.ask.send(task.id, dir, { question: 'x' })).id)
    expect(done.messages.at(-1)!.changedFiles).toBeUndefined()
  })

  it('refuses an empty question, a missing attempt and an attempt without output', async () => {
    const { task, dir } = await finished()
    await expect(env.ask.send(task.id, dir, { question: '   ' })).rejects.toThrow(/Type a question/)
    await expect(env.ask.send(task.id, join(dir, '..', 'nope'), { question: 'x' })).rejects.toThrow(/not found/)
    await expect(env.ask.send(task.id, '/etc', { question: 'x' })).rejects.toThrow(/not found/) // only attempt folders of the task are accepted
    await expect(env.ask.send(task.id, dir, { threadId: 'missing', question: 'x' })).rejects.toThrow(/no longer exists/)
  })

  it('does not take a second question into a conversation that is still being answered, and limits the answers at the same time', async () => {
    const { task, dir } = await finished()
    env.agents.claude.behave = async (o) => {
      await new Promise((r) => o.signal.addEventListener('abort', r))
      return {}
    }
    const first = await env.ask.send(task.id, dir, { question: 'one' })
    await expect(env.ask.send(task.id, dir, { threadId: first.id, question: 'two' })).rejects.toThrow(/still being answered/)
    const others: AskThread[] = []
    for (let i = 1; i < MAX_LIVE; i++) others.push(await env.ask.send(task.id, dir, { question: `q${i}` }))
    await expect(env.ask.send(task.id, dir, { question: 'too many' })).rejects.toThrow(/Several answers/)
    env.ask.stopAll()
    await Promise.all([first, ...others].map((t) => answered(t.id)))
  })

  it('an answer that was cut off by closing the app shows as stopped', async () => {
    const { task, dir } = await finished()
    const t = await env.ask.send(task.id, dir, { question: 'x' })
    await answered(t.id)
    const file = join(dir, 'qa.json')
    const qa = JSON.parse(readFileSync(file, 'utf8'))
    qa.threads[0].messages[1].status = 'streaming'
    writeFileSync(file, JSON.stringify(qa))
    const fresh = new AskService(env.manager, (id) => env.agents[id], () => undefined)
    expect((await fresh.list(task.id, dir))[0].messages[1].status).toBe('stopped')
  })

  it('tells that the output changed after the question was asked', async () => {
    const { task, attempt, dir } = await finished()
    const t = await env.ask.send(task.id, dir, { question: 'x' })
    await answered(t.id)
    expect((await env.ask.list(task.id, dir))[0].outputChanged).toBe(false)
    writeFileSync(attempt.outputPath!, '# Design\n\nUse a stack instead.\n')
    expect((await env.ask.list(task.id, dir))[0].outputChanged).toBe(true)
  })

  it('deleting a conversation removes it, also while it is being answered', async () => {
    const { task, dir } = await finished()
    const a = await env.ask.send(task.id, dir, { question: 'one' })
    await answered(a.id)
    env.agents.claude.behave = async (o) => {
      await new Promise((r) => o.signal.addEventListener('abort', r))
      return {}
    }
    const b = await env.ask.send(task.id, dir, { question: 'two' })
    await env.ask.remove(task.id, dir, b.id)
    await env.ask.remove(task.id, dir, a.id)
    await sleep(100)
    expect(await env.ask.list(task.id, dir)).toEqual([])
    const sent = env.askUpdates.filter((u) => u.id === b.id)
    expect(sent.at(-1)!.messages.at(-1)!.status).toBe('streaming') // nothing was announced after it was deleted
  })

  it('works for an attempt of an earlier run', async () => {
    const { task, dir } = await finished()
    await env.manager.rerunTask(task.id)
    await env.waitStatus(task.id, 'done')
    const past = (await env.manager.listRuns(task.id)).find((r) => !r.current)!
    const old = (await env.manager.getPastRun(task.id, past.id)).run.steps[0].attempts[0]
    expect(old.dir).not.toBe(dir)
    const t = await env.ask.send(task.id, old.dir, { question: 'What did it say?' })
    expect((await answered(t.id)).messages.at(-1)!.status).toBe('done')
    expect(existsSync(join(old.dir, 'qa.json'))).toBe(true)
  })
})

describe('the prompt', () => {
  const base = { stepName: 'Design', repos: [{ name: 'web', path: '/w' }, { name: 'api', path: '/a' }], outputText: 'OUT', history: [], question: 'Why?' }

  it('names the repos, the rules, the output and the question, and quotes a selected passage', () => {
    const p = buildAskPrompt({ ...base, quote: 'line one\nline two' })
    expect(p).toContain('- web (you start here): /w')
    expect(p).toContain('- api: /a')
    expect(p).toContain('<<<OUTPUT\nOUT\nOUTPUT>>>')
    expect(p).toContain('> line one\n> line two')
    expect(p).toContain('give it in full')
    expect(p.endsWith('## Question (answer in English)\nWhy?')).toBe(true)
  })

  it('cuts a very long output and says so, and drops the oldest exchanges first when the history is long', () => {
    const long = buildAskPrompt({ ...base, outputText: 'x'.repeat(70_000) })
    expect(long).toContain('it was cut after 60000 characters')
    const history = Array.from({ length: 30 }, (_, i) => ({ question: `Q${i}`, answer: 'a'.repeat(1000) }))
    const p = buildAskPrompt({ ...base, history })
    expect(p).toContain('Question: Q29')
    expect(p).not.toContain('Question: Q0\n')
  })
})

describe('the language of the answer', () => {
  it('is named from the letters of the question', () => {
    expect(questionLanguage('summarize these test case into the what QA team can understand')).toBe('English')
    expect(questionLanguage('为什么这样设计?')).toBe('Chinese')
    expect(questionLanguage('これはなぜですか')).toBe('Japanese')
    expect(questionLanguage('왜 이렇게 했나요')).toBe('Korean')
  })
  it('follows the main script when a question mixes them', () => {
    expect(questionLanguage('What does the 开关 flag do when it is off and the app starts?')).toBe('English')
    expect(questionLanguage('这个 feature flag 默认是什么')).toBe('Chinese')
  })
  it('is left open when it cannot be told', () => {
    expect(questionLanguage('Pourquoi ce choix, à votre avis ?')).toBeUndefined()
    expect(questionLanguage('Por que se hizo asi esta parte')).toBeUndefined() // plain letters, but not English
    expect(questionLanguage('1234 ???')).toBeUndefined()
  })
  it('is stated at the question, the last part of the prompt, and in the rules', () => {
    const base = { stepName: 'S', repos: [{ name: 'r', path: '/r' }], outputText: '中文的输出内容 with some English', history: [], question: 'Why this?' }
    const p = buildAskPrompt(base)
    expect(p).toContain('Write the answer in the language the Question section is written in')
    expect(p.endsWith('## Question (answer in English)\nWhy this?')).toBe(true) // the Chinese output does not change that
    expect(buildAskPrompt({ ...base, question: '为什么?' }).endsWith('## Question (answer in Chinese)\n为什么?')).toBe(true)
    expect(buildAskPrompt({ ...base, question: 'Pourquoi ce choix ?' }).endsWith('## Question (answer in the language of this question)\nPourquoi ce choix ?')).toBe(true)
  })
})
