// Questions about the output of an attempt. The agent only answers: it is told not to change anything, it runs in the
// read-only mode of its adapter, requests to write are refused, and the repos are compared before and after as a last check.
// A conversation is stored next to the attempt (qa.json), so it is kept with the task and can be read at any time.
import { createHash } from 'node:crypto'
import { promises as fs } from 'node:fs'
import { join } from 'node:path'
import type { AgentEvent, AskMessage, AskThread, PermissionRequest, UserError } from '@shared/types'
import type { AdapterRegistry, AgentResult } from './agents/types'
import { agentExited } from './errors'
import { changedAcross, snapshotAll } from './git'
import type { RunManager } from './manager'
import { StoreError } from './store'
import { ensureDir, nowIso, readJson, uid, writeJson } from './util'

/** Longest question and quoted passage that are accepted. */
export const MAX_QUESTION = 4000
export const MAX_QUOTE = 2000
/** The output is put into the prompt whole up to this size. */
export const MAX_OUTPUT_CHARS = 60_000
/** Answers that are written at the same time, over all tasks. */
export const MAX_LIVE = 3
/** How much of the earlier conversation is repeated in a follow-up. */
const MAX_HISTORY_CHARS = 12_000

interface QaFile {
  version: 1
  threads: AskThread[]
}

interface Live {
  abort: AbortController
  attemptDir: string
  taskId: string
  /** The conversation was deleted while it was being answered. */
  removed?: boolean
}

const fingerprint = (text: string) => createHash('sha1').update(text).digest('hex').slice(0, 12)

/** Tools that write. They are refused; everything else (reading, running commands to look at things) is allowed. */
export const WRITE_TOOL = /^(write|edit|multiedit|notebookedit|delete|move)$/i

/** Common English words that are not words of the other languages that use plain letters (as far as a short question goes). */
const ENGLISH_WORDS = new Set(['the', 'this', 'that', 'these', 'those', 'what', 'why', 'how', 'when', 'where', 'which', 'who', 'is', 'are', 'was', 'were', 'does', 'did', 'can', 'could', 'should', 'would', 'and', 'or', 'of', 'to', 'for', 'with', 'from', 'into', 'it', 'be', 'you', 'your', 'me', 'my', 'not', 'there', 'about', 'explain', 'summarize', 'summarise'])

/**
 * The language a question is written in, when that is clear from its letters: "English" (plain letters and English words), "Chinese",
 * "Japanese" or "Korean". Undefined when it cannot be told (for example accented letters, which many languages use).
 * Names inside a question (a Chinese word in an English sentence) do not change the answer, since the main script wins.
 */
