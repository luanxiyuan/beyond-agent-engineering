import { useEffect, useMemo, useRef, useState, type CSSProperties } from 'react'
import type { AttemptState, Project, RunState, RunSummary, TaskSummary, UserError, WorkflowDef } from '@shared/types'
import { AGENT_LABELS } from '@shared/types'
import { resolveRepoRef } from '@shared/repos'
import { api } from '../api'
import { useApp } from '../context'
import { clockTime, formatCost, formatDuration, baseName, plural } from '../lib/format'
import { attemptsOf, checkSummary, currentTarget, describeCheck, itemsFor } from '../lib/runView'
import { GATE_INFO, STEP_STATUS, TASK_STATUS, pendingTitle, runActions, taskLine } from '../lib/status'
import { repoHolder } from '../lib/tasks'
import { ASK_PANEL, OUTPUT_MIN, RUN_MIN, STEP_RAIL } from '../lib/panes'
import { usePaneWidth } from '../usePaneWidth'
import { useAsk } from '../useAsk'
import { useRunData } from '../useRunData'
import { usePastRun, useRuns } from '../useRunHistory'
import { AskPanel, AskSelectionButton, useAskUi, useSelectedPassage } from './AskPanel'
import { FinalResult, OutputPane, OutputTools, useAttemptOutput, useTextView } from './ArtifactView'
import { ErrorCard, LoopLimitCard, PermissionCard, QuestionCard } from './PendingCards'
import { ReviewPanel } from './ReviewPanel'
import { StepRail, type Selection } from './StepRail'
import { PaneResizer } from './PaneResizer'
import { Stream } from './Stream'
import { Banner, Button, ConfirmDialog, Chip, Dialog, Icon, Spinner, StatusChip, useAction } from './ui'

interface Props {
  project: Project
  task: TaskSummary
  tasks: TaskSummary[]
  onBack: () => void
  onOpenTask: (id: string) => void
  onEditWorkflow: (nodeId?: string) => void
  onChanged: () => Promise<void> | void
}

type Tab = 'activity' | 'output'

const NO_ACTIONS: ReturnType<typeof runActions> = { canStart: false, canStop: false, canResume: false, canRetry: false, canRerun: false, canRedo: false }

/** One line for the run picker, for example "Run 2 (current) · All steps finished". */
export function runLabel(r: RunSummary): string {
  const when = r.current ? 'current' : clockTime(r.startedAt)
  return `Run ${r.number} (${when}) · ${TASK_STATUS[r.status].label}`
}

