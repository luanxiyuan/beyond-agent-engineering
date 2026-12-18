import { Fragment, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react'
import { AGENT_LABELS, type AgentInfo, type Project, type WorkflowDef } from '@shared/types'
import { GATE_INFO, PERMISSION_INFO } from '../lib/status'
import { baseName } from '../lib/format'
import { loopSpans, type NodeIssueCount } from '../lib/workflowEdit'
import { Button, Chip, Icon, IconButton } from './ui'

interface Props {
  def: WorkflowDef
  project: Project
  agents: AgentInfo[] | null
  selectedId?: string
  issues: Record<string, NodeIssueCount>
  onSelect: (id: string) => void
  onMove: (from: number, to: number) => void
  onRemove: (index: number) => void
  onInsert: (index: number) => void
}

const LANE = 26

export function NodeCanvas({ def, project, agents, selectedId, issues, onSelect, onMove, onRemove, onInsert }: Props) {
  const listRef = useRef<HTMLOListElement>(null)
  const cardRefs = useRef<Record<string, HTMLElement | null>>({})
  const [geometry, setGeometry] = useState<{ ys: Record<string, number>; height: number }>({ ys: {}, height: 0 })
  const spans = useMemo(() => loopSpans(def), [def])
  const lanes = spans.reduce((m, s) => Math.max(m, s.lane + 1), 0)
  const gutter = lanes ? 22 + lanes * LANE : 0

  // Measure where each card sits so loop-back arrows can be drawn next to them.
  useLayoutEffect(() => {
    const measure = () => {
      const ys: Record<string, number> = {}
      for (const n of def.nodes) {
        const el = cardRefs.current[n.id]
        if (el) ys[n.id] = el.offsetTop + el.offsetHeight / 2
      }
      const height = listRef.current?.offsetHeight ?? 0
      setGeometry((g) => (g.height === height && JSON.stringify(g.ys) === JSON.stringify(ys) ? g : { ys, height }))
    }
    measure()
    const ro = new ResizeObserver(measure)
    if (listRef.current) ro.observe(listRef.current)
    for (const el of Object.values(cardRefs.current)) if (el) ro.observe(el)
    return () => ro.disconnect()
  }, [def, issues])

  const focusCard = (id: string) => requestAnimationFrame(() => document.getElementById(`node-btn-${id}`)?.focus())

  const onKey = (e: KeyboardEvent, index: number) => {
    if (e.altKey && (e.key === 'ArrowUp' || e.key === 'ArrowDown')) {
      e.preventDefault()
      const to = e.key === 'ArrowUp' ? index - 1 : index + 1
      if (to >= 0 && to < def.nodes.length) {
        onMove(index, to)
        focusCard(def.nodes[index].id)
      }
    } else if (!e.altKey && !e.metaKey && !e.ctrlKey && (e.key === 'ArrowUp' || e.key === 'ArrowDown')) {
      const to = e.key === 'ArrowUp' ? index - 1 : index + 1
      const target = def.nodes[to]
      if (target) {
        e.preventDefault()
        document.getElementById(`node-btn-${target.id}`)?.focus()
      }
    }
  }

  return (
    <div className="canvas">
      <div className="canvas-start" aria-hidden="true">
        <Icon name="play" size={12} /> Start with the task input
      </div>
      <div className="node-wrap" style={{ paddingRight: gutter }}>
      <ol className="node-list" ref={listRef} aria-label="Workflow steps">
        {def.nodes.map((n, i) => {
          const selected = n.id === selectedId
          const counts = issues[n.id]
          const gate = GATE_INFO[n.gate]
          const agentLabel = n.agent ? AGENT_LABELS[n.agent] : null
          const agentMissing = n.agent ? agents?.find((a) => a.id === n.agent)?.installed === false : false
          const target = n.onFail ? def.nodes.find((m) => m.id === n.onFail?.goto) : undefined
          return (
            <Fragment key={n.id}>
              <li className="node-item">
                <div
                  ref={(el) => {
                    cardRefs.current[n.id] = el
                  }}
                  className={`node-card ${selected ? 'selected' : ''} ${counts?.errors ? 'has-error' : counts?.warnings ? 'has-warning' : ''}`}
                >
                  <button
                    id={`node-btn-${n.id}`}
                    type="button"
                    className="node-main"
                    aria-pressed={selected}
                    aria-label={`Step ${i + 1}: ${n.name || 'Untitled'}. ${selected ? 'Selected.' : 'Select to edit.'} Alt plus arrow keys move it.`}
                    onClick={() => onSelect(n.id)}
                    onKeyDown={(e) => onKey(e, i)}
                  >
                    <span className="node-num" aria-hidden="true">
                      {i + 1}
                    </span>
                    <span className="node-body">
                      <span className="node-name">{n.name || 'Untitled step'}</span>
                      <span className="node-meta">
                        <Chip icon={gate.icon} tone={n.gate === 'review' ? 'info' : 'neutral'}>
                          {gate.short}
                        </Chip>
                        <Chip icon={n.skill ? 'file' : 'edit'} title={n.skill}>
                          {n.skill ? baseName(n.skill) : 'Prompt only'}
                        </Chip>
                        {agentLabel && (
                          <Chip icon="bot" tone={agentMissing ? 'warn' : 'neutral'}>
                            {agentLabel}
                          </Chip>
                        )}
                        {n.model && <Chip>{n.model}</Chip>}
                        <Chip icon="shield" title={PERMISSION_INFO[n.permissions]?.description}>
                          {PERMISSION_INFO[n.permissions]?.label ?? n.permissions}
                        </Chip>
                        {!!n.checks?.length && (
                          <Chip icon="check">
                            {n.checks.length} {n.checks.length === 1 ? 'check' : 'checks'}
                          </Chip>
                        )}
                        {counts?.errors ? (
                          <Chip tone="danger" icon="x-circle">
                            {counts.errors} {counts.errors === 1 ? 'error' : 'errors'}
                          </Chip>
                        ) : null}
                        {counts?.warnings ? (
                          <Chip tone="warn" icon="alert">
                            {counts.warnings} {counts.warnings === 1 ? 'warning' : 'warnings'}
                          </Chip>
                        ) : null}
                      </span>
                      {n.onFail && (
                        <span className="node-loop">
                          <Icon name="loop" size={13} /> On fail: back to {target ? `"${target.name || target.id}"` : `"${n.onFail.goto}" (missing)`}, max {Number.isFinite(n.onFail.maxIterations) ? n.onFail.maxIterations : '?'}
                        </span>
                      )}
                    </span>
                  </button>
                  <div className="node-actions">
                    <IconButton icon="arrow-up" label={`Move "${n.name || n.id}" up`} disabled={i === 0} onClick={() => onMove(i, i - 1)} />
                    <IconButton icon="arrow-down" label={`Move "${n.name || n.id}" down`} disabled={i === def.nodes.length - 1} onClick={() => onMove(i, i + 1)} />
                    <IconButton icon="trash" label={`Remove "${n.name || n.id}"`} onClick={() => onRemove(i)} />
                  </div>
                </div>
              </li>
              <li className="connector" aria-hidden={i === def.nodes.length - 1 ? undefined : undefined}>
                <span className="connector-line" aria-hidden="true" />
                {i < def.nodes.length - 1 ? (
                  <button type="button" className="connector-add" aria-label={`Insert a step after "${n.name || n.id}"`} title="Insert a step here" onClick={() => onInsert(i + 1)}>
                    <Icon name="plus" size={12} />
                  </button>
                ) : (
                  <span className="connector-end" aria-hidden="true">
                    <Icon name="arrow-down" size={12} />
                  </span>
                )}
              </li>
            </Fragment>
          )
        })}
      </ol>
      {lanes > 0 && geometry.height > 0 && (
        <svg className="loop-layer" width={gutter} height={geometry.height} aria-hidden="true">
          {spans.map((s) => {
            const yFrom = geometry.ys[def.nodes[s.from].id]
            const yTo = geometry.ys[def.nodes[s.to].id]
            if (yFrom === undefined || yTo === undefined) return null
            const x = 14 + s.lane * LANE
            const mid = (yFrom + yTo) / 2
            return (
              <g key={`${s.from}-${s.to}`} className="loop-arrow">
                <path d={`M0 ${yFrom} H${x} V${yTo} H6`} fill="none" />
                <path d={`M0 ${yTo} l8 -5 v10 z`} className="loop-head" />
                <text transform={`translate(${x - 5} ${mid}) rotate(-90)`} textAnchor="middle">
                  loop, max {s.max}
                </text>
              </g>
            )
          })}
        </svg>
      )}
      </div>
      <div className="canvas-end">
        <Button icon="plus" onClick={() => onInsert(def.nodes.length)}>
          Add step
        </Button>
        {def.nodes.length > 0 && (
          <span className="muted small">
            <Icon name="flag" size={12} /> Result of the last step is the final result
          </span>
        )}
      </div>

    </div>
  )
}
