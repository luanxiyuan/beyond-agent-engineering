import type { RunState } from '@shared/types'
import { loopLabel } from '../lib/runView'
import { STEP_STATUS } from '../lib/status'
import { Icon } from './ui'

export type Selection = { kind: 'step'; nodeId: string; attempt?: number } | { kind: 'run' } | { kind: 'result' }

interface Props {
  run: RunState
  /** What is being viewed right now. */
  selection: Selection
  /** The node the run is working on or waiting at. */
  currentNodeId?: string
  onSelect: (s: Selection) => void
}

export function StepRail({ run, selection, currentNodeId, onSelect }: Props) {
  return (
    <nav className="rail" aria-label="Steps">
      <ol className="rail-list">
        {run.workflow.nodes.map((node, i) => {
          const step = run.steps.find((s) => s.nodeId === node.id)
          const status = step?.status ?? 'pending'
          const info = STEP_STATUS[status]
          const attempts = step?.attempts.length ?? 0
          const loop = loopLabel(run, node.id)
          const viewing = selection.kind === 'step' && selection.nodeId === node.id
          const current = node.id === currentNodeId && run.status !== 'done'
          return (
            <li key={node.id}>
              <button
                type="button"
                className={`rail-item tone-${info.tone} ${viewing ? 'viewing' : ''} ${current ? 'current' : ''}`}
                aria-current={current ? 'step' : undefined}
                aria-pressed={viewing}
                onClick={() => onSelect({ kind: 'step', nodeId: node.id })}
              >
                <span className="rail-icon">
                  <Icon name={info.icon} size={16} />
                </span>
                <span className="rail-text">
                  <span className="rail-name">
                    {i + 1}. {node.name}
                  </span>
                  <span className="rail-status">{info.label}</span>
                  <span className="rail-extra">
                    {attempts > 0 && <span>{attempts === 1 ? '1 attempt' : `${attempts} attempts`}</span>}
                    {loop && (
                      <span className="rail-loop">
                        <Icon name="loop" size={12} /> {loop}
                      </span>
                    )}
                  </span>
                </span>
              </button>
            </li>
          )
        })}
      </ol>
      <div className="rail-extra-items">
        {run.status === 'done' && (
          <button type="button" className={`rail-item tone-ok ${selection.kind === 'result' ? 'viewing' : ''}`} aria-pressed={selection.kind === 'result'} onClick={() => onSelect({ kind: 'result' })}>
            <span className="rail-icon">
              <Icon name="flag" size={16} />
            </span>
            <span className="rail-text">
              <span className="rail-name">Final result</span>
            </span>
          </button>
        )}
        <button type="button" className={`rail-item ${selection.kind === 'run' ? 'viewing' : ''}`} aria-pressed={selection.kind === 'run'} onClick={() => onSelect({ kind: 'run' })}>
          <span className="rail-icon">
            <Icon name="list" size={16} />
          </span>
          <span className="rail-text">
            <span className="rail-name">Run log</span>
            <span className="rail-status">Start, queue, finish</span>
          </span>
        </button>
      </div>
    </nav>
  )
}