export function RunView({ project, task, tasks, onBack, onOpenTask, onEditWorkflow, onChanged }: Props) {
  const { openProjectSettings } = useApp()
  const live = useRunData(task.id)
  const [pastId, setPastId] = useState<string | null>(null)
  const past = usePastRun(task.id, pastId)
  const runs = useRuns(task.id, `${live.run?.startedAt ?? ''}|${live.run?.status ?? ''}`)
  const isPast = pastId !== null
  // An earlier run is shown with the same views, read-only.
  const run = isPast ? past.run : live.run
  const stream = isPast ? past.stream : live.stream
  const error = isPast ? past.error : live.error
  const pastInfo = runs.find((r) => r.id === pastId)
  const [selection, setSelection] = useState<Selection | null>(null)
  const [tab, setTab] = useState<Tab>('activity')
  const [queueAsk, setQueueAsk] = useState<TaskSummary | null>(null)
  const start = useAction()
  const [rerunOpen, setRerunOpen] = useState(false)
  const [railWidth, setRailWidth] = usePaneWidth(STEP_RAIL)
  const bodyRef = useRef<HTMLDivElement>(null)
  const [redoFor, setRedoFor] = useState<{ nodeId: string; name: string; feedback?: string } | null>(null)
  const stop = useAction()
  const resume = useAction()
  // Notes like "The run is stopped" can be closed. They come back when the status changes.
  const [dismissed, setDismissed] = useState<string | null>(null)
  useEffect(() => setDismissed(null), [live.run?.status])

  const actions = isPast ? NO_ACTIONS : runActions(run, !!project.missing)
  const target = run ? currentTarget(run) : null
  const pending = run?.pending

  // Switching to another run starts at that run's own overview.
  useEffect(() => {
    setSelection(null)
    setTab('activity')
  }, [pastId])

  // While following the run, the view moves with it. A review pulls the output tab forward.
  const followKey = selection === null && run ? `${run.status}|${pending?.kind ?? ''}|${target?.nodeId ?? ''}|${target?.attempt ?? ''}` : ''
  useEffect(() => {
    if (!followKey) return
    setTab(pending?.kind === 'review' ? 'output' : 'activity')
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [followKey])

  const effective: Selection = selection ?? (run?.status === 'done' ? { kind: 'result' } : target ? { kind: 'step', nodeId: target.nodeId, attempt: target.attempt } : { kind: 'run' })

  const runItems = useMemo(() => itemsFor(stream, {}), [stream])
  const nodeNames = useMemo(() => Object.fromEntries((run?.workflow.nodes ?? []).map((n) => [n.id, n.name])), [run?.workflow])

  const doStart = () =>
    start.run(async () => {
      await api.startRun(task.id)
      await onChanged()
    })
  const onStart = () => {
    const holder = repoHolder(tasks, task.id)
    if (holder) setQueueAsk(holder)
    else void doStart()
  }

  // Paths are absolute, or written like changed files: relative to the main repo, or "repo-name:path" for the others.
  const reveal = (path: string) => void api.revealInFinder(resolveRepoRef(project.repos, path))

  const attemptDirOf = (nodeId: string, n: number) => run?.steps.find((s) => s.nodeId === nodeId)?.attempts.find((a) => a.n === n)?.dir ?? task.dir

  const runErrorAction = async (e: UserError) => {
    const a = e.action
    if (!a || !run?.pending || run.pending.kind !== 'error') return
    const dir = attemptDirOf(run.pending.nodeId, run.pending.attempt)
    switch (a.kind) {
      case 'open_path':
        await api.openPath(a.target ?? dir)
        break
      case 'open_log':
        await api.openPath(a.target ?? dir)
        break
      case 'open_settings':
        openProjectSettings(project.id)
        break
      case 'retry':
        await api.retryStep(task.id)
        break
      case 'edit_workflow':
        onEditWorkflow(a.target)
        break
    }
  }

  const statusInfo = TASK_STATUS[run?.status ?? 'not_started']
  const currentNode = run?.workflow.nodes[run.currentIndex]
  const holderTask = run?.queuedBehind ? tasks.find((t) => t.id === run.queuedBehind) : undefined

  return (
    <div className="run-view">
      <header className="run-head">
        <div className="run-title">
          <Button variant="ghost" icon="arrow-left" onClick={onBack}>
            Tasks
          </Button>
          <h2>{task.name}</h2>
          <StatusChip info={statusInfo} />
          {runs.length > 1 && (
            <select
              className="select run-picker"
              aria-label="Run"
              value={pastId ?? 'current'}
              onChange={(e) => setPastId(e.target.value === 'current' ? null : e.target.value)}
              title="This task has run more than once. Pick a run to look at."
            >
              {[...runs].reverse().map((r) => (
                <option key={r.id} value={r.id}>
                  {runLabel(r)}
                </option>
              ))}
            </select>
          )}
          <span className="muted small run-line">
            {taskLine(run?.status ?? 'not_started', currentNode?.name, run?.currentIndex, run?.workflow.nodes.length)}
            {` · Workflow: ${project.name}`}
          </span>
        </div>
        <div className="row wrap">
          <Button icon="folder" onClick={() => void api.openInEditor(task.dir)} title={`Open in your editor: ${task.dir}`}>
            Task folder
          </Button>
          {actions.canStop && (
            <Button icon="stop" onClick={() => void stop.run(() => api.stopRun(task.id))} busy={stop.busy}>
              Stop
            </Button>
          )}
          {actions.canResume && (
            <Button variant="primary" icon="play" onClick={() => void resume.run(() => api.resumeRun(task.id))} busy={resume.busy}>
              Resume
            </Button>
          )}
          {actions.canStart && (
            <Button variant="primary" icon="play" onClick={onStart} busy={start.busy}>
              Start
            </Button>
          )}
          {actions.canRerun && (
            <Button icon="refresh" onClick={() => setRerunOpen(true)} title="Start this task again from the first step. The current results are kept.">
              Run again
            </Button>
          )}
        </div>
      </header>

      {(start.error || stop.error || resume.error || error) && (
        <div className="pad-x">
          <Banner tone="danger" title={start.error ? 'The task could not be started' : stop.error ? 'The task could not be stopped' : resume.error ? 'The task could not be resumed' : 'The run could not be loaded'}>
            {start.error ?? stop.error ?? resume.error ?? error}
          </Banner>
        </div>
      )}

      {isPast && run && (
        <div className="pad-x">
          <Banner
            tone="info"
            icon="clock"
            title={`You are looking at an earlier run${pastInfo ? ` (run ${pastInfo.number})` : ''}`}
            actions={<Button onClick={() => setPastId(null)}>Back to the current run</Button>}
          >
            This is read-only. {pastInfo ? `It started ${clockTime(pastInfo.startedAt)} and ${TASK_STATUS[pastInfo.status].label.toLowerCase()}.` : ''} Its files are in <code>previous-runs/</code> in the task folder.
          </Banner>
        </div>
      )}

      {run === undefined ? (
        <div className="pad">
          <Spinner label="Loading the run" />
        </div>
      ) : run === null ? (
        <NotStarted project={project} task={task} />
      ) : (
        <>
          {!isPast && run.status === 'queued' && dismissed !== 'queued' && (
            <div className="pad-x">
              <Banner
                tone="info"
                icon="clock"
                title="Waiting for the repository"
                onClose={() => setDismissed('queued')}
                actions={holderTask ? <Button onClick={() => onOpenTask(holderTask.id)}>Open "{holderTask.name}"</Button> : undefined}
              >
                {holderTask ? `"${holderTask.name}" is using a repository of this workflow (${TASK_STATUS[holderTask.status].label.toLowerCase()}).` : 'Another task is using a repository of this workflow.'} This task starts by itself when that one finishes or is stopped. You can leave this screen.
              </Banner>
            </div>
          )}
          {!isPast && run.status === 'interrupted' && dismissed !== 'interrupted' && (
            <div className="pad-x">
              <Banner tone="warn" icon="pause" title="This run was interrupted" onClose={() => setDismissed('interrupted')}>
                The app closed or crashed while "{currentNode?.name}" was working. Resume continues from that step. Finished steps are not run again.
              </Banner>
            </div>
          )}
          {!isPast && run.status === 'stopped' && dismissed !== 'stopped' && (
            <div className="pad-x">
              <Banner tone="info" icon="stop" title="The run is stopped" onClose={() => setDismissed('stopped')}>
                {run.pending?.kind === 'review' || run.pending?.kind === 'loop_limit'
                  ? `The task was stopped while "${currentNode?.name}" was waiting for you. The repositories are free for other tasks. Resume brings the question back; nothing is run again.`
                  : `"${currentNode?.name}" was stopped. Resume starts a new attempt of that step. Finished steps are not run again.`}
              </Banner>
            </div>
          )}

          {!isPast && run.status !== 'stopped' && (
          <PendingArea
            run={run}
            taskId={task.id}
            canRetry={actions.canRetry}
            viewing={effective}
            onViewReview={() => {
              setSelection(null)
              setTab('output')
            }}
            onAction={runErrorAction}
            onRetry={() => api.retryStep(task.id)}
            onEditWorkflow={onEditWorkflow}
            onRevealAttempt={() => {
              if (run.pending?.kind === 'error') void api.openInEditor(attemptDirOf(run.pending.nodeId, run.pending.attempt))
            }}
          />
          )}

          <div className="run-body" ref={bodyRef} style={{ '--rail-w': `${railWidth}px` } as CSSProperties}>
            <PaneResizer
              label="Step list width"
              spec={STEP_RAIL}
              width={railWidth}
              grows="right"
              fromPointer={(x) => {
                const box = bodyRef.current?.getBoundingClientRect()
                return box ? Math.min(x - box.left, box.width - RUN_MIN) : STEP_RAIL.default
              }}
              onResize={setRailWidth}
              className="is-rail"
            />
            <StepRail run={run} selection={effective} currentNodeId={target?.nodeId} onSelect={(s) => { setSelection(s); if (s.kind === 'step') setTab(run.pending?.kind === 'review' && run.pending.nodeId === s.nodeId ? 'output' : 'activity') }} />
            <div className="run-main">
              {selection !== null && (
                <div className="follow-bar">
                  <span className="small muted">You are looking at {effective.kind === 'step' ? `"${nodeNames[effective.nodeId]}"` : effective.kind === 'result' ? 'the final result' : 'the run log'}.</span>
                  <Button small icon="play" onClick={() => setSelection(null)}>
                    Follow the run
                  </Button>
                </div>
              )}
              {effective.kind === 'result' ? (
                <div className="scroll pad">
                  <FinalResult run={run} task={task} onReveal={() => void api.openInEditor(task.dir)} />
                </div>
              ) : effective.kind === 'run' ? (
                <Stream
                  key="run"
                  items={runItems}
                  repos={project.repos}
                  nodeNames={nodeNames}
                  emptyText="Nothing yet."
                  onReveal={reveal}
                />
              ) : (
                <StepPane
                  key={`${effective.nodeId}`}
                  project={project}
                  task={task}
                  run={run}
                  nodeId={effective.nodeId}
                  attemptN={effective.attempt}
                  tab={tab}
                  onTab={setTab}
                  stream={stream}
                  nodeNames={nodeNames}
                  onSelectAttempt={(n) => {
                    setSelection({ kind: 'step', nodeId: effective.nodeId, attempt: n })
                  }}
                  onReveal={reveal}
                  canRedo={actions.canRedo}
                  onRedo={(nodeId, name, feedback) => setRedoFor({ nodeId, name, feedback })}
                />
              )}
            </div>
          </div>
        </>
      )}

      {rerunOpen && (
        <RerunDialog
          task={task}
          onClose={() => setRerunOpen(false)}
          onDone={async () => {
            setRerunOpen(false)
            setPastId(null)
            setSelection(null)
            await onChanged()
          }}
        />
      )}

      {redoFor && (
        <RedoDialog
          task={task}
          nodeId={redoFor.nodeId}
          stepName={redoFor.name}
          initialFeedback={redoFor.feedback}
          later={Math.max(0, (run?.workflow.nodes.length ?? 0) - 1 - (run?.workflow.nodes.findIndex((n) => n.id === redoFor.nodeId) ?? 0))}
          onClose={() => setRedoFor(null)}
          onDone={async () => {
            setRedoFor(null)
            setSelection(null)
            setTab('activity')
            await onChanged()
          }}
        />
      )}

      {queueAsk && (
        <ConfirmDialog
          title="Another task is using this workflow's repositories"
          confirmLabel="Queue this task"
          onCancel={() => setQueueAsk(null)}
          onConfirm={() => {
            setQueueAsk(null)
            void doStart()
          }}
        >
          <p>
            <strong>"{queueAsk.name}"</strong> is {TASK_STATUS[queueAsk.status].label.toLowerCase()} on <span className="mono">{project.name}</span>. Tasks that share a repository run one at a time.
          </p>
          <p>If you queue this task, it starts by itself when "{queueAsk.name}" finishes or is stopped.</p>
        </ConfirmDialog>
      )}
    </div>
  )
}

// ------------------------------------------------------------------ run again

function RerunDialog({ task, onClose, onDone }: { task: TaskSummary; onClose: () => void; onDone: () => void | Promise<void> }) {
  const go = useAction()
  return (
    <Dialog
      title="Run this task again?"
      onClose={onClose}
      width={500}
      description="The steps start over from the first one, with the same input."
      footer={
        <>
          <Button onClick={onClose}>Cancel</Button>
          <Button
            variant="primary"
            icon="refresh"
            busy={go.busy}
            onClick={() =>
              void go.run(async () => {
                await api.rerunTask(task.id)
                await onDone()
              })
            }
          >
            Run again
          </Button>
        </>
      }
    >
      <div className="stack">
        {go.error && (
          <Banner tone="danger" title="The task could not be run again">
            {go.error}
          </Banner>
        )}
        <p>
          The results of the current run are not deleted. They are moved to <code>previous-runs/</code> in the task folder, so you can still read them.
        </p>
        <p className="muted small">
          The steps of the workflow are read again, so changes you made to them since the last run are used. To run the input with another workflow, create a new task in that workflow.
        </p>
      </div>
    </Dialog>
  )
}

function RedoDialog({
  task,
  nodeId,
  stepName,
  later,
  initialFeedback,
  onClose,
  onDone
}: {
  task: TaskSummary
  nodeId: string
  stepName: string
  later: number
  initialFeedback?: string
  onClose: () => void
  onDone: () => void | Promise<void>
}) {
  const go = useAction()
  const [feedback, setFeedback] = useState(initialFeedback ?? '')
  const submit = () =>
    void go.run(async () => {
      await api.redoStep(task.id, nodeId, feedback.trim() || undefined)
      await onDone()
    })
  return (
    <Dialog
      title={`Redo "${stepName}" with feedback`}
      onClose={onClose}
      width={540}
      description="Use this to add what the first attempt missed."
      footer={
        <>
          <Button onClick={onClose}>Cancel</Button>
          <Button variant="primary" icon="refresh" busy={go.busy} onClick={submit}>
            Redo step
          </Button>
        </>
      }
    >
      <div className="stack">
        {go.error && (
          <Banner tone="danger" title="The step could not be redone">
            {go.error}
          </Banner>
        )}
        <div className="field">
          <label className="field-label" htmlFor="redo-feedback">
            Feedback (optional)
          </label>
          <textarea
            id="redo-feedback"
            className="textarea"
            rows={5}
            autoFocus
            value={feedback}
            placeholder="What should be added or changed? The agent gets the original inputs, its previous result and this text."
            onChange={(e) => setFeedback(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && (e.metaKey || e.ctrlKey) && !go.busy) submit()
            }}
          />
        </div>
        <p className="muted small">
          The step runs again as a new attempt; earlier attempts are kept.
          {later > 0 ? ` The ${later === 1 ? 'step' : `${later} steps`} after it ${later === 1 ? 'runs' : 'run'} again too, because ${later === 1 ? 'it was' : 'they were'} based on the old result.` : ''}
        </p>
      </div>
    </Dialog>
  )
}

