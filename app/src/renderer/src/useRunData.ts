import { useEffect, useState } from 'react'
import type { RunEvent, RunState } from '@shared/types'
import { api } from './api'
import { errorText } from './lib/format'
import { applyEvents, emptyStream, type StreamState } from './lib/runView'

/** Loads a task's run and keeps it live. Events are batched so a flood does not freeze the UI. */
export function useRunData(taskId: string) {
  const [run, setRun] = useState<RunState | null | undefined>(undefined)
  const [stream, setStream] = useState<StreamState>(emptyStream)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    let alive = true
    let loaded = false
    let timer: number | undefined
    const queue: RunEvent[] = []
    setRun(undefined)
    setStream(emptyStream)
    setError(null)

    const flush = () => {
      timer = undefined
      if (!alive || !queue.length) return
      const batch = queue.splice(0)
      setStream((s) => applyEvents(s, batch))
    }
    const newer = (cur: RunState | null | undefined, next: RunState) => (cur && cur.updatedAt > next.updatedAt ? cur : next)

    const offEvent = api.onRunEvent((id, ev) => {
      if (id !== taskId) return
      queue.push(ev)
      if (loaded && timer === undefined) timer = window.setTimeout(flush, 60)
    })
    const offUpdate = api.onRunUpdate((id, state) => {
      if (id !== taskId || !alive) return
      setRun((cur) => {
        // A different start time means a new run of the same task ("Run again"): drop the old activity stream.
        if (cur && cur.startedAt !== state.startedAt) {
          queue.length = 0
          setStream(emptyStream)
          return state
        }
        return newer(cur, state)
      })
    })

    Promise.all([api.getRun(taskId), api.getEvents(taskId)])
      .then(([r, events]) => {
        if (!alive) return
        setRun((cur) => (r ? newer(cur, r) : (cur ?? null)))
        setStream((s) => applyEvents(s, [...events, ...queue.splice(0)]))
        loaded = true
      })
      .catch((e) => {
        if (!alive) return
        setError(errorText(e))
        setRun((cur) => cur ?? null)
        loaded = true
      })

    return () => {
      alive = false
      offEvent()
      offUpdate()
      window.clearTimeout(timer)
    }
  }, [taskId])

  return { run, stream, error }
}
