import { useState, type KeyboardEvent } from 'react'
import type { AgentQuestion, AttemptState, Pending, PermissionRequest, UserError } from '@shared/types'
import { api } from '../api'
import { Banner, Button, Icon, useAction } from './ui'
import { shortcut } from './shortcuts'

type Of<K extends Pending['kind']> = Extract<Pending, { kind: K }>

// ------------------------------------------------------------------ question

interface Draft {
  choices: string[]
  text: string
}

export function composeAnswer(q: AgentQuestion, d: Draft | undefined): string {
  if (!d) return ''
  const text = d.text.trim()
  if (q.multiSelect) return [...d.choices, ...(text ? [text] : [])].join(', ')
  return text || d.choices[0] || ''
}

export function QuestionCard({ taskId, pending, stepName }: { taskId: string; pending: Of<'question'>; stepName: string }) {
  const [drafts, setDrafts] = useState<Record<string, Draft>>({})
  const send = useAction()

  const answers = Object.fromEntries(pending.questions.map((q) => [q.key, composeAnswer(q, drafts[q.key])]))
  const complete = pending.questions.every((q) => answers[q.key])

  const set = (key: string, patch: Partial<Draft>) => setDrafts((d) => ({ ...d, [key]: { ...(d[key] ?? { choices: [], text: '' }), ...patch } }))
  const toggle = (q: AgentQuestion, label: string) => {
    const cur = drafts[q.key]?.choices ?? []
    if (q.multiSelect) set(q.key, { choices: cur.includes(label) ? cur.filter((c) => c !== label) : [...cur, label] })
    else set(q.key, { choices: [label], text: '' })
  }
  const submit = () => {
    if (!complete) return
    void send.run(() => api.answerQuestion(taskId, pending.id, answers))
  }
  const onKey = (e: KeyboardEvent) => {
    if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
      e.preventDefault()
      e.stopPropagation()
      submit()
    }
  }

  return (
    <section className="pending-card tone-warn" aria-labelledby={`pc-${pending.id}`} onKeyDown={onKey}>
      <div className="pending-head">
        <Icon name="help" size={18} />
        <h3 id={`pc-${pending.id}`}>"{stepName}" asks {pending.questions.length === 1 ? 'a question' : `${pending.questions.length} questions`}</h3>
      </div>
      <p className="small muted">The step is paused until you answer. Your answer goes to the same agent session.</p>
      {send.error && <Banner tone="danger" title="The answer was not sent">{send.error}</Banner>}
      {pending.questions.map((q, qi) => {
        const d = drafts[q.key]
        return (
          <fieldset key={q.key} className="question">
            <legend>
              {q.header && <span className="q-header">{q.header}</span>}
              <span className="q-text">{q.question}</span>
            </legend>
            {q.options && q.options.length > 0 && (
              <div className="option-list" role={q.multiSelect ? 'group' : 'radiogroup'} aria-label={q.question}>
                {q.options.map((o) => {
                  const on = d?.choices.includes(o.label) ?? false
                  return (
                    <label key={o.label} className={`option ${on ? 'on' : ''}`}>
                      <input type={q.multiSelect ? 'checkbox' : 'radio'} name={`q-${pending.id}-${q.key}`} checked={on} onChange={() => toggle(q, o.label)} />
                      <span>
                        <strong>{o.label}</strong>
                        {o.description && <span className="small muted block-text">{o.description}</span>}
                      </span>
                    </label>
                  )
                })}
              </div>
            )}
            <label className="sr-only" htmlFor={`qa-${pending.id}-${q.key}`}>
              {q.options?.length ? 'Or type another answer' : 'Your answer'}
            </label>
            <textarea
              id={`qa-${pending.id}-${q.key}`}
              className="textarea"
              rows={q.options?.length ? 1 : 3}
              data-autofocus={qi === 0 && !q.options?.length ? true : undefined}
              placeholder={q.options?.length ? 'Or type another answer' : 'Type your answer'}
              value={d?.text ?? ''}
              onChange={(e) => set(q.key, { text: e.target.value })}
            />
          </fieldset>
        )
      })}
      <div className="row end">
        <span className="small muted">{shortcut('Enter')} sends</span>
        <Button variant="primary" icon="send" onClick={submit} disabled={!complete} busy={send.busy}>
          Send
        </Button>
      </div>
    </section>
  )
}

// ------------------------------------------------------------------ permission

