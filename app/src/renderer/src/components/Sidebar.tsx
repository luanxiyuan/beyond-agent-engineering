import { useEffect, useRef, useState, type DragEvent, type KeyboardEvent, type SyntheticEvent } from 'react'
import { createPortal } from 'react-dom'
import type { ProjectPlacement } from '@shared/api'
import { MAX_CATEGORY_LENGTH } from '@shared/categories'
import type { AgentInfo, Project } from '@shared/types'
import { colorClass } from '../lib/colors'
import { initials } from '../lib/sidebar'
import { shortcut } from './shortcuts'
import { categoryNames, groupProjects, visibleGroups, moveCategory, moveCategoryBy, moveWithinCategory, moveWorkflow, positionOf, renameCategory, type DropTarget } from '../lib/layout'
import { Button, Chip, Dialog, Icon, IconButton } from './ui'

interface Props {
  projects: Project[]
  selectedId?: string
  agents: AgentInfo[] | null
  onSelect: (id: string) => void
  /** Selects the workflow and goes straight to its Workflow tab. */
  onOpenWorkflow: (id: string) => void
  onAdd: () => void
  /** Saves a new order and categories. Resolves to false when that failed. */
  onArrange: (items: ProjectPlacement[]) => Promise<boolean>
  onRefreshAgents: () => Promise<void>
  /** Shown as a narrow strip of icons. */
  collapsed: boolean
  onToggleCollapsed: () => void
}

const COLLAPSED_KEY = 'swc.collapsedCategories'

function readCollapsed(): Set<string> {
  try {
    const raw: unknown = JSON.parse(window.localStorage.getItem(COLLAPSED_KEY) ?? '[]')
    return new Set(Array.isArray(raw) ? raw.filter((x): x is string => typeof x === 'string') : [])
  } catch {
    return new Set()
  }
}

/** What is being dragged. */
type Drag = { kind: 'workflow'; id: string } | { kind: 'category'; name: string }
/** Where it would land: a line above or below a row or header, or "into" a header (the top of that section). */
type Mark = { key: string; where: 'before' | 'after' | 'into' }

const NO_CATEGORY = 'No category'
const headKey = (category?: string) => `cat:${category ?? ''}`
const rowKey = (id: string) => `wf:${id}`

