// Tiny publish / subscribe for short messages shown as toasts. No DOM, no React.

export type Tone = 'info' | 'ok' | 'error'
export interface Notice {
  id: number
  text: string
  tone: Tone
}

type Listener = (n: Notice) => void
const listeners = new Set<Listener>()
let next = 1

export function notify(text: string, tone: Tone = 'info'): void {
  const n: Notice = { id: next++, text, tone }
  for (const l of listeners) l(n)
}

export function subscribeNotices(l: Listener): () => void {
  listeners.add(l)
  return () => {
    listeners.delete(l)
  }
}
