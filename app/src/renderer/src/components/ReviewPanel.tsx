import { useEffect, useMemo, useRef, useState } from 'react'
import type { AttemptState, NodeDef } from '@shared/types'
import { api } from '../api'
import { diffLines, diffStats } from '../lib/diff'
import { describeCheck } from '../lib/runView'
import { Markdown } from './Markdown'
import { shortcut } from './shortcuts'
import { useArtifact } from './ArtifactView'
import { Banner, Button, Chip, Icon, Spinner, useAction } from './ui'

type Mode = 'preview' | 'edit' | 'compare'

interface Props {
  taskId: string
  node: NodeDef
  attempt: AttemptState
  previous?: AttemptState
  reason: 'gate' | 'checks_failed'
}

export function ReviewPanel({ taskId, node, attempt, previous, reason }: Props) {
  const current = useArtifact(taskId, attempt.outputPath)
  const prev = useArtifact(taskId, previous?.outputPath)
  const [mode, setMode] = useState<Mode>('preview')
  const [draft, setDraft] = useState<string | null>(null)
  const [feedback, setFeedback] = useState('')
  const approve = useAction()
  const redo = useAction()

  // A new attempt starts from its own output.
  useEffect(() => {
    setDraft(null)
    setFeedback('')
    setMode('preview')
  }, [attempt.n, node.id])

  const original = current.text ?? ''
  const text = draft ?? original
  const edited = draft !== null && draft !== original
  const busy = approve.busy || redo.busy
  const failedChecks = (attempt.checkResults ?? []).filter((c) => !c.passed)

  const doApprove = () => {
    if (busy || current.loading || current.error) return
    void approve.run(() => api.reviewApprove(taskId, node.id, edited ? text : undefined))
  }
  const doRedo = () => {
    if (busy) return
    void redo.run(() => api.reviewRedo(taskId, node.id, feedback.trim() || undefined))
  }

  // Cmd/Ctrl+Enter approves, from anywhere on the screen while the review is open.
  const approveRef = useRef(doApprove)
  approveRef.current = doApprove
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Enter' && (e.metaKey || e.ctrlKey) && !e.defaultPrevented) {
        e.preventDefault()
        approveRef.current()
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])

  const rows = useMemo(() => (mode === 'compare' && prev.text !== undefined && current.text !== undefined ? diffLines(prev.text, text) : []), [mode, prev.text, current.text, text])
  const stats = useMemo(() => diffStats(rows), [rows])

  return (
    <section className="review" aria-label={`Review of ${node.name}`}>
      <div className="review-head">
        <div className="row wrap">
          <h3>
            <Icon name="eye" size={18} /> Review "{node.name}"
          </h3>
          <Chip tone="neutral">Attempt {attempt.n}</Chip>
          {edited && <Chip tone="info" icon="edit">Edited by you</Chip>}
        </div>
        <div className="segmented" role="tablist" aria-label="Review view">
          <button type="button" role="tab" aria-selected={mode === 'preview'} className={`seg ${mode === 'preview' ? 'active' : ''}`} onClick={() => setMode('preview')}>
            <Icon name="eye" size={14} /> Preview
          </button>
          <button type="button" role="tab" aria-selected={mode === 'edit'} className={`seg ${mode === 'edit' ? 'active' : ''}`} onClick={() => setMode('edit')} disabled={current.loading || !!current.error}>
            <Icon name="edit" size={14} /> Edit
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={mode === 'compare'}
            className={`seg ${mode === 'compare' ? 'active' : ''}`}
            onClick={() => setMode('compare')}
            disabled={!previous?.outputPath}
            title={previous?.outputPath ? 'Compare with the previous attempt' : 'There is no earlier attempt to compare with'}
          >
            <Icon name="columns" size={14} /> Compare
          </button>
        </div>
      </div>

      {reason === 'checks_failed' && (
        <Banner tone="warn" title="Checks failed and the run cannot loop back on its own">
          Look at the output and the failed checks below, then approve it anyway or redo the step with feedback.
        </Banner>
      )}
      {failedChecks.length > 0 && (
        <ul className="check-results boxed" aria-label="Failed checks">
          {failedChecks.map((c, i) => (
            <li key={i} className="bad">
              <Icon name="x" size={13} />
              <span>
                <span className="sr-only">Failed: </span>
                {describeCheck(c)}. {c.message}
                {c.output && <pre className="code-block small">{c.output}</pre>}
              </span>
            </li>
          ))}
        </ul>
      )}
      {attempt.outputSource === 'final_message' && (
        <Banner tone="info" title="The agent did not write the output file">
          What you see is the agent's final message. If you approve, the next step receives this text.
        </Banner>
      )}
      {attempt.assumptionsMode && (
        <Banner tone="info" title="This agent cannot ask questions here">
          It proceeded on assumptions and was told to list them in its output. Check them before approving.
        </Banner>
      )}
      {attempt.feedback && (
        <p className="small muted">
          <strong>Feedback for this attempt:</strong> {attempt.feedback}
        </p>
      )}

      <div className="review-body" data-askable={mode === 'preview' ? '' : undefined}>
        {current.loading ? (
          <Spinner label="Loading the output" />
        ) : current.error ? (
          <Banner tone="danger" title="The output could not be read">
            {current.error}
          </Banner>
        ) : mode === 'preview' ? (
          <Markdown source={text} />
        ) : mode === 'edit' ? (
          <>
            <label className="sr-only" htmlFor="review-edit">
              Edit the output (Markdown)
            </label>
            <textarea id="review-edit" className="textarea editor-area mono" value={text} spellCheck={false} onChange={(e) => setDraft(e.target.value)} />
            <div className="row">
              <span className="small muted">{edited ? 'Your edited version goes to the next step and is labelled as edited.' : 'Change the text, then approve. Nothing is saved until you approve.'}</span>
              {edited && (
                <Button small variant="ghost" onClick={() => setDraft(null)}>
                  Discard my edits
                </Button>
              )}
            </div>
          </>
        ) : prev.loading ? (
          <Spinner label="Loading the previous attempt" />
        ) : prev.error ? (
          <Banner tone="danger" title="The previous attempt could not be read">
            {prev.error}
          </Banner>
        ) : (
          <div className="compare">
            <p className="small muted" aria-live="polite">
              {stats.added + stats.removed + stats.changed === 0 ? 'No differences.' : `${stats.changed} changed, ${stats.added} added, ${stats.removed} removed lines.`}
            </p>
            <div className="compare-grid" role="table" aria-label="Previous and current attempt side by side">
              <div className="compare-head" role="row">
                <span role="columnheader">Attempt {previous?.n} (previous)</span>
                <span role="columnheader">Attempt {attempt.n} (current)</span>
              </div>
              {rows.map((r, i) => (
                <div key={i} className={`compare-row ${r.kind}`} role="row">
                  <div className="compare-cell left" role="cell">
                    <span className="lno">{r.leftNo ?? ''}</span>
                    <span className="mark" aria-hidden="true">{r.kind === 'del' ? '−' : r.kind === 'change' ? '~' : ' '}</span>
                    <span className="sr-only">{r.kind === 'del' ? 'Removed: ' : r.kind === 'change' ? 'Changed from: ' : ''}</span>
                    <span className="txt">{r.left ?? ''}</span>
                  </div>
                  <div className="compare-cell right" role="cell">
                    <span className="lno">{r.rightNo ?? ''}</span>
                    <span className="mark" aria-hidden="true">{r.kind === 'add' ? '+' : r.kind === 'change' ? '~' : ' '}</span>
                    <span className="sr-only">{r.kind === 'add' ? 'Added: ' : r.kind === 'change' ? 'Changed to: ' : ''}</span>
                    <span className="txt">{r.right ?? ''}</span>
                  </div>
                </div>
              ))}
            </div>
          </div>
        )}
      </div>

      <div className="review-foot">
        {approve.error && <Banner tone="danger" title="Could not approve">{approve.error}</Banner>}
        {redo.error && <Banner tone="danger" title="Could not start the redo">{redo.error}</Banner>}
        <div className="field">
          <label className="field-label" htmlFor="review-feedback">
            Feedback for a redo (optional)
          </label>
          <textarea id="review-feedback" className="textarea" rows={2} value={feedback} placeholder="What should be different? The agent gets the original inputs, the previous output and this text." onChange={(e) => setFeedback(e.target.value)} />
        </div>
        <div className="row end wrap">
          <Button icon="refresh" onClick={doRedo} busy={redo.busy} disabled={approve.busy}>
            Redo with feedback
          </Button>
          <Button variant="primary" icon="check" onClick={doApprove} busy={approve.busy} disabled={redo.busy || current.loading || !!current.error}>
            {edited ? 'Approve my edited version' : 'Approve'} <kbd>{shortcut('Enter')}</kbd>
          </Button>
        </div>
      </div>
    </section>
  )
}
