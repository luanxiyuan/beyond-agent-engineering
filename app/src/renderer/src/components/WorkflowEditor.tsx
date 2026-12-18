import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties } from 'react'
import type { ImportPreview, Project, SkillInfo, ValidationIssue, WorkflowDef } from '@shared/types'
import { hasErrors, newWorkflow, validateWorkflowDef } from '@shared/workflow'
import { api } from '../api'
import { useApp } from '../context'
import { errorText } from '../lib/format'
import { notify } from '../lib/notify'
import { CANVAS_MIN, STEP_PANEL } from '../lib/panes'
import { usePaneWidth } from '../usePaneWidth'
import {
  addNodeAt,
  deriveNodeId,
  isValidIdText,
  issuesByNode,
  mergeIssues,
  moveNode,
  normalizeWorkflow,
  removeNodeAt,
  renameNodeId,
  sameWorkflow,
  updateNode
} from '../lib/workflowEdit'
import { NodeCanvas } from './NodeCanvas'
import { NodeSettings } from './NodeSettings'
import { PaneResizer } from './PaneResizer'
import { shortcut } from './shortcuts'
import { Banner, Button, Chip, EmptyState, Icon, Spinner, useAction } from './ui'
import { ExportDialog, ImportDialog } from './WorkflowDialogs'

type DialogState = null | { kind: 'export' } | { kind: 'import'; preview: ImportPreview }

interface Props {
  project: Project
  active: boolean
  focus: { nodeId?: string; n: number }
}

const clone = <T,>(v: T): T => JSON.parse(JSON.stringify(v)) as T

/** A new step is named first, so the name field takes the focus once the step settings are on screen. */
function focusNameField() {
  window.setTimeout(() => {
    const el = document.getElementById('ns-name') as HTMLInputElement | null
    el?.focus()
    el?.select()
  }, 30)
}

