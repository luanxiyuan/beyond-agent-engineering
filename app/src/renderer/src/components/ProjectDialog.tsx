import { useMemo, useState } from 'react'
import { AGENT_IDS, AGENT_LABELS, WORKFLOW_COLORS, agentUsesModel, type AgentId, type ImportPreview, type Project, type WorkflowColor } from '@shared/types'
import { MAX_EXAMPLE_INPUT_LENGTH } from '@shared/exampleInput'
import { MAX_CATEGORY_LENGTH, normalizeCategory } from '@shared/categories'
import { leastUsedColor } from '@shared/colors'
import { uniqueRepoName } from '@shared/repos'
import { api } from '../api'
import { useApp } from '../context'
import { COLOR_LABELS, colorClass } from '../lib/colors'
import { baseName, defaultOutputFolder, shortPath } from '../lib/format'
import { otherReposNote, skillsLine, stepsLine } from '../lib/importSummary'
import { notify } from '../lib/notify'
import { Banner, Button, Chip, ConfirmDialog, Dialog, Field, Icon, IconButton, useAction } from './ui'

type Props =
  | { mode: 'add'; /** The category the new workflow starts in (that of the selected workflow). */ defaultCategory?: string; onClose: () => void; onSaved: (p: Project) => void }
  | { mode: 'edit'; project: Project; onClose: () => void; onSaved: (p: Project) => void; onRemoved: (id: string) => void }

interface RepoRow {
  path: string
  /** The name the workflow already uses for this repo. New rows get theirs from the folder name. */
  name?: string
  missing?: boolean
}

/** What the list shows as the name of each row: kept names first, then new ones made unique. */
function namesFor(rows: RepoRow[]): string[] {
  const taken = rows.flatMap((r) => (r.name ? [r.name] : []))
  return rows.map((r) => {
    if (r.name) return r.name
    const name = uniqueRepoName(r.path, taken)
    taken.push(name)
    return name
  })
}