export function PermissionCard({ taskId, pending, stepName }: { taskId: string; pending: Of<'permission'>; stepName: string }) {
  const act = useAction()
  const r: PermissionRequest = pending.request
  const decide = (allow: boolean) => void act.run(() => api.decidePermission(taskId, pending.id, allow))
  return (
    <section className="pending-card tone-warn" aria-labelledby={`pc-${pending.id}`}>
      <div className="pending-head">
        <Icon name="shield" size={18} />
        <h3 id={`pc-${pending.id}`}>"{stepName}" asks for permission</h3>
      </div>
      {act.error && <Banner tone="danger" title="The decision was not sent">{act.error}</Banner>}
      <p>
        <strong>{r.tool}</strong>: <span className="mono">{r.summary}</span>
      </p>
      {r.detail && <pre className="code-block small">{r.detail}</pre>}
      <p className="small muted">This is beyond what the step is allowed to do. Your decision applies to this request only.</p>
      <div className="row end">
        <Button icon="x" onClick={() => decide(false)} busy={act.busy} data-autofocus>
          Deny
        </Button>
        <Button variant="primary" icon="check" onClick={() => decide(true)} busy={act.busy}>
          Allow once
        </Button>
      </div>
    </section>
  )
}

// ------------------------------------------------------------------ loop limit

export function LoopLimitCard({
  taskId,
  pending,
  stepName,
  targetName,
  max,
  onOpenWorkflow
}: {
  taskId: string
  pending: Of<'loop_limit'>
  stepName: string
  targetName: string
  max?: number
  onOpenWorkflow: () => void
}) {
  const act = useAction()
  return (
    <section className="pending-card tone-warn" aria-labelledby="pc-loop">
      <div className="pending-head">
        <Icon name="loop" size={18} />
        <h3 id="pc-loop">Loop limit reached</h3>
      </div>
      {act.error && <Banner tone="danger" title="That did not work">{act.error}</Banner>}
      <p>
        "{stepName}" has sent the run back to "{targetName}" {pending.iterations} {pending.iterations === 1 ? 'time' : 'times'}, and its checks still fail.
      </p>
      <p className="small muted">
        Continue to allow {max ? `${max} more` : 'another round of'} passes, or stop the run and look at the results yourself. Changes to the workflow apply to new runs only.
      </p>
      <div className="row end wrap">
        <Button variant="ghost" onClick={onOpenWorkflow}>
          Open the workflow
        </Button>
        <Button icon="stop" onClick={() => void act.run(() => api.loopLimit(taskId, 'stop'))} busy={act.busy}>
          Stop the run
        </Button>
        <Button variant="primary" icon="loop" onClick={() => void act.run(() => api.loopLimit(taskId, 'continue'))} busy={act.busy} data-autofocus>
          Continue
        </Button>
      </div>
    </section>
  )
}

// ------------------------------------------------------------------ error

export function ErrorCard({
  error,
  attempt,
  canRetry,
  onRetry,
  onAction,
  onEditWorkflow,
  onRevealAttempt
}: {
  error: UserError
  attempt?: AttemptState
  canRetry: boolean
  onRetry: () => Promise<unknown>
  onAction: (e: UserError) => Promise<unknown>
  onEditWorkflow: () => void
  onRevealAttempt: () => void
}) {
  const [showLog, setShowLog] = useState(false)
  const retry = useAction()
  const action = useAction()
  return (
    <section className="pending-card tone-danger error-card" aria-labelledby="pc-error">
      <div className="pending-head">
        <Icon name="x-circle" size={18} />
        <h3 id="pc-error">The step failed</h3>
      </div>
      {retry.error && <Banner tone="danger" title="Retry did not start">{retry.error}</Banner>}
      {action.error && <Banner tone="danger">{action.error}</Banner>}
      <dl className="three-parts">
        <div>
          <dt>What happened</dt>
          <dd>{error.title}</dd>
        </div>
        <div>
          <dt>Likely reason</dt>
          <dd>{error.reason}</dd>
        </div>
        <div>
          <dt>What to do</dt>
          <dd>{error.fix}</dd>
        </div>
      </dl>
      <div className="row wrap">
        {error.action && error.action.kind !== 'retry' && (
          <Button variant={canRetry ? 'secondary' : 'primary'} icon={error.action.kind === 'open_settings' ? 'sliders' : error.action.kind === 'edit_workflow' ? 'branch' : 'external'} onClick={() => void action.run(() => onAction(error))}>
            {error.action.label}
          </Button>
        )}
        <Button variant="ghost" icon="terminal" aria-expanded={showLog} onClick={() => setShowLog((s) => !s)}>
          {showLog ? 'Hide log' : 'Show log'}
        </Button>
        <span className="grow" />
        <Button icon="branch" onClick={onEditWorkflow}>
          Edit the workflow
        </Button>
        {canRetry && (
          <Button variant="primary" icon="refresh" onClick={() => void retry.run(onRetry)} busy={retry.busy} data-autofocus>
            Retry step
          </Button>
        )}
      </div>
      {showLog && (
        <div className="log-box">
          <pre className="code-block small" tabIndex={0} aria-label="Raw log of the failed attempt">
            {error.detail?.trim() || 'No log text was captured for this error.'}
          </pre>
          <Button small icon="folder" onClick={onRevealAttempt}>
            Open the attempt folder{attempt ? ` (attempt ${attempt.n})` : ''}
          </Button>
        </div>
      )}
      <p className="small muted">
        Editing the workflow does not change a run that is already in progress. A retry uses the steps this run started with.
      </p>
    </section>
  )
}
