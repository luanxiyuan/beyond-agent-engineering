// Questions about an output: the small pure parts (kept apart from the components so they can be tested).
import type { AskMessage, AskThread } from '@shared/types'

/** Most characters of a selected passage that are kept. */
export const MAX_QUOTE = 2000

/** The selected text as a quote: trimmed, and cut when it is very long. Empty when there is nothing to quote. */
export function quoteOf(selected: string): string {
  const text = selected.replace(/\r\n/g, '\n').trim()
  return text.length > MAX_QUOTE ? text.slice(0, MAX_QUOTE) : text
}

const last = (t: AskThread): AskMessage | undefined => t.messages[t.messages.length - 1]

/** True while the last answer of the conversation is being written. */
export const isAnswering = (t: AskThread | undefined): boolean => (t ? last(t)?.status === 'streaming' : false)

/** A conversation's name in a list: its first question, on one line. */
export function threadTitle(t: AskThread, max = 48): string {
  const first = t.messages.find((m) => m.role === 'user')?.text.replace(/\s+/g, ' ').trim() ?? 'Question'
  return first.length > max ? first.slice(0, max - 1) + '…' : first
}

/** How far a conversation has come: more messages, then a finished answer, then more text. Used so an older copy never replaces a newer one. */
function progress(t: AskThread): [number, number, number] {
  const m = last(t)
  return [t.messages.length, m && m.status !== 'streaming' ? 1 : 0, m?.text.length ?? 0]
}

const atLeast = (a: [number, number, number], b: [number, number, number]) => a[0] !== b[0] ? a[0] > b[0] : a[1] !== b[1] ? a[1] > b[1] : a[2] >= b[2]

/** Puts a conversation into the list, in place of its older copy. A copy that is older than the one in the list is ignored. */
export function upsertThread(list: AskThread[], incoming: AskThread): AskThread[] {
  const at = list.findIndex((t) => t.id === incoming.id)
  if (at < 0) return [...list, incoming].sort((a, b) => a.createdAt.localeCompare(b.createdAt))
  if (!atLeast(progress(incoming), progress(list[at]))) return list
  const next = list.slice()
  next[at] = incoming
  return next
}

/** What goes into the feedback of a redo from an answer. */
export function redoText(question: string, answer: string): string {
  return `About "${question.replace(/\s+/g, ' ').trim().slice(0, 120)}": ${answer.trim()}`
}

/** Starting points for a question, depending on whether a passage is selected. */
export function suggestions(hasQuote: boolean): string[] {
  return hasQuote
    ? ['Explain this in simple words.', 'Why is it written this way?', 'What could go wrong here?']
    : ['Summarize the key points.', 'What are the risks or open questions?', 'What should I check before moving on?']
}
