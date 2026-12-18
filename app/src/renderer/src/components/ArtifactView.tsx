import { useEffect, useState } from 'react'
import type { AttemptState, RunState, TaskSummary } from '@shared/types'
import { api } from '../api'
import { errorText, formatCost, formatDuration } from '../lib/format'
import { notify } from '../lib/notify'
import { Markdown } from './Markdown'
import { Banner, Button, Chip, Icon, Spinner } from './ui'

/** Loads the text of a file the run produced. */
export function useArtifact(taskId: string, path: string | undefined) {
  const [state, setState] = useState<{ text?: string; error?: string; loading: boolean }>({ loading: !!path })
  useEffect(() => {
    if (!path) {
      setState({ loading: false })
      return
    }
    let alive = true
    setState({ loading: true })
    api
      .readArtifact(taskId, path)
      .then((text) => alive && setState({ text, loading: false }))
      .catch((e) => alive && setState({ error: errorText(e), loading: false }))
    return () => {
      alive = false
    }
  }, [taskId, path])
  return state
}

const VIEW_KEY = 'swc.outputView'
export type TextView = 'formatted' | 'source'

/** How a markdown text is shown, formatted or as its source. The choice is remembered, so someone who works with the source sees the source of every step. */
export function useTextView(): [TextView, (v: TextView) => void] {
  const [view, setView] = useState<TextView>(() => {
    try {
      return window.localStorage.getItem(VIEW_KEY) === 'source' ? 'source' : 'formatted'
    } catch {
      return 'formatted'
    }
  })
  const choose = (v: TextView) => {
    setView(v)
    try {
      window.localStorage.setItem(VIEW_KEY, v)
    } catch {
      /* the choice is simply not remembered */
    }
  }
  return [view, choose]
}

/** Formatted | Source, and a button that copies the markdown source. Meant for a bar that does not scroll with the text. */
export function TextTools({ view, onView, text }: { view: TextView; onView: (v: TextView) => void; text: string | undefined }) {
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(text ?? '')
      notify('Copied the markdown source.', 'ok')
    } catch {
      notify('The text could not be copied. Select it in the Source view and copy it from there.', 'error')
    }
  }
  return (
    <div className="text-tools">
      <div className="segmented" role="tablist" aria-label="How to show the text">
        <button type="button" role="tab" aria-selected={view === 'formatted'} className={`seg ${view === 'formatted' ? 'active' : ''}`} onClick={() => onView('formatted')}>
          <Icon name="eye" size={14} /> Formatted
        </button>
        <button type="button" role="tab" aria-selected={view === 'source'} className={`seg ${view === 'source' ? 'active' : ''}`} onClick={() => onView('source')}>
          <Icon name="code" size={14} /> Source
        </button>
      </div>
      <Button small icon="copy" onClick={() => void copy()} disabled={text === undefined} title="Copy the markdown source">
        <span className="text-tools-label">Copy</span>
      </Button>
    </div>
  )
}

/** A markdown text, formatted or as its source (read-only). */
export function TextBody({ text, view }: { text: string; view: TextView }) {
  return view === 'formatted' ? <Markdown source={text} /> : <pre className="source-view" tabIndex={0} aria-label="Markdown source">{text}</pre>
}

/** The text of the output of one attempt: the version the user approved (when it was edited) or the original. */
export function useAttemptOutput(taskId: string, attempt: AttemptState | undefined) {
  const [showOriginal, setShowOriginal] = useState(false)
  useEffect(() => setShowOriginal(false), [attempt?.n, taskId])
  const path = attempt?.edited && attempt.approvedPath && !showOriginal ? attempt.approvedPath : attempt?.outputPath
  const artifact = useArtifact(taskId, path)
  return { ...artifact, showOriginal, toggleOriginal: () => setShowOriginal((o) => !o), hasOutput: !!attempt?.outputPath }
}
export type AttemptOutput = ReturnType<typeof useAttemptOutput>

/** What goes in the bar above the output: where the text comes from, and how to show and copy it. */
export function OutputTools({ attempt, out, view, onView }: { attempt: AttemptState; out: AttemptOutput; view: TextView; onView: (v: TextView) => void }) {
  return (
    <div className="tab-tools">
      {attempt.edited && <Chip tone="info" icon="edit">{out.showOriginal ? 'Original agent output' : 'Edited by you'}</Chip>}
      {attempt.edited && (
        <Button small variant="ghost" onClick={out.toggleOriginal}>
          {out.showOriginal ? 'Show the edited version' : 'Show the original'}
        </Button>
      )}
      {attempt.outputSource === 'final_message' && <Chip tone="warn" icon="info">From the agent's final message</Chip>}
      <TextTools view={view} onView={onView} text={out.loading || out.error ? undefined : out.text} />
    </div>
  )
}

/** Read-only output of one attempt. The controls are in the bar above (see OutputTools). */
export function OutputPane({ attempt, out, view }: { attempt: AttemptState; out: AttemptOutput; view: TextView }) {
  if (!attempt.outputPath) {
    return (
      <div className="pad">
        <p className="muted">{attempt.status === 'running' || attempt.status === 'waiting_input' ? 'The output appears here when the step finishes.' : 'This attempt produced no output.'}</p>
      </div>
    )
  }
  return (
    <div className="output-pane" data-askable>
      {attempt.outputSource === 'final_message' && (
        <Banner tone="info" title="The agent did not write the output file">
          The text below is the agent's final message. The step continued with it.
        </Banner>
      )}
      {out.loading ? <Spinner label="Loading the output" /> : out.error ? <Banner tone="danger" title="The output could not be read">{out.error}</Banner> : <TextBody text={out.text ?? ''} view={view} />}
    </div>
  )
}

/** Shown when the run is done. */
export function FinalResult({ run, task, onReveal }: { run: RunState; task: TaskSummary; onReveal: () => void }) {
  const { text, error, loading } = useArtifact(task.id, run.finalOutputPath)
  const [view, setView] = useTextView()
  const cost = run.steps.flatMap((s) => s.attempts).reduce((sum, a) => sum + (a.costUsd ?? 0), 0)
  const attempts = run.steps.reduce((n, s) => n + s.attempts.length, 0)
  const duration = Date.parse(run.updatedAt) - Date.parse(run.startedAt)
  return (
    <div className="final">
      <Banner
        tone="ok"
        title="All steps finished"
        actions={
          <Button icon="folder" onClick={onReveal}>
            Open the task folder
          </Button>
        }
      >
        {run.workflow.nodes.length} steps, {attempts} {attempts === 1 ? 'attempt' : 'attempts'}
        {duration > 0 ? `, ${formatDuration(duration)}` : ''}
        {cost > 0 ? `, ${formatCost(cost)}` : ''}. Everything is saved in <span className="mono">{task.dir}</span>.
      </Banner>
      <div className="final-head">
        <h3 className="final-title">
          <Icon name="flag" /> Final result
        </h3>
        {run.finalOutputPath && !loading && !error && <TextTools view={view} onView={setView} text={text} />}
      </div>
      {!run.finalOutputPath ? (
        <p className="muted">The last step did not produce an output file.</p>
      ) : loading ? (
        <Spinner label="Loading the result" />
      ) : error ? (
        <Banner tone="danger" title="The result could not be read">
          {error}
        </Banner>
      ) : (
        <TextBody text={text ?? ''} view={view} />
      )}
    </div>
  )
}