// ------------------------------------------------------------------ not started

function NotStarted({ project, task }: { project: Project; task: TaskSummary }) {
  const [def, setDef] = useState<WorkflowDef | null | undefined>(undefined)
  useEffect(() => {
    let alive = true
    setDef(undefined)
    api
      .getWorkflow(project.id)
      .then((w) => alive && setDef(w))
      .catch(() => alive && setDef(null))
    return () => {
      alive = false
    }
  }, [project.id])

  return (
    <div className="scroll pad">
      <div className="not-started">
        <h3>Ready to start</h3>
        <p className="muted">
          Press <strong>Start</strong> to run the workflow "{project.name}" on this task.
          {project.missing ? ' A repository is missing, so locate it first.' : ''}
        </p>
        <h4>Input</h4>
        {task.inputFiles.length ? (
          <ul className="file-list">
            {task.inputFiles.map((f) => (
              <li key={f}>
                <Icon name="file" />
                <span title={f}>{baseName(f)}</span>
              </li>
            ))}
          </ul>
        ) : (
          <p className="muted">No input files. Steps that use the task input get nothing.</p>
        )}
        <h4>Steps</h4>
        {def === undefined ? (
          <Spinner label="Loading the workflow" />
        ) : def === null ? (
          <Banner tone="warn" title="This workflow has no steps yet">
            Add the steps in the Workflow tab before starting.
          </Banner>
        ) : (
          <ol className="import-steps">
            {def.nodes.map((n) => (
              <li key={n.id}>
                <span>{n.name}</span>
                <Chip icon={GATE_INFO[n.gate].icon}>{GATE_INFO[n.gate].short}</Chip>
                {n.onFail && <Chip icon="loop">loop, max {n.onFail.maxIterations}</Chip>}
              </li>
            ))}
          </ol>
        )}
      </div>
    </div>
  )
}