export function questionLanguage(text: string): string | undefined {
  const count = (re: RegExp) => (text.match(re) ?? []).length
  const latin = count(/[A-Za-z]/g)
  const kana = count(/[\u3040-\u30ff]/g)
  const hangul = count(/[\uac00-\ud7af\u1100-\u11ff]/g)
  const han = count(/[\u3400-\u4dbf\u4e00-\u9fff]/g)
  const cjk = kana + hangul + han
  // A Chinese or Japanese sentence has far fewer characters than the same sentence in English.
  if (cjk > 0 && cjk * 4 >= latin) return kana > 0 ? 'Japanese' : hangul > han ? 'Korean' : 'Chinese'
  const otherLetters = count(/\p{L}/gu) - latin - cjk // accented letters, Cyrillic, Arabic...
  if (latin > 0 && otherLetters === 0) {
    // Plain letters are also how French or Spanish are sometimes typed without accents, so it takes English words to say "English".
    const words = text.toLowerCase().match(/[a-z']+/g) ?? []
    const hits = words.filter((w) => ENGLISH_WORDS.has(w)).length
    if (hits > 0 && hits / words.length >= 0.2) return 'English'
  }
  return undefined
}

export interface AskPromptInput {
  stepName: string
  repos: { name: string; path: string }[]
  outputText: string
  quote?: string
  history: { question: string; answer: string }[]
  question: string
}

/** The text sent to the agent. The first line is what the fake agent of the end-to-end tests recognises. */
export function buildAskPrompt(i: AskPromptInput): string {
  const truncated = i.outputText.length > MAX_OUTPUT_CHARS
  const output = truncated ? i.outputText.slice(0, MAX_OUTPUT_CHARS) : i.outputText
  const parts: string[] = [
    `You are answering a question about the output of one step ("${i.stepName}") of an automated delivery workflow. ` +
      'A person is reading that output to understand it before deciding what to do next, for example whether to run the step again.',
    [
      '## Rules',
      '- Only answer. Do not modify, create, delete or move any file, in any way. You may read files and run commands to look at things (for example cat, grep, git log, git show); nothing you do may change a file or the state of a repository.',
      '- Keep the answer short: start with the conclusion or the key point, then give only the explanation that is needed.',
      '- Write the answer in the language the Question section is written in. That is not necessarily the language of the output, of the repositories or of any other instruction.',
      '- When the answer needs code, a command or a list, give it in full. Do not cut it to fit a length.',
      '- If the output and the repositories do not tell you, say so. Do not guess.'
    ].join('\n'),
    '## Repositories\n' + i.repos.map((r, k) => `- ${r.name}${k === 0 ? ' (you start here)' : ''}: ${r.path}`).join('\n'),
    `## The output of the step\n<<<OUTPUT\n${output}\n${truncated ? `[The output continues; it was cut after ${MAX_OUTPUT_CHARS} characters.]\n` : ''}OUTPUT>>>`
  ]
  if (i.history.length) {
    let used = 0
    const kept: string[] = []
    // The newest exchanges matter most, so older ones are the first to go.
    for (const h of [...i.history].reverse()) {
      const block = `Question: ${h.question}\nAnswer: ${h.answer}`
      if (used + block.length > MAX_HISTORY_CHARS && kept.length) break
      kept.unshift(block.length > MAX_HISTORY_CHARS ? block.slice(0, MAX_HISTORY_CHARS) : block)
      used += block.length
    }
    parts.push('## The conversation so far\n' + kept.join('\n\n'))
  }
  if (i.quote?.trim()) parts.push('## The passage the person selected\n' + i.quote.trim().split('\n').map((l) => `> ${l}`).join('\n'))
  // The language is named right at the question, the last thing the agent reads, so that nothing earlier can pull the answer into another language.
  const language = questionLanguage(i.question)
  parts.push(`## Question (answer in ${language ?? 'the language of this question'})\n${i.question.trim()}`)
  return parts.join('\n\n')
}

export class AskService {
  private live = new Map<string, Live & { thread: AskThread }>()
  private locks = new Map<string, Promise<unknown>>()

  constructor(
    private manager: RunManager,
    private adapters: AdapterRegistry,
    private onUpdate: (taskId: string, attemptDir: string, thread: AskThread) => void
  ) {}

  private file = (attemptDir: string) => join(attemptDir, 'qa.json')

  /** Reads the file, lets `fn` change it, and writes it back; changes to one file happen one after the other. */
  private update<T>(attemptDir: string, fn: (qa: QaFile) => T): Promise<T> {
    const file = this.file(attemptDir)
    const next = (this.locks.get(file) ?? Promise.resolve()).then(async () => {
      const qa = (await readJson<QaFile>(file)) ?? { version: 1, threads: [] }
      const result = fn(qa)
      await ensureDir(attemptDir)
      await writeJson(file, qa)
      return result
    })
    const settled = next.then(() => undefined, () => undefined)
    this.locks.set(file, settled)
    void settled.then(() => this.locks.get(file) === settled && this.locks.delete(file))
    return next
  }

  private async outputOf(ctx: Awaited<ReturnType<RunManager['findAttempt']>>): Promise<string> {
    const a = ctx.attempt
    const path = a.edited && a.approvedPath ? a.approvedPath : a.outputPath
    if (!path) throw new StoreError('This attempt has no output to ask about yet.')
    try {
      return await fs.readFile(path, 'utf8')
    } catch {
      throw new StoreError('The output of this attempt can no longer be read. Its folder may have been moved or deleted.')
    }
  }

  async list(taskId: string, attemptDir: string): Promise<AskThread[]> {
    const ctx = await this.manager.findAttempt(taskId, attemptDir)
    const qa = await readJson<QaFile>(this.file(ctx.attempt.dir))
    if (!qa?.threads.length) return []
    const hash = await this.outputOf(ctx).then(fingerprint, () => undefined)
    return qa.threads.map((t) => {
      const live = this.live.get(t.id)?.thread
      if (live) return { ...structuredClone(live), outputChanged: hash !== undefined && live.outputHash !== hash }
      // An answer that was being written when the app closed will not be finished.
      const messages = t.messages.map((m) => (m.status === 'streaming' ? { ...m, status: 'stopped' as const } : m))
      return { ...t, messages, outputChanged: hash !== undefined && t.outputHash !== hash }
    })
  }

  /** Starts an answer. Returns the conversation at once; the answer is written in the background. */
  async send(taskId: string, attemptDir: string, input: { threadId?: string; question: string; quote?: string }): Promise<AskThread> {
    const question = input.question.trim()
    if (!question) throw new StoreError('Type a question first.')
    if (question.length > MAX_QUESTION) throw new StoreError(`The question is too long (more than ${MAX_QUESTION} characters). Shorten it.`)
    const quote = input.quote?.trim() ? input.quote.trim().slice(0, MAX_QUOTE) : undefined

    const ctx = await this.manager.findAttempt(taskId, attemptDir)
    const dir = ctx.attempt.dir
    const outputText = await this.outputOf(ctx)
    if (input.threadId && this.live.has(input.threadId)) throw new StoreError('The last question is still being answered. Wait for it, or stop it first.')
    if (this.live.size >= MAX_LIVE) throw new StoreError('Several answers are being written already. Wait for one to finish, or stop one.')

    const user: AskMessage = { id: uid(), role: 'user', text: question, at: nowIso() }
    const answer: AskMessage = { id: uid(), role: 'assistant', text: '', at: nowIso(), status: 'streaming' }
    const hash = fingerprint(outputText)
    const { thread, history } = await this.update(dir, (qa) => {
      let t = input.threadId ? qa.threads.find((x) => x.id === input.threadId) : undefined
      if (input.threadId && !t) throw new StoreError('That conversation no longer exists.')
      const history: { question: string; answer: string }[] = []
      if (t) {
        for (let i = 0; i + 1 < t.messages.length; i += 2) {
          const q = t.messages[i]
          const a = t.messages[i + 1]
          if (q?.role === 'user' && a?.role === 'assistant' && a.text.trim()) history.push({ question: q.text, answer: a.text })
        }
        // An unfinished answer from an earlier session is not shown any more once a new question follows it.
        t.messages = t.messages.map((m) => (m.status === 'streaming' ? { ...m, status: 'stopped' as const } : m))
        t.messages.push(user, answer)
        t.updatedAt = nowIso()
      } else {
        t = { id: uid(), createdAt: nowIso(), updatedAt: nowIso(), quote, agent: ctx.attempt.agent, outputHash: hash, messages: [user, answer] }
        qa.threads.push(t)
      }
      return { thread: structuredClone(t), history }
    })

    const abort = new AbortController()
    const live = { abort, attemptDir: dir, taskId, thread }
    this.live.set(thread.id, live)
    this.emit(live)
    void this.answer(live, ctx, { outputText, history, question, quote: thread.quote ?? quote }).catch(() => undefined)
    return structuredClone(thread)
  }

  private emit(live: Live & { thread: AskThread }) {
    this.onUpdate(live.taskId, live.attemptDir, structuredClone(live.thread))
  }

  private async answer(
    live: Live & { thread: AskThread },
    ctx: Awaited<ReturnType<RunManager['findAttempt']>>,
    q: { outputText: string; history: { question: string; answer: string }[]; question: string; quote?: string }
  ) {
    const { project, node, attempt } = ctx
    const msg = live.thread.messages[live.thread.messages.length - 1]
    const adapter = this.adapters(attempt.agent)
    const prompt = buildAskPrompt({ stepName: node.name, repos: project.repos, outputText: q.outputText, quote: q.quote, history: q.history, question: q.question })
    const logDir = join(attempt.dir, 'ask', live.thread.id)
    await ensureDir(logDir).catch(() => undefined)

    // Another step may be writing to the repos right now, so the comparison is only meaningful while nothing else runs.
    const quiet = async () => (await this.manager.getRun(live.taskId))?.status !== 'running'
    const before = (await quiet()) ? await snapshotAll(project.repos).catch(() => undefined) : undefined

    const host = {
      askQuestions: async () => ({}),
      askPermission: async (r: PermissionRequest) => !WRITE_TOOL.test(r.tool)
    }
    let lastText = ''
    let cost = 0
    const onEvent = (e: AgentEvent) => {
      if (e.type === 'text' && e.text.trim()) {
        lastText = e.text.trim()
        msg.text = lastText
        msg.activity = undefined
      } else if (e.type === 'tool_call') msg.activity = e.summary
      else if (e.type === 'usage' && e.costUsd !== undefined) cost += e.costUsd
      else return
      this.emit(live)
    }

    const aborted = new Promise<AgentResult>((resolve) => {
      if (live.abort.signal.aborted) resolve({ ok: false, aborted: true, finalMessage: '' })
      live.abort.signal.addEventListener('abort', () => resolve({ ok: false, aborted: true, finalMessage: '' }), { once: true })
    })
    let result: AgentResult
    try {
      result = await Promise.race([
        adapter.run({
          cwd: project.repos[0].path,
          prompt,
          model: attempt.model,
          permissions: 'read_only',
          writableDirs: [],
          extraDirs: project.repos.slice(1).map((r) => r.path),
          host,
          signal: live.abort.signal,
          logDir,
          onEvent
        }),
        aborted
      ])
    } catch (e) {
      result = { ok: false, finalMessage: '', error: agentExited(attempt.agent, String((e as Error)?.stack ?? e), join(logDir, 'agent.log')) }
    }
    // Stopping answers at once; the adapter is told to stop through the signal and may take a moment to wind down.
    if (live.abort.signal.aborted) result = { ok: false, aborted: true, finalMessage: '' }

    msg.activity = undefined
    msg.costUsd = (result.costUsd ?? cost) || undefined
    if (result.aborted) {
      msg.status = 'stopped'
    } else if (!result.ok) {
      msg.status = 'error'
      msg.error = describe(result.error)
    } else {
      const text = result.finalMessage.trim() || lastText
      if (text) {
        msg.text = text
        msg.status = 'done'
      } else {
        msg.status = 'error'
        msg.error = 'The agent finished without an answer. Ask again.'
      }
    }
    if (before && (await quiet())) {
      const after = await snapshotAll(project.repos).catch(() => undefined)
      const changed = after ? changedAcross(before, after, project.repos) : []
      if (changed.length) msg.changedFiles = changed
    }

    const final = structuredClone(live.thread)
    this.live.delete(live.thread.id)
    if (live.removed) return
    await this.update(live.attemptDir, (qa) => {
      const t = qa.threads.find((x) => x.id === final.id)
      if (t) Object.assign(t, final)
    }).catch(() => undefined)
    this.onUpdate(live.taskId, live.attemptDir, final)
  }

  async stop(taskId: string, attemptDir: string, threadId: string): Promise<void> {
    await this.manager.findAttempt(taskId, attemptDir)
    this.live.get(threadId)?.abort.abort()
  }

  async remove(taskId: string, attemptDir: string, threadId: string): Promise<void> {
    const ctx = await this.manager.findAttempt(taskId, attemptDir)
    const live = this.live.get(threadId)
    if (live) live.removed = true
    live?.abort.abort()
    await this.update(ctx.attempt.dir, (qa) => {
      qa.threads = qa.threads.filter((t) => t.id !== threadId)
    })
  }

  /** The app is closing, or a task was stopped: nothing may keep running. */
  stopAll(taskId?: string): void {
    for (const l of this.live.values()) if (!taskId || l.taskId === taskId) l.abort.abort()
  }
}

function describe(e: UserError | undefined): string {
  if (!e) return 'The agent reported a failure.'
  return [e.title, e.reason, e.fix].filter(Boolean).join(' ')
}