export function ProjectDialog(props: Props) {
  const { agents, projects, refreshProjects } = useApp()
  const edit = props.mode === 'edit' ? props.project : null
  const initialRows = (): RepoRow[] => edit?.repos.map((r) => ({ path: r.path, name: r.name, missing: r.missing })) ?? []
  const [rows, setRows] = useState<RepoRow[]>(initialRows)
  // The list as last saved. "Locate" saves right away, so this moves with it.
  const [savedPaths, setSavedPaths] = useState<string[]>(() => initialRows().map((r) => r.path))
  const [repoNote, setRepoNote] = useState<string | null>(null)
  const [name, setName] = useState(edit?.name ?? '')
  const [nameTouched, setNameTouched] = useState(false)
  const [outputFolder, setOutputFolder] = useState(edit?.outputFolder ?? '')
  const [outputTouched, setOutputTouched] = useState(false)
  const [defaultAgent, setDefaultAgent] = useState<AgentId>(edit?.defaultAgent ?? firstInstalled(agents))
  const [defaultModel, setDefaultModel] = useState(edit?.defaultModel ?? '')
  const [color, setColor] = useState<WorkflowColor>(edit?.color ?? leastUsedColor(projects.map((x) => x.color)))
  const [exampleInput, setExampleInput] = useState(edit?.exampleInput ?? '')
  const [exampleTouched, setExampleTouched] = useState(false)
  const [category, setCategory] = useState(edit ? (edit.category ?? '') : (props.mode === 'add' ? props.defaultCategory : undefined) ?? '')
  const categoryNames = useMemo(() => categoryList(projects), [projects])
  const [confirmRemove, setConfirmRemove] = useState(false)
  // New workflows only: start empty, or from a file somebody shared.
  const [source, setSource] = useState<'empty' | 'file'>('empty')
  const [preview, setPreview] = useState<ImportPreview | null>(null)
  const pickFile = useAction()
  const save = useAction()
  const locate = useAction()
  const pickRepo = useAction()

  const agentOptions = useMemo(
    () =>
      AGENT_IDS.map((id) => {
        const info = agents?.find((a) => a.id === id)
        const note = info && !info.installed ? ' (not installed)' : info?.problem ? ' (needs sign-in)' : ''
        return { id, label: `${AGENT_LABELS[id]}${note}` }
      }),
    [agents]
  )
  const names = namesFor(rows)
  const mainPath = rows[0]?.path
  // Until the person types their own, name and output folder follow the main repo (new workflows only).
  const fromFile = props.mode === 'add' && source === 'file' ? preview : null
  const shownName = props.mode === 'add' && !nameTouched ? (fromFile ? fromFile.workflow.name : mainPath ? baseName(mainPath) : '') : name
  const shownOutput = props.mode === 'add' && !outputTouched ? (mainPath ? defaultOutputFolder(mainPath) : '') : outputFolder

  const addRepo = () =>
    pickRepo.run(async () => {
      const p = await api.pickFolder('Choose a git repository')
      if (!p) return
      if (rows.some((r) => r.path === p)) {
        setRepoNote(`"${baseName(p)}" is already in this workflow.`)
        return
      }
      setRepoNote(null)
      setRows((cur) => [...cur, { path: p }])
    })

  const move = (from: number, to: number) =>
    setRows((cur) => {
      const next = [...cur]
      const [row] = next.splice(from, 1)
      next.splice(to, 0, row)
      return next
    })
  const removeRow = (i: number) => {
    setRepoNote(null)
    setRows((cur) => cur.filter((_, n) => n !== i))
  }

  const chooseFile = () =>
    pickFile.run(async () => {
      const p = await api.importPreview()
      if (p) {
        setPreview(p)
        // The example that came with the file is used unless one was written already.
        if (!exampleTouched && !exampleInput.trim() && p.manifest.exampleInput) setExampleInput(p.manifest.exampleInput)
        // A name typed earlier is kept; otherwise the name follows the file. An old "preview expired" message goes away.
        save.setError(null)
      }
    })

  const chooseOutput = async () => {
    const p = await api.pickFolder('Choose the output folder')
    if (p) {
      setOutputFolder(p)
      setOutputTouched(true)
    }
  }

  const reposChanged = rows.length !== savedPaths.length || rows.some((r, i) => r.path !== savedPaths[i])

  const chosenCategory = normalizeCategory(
    category,
    projects.flatMap((x) => (x.category && x.id !== edit?.id ? [x.category] : []))
  )

  const submit = () =>
    save.run(async () => {
      if (props.mode === 'add') {
        const p = await api.addProject({
          repoPaths: rows.map((r) => r.path),
          name: shownName.trim() || undefined,
          outputFolder: outputTouched ? outputFolder.trim() || undefined : undefined,
          defaultAgent,
          defaultModel: defaultModel.trim() || undefined,
          color,
          ...(chosenCategory ? { category: chosenCategory } : {}),
          ...(exampleInput.trim() ? { exampleInput } : {}),
          ...(fromFile ? { fromFlow: fromFile.token } : {})
        })
        props.onSaved(p)
      } else {
        const p = await api.updateProject(props.project.id, {
          name: name.trim(),
          outputFolder: outputFolder.trim(),
          defaultAgent,
          // An empty string clears the workflow default.
          defaultModel: defaultModel.trim(),
          color,
          // An empty string removes the example input.
          exampleInput,
          // An empty string takes the workflow out of its category.
          ...((chosenCategory ?? '') !== (edit?.category ?? '') ? { category: chosenCategory ?? '' } : {}),
          ...(reposChanged ? { repoPaths: rows.map((r) => r.path) } : {})
        })
        notify('Workflow settings saved.', 'ok')
        props.onSaved(p)
      }
    })

  const relocate = (i: number) =>
    locate.run(async () => {
      if (props.mode !== 'edit') return
      const row = rows[i]
      const p = await api.pickFolder(`Locate "${names[i]}"`)
      if (!p || !row.name) return
      const updated = await api.relocateRepo(props.project.id, row.name, p)
      const fresh = updated.repos.find((r) => r.name === row.name)
      if (fresh) {
        setRows((cur) => cur.map((r, n) => (n === i ? { path: fresh.path, name: fresh.name, missing: fresh.missing } : r)))
        setSavedPaths((cur) => cur.map((x, n) => (n === i ? fresh.path : x)))
      }
      notify('Repository located.', 'ok')
      await refreshProjects()
    })

  const remove = () =>
    save.run(async () => {
      if (props.mode !== 'edit') return
      await api.removeProject(props.project.id)
      notify(`Removed "${props.project.name}" from the app. Nothing was deleted from disk.`, 'ok')
      props.onRemoved(props.project.id)
    })

  const canSave = rows.length > 0 && !!shownOutput.trim() && !!shownName.trim() && (props.mode === 'edit' || source === 'empty' || !!preview)

  return (
    <>
      <Dialog
        title={props.mode === 'add' ? 'Add a workflow' : 'Workflow settings'}
        onClose={props.onClose}
        width={600}
        description={
          props.mode === 'add'
            ? 'A workflow is a list of agent steps plus the repositories they work in. Add every repository the work touches, for example the app and its backend.'
            : undefined
        }
        footer={
          <>
            {props.mode === 'edit' && (
              <Button variant="danger" icon="trash" onClick={() => setConfirmRemove(true)} className="push-left">
                Remove workflow
              </Button>
            )}
            <Button onClick={props.onClose}>Cancel</Button>
            <Button variant="primary" onClick={submit} busy={save.busy} disabled={!canSave}>
              {props.mode === 'add' ? 'Add workflow' : 'Save'}
            </Button>
          </>
        }
      >
        <form
          className="stack"
          onSubmit={(e) => {
            e.preventDefault()
            if (canSave) void submit()
          }}
        >
          {save.error && <Banner tone="danger" title="This could not be saved">{save.error}</Banner>}
          {locate.error && <Banner tone="danger" title="This folder could not be used">{locate.error}</Banner>}
          {pickRepo.error && <Banner tone="danger" title="This folder could not be used">{pickRepo.error}</Banner>}

          {props.mode === 'add' && (
            <fieldset className="field plain">
              <legend className="field-label">Start from</legend>
              <div className="radio-list">
                <label className={`radio ${source === 'empty' ? 'on' : ''}`}>
                  <input type="radio" name="pd-source" checked={source === 'empty'} onChange={() => setSource('empty')} />
                  <span>
                    <strong>Empty workflow</strong>
                    <span className="small muted block-text">Add the steps yourself in the Workflow tab.</span>
                  </span>
                </label>
                <label className={`radio ${source === 'file' ? 'on' : ''}`}>
                  <input type="radio" name="pd-source" checked={source === 'file'} onChange={() => setSource('file')} />
                  <span>
                    <strong>A shared workflow file</strong>
                    <span className="small muted block-text">Use a .flow or .zip file somebody exported and sent you. You can change everything afterwards.</span>
                  </span>
                </label>
              </div>
              {source === 'file' && (
                <div className="import-summary">
                  {pickFile.error && <Banner tone="danger" title="This file could not be used">{pickFile.error}</Banner>}
                  {preview ? <ImportSummary preview={preview} onChange={() => void chooseFile()} busy={pickFile.busy} /> : (
                    <div>
                      <Button icon="download" onClick={() => void chooseFile()} busy={pickFile.busy}>
                        Choose file…
                      </Button>
                    </div>
                  )}
                </div>
              )}
            </fieldset>
          )}

          <Field
            label="Repositories"
            hint="The first one is the main repository."
            help="Agents start in the main repository, and skill paths and check commands are relative to it. The agents can read and change all of the repositories."
            htmlFor="pd-repos"
          >
            {({ describedBy }) => (
              <div className="stack tight">
                {rows.length === 0 ? (
                  <p className="muted small" id="pd-repos">
                    No repository yet. Add at least one.
                  </p>
                ) : (
                  <ul id="pd-repos" className="repo-list" aria-label="Repositories" aria-describedby={describedBy}>
                    {rows.map((r, i) => (
                      <li key={r.path} className="repo-row">
                        <div className="repo-main">
                          <div className="row wrap tight">
                            <strong>{names[i]}</strong>
                            {i === 0 && <Chip tone="info">Main</Chip>}
                            {r.missing && <Chip tone="warn">Not found</Chip>}
                          </div>
                          <span className="muted mono small" title={r.path}>
                            {shortPath(r.path, 56)}
                          </span>
                        </div>
                        <div className="row tight">
                          {r.missing && props.mode === 'edit' && r.name && (
                            <Button small icon="folder" onClick={() => void relocate(i)} busy={locate.busy}>
                              Locate…
                            </Button>
                          )}
                          {i > 0 && (
                            <Button small onClick={() => move(i, 0)} aria-label={`Make ${names[i]} the main repository`}>
                              Make main
                            </Button>
                          )}
                          <IconButton icon="arrow-up" label={`Move ${names[i]} up`} disabled={i === 0} onClick={() => move(i, i - 1)} />
                          <IconButton icon="arrow-down" label={`Move ${names[i]} down`} disabled={i === rows.length - 1} onClick={() => move(i, i + 1)} />
                          <IconButton icon="trash" label={`Remove ${names[i]}`} disabled={rows.length === 1} onClick={() => removeRow(i)} />
                        </div>
                      </li>
                    ))}
                  </ul>
                )}
                {repoNote && (
                  <div className="field-hint" role="status">
                    {repoNote}
                  </div>
                )}
                <div>
                  <Button icon="plus" onClick={() => void addRepo()} busy={pickRepo.busy}>
                    Add repository…
                  </Button>
                </div>
              </div>
            )}
          </Field>

          <Field label="Name" htmlFor="pd-name">
            {({ id }) => (
              <input
                id={id}
                className="input"
                value={shownName}
                data-autofocus
                onChange={(e) => {
                  setName(e.target.value)
                  setNameTouched(true)
                }}
              />
            )}
          </Field>

          <Field label="Category" htmlFor="pd-category" hint="Optional. Type a new name to create a category.">
            {({ id, describedBy }) => (
              <>
                <input
                  id={id}
                  className="input"
                  list="pd-category-list"
                  value={category}
                  maxLength={MAX_CATEGORY_LENGTH}
                  placeholder="No category"
                  autoComplete="off"
                  aria-describedby={describedBy}
                  onChange={(e) => setCategory(e.target.value)}
                />
                <datalist id="pd-category-list">
                  {categoryNames.map((c) => (
                    <option key={c} value={c} />
                  ))}
                </datalist>
              </>
            )}
          </Field>

          <Field
            label="Example input"
            htmlFor="pd-example"
            hint={`Optional. ${exampleInput.length}/${MAX_EXAMPLE_INPUT_LENGTH}`}
            help="A sample of what a task of this workflow is given. It is the starting text of every new task of this workflow, which can be edited there."
          >
            {({ id, describedBy }) => (
              <textarea
                id={id}
                className="textarea"
                rows={4}
                value={exampleInput}
                maxLength={MAX_EXAMPLE_INPUT_LENGTH}
                spellCheck={false}
                placeholder={'For example:\n# Requirement\nAdd a dark mode toggle to the settings screen.'}
                aria-describedby={describedBy}
                onChange={(e) => {
                  setExampleInput(e.target.value)
                  setExampleTouched(true)
                }}
              />
            )}
          </Field>

          <fieldset className="field plain">
            <legend className="field-label">Color</legend>
            <div className="color-picker" role="radiogroup" aria-label="Color of the workflow icon">
              {WORKFLOW_COLORS.map((c) => (
                <label key={c} className={`swatch ${colorClass(c)} ${color === c ? 'on' : ''}`} title={COLOR_LABELS[c]}>
                  <input type="radio" name="pd-color" value={c} checked={color === c} aria-label={COLOR_LABELS[c]} onChange={() => setColor(c)} />
                  <span className="dot" aria-hidden="true" />
                </label>
              ))}
            </div>
            <span className="field-hint">Marks this workflow in the sidebar.</span>
          </fieldset>

          <Field
            label="Output folder"
            hint="Task folders are created here."
            help={`The app creates the folder if it is missing.${mainPath ? ` Default: ${defaultOutputFolder(mainPath)}` : ''}`}
            htmlFor="pd-out"
          >
            {({ id, describedBy }) => (
              <div className="row">
                <input
                  id={id}
                  className="input grow mono"
                  value={shownOutput}
                  aria-describedby={describedBy}
                  onChange={(e) => {
                    setOutputFolder(e.target.value)
                    setOutputTouched(true)
                  }}
                />
                <Button onClick={chooseOutput}>Choose...</Button>
              </div>
            )}
          </Field>

          <div className="grid-2">
            <Field label="Default agent" htmlFor="pd-agent">
              {({ id }) => (
                <select id={id} className="select" value={defaultAgent} onChange={(e) => setDefaultAgent(e.target.value as AgentId)}>
                  {agentOptions.map((o) => (
                    <option key={o.id} value={o.id}>
                      {o.label}
                    </option>
                  ))}
                </select>
              )}
            </Field>
            <Field
              label="Default model"
              hint={agentUsesModel(defaultAgent) ? undefined : `${AGENT_LABELS[defaultAgent]} uses the model set in its own configuration.`}
              help={agentUsesModel(defaultAgent) ? "Leave it empty to use the agent's own default model." : undefined}
              htmlFor="pd-model"
            >
              {({ id, describedBy }) => (
                <input id={id} className="input" value={defaultModel} placeholder="Agent default" disabled={!agentUsesModel(defaultAgent)} aria-describedby={describedBy} onChange={(e) => setDefaultModel(e.target.value)} />
              )}
            </Field>
          </div>
          <button type="submit" hidden />
        </form>
      </Dialog>
      {confirmRemove && props.mode === 'edit' && (
        <ConfirmDialog
          title={`Remove "${props.project.name}"?`}
          confirmLabel="Remove from the app"
          danger
          onCancel={() => setConfirmRemove(false)}
          onConfirm={() => {
            setConfirmRemove(false)
            void remove()
          }}
        >
          <p>The workflow and its task list disappear from this app.</p>
          <p>
            <strong>Nothing is deleted from disk.</strong> The repositories and the task folders stay where they are.
          </p>
        </ConfirmDialog>
      )}
    </>
  )
}