// ------------------------------------------------------------------ pinned area

function PendingArea({
  run,
  taskId,
  canRetry,
  viewing,
  onViewReview,
  onAction,
  onRetry,
  onEditWorkflow,
  onRevealAttempt
}: {
  run: RunState
  taskId: string
  canRetry: boolean
  viewing: Selection
  onViewReview: () => void
  onAction: (e: UserError) => Promise<unknown>
  onRetry: () => Promise<unknown>
  onEditWorkflow: (nodeId?: string) => void
  onRevealAttempt: () => void
}) {
  const pending = run.pending
  if (!pending) return null
  const nameOf = (id: string) => run.workflow.nodes.find((n) => n.id === id)?.name ?? id
  const node = run.workflow.nodes.find((n) => n.id === pending.nodeId)

  let body
  switch (pending.kind) {
    case 'question':
      body = <QuestionCard taskId={taskId} pending={pending} stepName={nameOf(pending.nodeId)} />
      break
    case 'permission':
      body = <PermissionCard taskId={taskId} pending={pending} stepName={nameOf(pending.nodeId)} />
      break
    case 'loop_limit':
      body = (
        <LoopLimitCard
          taskId={taskId}
          pending={pending}
          stepName={nameOf(pending.nodeId)}
          targetName={nameOf(pending.goto)}
          max={node?.onFail?.maxIterations}
          onOpenWorkflow={() => onEditWorkflow(pending.nodeId)}
        />
      )
      break
    case 'error': {
      const attempt = attemptsOf(run, pending.nodeId).find((a) => a.n === pending.attempt)
      body = <ErrorCard error={pending.error} attempt={attempt} canRetry={canRetry} onRetry={onRetry} onAction={onAction} onEditWorkflow={() => onEditWorkflow(pending.nodeId)} onRevealAttempt={onRevealAttempt} />
      break
    }
    case 'review': {
      const here = viewing.kind === 'step' && viewing.nodeId === pending.nodeId
      // The review panel is the primary content of the screen, so no extra banner while it is open.
      if (here) return null
      body = (
        <Banner
          tone="warn"
          icon="eye"
          title={`${pendingTitle('review')}: "${nameOf(pending.nodeId)}", attempt ${pending.attempt}`}
          actions={
            <Button variant="primary" onClick={onViewReview}>
              Go to the review
            </Button>
          }
        >
          {pending.reason === 'checks_failed' ? 'The checks failed and there is nothing to loop back to. ' : ''}
          Approve it, edit it, or redo the step with feedback.
        </Banner>
      )
      break
    }
  }
  return (
    <div className="pending-area" aria-live="polite">
      {body}
    </div>
  )
}