export function Sidebar({ projects, selectedId, agents, onSelect, onOpenWorkflow, onAdd, onArrange, onRefreshAgents, collapsed: isStrip, onToggleCollapsed }: Props) {
  const [refreshing, setRefreshing] = useState(false)
  const [showAgents, setShowAgents] = useState(false)
  const [collapsed, setCollapsed] = useState<Set<string>>(readCollapsed)
  const [renaming, setRenaming] = useState<string | null>(null)
  const [drag, setDrag] = useState<Drag | null>(null)
  const [mark, setMark] = useState<Mark | null>(null)
  const [announcement, setAnnouncement] = useState('')
  // In the strip the names are not on screen, so a label is shown beside the square under the pointer or the keyboard focus.
  const [tip, setTip] = useState<StripTip | null>(null)
  useEffect(() => setTip(null), [isStrip])
  const focusAfter = useRef<string | null>(null)
  const summary = agentSummary(agents)
  const refresh = async () => {
    setRefreshing(true)
    try {
      await onRefreshAgents()
    } finally {
      setRefreshing(false)
    }
  }

  const allGroups = groupProjects(projects)
  const hasCategories = allGroups.length > 1
  // A "No category" header with nothing under it is not shown. While a workflow is dragged, a drop zone for it is added
  // at the end of the list (not at the top, so the rows do not jump when the drag starts).
  const groups = visibleGroups(allGroups)
  const showNoCategoryDrop = drag?.kind === 'workflow' && hasCategories && !groups.some((g) => g.category === undefined)

  // After a keyboard move the list is redrawn; the control that was used gets the focus back.
  useEffect(() => {
    const want = focusAfter.current
    if (!want) return
    focusAfter.current = null
    document.querySelector<HTMLElement>(want)?.focus()
  }, [projects])

  const toggle = (name: string) =>
    setCollapsed((prev) => {
      const next = new Set(prev)
      if (!next.delete(name)) next.add(name)
      try {
        window.localStorage.setItem(COLLAPSED_KEY, JSON.stringify([...next]))
      } catch {
        /* the setting is only a convenience */
      }
      return next
    })

  const apply = async (items: ProjectPlacement[], announce?: string, focus?: string): Promise<void> => {
    const same = items.length === projects.length && items.every((it, i) => it.id === projects[i].id && (it.category ?? undefined) === (projects[i].category ?? undefined))
    if (same) return
    if (focus) focusAfter.current = focus
    const ok = await onArrange(items)
    if (!ok) focusAfter.current = null
    else if (announce) setAnnouncement(announce)
  }

  // ---- keyboard: Alt+ArrowUp / Alt+ArrowDown
  const keyDelta = (e: KeyboardEvent): -1 | 1 | 0 => (e.altKey && !e.ctrlKey && !e.metaKey ? (e.key === 'ArrowUp' ? -1 : e.key === 'ArrowDown' ? 1 : 0) : 0)

  const onWorkflowKey = (e: KeyboardEvent, p: Project) => {
    const delta = keyDelta(e)
    if (!delta) return
    e.preventDefault()
    const pos = positionOf(projects, p.id)
    const next = moveWithinCategory(projects, p.id, delta)
    const after = positionOf(next.map((x) => ({ id: x.id, category: x.category })), p.id)
    if (!pos || !after || after.index === pos.index) {
      setAnnouncement(`${p.name} is already ${delta < 0 ? 'first' : 'last'}${pos?.category ? ` in ${pos.category}` : ''}.`)
      return
    }
    void apply(next, `${p.name} moved to position ${after.index} of ${after.count}${after.category ? ` in ${after.category}` : ''}.`, `[data-proj-id="${p.id}"] .proj`)
  }

  const onCategoryKey = (e: KeyboardEvent, name: string) => {
    const delta = keyDelta(e)
    if (!delta) return
    e.preventDefault()
    const names = categoryNames(projects)
    const at = names.indexOf(name)
    const to = at + delta
    if (to < 0 || to >= names.length) {
      setAnnouncement(`${name} is already ${delta < 0 ? 'first' : 'last'}.`)
      return
    }
    void apply(moveCategoryBy(projects, name, delta), `${name} moved to position ${to + 1} of ${names.length} categories.`, `[data-cat="${CSS.escape(name)}"] .cat-toggle`)
  }

  // ---- drag and drop
  const endDrag = () => {
    setDrag(null)
    setMark(null)
  }
  const half = (e: DragEvent<HTMLElement>): 'before' | 'after' => {
    const r = e.currentTarget.getBoundingClientRect()
    return e.clientY < r.top + r.height / 2 ? 'before' : 'after'
  }
  const overMark = (next: Mark | null) =>
    setMark((m) => (m?.key === next?.key && m?.where === next?.where ? m : next))

  const overRow = (e: DragEvent<HTMLElement>, p: Project) => {
    if (drag?.kind !== 'workflow') return
    e.preventDefault()
    e.dataTransfer.dropEffect = 'move'
    overMark(drag.id === p.id ? null : { key: rowKey(p.id), where: half(e) })
  }
  const dropOnRow = (e: DragEvent<HTMLElement>, p: Project) => {
    if (drag?.kind !== 'workflow') return
    e.preventDefault()
    const target: DropTarget = half(e) === 'before' ? { beforeId: p.id } : { afterId: p.id }
    const id = drag.id
    endDrag()
    if (id !== p.id) void apply(moveWorkflow(projects, id, target), `${nameOf(projects, id)} moved.`)
  }
  const overHead = (e: DragEvent<HTMLElement>, category?: string) => {
    if (!drag) return
    if (drag.kind === 'workflow') overMark({ key: headKey(category), where: 'into' })
    else if (category && category !== drag.name) overMark({ key: headKey(category), where: 'before' })
    else return overMark(null)
    e.preventDefault()
    e.dataTransfer.dropEffect = 'move'
  }
  const dropOnHead = (e: DragEvent<HTMLElement>, category?: string) => {
    if (!drag) return
    e.preventDefault()
    const dragged = drag
    endDrag()
    if (dragged.kind === 'workflow') void apply(moveWorkflow(projects, dragged.id, { top: true, category }), `${nameOf(projects, dragged.id)} moved to ${category ?? NO_CATEGORY}.`)
    else if (category && category !== dragged.name) void apply(moveCategory(projects, dragged.name, category), `${dragged.name} moved.`)
  }
  const startDrag = (e: DragEvent<HTMLElement>, d: Drag) => {
    // Typing in the rename field must not start a drag.
    if ((e.target as HTMLElement).tagName === 'INPUT') return e.preventDefault()
    e.dataTransfer.effectAllowed = 'move'
    e.dataTransfer.setData('text/plain', d.kind === 'workflow' ? d.id : d.name)
    setDrag(d)
  }

  const commitRename = (from: string, to: string) => {
    setRenaming(null)
    if (to.trim() === from) return
    void apply(renameCategory(projects, from, to), to.trim() ? `${from} renamed to ${to.trim()}.` : `${from} removed. Its workflows have no category.`)
    if (collapsed.has(from)) toggle(from)
  }

  const rowClass = (key: string, extra = '') => {
    const m = mark?.key === key ? ` drop-${mark.where}` : ''
    return `${extra}${m}`
  }

  const tipFor = (title: string, lines: string[] = []) => ({
    // A native `title` did not show in the app window, and it would be cut off by the strip anyway.
    title: undefined,
    onMouseEnter: (e: SyntheticEvent<HTMLElement>) => setTip(tipAt(e.currentTarget, title, lines)),
    onFocus: (e: SyntheticEvent<HTMLElement>) => e.currentTarget.matches(':focus-visible') && setTip(tipAt(e.currentTarget, title, lines)),
    onMouseLeave: () => setTip(null),
    onBlur: () => setTip(null)
  })

  // ---- the narrow strip: one square per workflow, the add button and the agents
  if (isStrip) {
    return (
      <aside className="sidebar strip" aria-label="Workflows and agents">
        <IconButton icon="sidebar" label={`Expand the sidebar (${shortcut('B')})`} aria-expanded={false} className="strip-toggle" onClick={onToggleCollapsed} {...tipFor('Expand the sidebar', [shortcut('B')])} />
        <nav className="strip-list" aria-label="Workflows">
          {groups.map((g, gi) => [
            gi > 0 && <div key={`sep-${gi}`} className="strip-sep" role="separator" />,
            ...g.items.map((p) => (
              <button
                key={p.id}
                type="button"
                data-proj-id={p.id}
                className={`strip-wf ${p.missing ? 'missing' : colorClass(p.color)}${p.id === selectedId ? ' selected' : ''}`}
                aria-current={p.id === selectedId ? 'page' : undefined}
                aria-label={p.missing ? `${p.name} (a repo is missing)` : p.name}
                aria-keyshortcuts="Alt+ArrowUp Alt+ArrowDown"
                {...tipFor(p.name, [...(g.category ? [g.category] : []), ...p.repos.map((r) => `${r.name}${r.missing ? ' (not found)' : ''}`)])}
                onClick={() => onSelect(p.id)}
                onKeyDown={(e) => onWorkflowKey(e, p)}
              >
                {p.missing ? <Icon name="alert" size={16} /> : <span className="strip-letters">{initials(p.name)}</span>}
              </button>
            ))
          ])}
        </nav>
        <div className="strip-bottom">
          <IconButton icon="plus" label="Add workflow" className="strip-add" onClick={onAdd} {...tipFor('Add workflow')} />
          <button type="button" className="strip-agents" aria-haspopup="dialog" aria-label={`Agents: ${summary.text}`} onClick={() => setShowAgents(true)} {...tipFor('Agents', [summary.text])}>
            <Icon name="bot" />
            <span className={`strip-dot ${summary.tone}`} aria-hidden="true" />
          </button>
        </div>
        <div className="sr-only" role="status" aria-live="polite">
          {announcement}
        </div>
        {showAgents && <AgentsDialog agents={agents} refreshing={refreshing} onRefresh={refresh} onClose={() => setShowAgents(false)} />}
        {tip && createPortal(<StripTipView tip={tip} />, document.body)}
      </aside>
    )
  }

  return (
    <aside className="sidebar" aria-label="Workflows and agents">
      <div className="brand">
        <Icon name="layers" size={18} />
        <span className="brand-name">AgentLanes</span>
        <IconButton icon="sidebar" label={`Collapse the sidebar (${shortcut('B')})`} aria-expanded={true} className="strip-toggle" onClick={onToggleCollapsed} />
      </div>

      <nav className="side-section" aria-label="Workflows">
        <div className="side-title">
          <span>Workflows</span>
        </div>
        {projects.length === 0 ? (
          <p className="muted small side-empty">No workflows yet.</p>
        ) : (
          <ul className="proj-list">
            {groups.map((g) => {
              const name = g.category
              const isCollapsed = !!name && collapsed.has(name)
              return [
                hasCategories && (
                  <li
                    key={headKey(name)}
                    className={rowClass(headKey(name), `cat-head${name ? '' : ' none'}${drag?.kind === 'category' && drag.name === name ? ' dragging' : ''}`)}
                    data-cat={name ?? ''}
                    draggable={!!name && renaming !== name}
                    onDragStart={name ? (e) => startDrag(e, { kind: 'category', name }) : undefined}
                    onDragEnd={endDrag}
                    onDragOver={(e) => overHead(e, name)}
                    onDrop={(e) => dropOnHead(e, name)}
                  >
                    {name && renaming === name ? (
                      <RenameField initial={name} onDone={(to) => commitRename(name, to)} onCancel={() => setRenaming(null)} />
                    ) : (
                      <>
                        <button
                          type="button"
                          className="cat-toggle"
                          aria-expanded={name ? !isCollapsed : true}
                          disabled={!name}
                          onClick={() => name && toggle(name)}
                          onKeyDown={name ? (e) => onCategoryKey(e, name) : undefined}
                          aria-keyshortcuts={name ? 'Alt+ArrowUp Alt+ArrowDown' : undefined}
                          title={name ? `${name}. Alt+Up or Alt+Down moves this category.` : undefined}
                        >
                          {name && <Icon name={isCollapsed ? 'chevron-right' : 'chevron-down'} size={14} />}
                          <span className="cat-name">{name ?? NO_CATEGORY}</span>
                          <span className="cat-count">{g.items.length}</span>
                        </button>
                        {name && (
                          <button type="button" className="cat-rename" aria-label={`Rename the category ${name}`} title="Rename this category" onClick={() => setRenaming(name)}>
                            <Icon name="edit" size={13} />
                          </button>
                        )}
                      </>
                    )}
                  </li>
                ),
                ...(isCollapsed
                  ? []
                  : g.items.map((p) => (
                      <li
                        key={p.id}
                        data-proj-id={p.id}
                        className={rowClass(rowKey(p.id), `proj-row${p.id === selectedId ? ' selected' : ''}${hasCategories ? ' in-category' : ''}${drag?.kind === 'workflow' && drag.id === p.id ? ' dragging' : ''}`)}
                        draggable
                        onDragStart={(e) => startDrag(e, { kind: 'workflow', id: p.id })}
                        onDragEnd={endDrag}
                        onDragOver={(e) => overRow(e, p)}
                        onDrop={(e) => dropOnRow(e, p)}
                      >
                        <button
                          type="button"
                          className="proj"
                          aria-current={p.id === selectedId ? 'page' : undefined}
                          aria-keyshortcuts="Alt+ArrowUp Alt+ArrowDown"
                          onClick={() => onSelect(p.id)}
                          onKeyDown={(e) => onWorkflowKey(e, p)}
                          title={`${repoTitle(p)}\n\nDrag, or press Alt+Up / Alt+Down, to change the order.`}
                        >
                          <Icon name={p.missing ? 'alert' : 'workflow'} className={p.missing ? '' : colorClass(p.color)} />
                          <span className="proj-name">{p.name}</span>
                          {p.missing && <Chip tone="warn">Missing</Chip>}
                        </button>
                        <button type="button" className="proj-open" aria-label={`Open the steps of ${p.name}`} title="Open the workflow steps" onClick={() => onOpenWorkflow(p.id)}>
                          <Icon name="branch" size={15} />
                        </button>
                      </li>
                    )))
              ]
            })}
            {showNoCategoryDrop && (
              <li
                key={headKey(undefined)}
                className={rowClass(headKey(undefined), 'cat-head none drop-zone')}
                data-cat=""
                onDragOver={(e) => overHead(e, undefined)}
                onDrop={(e) => dropOnHead(e, undefined)}
              >
                <span className="cat-toggle">
                  <span className="cat-name">Drop here for no category</span>
                </span>
              </li>
            )}
          </ul>
        )}
        <Button icon="plus" className="block" onClick={onAdd}>
          Add workflow
        </Button>
        <div className="sr-only" role="status" aria-live="polite">
          {announcement}
        </div>
      </nav>

      <button type="button" className="agents-entry" onClick={() => setShowAgents(true)} aria-haspopup="dialog">
        <Icon name="bot" />
        <span className="agents-entry-label">Agents</span>
        <span className={`agents-entry-status ${summary.tone}`}>
          {summary.tone !== 'ok' && summary.tone !== 'wait' && <Icon name="alert" size={14} />}
          {summary.text}
        </span>
      </button>
      {showAgents && <AgentsDialog agents={agents} refreshing={refreshing} onRefresh={refresh} onClose={() => setShowAgents(false)} />}
    </aside>
  )
}