export function WorkflowEditor({ project, active, focus }: Props) {
  const { agents, setDirty, registerSave } = useApp()
  const [def, setDef] = useState<WorkflowDef | null>(null)
  const [saved, setSaved] = useState<WorkflowDef | null>(null)
  const [loading, setLoading] = useState(true)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [skills, setSkills] = useState<SkillInfo[]>([])
  const [selectedId, setSelectedId] = useState<string | undefined>()
  const [remoteIssues, setRemoteIssues] = useState<ValidationIssue[]>([])
  const [history, setHistory] = useState<WorkflowDef[]>([])
  const [dialog, setDialog] = useState<DialogState>(null)
  const [showIssues, setShowIssues] = useState(false)
  const [notes, setNotes] = useState<string[]>([])
  const [idError, setIdError] = useState<string | null>(null)
  const [selectNonce, setSelectNonce] = useState(0)
  const settingsRef = useRef<HTMLElement>(null)
  const bodyRef = useRef<HTMLDivElement>(null)
  const [stepsWidth, setStepsWidth] = usePaneWidth(STEP_PANEL)
  const [importNotice, setImportNotice] = useState<ImportPreview['missing'] | null>(null)
  const saveAction = useAction()
  const importAction = useAction()

  const autoIds = useRef(new Set<string>())
  const defRef = useRef<WorkflowDef | null>(null)
  defRef.current = def
  const reqId = useRef(0)

  // ---- loading
  const load = useCallback(async () => {
    setLoading(true)
    setLoadError(null)
    try {
      const w = await api.getWorkflow(project.id)
      setDef(w ? clone(w) : null)
      setSaved(w ? clone(w) : null)
      setSelectedId(w?.nodes[0]?.id)
      setHistory([])
      setNotes([])
      setRemoteIssues([])
      autoIds.current.clear()
    } catch (e) {
      setLoadError(errorText(e))
    } finally {
      setLoading(false)
    }
  }, [project.id])

  useEffect(() => {
    void load()
  }, [load])

  useEffect(() => {
    if (!active) return
    api.listSkills(project.id).then(setSkills).catch(() => setSkills([]))
  }, [active, project.id])

  useEffect(() => {
    if (focus.n > 0 && focus.nodeId && defRef.current?.nodes.some((n) => n.id === focus.nodeId)) setSelectedId(focus.nodeId)
  }, [focus.n, focus.nodeId])

  // A newly selected step shows its settings from the top.
  useEffect(() => {
    settingsRef.current?.scrollTo({ top: 0 })
  }, [selectNonce])

  // ---- validation
  const local = useMemo(() => (def ? validateWorkflowDef(normalizeWorkflow(def)) : []), [def])
  useEffect(() => {
    if (!def) {
      setRemoteIssues([])
      return
    }
    const mine = ++reqId.current
    const timer = window.setTimeout(async () => {
      try {
        const r = await api.validateWorkflow(project.id, normalizeWorkflow(def))
        if (reqId.current === mine) setRemoteIssues(r)
      } catch {
        if (reqId.current === mine) setRemoteIssues([])
      }
    }, 350)
    return () => window.clearTimeout(timer)
  }, [def, project.id])

  const issues = useMemo(() => mergeIssues(local, remoteIssues), [local, remoteIssues])
  const counts = useMemo(() => issuesByNode(issues), [issues])
  const errorCount = issues.filter((i) => i.level === 'error').length
  const warningCount = issues.length - errorCount
  const blocked = hasErrors(issues)
  const dirty = def ? !sameWorkflow(def, saved) : false

  useEffect(() => {
    setDirty(dirty)
    return () => setDirty(false)
  }, [dirty, setDirty])

  // ---- editing
  const commit = (next: WorkflowDef, pushHistory = false) => {
    const prev = defRef.current
    if (pushHistory && prev) setHistory((h) => [...h.slice(-29), prev])
    defRef.current = next
    setDef(next)
  }

  const patchNode = (id: string, patch: Parameters<typeof updateNode>[2]) => {
    if (defRef.current) commit(updateNode(defRef.current, id, patch))
  }

  const renameNode = (id: string, name: string) => {
    const cur = defRef.current
    if (!cur) return
    let next = updateNode(cur, id, { name })
    if (autoIds.current.has(id) && name.trim()) {
      const nid = deriveNodeId(next, id, name)
      if (nid !== id) {
        next = renameNodeId(next, id, nid)
        autoIds.current.delete(id)
        autoIds.current.add(nid)
        setSelectedId(nid)
      }
    }
    commit(next)
  }

  const changeId = (id: string, newId: string) => {
    const cur = defRef.current
    if (!cur) return
    if (!isValidIdText(newId)) return setIdError('Use lowercase letters, digits and dashes, starting with a letter or digit.')
    if (newId !== id && cur.nodes.some((n) => n.id === newId)) return setIdError(`Another step already uses the id "${newId}".`)
    setIdError(null)
    autoIds.current.delete(id)
    commit(renameNodeId(cur, id, newId), true)
    setSelectedId(newId)
  }

  const addAt = (index: number) => {
    const cur = defRef.current
    if (!cur) return
    const { def: next, id } = addNodeAt(cur, index)
    autoIds.current.add(id)
    commit(next, true)
    setSelectedId(id)
    setSelectNonce((n) => n + 1)
    setIdError(null)
    focusNameField()
  }

  const removeAt = (index: number) => {
    const cur = defRef.current
    if (!cur) return
    const gone = cur.nodes[index]
    const { def: next, notes: n } = removeNodeAt(cur, index)
    autoIds.current.delete(gone.id)
    commit(next, true)
    setNotes([`Removed "${gone.name || gone.id}".`, ...n])
    if (selectedId === gone.id) setSelectedId((next.nodes[Math.min(index, next.nodes.length - 1)] ?? next.nodes[0])?.id)
  }

  const move = (from: number, to: number) => {
    const cur = defRef.current
    if (cur) commit(moveNode(cur, from, to), true)
  }

  const undo = () => {
    setHistory((h) => {
      const prev = h[h.length - 1]
      if (!prev) return h
      defRef.current = prev
      setDef(prev)
      if (!prev.nodes.some((n) => n.id === selectedId)) setSelectedId(prev.nodes[0]?.id)
      setNotes([])
      return h.slice(0, -1)
    })
  }

  // ---- save
  const save = async () => {
    const cur = defRef.current
    if (!cur) return
    const normalized = normalizeWorkflow(cur)
    await saveAction.run(async () => {
      // Validate the exact content once more so a stale result can never decide.
      const fresh = await api.validateWorkflow(project.id, normalized).catch(() => remoteIssues)
      const current = mergeIssues(validateWorkflowDef(normalized), fresh)
      setRemoteIssues(fresh)
      if (hasErrors(current)) {
        setShowIssues(true)
        notify('Fix the errors first. The workflow cannot be saved while it has errors.', 'error')
        return
      }
      // The workflow is named in its settings, so the saved steps carry that name.
      await api.saveWorkflow(project.id, { ...normalized, name: project.name })
      setSaved(clone(cur))
      autoIds.current.clear()
      setHistory([])
      notify('Workflow saved.', 'ok')
    })
  }
  const saveRef = useRef(save)
  saveRef.current = save

  useEffect(() => {
    registerSave(active ? () => void saveRef.current() : null)
    return () => registerSave(null)
  }, [active, registerSave])

  /** A workflow with no saved steps: start a fresh one in memory with its first step ready to name. */
  const startFresh = () => {
    const { def: next, id } = addNodeAt(newWorkflow(project.name), 0)
    autoIds.current.clear()
    autoIds.current.add(id)
    defRef.current = next
    setDef(next)
    setSaved(null)
    setSelectedId(id)
    setSelectNonce((n) => n + 1)
    setHistory([])
    setNotes([])
    focusNameField()
  }

  const startImport = () =>
    importAction.run(async () => {
      const preview = await api.importPreview(project.id)
      if (preview) setDialog({ kind: 'import', preview })
    })

  // ---- render
  if (loading) {
    return (
      <div className="pad">
        <Spinner label="Loading the workflow" />
      </div>
    )
  }
  if (loadError) {
    return (
      <div className="pad">
        <Banner tone="danger" title="The workflow could not be loaded" actions={<Button onClick={() => void load()}>Try again</Button>}>
          {loadError}
        </Banner>
      </div>
    )
  }

  const dialogs = (
    <>
      {dialog?.kind === 'export' && def && <ExportDialog projectId={project.id} def={def} onClose={() => setDialog(null)} />}
      {dialog?.kind === 'import' && (
        <ImportDialog
          projectId={project.id}
          preview={dialog.preview}
          hasSteps={saved !== null && saved.nodes.length > 0}
          onClose={() => setDialog(null)}
          onApplied={async (_name, preview) => {
            setDialog(null)
            await load()
            setImportNotice(preview.missing)
            notify(`Imported "${preview.workflow.name}".`, 'ok')
          }}
        />
      )}
    </>
  )

  if (!def) {
    return (
      <div className="editor">
        {importAction.error && (
          <div className="pad-x">
            <Banner tone="danger" title="The file could not be imported">
              {importAction.error}
            </Banner>
          </div>
        )}
        <EmptyState
          icon="branch"
          title="This workflow has no steps yet"
          actions={
            <>
              <Button variant="primary" icon="plus" onClick={startFresh}>
                Add the first step
              </Button>
              <Button icon="download" onClick={startImport} busy={importAction.busy}>
                Import a .flow or .zip file
              </Button>
            </>
          }
        >
          A workflow is a list of steps. Each step runs a coding agent, optionally with a skill, and decides how the run continues.
        </EmptyState>
        {dialogs}
      </div>
    )
  }

  const selectedIndex = def.nodes.findIndex((n) => n.id === selectedId)
  const selected = selectedIndex >= 0 ? def.nodes[selectedIndex] : undefined

  return (
    <div className="editor">
      <div className="editor-bar">
        <div className="row wrap bar-status">
          <button type="button" className={`status-btn ${blocked ? 'bad' : warningCount ? 'warn' : 'good'}`} aria-expanded={showIssues} aria-controls="issue-panel" onClick={() => setShowIssues((s) => !s)} disabled={issues.length === 0}>
            <Icon name={blocked ? 'x-circle' : warningCount ? 'alert' : 'check-circle'} />
            {issues.length === 0 ? 'No problems found' : `${errorCount} ${errorCount === 1 ? 'error' : 'errors'}, ${warningCount} ${warningCount === 1 ? 'warning' : 'warnings'}`}
            {issues.length > 0 && <Icon name={showIssues ? 'chevron-down' : 'chevron-right'} size={14} />}
          </button>
          {dirty ? (
            <Chip tone="warn" icon="edit">
              Unsaved changes
            </Chip>
          ) : (
            <Chip tone="ok" icon="check">
              Saved
            </Chip>
          )}
          {blocked && <span className="small muted">Saving is disabled until the errors are fixed.</span>}
        </div>
        <div className="row wrap bar-actions">
          <Button icon="undo" onClick={undo} disabled={history.length === 0} title="Undo the last add, remove, move or id change" aria-label="Undo">
            <span className="undo-text">Undo</span>
          </Button>
          <Button icon="download" onClick={startImport} busy={importAction.busy}>
            Import
          </Button>
          <Button icon="upload" onClick={() => setDialog({ kind: 'export' })} disabled={dirty || !saved} title={dirty || !saved ? 'Save the workflow first. Export uses the saved version.' : undefined}>
            Export
          </Button>
          <Button variant="primary" icon="check" onClick={() => void save()} busy={saveAction.busy} disabled={blocked || !dirty} title={blocked ? 'Fix the errors first' : `Save (${shortcut('S')})`}>
            Save <kbd>{shortcut('S')}</kbd>
          </Button>
        </div>
      </div>

      {showIssues && issues.length > 0 && (
        <ul id="issue-panel" className="issue-list panel-issues" aria-label="Problems in this workflow">
          {issues.map((i, n) => (
            <li key={n} className={`issue ${i.level}`}>
              <Icon name={i.level === 'error' ? 'x-circle' : 'alert'} size={15} />
              <span>
                <strong>{i.level === 'error' ? 'Error' : 'Warning'}.</strong> {i.message}
              </span>
              {i.nodeId && def.nodes.some((x) => x.id === i.nodeId) && (
                <Button small variant="ghost" onClick={() => setSelectedId(i.nodeId)}>
                  Go to step
                </Button>
              )}
            </li>
          ))}
        </ul>
      )}

      <div className="editor-notices">
        {saveAction.error && (
          <Banner tone="danger" title="The workflow was not saved">
            {saveAction.error}
          </Banner>
        )}
        {importAction.error && (
          <Banner tone="danger" title="The file could not be imported">
            {importAction.error}
          </Banner>
        )}
        {importNotice && importNotice.length > 0 && blocked && (
          <Banner
            tone="warn"
            title="Imported, but it cannot run yet"
            actions={
              <Button small onClick={() => setImportNotice(null)}>
                Dismiss
              </Button>
            }
          >
            <ul className="missing-list">
              {importNotice.map((m) => (
                <li key={`${m.kind}-${m.name}`}>
                  <strong>{m.kind === 'skill' ? 'Skill not found' : 'Agent not installed'}:</strong> <span className="mono">{m.name}</span>. {m.fix}
                </li>
              ))}
            </ul>
          </Banner>
        )}
        {notes.length > 0 && (
          <Banner
            tone="info"
            title={notes[0]}
            actions={
              <>
                <Button small icon="undo" onClick={undo}>
                  Undo
                </Button>
                <Button small onClick={() => setNotes([])}>
                  Dismiss
                </Button>
              </>
            }
          >
            {notes.slice(1).map((n) => (
              <div key={n}>{n}</div>
            ))}
          </Banner>
        )}
      </div>

      <div className="editor-body" ref={bodyRef} style={{ '--steps-w': `${stepsWidth}px` } as CSSProperties}>
        <PaneResizer
          label="Step settings width"
          spec={STEP_PANEL}
          width={stepsWidth}
          grows="left"
          fromPointer={(x) => {
            const box = bodyRef.current?.getBoundingClientRect()
            return box ? Math.min(box.right - x, box.width - CANVAS_MIN) : STEP_PANEL.default
          }}
          onResize={setStepsWidth}
          className="is-steps"
        />
        <section className="editor-canvas" aria-label="Workflow canvas">
          {def.nodes.length === 0 && (
            <p className="muted pad-x">No steps yet. Add the first step. Each step runs one agent, optionally with a skill.</p>
          )}
          <NodeCanvas def={def} project={project} agents={agents} selectedId={selected?.id} issues={counts} onSelect={(id) => {
              setSelectedId(id)
              setSelectNonce((n) => n + 1)
              setIdError(null)
            }} onMove={move} onRemove={removeAt} onInsert={addAt} />
        </section>
        <section className="editor-settings" aria-label="Step settings" ref={settingsRef}>
          {selected ? (
            <NodeSettings
              def={def}
              node={selected}
              index={selectedIndex}
              project={project}
              skills={skills}
              agents={agents}
              issues={issues.filter((i) => i.nodeId === selected.id)}
              idError={idError}
              onChange={(patch) => patchNode(selected.id, patch)}
              onRename={(name) => renameNode(selected.id, name)}
              onChangeId={(nid) => changeId(selected.id, nid)}
            />
          ) : (
            <div className="settings-empty muted">
              <Icon name="sliders" size={22} />
              <p>Select a step to edit its settings.</p>
            </div>
          )}
        </section>
      </div>
      {dialogs}
    </div>
  )
}