// ------------------------------------------------------------------ one step

function StepPane({
  project,
  task,
  run,
  nodeId,
  attemptN,
  tab,
  onTab,
  stream,
  nodeNames,
  onSelectAttempt,
  onReveal,
  canRedo,
  onRedo
}: {
  project: Project
  task: TaskSummary
  run: RunState
  nodeId: string
  attemptN?: number
  tab: Tab
  onTab: (t: Tab) => void
  stream: ReturnType<typeof useRunData>['stream']
  nodeNames: Record<string, string>
  onSelectAttempt: (n: number) => void
  onReveal: (path: string) => void
  canRedo: boolean
  onRedo: (nodeId: string, name: string, feedback?: string) => void
}) {
  const node = run.workflow.nodes.find((n) => n.id === nodeId)
  const step = run.steps.find((s) => s.nodeId === nodeId)
  const attempts = step?.attempts ?? []
  const pending = run.pending
  const defaultAttempt = pending && pending.nodeId === nodeId ? pending.attempt : attempts[attempts.length - 1]?.n
  const n = attemptN ?? defaultAttempt
  const attempt = attempts.find((a) => a.n === n)
  const items = useMemo(() => (attempt ? itemsFor(stream, { nodeId, attempt: attempt.n }) : []), [stream, nodeId, attempt])
  const out = useAttemptOutput(task.id, attempt)
  const [textView, setTextView] = useTextView()
  const ask = useAsk(task.id, attempt?.outputPath ? attempt.dir : undefined)
  const askUi = useAskUi()
  const [askWidth, setAskWidth] = usePaneWidth(ASK_PANEL)
  const askBody = useRef<HTMLDivElement>(null)
  const [picked, clearPicked] = useSelectedPassage(!!attempt?.outputPath && tab === 'output')

  if (!node) return <p className="muted pad">This step is not part of the run.</p>
  const isReview = pending?.kind === 'review' && pending.nodeId === nodeId && attempt?.n === pending.attempt
  const previous = attempt ? attempts.find((a) => a.n === attempt.n - 1) : undefined

  return (
    <div className="step-pane">
      <div className="step-strip">
        <div className="row wrap step-line">
          <h3>{node.name}</h3>
          {step && <StatusChip info={STEP_STATUS[step.status]} />}
          <Chip icon={GATE_INFO[node.gate].icon}>{GATE_INFO[node.gate].short}</Chip>
          {attempts.length === 0 && <span className="muted small">This step has not started yet.</span>}
          {canRedo && step?.status === 'done' && attempt && attempt.n === attempts[attempts.length - 1]?.n && (
            <Button small icon="refresh" onClick={() => onRedo(node.id, node.name)} title="Run this step again with your feedback. The steps after it run again too.">
              Redo with feedback…
            </Button>
          )}
        </div>
        {attempts.length > 0 && (
          <div className="attempt-tabs" role="tablist" aria-label={`Attempts of ${node.name}`}>
            {attempts.map((a) => (
              <button key={a.n} type="button" role="tab" aria-selected={a.n === attempt?.n} className={`seg ${a.n === attempt?.n ? 'active' : ''}`} onClick={() => onSelectAttempt(a.n)}>
                <Icon name={STEP_STATUS[a.status].icon} size={13} />
                Attempt {a.n}
                <span className="seg-count">{STEP_STATUS[a.status].label}</span>
              </button>
            ))}
          </div>
        )}
        {attempt && <AttemptMeta attempt={attempt} runClockNow={run.updatedAt} onRevealDir={() => void api.openInEditor(attempt.dir)} />}
      </div>

      {attempt && <Facts key={`${nodeId}-${attempt.n}`} attempt={attempt} onReveal={onReveal} />}

      {attempt && (
        <>
          <div className="tab-row">
            <div className="tabs" role="tablist" aria-label="View">
              <button type="button" role="tab" aria-selected={tab === 'activity'} className={`tab small ${tab === 'activity' ? 'active' : ''}`} onClick={() => onTab('activity')}>
                <Icon name="terminal" /> Activity
              </button>
              <button type="button" role="tab" aria-selected={tab === 'output'} className={`tab small ${tab === 'output' ? 'active' : ''}`} onClick={() => onTab('output')}>
                <Icon name={isReview ? 'eye' : 'file'} /> {isReview ? 'Review' : 'Output'}
              </button>
            </div>
            {tab === 'output' && !isReview && attempt.outputPath && <OutputTools attempt={attempt} out={out} view={textView} onView={setTextView} />}
            {tab === 'output' && attempt.outputPath && (
              <Button
                small
                icon="message"
                className={isReview ? 'push-right' : ''}
                aria-pressed={askUi.open}
                onClick={askUi.toggle}
                title="Ask the agent a question about this output. It only answers; it changes nothing."
              >
                Ask{ask.threads.length > 0 ? ` (${ask.threads.length})` : ''}
              </Button>
            )}
          </div>
          <div className="step-body" ref={askBody} style={{ '--ask-w': `${askWidth}px` } as CSSProperties}>
            <div className="step-content">
              {tab === 'activity' ? (
                <Stream
                  key={`${nodeId}-${attempt.n}`}
                  items={items}
                  repos={project.repos}
                  nodeNames={nodeNames}
                  emptyText={attempt.status === 'running' ? 'Waiting for the agent to start...' : 'No activity was recorded for this attempt.'}
                  onReveal={onReveal}
                />
              ) : isReview && pending?.kind === 'review' ? (
                <div className="review-wrap">
                  <ReviewPanel taskId={task.id} node={node} attempt={attempt} previous={previous} reason={pending.reason} />
                </div>
              ) : (
                <div className="scroll pad">
                  <OutputPane attempt={attempt} out={out} view={textView} />
                </div>
              )}
            </div>
            {tab === 'output' && askUi.open && attempt.outputPath && (
              <>
                <PaneResizer
                  label="Questions panel width"
                  spec={ASK_PANEL}
                  width={askWidth}
                  grows="left"
                  fromPointer={(x) => {
                    const box = askBody.current?.getBoundingClientRect()
                    return box ? Math.min(box.right - x, box.width - OUTPUT_MIN) : ASK_PANEL.default
                  }}
                  onResize={setAskWidth}
                  className="is-ask"
                />
                <AskPanel
                  attemptN={attempt.n}
                  ask={ask}
                  ui={askUi}
                  onUseInRedo={canRedo && step?.status === 'done' && attempt.n === attempts[attempts.length - 1]?.n ? (text) => onRedo(node.id, node.name, text) : undefined}
                />
              </>
            )}
          </div>
          <AskSelectionButton
            picked={picked}
            onAsk={(quote) => {
              clearPicked()
              askUi.ask(quote)
            }}
          />
        </>
      )}
    </div>
  )
}