interface StripTip {
  title: string
  lines: string[]
  x: number
  y: number
}

/** A label for the square, shown to its right and centered on it. */
const tipAt = (el: HTMLElement, title: string, lines: string[]): StripTip => {
  const r = el.getBoundingClientRect()
  return { title, lines, x: r.right + 8, y: r.top + r.height / 2 }
}

function StripTipView({ tip }: { tip: StripTip }) {
  return (
    <div className="strip-tip" role="tooltip" style={{ left: tip.x, top: tip.y }}>
      <div className="strip-tip-title">{tip.title}</div>
      {tip.lines.map((l, i) => (
        <div key={i} className="strip-tip-line">
          {l}
        </div>
      ))}
    </div>
  )
}

const nameOf = (projects: Project[], id: string) => projects.find((p) => p.id === id)?.name ?? 'The workflow'

/** The name of a category, edited in place. Enter or leaving the field saves, Escape cancels. */
function RenameField({ initial, onDone, onCancel }: { initial: string; onDone: (name: string) => void; onCancel: () => void }) {
  const [value, setValue] = useState(initial)
  const finished = useRef(false)
  const finish = (fn: () => void) => {
    if (finished.current) return
    finished.current = true
    fn()
  }
  return (
    <input
      className="input cat-rename-input"
      aria-label={`New name for the category ${initial}`}
      value={value}
      maxLength={MAX_CATEGORY_LENGTH}
      autoFocus
      onFocus={(e) => e.currentTarget.select()}
      onChange={(e) => setValue(e.target.value)}
      onBlur={() => finish(() => onDone(value))}
      onKeyDown={(e) => {
        if (e.key === 'Enter') {
          e.preventDefault()
          finish(() => onDone(value))
        } else if (e.key === 'Escape') {
          e.preventDefault()
          finish(onCancel)
        }
      }}
    />
  )
}

