// Labels, icons and rules that turn engine states into what the user sees.
// Status is always text plus an icon, never colour alone.

import type { GateMode, Permissions, RunState, StepStatus, TaskStatus } from '@shared/types'
import type { IconName } from './icons'

export type Tone = 'neutral' | 'info' | 'ok' | 'warn' | 'danger'

export interface StatusInfo {
  label: string
  icon: IconName
  tone: Tone
  spin?: boolean
}

export const TASK_STATUS: Record<TaskStatus, StatusInfo> = {
  not_started: { label: 'Not started', icon: 'circle', tone: 'neutral' },
  queued: { label: 'Queued', icon: 'clock', tone: 'neutral' },
  running: { label: 'Running', icon: 'spinner', tone: 'info', spin: true },
  waiting: { label: 'Waiting for you', icon: 'help', tone: 'warn' },
  failed: { label: 'Failed', icon: 'x-circle', tone: 'danger' },
  stopped: { label: 'Stopped', icon: 'stop', tone: 'neutral' },
  interrupted: { label: 'Interrupted', icon: 'pause', tone: 'warn' },
  done: { label: 'Done', icon: 'check-circle', tone: 'ok' }
}

export const STEP_STATUS: Record<StepStatus, StatusInfo> = {
  pending: { label: 'Not started', icon: 'circle', tone: 'neutral' },
  running: { label: 'Running', icon: 'spinner', tone: 'info', spin: true },
  waiting_input: { label: 'Waiting for you', icon: 'help', tone: 'warn' },
  waiting_review: { label: 'Needs your review', icon: 'eye', tone: 'warn' },
  done: { label: 'Done', icon: 'check-circle', tone: 'ok' },
  failed: { label: 'Failed', icon: 'x-circle', tone: 'danger' },
  stopped: { label: 'Stopped', icon: 'stop', tone: 'neutral' },
  interrupted: { label: 'Interrupted', icon: 'pause', tone: 'warn' }
}

export const GATE_INFO: Record<GateMode, { label: string; short: string; description: string; icon: IconName }> = {
  review: {
    label: 'Review',
    short: 'Review',
    description: 'Pause after this step and ask me to approve, edit or redo the output.',
    icon: 'eye'
  },
  auto: {
    label: 'Auto',
    short: 'Auto',
    description: 'Continue to the next step right away. No pause.',
    icon: 'bolt'
  },
  auto_unless_blocked: {
    label: 'Auto unless blocked',
    short: 'Auto unless blocked',
    description: 'Continue when all checks pass. If a check fails, loop back, or pause once the loop limit is reached.',
    icon: 'flag'
  }
}

export const GATE_ORDER: GateMode[] = ['review', 'auto', 'auto_unless_blocked']

export const PERMISSION_INFO: Record<Permissions, { label: string; description: string }> = {
  read_only: { label: 'Read only', description: 'The agent can read files but not change anything.' },
  edit: { label: 'Edit files', description: 'The agent can edit files. Other actions such as running commands ask you first.' },
  edit_and_run: { label: 'Edit files and run commands', description: 'The agent can edit files and run commands without asking.' }
}

export const PERMISSION_ORDER: Permissions[] = ['read_only', 'edit', 'edit_and_run']

/** What the user may do with a run right now. */
export interface RunActions {
  canStart: boolean
  canStop: boolean
  canResume: boolean
  canRetry: boolean
  canRerun: boolean
  /** An earlier, finished step can be redone with feedback. */
  canRedo: boolean
}

export function runActions(run: RunState | null | undefined, repoMissing = false): RunActions {
  if (!run) return { canStart: !repoMissing, canStop: false, canResume: false, canRetry: false, canRerun: false, canRedo: false }
  const failedPending = run.pending?.kind === 'error'
  return {
    canStart: false,
    // A running step, a question, a review, a loop-limit pause and a place in the queue can all be stopped. Stopping frees the repos.
    canStop: run.status === 'running' || run.status === 'queued' || run.status === 'waiting',
    canResume: !repoMissing && (run.status === 'stopped' || run.status === 'interrupted'),
    canRetry: !repoMissing && run.status === 'failed' && failedPending,
    // Any finished run can be started over from the first step. Its results are kept.
    canRerun: !repoMissing && ['done', 'failed', 'stopped', 'interrupted'].includes(run.status),
    // Also while the task waits for a review or a loop-limit decision: the reason to look back is often found there.
    canRedo:
      !repoMissing &&
      (['done', 'failed', 'stopped', 'interrupted'].includes(run.status) || (run.status === 'waiting' && (run.pending?.kind === 'review' || run.pending?.kind === 'loop_limit')))
  }
}

/** Short sentence under the task name on the board and in the run header. */
export function taskLine(status: TaskStatus, stepName?: string, stepIndex?: number, stepCount?: number): string {
  const where = stepName ? `${stepName}${stepIndex !== undefined && stepCount ? ` (step ${stepIndex + 1} of ${stepCount})` : ''}` : ''
  switch (status) {
    case 'not_started':
      return 'Ready to start'
    case 'queued':
      return 'Waiting for the repo to be free'
    case 'running':
      return where ? `Running: ${where}` : 'Running'
    case 'waiting':
      return where ? `Needs you at: ${where}` : 'Needs you'
    case 'failed':
      return where ? `Failed at: ${where}` : 'Failed'
    case 'stopped':
      return where ? `Stopped at: ${where}` : 'Stopped'
    case 'interrupted':
      return where ? `Interrupted at: ${where}` : 'Interrupted'
    case 'done':
      return 'All steps finished'
  }
}

/** Heading of the pinned banner for each kind of pending interaction. */
export function pendingTitle(kind: NonNullable<RunState['pending']>['kind']): string {
  switch (kind) {
    case 'question':
      return 'The agent has a question'
    case 'permission':
      return 'The agent asks for permission'
    case 'review':
      return 'Review needed'
    case 'loop_limit':
      return 'Loop limit reached'
    case 'error':
      return 'The step failed'
  }
}
