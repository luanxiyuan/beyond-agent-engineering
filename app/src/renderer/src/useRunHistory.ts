import { useEffect, useState } from 'react'
import type { RunState, RunSummary } from '@shared/types'
import { api } from './api'
import { errorText } from './lib/format'
import { applyEvents, emptyStream, type StreamState } from './lib/runView'

/** Every run of a task. Reloads when `refreshKey` changes (the current run started, finished, ...). */
export function useRuns(taskId: string, refreshKey: string): RunSummary[] {
  const [runs, setRuns] = useState<RunSummary[]>([])
  useEffect(() => {
    let alive = true
    api
      .listRuns(taskId)
      .then((r) => alive && setRuns(r))
      .catch(() => alive && setRuns([]))
    return () => {
      alive = false
    }
  }, [taskId, refreshKey])
  return runs
}

/**
 * The full content of an earlier run, loaded once. It is read-only: nothing is waiting for the user in
 * an archived run, so any pending request is dropped.
 */
export function usePastRun(taskId: string, runId: string | null) {
  const [run, setRun] = useState<RunState | undefined>(undefined)
  const [stream, setStream] = useState<StreamState>(emptyStream)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    setRun(undefined)
    setStream(emptyStream)
    setError(null)
    if (!runId) return
    let alive = true
    api
      .getPastRun(taskId, runId)
      .then(({ run: r, events }) => {
        if (!alive) return
        setRun({ ...r, pending: undefined })
        setStream(applyEvents(emptyStream, events))
      })
      .catch((e) => alive && setError(errorText(e)))
    return () => {
      alive = false
    }
  }, [taskId, runId])

  return { run, stream, error }
}