function repoTitle(p: Project): string {
  const lines = p.repos.map((r) => `${r.name}: ${r.path}${r.missing ? ' (not found)' : ''}`)
  return lines.join('\n')
}

type AgentState = 'ok' | 'problem' | 'missing'
const stateOf = (a: AgentInfo): AgentState => (!a.installed ? 'missing' : a.problem ? 'problem' : 'ok')

function agentSummary(agents: AgentInfo[] | null): { text: string; tone: 'ok' | 'warn' | 'wait' } {
  if (agents === null) return { text: 'Checking…', tone: 'wait' }
  const ready = agents.filter((a) => stateOf(a) === 'ok').length
  return { text: `${ready} of ${agents.length} ready`, tone: ready === agents.length && ready > 0 ? 'ok' : 'warn' }
}

function AgentsDialog({
  agents,
  refreshing,
  onRefresh,
  onClose
}: {
  agents: AgentInfo[] | null
  refreshing: boolean
  onRefresh: () => Promise<void>
  onClose: () => void
}) {
  return (
    <Dialog
      title="Agents on this machine"
      onClose={onClose}
      width={460}
      description="The coding agents this app can run steps with. They use the sign-in you already have in your terminal."
      footer={
        <>
          <Button icon="refresh" onClick={() => void onRefresh()} busy={refreshing}>
            Check again
          </Button>
          <Button variant="primary" onClick={onClose}>
            Close
          </Button>
        </>
      }
    >
      {agents === null ? (
        <p className="muted">Checking…</p>
      ) : agents.length === 0 ? (
        <p className="muted">The agents could not be checked. Press Check again.</p>
      ) : (
        <ul className="agent-list" aria-label="Agents">
          {agents.map((a) => {
            const state = stateOf(a)
            return (
              <li key={a.id} className={`agent ${state}`}>
                <Icon name={state === 'ok' ? 'check-circle' : state === 'problem' ? 'alert' : 'x-circle'} />
                <div>
                  <div className="agent-name">{a.label}</div>
                  <div className="small muted">{state === 'ok' ? `Installed, version ${a.version ?? 'unknown'}` : a.installed ? a.problem : 'Not installed'}</div>
                  {a.installed && state === 'ok' && !a.questionsSupported && (
                    <div className="small muted">Questions are not shown in the app. It proceeds on assumptions.</div>
                  )}
                  {state !== 'ok' && a.fix && <div className="small agent-fix">{a.fix}</div>}
                </div>
              </li>
            )
          })}
        </ul>
      )}
    </Dialog>
  )
}
