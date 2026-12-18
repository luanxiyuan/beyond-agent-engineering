import { useCallback, useEffect, useState } from 'react'
import type { AskThread } from '@shared/types'
import { api } from './api'
import { errorText } from './lib/format'
import { upsertThread } from './lib/ask'

/** The conversations about the output of one attempt, kept up to date while answers are written. */
export function useAsk(taskId: string, attemptDir: string | undefined) {
  const [threads, setThreads] = useState<AskThread[]>([])

  useEffect(() => {
    setThreads([])
    if (!attemptDir) return
    let alive = true
    const off = api.onAskUpdate((t, d, thread) => {
      if (alive && t === taskId && d === attemptDir) setThreads((prev) => upsertThread(prev, thread))
    })
    api
      .askList(taskId, attemptDir)
      .then((list) => alive && setThreads((prev) => list.reduce(upsertThread, prev)))
      .catch(() => undefined) // the conversations are an extra; a failure here must not get in the way of the output
    return () => {
      alive = false
      off()
    }
  }, [taskId, attemptDir])

  /** Sends a question. Rejects with a readable message. */
  const send = useCallback(
    async (input: { threadId?: string; question: string; quote?: string }): Promise<AskThread> => {
      if (!attemptDir) throw new Error('This attempt has no output to ask about yet.')
      try {
        const thread = await api.askSend(taskId, attemptDir, input)
        setThreads((prev) => upsertThread(prev, thread))
        return thread
      } catch (e) {
        throw new Error(errorText(e))
      }
    },
    [taskId, attemptDir]
  )
  const stop = useCallback((threadId: string) => (attemptDir ? api.askStop(taskId, attemptDir, threadId) : Promise.resolve()), [taskId, attemptDir])
  const remove = useCallback(
    async (threadId: string) => {
      if (!attemptDir) return
      await api.askDelete(taskId, attemptDir, threadId)
      setThreads((prev) => prev.filter((t) => t.id !== threadId))
    },
    [taskId, attemptDir]
  )
  return { threads, send, stop, remove }
}
export type AskApi = ReturnType<typeof useAsk>