function AttemptMeta({ attempt, runClockNow, onRevealDir }: { attempt: AttemptState; runClockNow: string; onRevealDir: () => void }) {
  const end = attempt.endedAt ? Date.parse(attempt.endedAt) : Date.parse(runClockNow)
  const duration = end - Date.parse(attempt.startedAt)
  return (
    <p className="small muted attempt-meta">
      {AGENT_LABELS[attempt.agent]}
      {attempt.model ? `, model ${attempt.model}` : ''} · started {clockTime(attempt.startedAt)}
      {duration > 0 ? ` · ${formatDuration(duration)}${attempt.endedAt ? '' : ' so far'}` : ''}
      {attempt.costUsd ? ` · ${formatCost(attempt.costUsd)}` : ''}
      {attempt.edited ? ' · edited by you' : ''}
      {attempt.assumptionsMode ? ' · questions unsupported, proceeds on assumptions' : ''}
      {' · '}
      <button type="button" className="link-btn" onClick={onRevealDir}>
        Open the attempt folder
      </button>
      {attempt.feedback ? <span className="attempt-feedback" title={attempt.feedback}>Input from the previous pass: {attempt.feedback}</span> : null}
    </p>
  )
}

function Facts({ attempt, onReveal }: { attempt: AttemptState; onReveal: (p: string) => void }) {
  const checks = attempt.checkResults ?? []
  const files = attempt.changedFiles ?? []
  const sum = checkSummary(checks)
  if (!checks.length && !files.length) return null
  const parts = [
    checks.length ? `Checks: ${sum.passed} passed${sum.failed ? `, ${sum.failed} failed` : ''}` : null,
    files.length ? plural(files.length, 'changed file') : null
  ].filter(Boolean)
  return (
    <details className="facts">
      <summary>
        <Icon name={sum.failed ? 'x-circle' : 'check-circle'} size={14} /> {parts.join(' · ')}
      </summary>
      <div className="facts-body">
        {checks.length > 0 && (
          <ul className="check-results">
            {checks.map((c, i) => (
              <li key={i} className={c.passed ? 'ok' : 'bad'}>
                <Icon name={c.passed ? 'check' : 'x'} size={13} />
                <span>
                  <span className="sr-only">{c.passed ? 'Passed: ' : 'Failed: '}</span>
                  {describeCheck(c)}. {c.message}
                  {c.output && <pre className="code-block small">{c.output}</pre>}
                </span>
              </li>
            ))}
          </ul>
        )}
        {files.length > 0 && (
          <ul className="changed-files" aria-label="Changed files">
            {files.map((f) => (
              <li key={f}>
                <Icon name="file" size={13} />
                <button type="button" className="link-btn mono" onClick={() => onReveal(f)} title="Show in Finder">
                  {f}
                </button>
              </li>
            ))}
          </ul>
        )}
      </div>
    </details>
  )
}