/** What a shared file contains, before the workflow is created from it. */
function ImportSummary({ preview, onChange, busy }: { preview: ImportPreview; onChange: () => void; busy: boolean }) {
  const steps = preview.workflow.nodes
  const skills = skillsLine(preview.manifest)
  const repos = otherReposNote(preview.manifest)
  const agents = preview.missing.filter((m) => m.kind === 'agent')
  return (
    <div className="stack tight" aria-label="Contents of the file">
      <div className="row wrap tight">
        <Icon name="file" size={16} />
        <strong className="mono small">{preview.fileName}</strong>
        <Button small onClick={onChange} busy={busy}>
          Change file…
        </Button>
      </div>
      <div>
        <strong>{preview.workflow.name}</strong> <span className="muted">· {stepsLine(steps.length)}</span>
        <ol className="import-steps small">
          {steps.map((n) => (
            <li key={n.id}>{n.name || n.id}</li>
          ))}
        </ol>
      </div>
      {skills && (
        <div className="small">
          {skills}
          <ul className="import-skills mono small">
            {preview.manifest.skills.map((k) => (
              <li key={k}>{k}</li>
            ))}
          </ul>
        </div>
      )}
      {repos && <div className="small">{repos}</div>}
      {agents.map((m) => (
        <div key={m.name} className="small import-warn">
          <Icon name="alert" size={14} /> <strong>{m.name} is not installed.</strong> {m.fix}
        </div>
      ))}
    </div>
  )
}

function firstInstalled(agents: { id: AgentId; installed: boolean; problem?: string }[] | null): AgentId {
  return agents?.find((a) => a.installed && !a.problem)?.id ?? agents?.find((a) => a.installed)?.id ?? 'claude'
}

const categoryList = (projects: Project[]): string[] => [...new Set(projects.flatMap((p) => (p.category ? [p.category] : [])))]
