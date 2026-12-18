import { useEffect, useRef, useState } from 'react'
import { AGENT_IDS, AGENT_LABELS, agentUsesModel, type AgentId, type AgentInfo, type Check, type GateMode, type NodeDef, type Permissions, type Project, type SkillInfo, type ValidationIssue, type WorkflowDef } from '@shared/types'
import { isExternalSkill } from '@shared/repos'
import { DEFAULT_MAX_ITERATIONS } from '@shared/workflow'
import { api } from '../api'
import { errorText } from '../lib/format'
import { notify } from '../lib/notify'
import { GATE_INFO, GATE_ORDER, PERMISSION_INFO, PERMISSION_ORDER } from '../lib/status'
import { CHECK_LABELS, DEFAULT_COMMAND_TIMEOUT_SEC, availableRefs, defaultCheck, defaultOnFail, isValidIdText } from '../lib/workflowEdit'
import { Button, Field, Fold, HelpTip, Icon, IconButton } from './ui'

interface Props {
  def: WorkflowDef
  node: NodeDef
  index: number
  project: Project
  skills: SkillInfo[]
  agents: AgentInfo[] | null
  issues: ValidationIssue[]
  idError: string | null
  onChange: (patch: Partial<NodeDef>) => void
  onRename: (name: string) => void
  onChangeId: (id: string) => void
}

/** Short names for the buttons that add a check (the full wording is the tooltip and the kind list of a check). */
const ADD_CHECK_LABELS: Record<Check['kind'], string> = { file_exists: 'File exists', command: 'Command', verdict_file: 'Verdict file' }

/** A command check that runs in another repo, or in the main one when `repo` is empty. */
function withRepo(check: Extract<Check, { kind: 'command' }>, repo: string | undefined): Check {
  const { repo: _previous, ...rest } = check
  return repo ? { ...rest, repo } : rest
}

export function NodeSettings({ def, node, index, project, skills, agents, issues, idError, onChange, onRename, onChangeId }: Props) {
  const promptRef = useRef<HTMLTextAreaElement>(null)
  const [editId, setEditId] = useState(false)
  const [idDraft, setIdDraft] = useState(node.id)
  useEffect(() => {
    setIdDraft(node.id)
    setEditId(false)
  }, [node.id])
  const refs = availableRefs(def, index)
  const earlier = def.nodes.slice(0, index)
  const multi = project.repos.length > 1
  const repoSkills = skills.filter((s) => !s.external)
  const machineSkills = skills.filter((s) => s.external)
  const externalSkill = isExternalSkill(node.skill ?? '')
  const chooseSkillFolder = async () => {
    try {
      const folder = await api.pickFolder('Choose a skill folder (the folder that contains SKILL.md)')
      if (!folder) return
      const info = await api.inspectSkill(folder)
      setPickedSkill(info)
      onChange({ skill: info.path })
    } catch (e) {
      notify(errorText(e), 'error')
    }
  }
  // A folder that was chosen with the folder picker is not in the list that was loaded before.
  const [pickedSkill, setPickedSkill] = useState<SkillInfo | null>(null)
  const skillInfo = skills.find((s) => s.path === (node.skill ?? '').trim()) ?? (pickedSkill && pickedSkill.path === (node.skill ?? '').trim() ? pickedSkill : undefined)

  const insertAtCursor = (text: string) => {
    const el = promptRef.current
    const cur = node.prompt ?? ''
    if (!el) {
      onChange({ prompt: cur + text })
      return
    }
    const a = el.selectionStart ?? cur.length
    const b = el.selectionEnd ?? cur.length
    onChange({ prompt: cur.slice(0, a) + text + cur.slice(b) })
    requestAnimationFrame(() => {
      el.focus()
      el.setSelectionRange(a + text.length, a + text.length)
    })
  }

  const setCheck = (i: number, check: Check) => onChange({ checks: (node.checks ?? []).map((c, j) => (j === i ? check : c)) })
  const removeCheck = (i: number) => onChange({ checks: (node.checks ?? []).filter((_, j) => j !== i) })
  const addCheck = (kind: Check['kind']) => onChange({ checks: [...(node.checks ?? []), defaultCheck(kind)] })

  const toggleInput = (value: string, on: boolean) => {
    const cur = node.inputs ?? []
    onChange({ inputs: on ? [...cur.filter((x) => x !== value), value] : cur.filter((x) => x !== value) })
  }
  const knownRefs = new Set(refs.map((r) => r.value))
  const unknownInputs = (node.inputs ?? []).filter((r) => !knownRefs.has(r.replace(/^\{\{\s*|\s*\}\}$/g, '')) && !knownRefs.has(r))

  const agentInfo = (id: AgentId) => agents?.find((a) => a.id === id)

  return (
    <div className="settings">
      <div className="settings-head">
        <h2>
          Step {index + 1}: {node.name || 'Untitled step'}
        </h2>
      </div>

      {issues.length > 0 && (
        <ul className="issue-list" aria-label="Problems with this step">
          {issues.map((i, n) => (
            <li key={n} className={`issue ${i.level}`}>
              <Icon name={i.level === 'error' ? 'x-circle' : 'alert'} size={15} />
              <span>
                <strong>{i.level === 'error' ? 'Error' : 'Warning'}.</strong> {i.message}
              </span>
            </li>
          ))}
        </ul>
      )}

      <section className="set-section">
        <Field label="Name" htmlFor="ns-name">
          {({ id }) => <input id={id} className="input" value={node.name} onChange={(e) => onRename(e.target.value)} />}
        </Field>
        <div className="field">
          <div className="field-label-row">
            <span className="field-label">Id</span>
            <HelpTip label="More about the step id">
              Made from the name. Other steps refer to this one as <code>{`steps.${node.id}.output`}</code>. Changing it updates those references.
            </HelpTip>
          </div>
          {editId ? (
            <div className="row">
              <input
                className="input mono grow"
                aria-label="Step id"
                value={idDraft}
                onChange={(e) => setIdDraft(e.target.value)}
                aria-invalid={!isValidIdText(idDraft)}
              />
              <Button
                variant="primary"
                small
                disabled={!isValidIdText(idDraft)}
                onClick={() => {
                  onChangeId(idDraft)
                  setEditId(false)
                }}
              >
                Apply
              </Button>
              <Button
                small
                onClick={() => {
                  setIdDraft(node.id)
                  setEditId(false)
                }}
              >
                Cancel
              </Button>
            </div>
          ) : (
            <div className="row">
              <code className="id-chip">{node.id}</code>
              <Button
                variant="ghost"
                small
                onClick={() => {
                  setIdDraft(node.id)
                  setEditId(true)
                }}
              >
                Change
              </Button>
            </div>
          )}
          {idError && (
            <div className="field-error" role="alert">
              <Icon name="alert" size={14} /> {idError}
            </div>
          )}
        </div>
      </section>

      <section className="set-section">
        <h3>What it runs</h3>
        <Field
          label="Skill (optional)"
          help={
            <>
              A folder that contains <code>SKILL.md</code>: {multi ? 'a path inside the main repository, "repository-name:path" for another repository, ' : 'a path inside the repository, '}or a folder anywhere on this computer. Pick one below, choose a folder, or type the path.
              {externalSkill && ' A folder on this computer is copied for every attempt, so the version that was used is kept with the attempt. A shared file carries it only when the skills are bundled.'}
            </>
          }
          htmlFor="ns-skill"
        >
          {({ id, describedBy }) => (
            <>
              <div className="row">
                <input
                  id={id}
                  className="input mono grow"
                  list="ns-skill-list"
                  value={node.skill ?? ''}
                  placeholder="No skill"
                  aria-describedby={describedBy}
                  onChange={(e) => onChange({ skill: e.target.value })}
                />
                {node.skill && <IconButton icon="x" label="Clear the skill" onClick={() => onChange({ skill: '' })} />}
                <IconButton icon="folder" label="Choose a skill folder on this computer" onClick={() => void chooseSkillFolder()} />
              </div>
              {!node.skill?.trim() && skills.length > 0 && <div className="field-hint">Pick a skill below, or leave it empty to use the prompt alone.</div>}
              <datalist id="ns-skill-list">
                {skills.map((s) => (
                  <option key={s.path} value={s.path}>
                    {multi ? `${s.name} (${s.repo})` : s.name}
                  </option>
                ))}
              </datalist>
              {skillInfo?.description && <div className="field-hint">{skillInfo.description}</div>}
              {repoSkills.length > 0 && (
                <Fold key={`repo-${node.id}`} title={multi ? 'Skills in the repositories' : 'Skills in the repository'} summary={String(repoSkills.length)} open>
                  <div className="chip-row" role="group" aria-label="Skills found in the repositories">
                    {repoSkills.map((s) => (
                      <button key={s.path} type="button" className={`pick ${node.skill === s.path ? 'on' : ''}`} aria-pressed={node.skill === s.path} onClick={() => onChange({ skill: s.path })} title={s.description}>
                        {s.name}
                        {multi && <span className="pick-repo"> · {s.repo}</span>}
                      </button>
                    ))}
                  </div>
                </Fold>
              )}
              {machineSkills.length > 0 && (
                <Fold key={`machine-${node.id}-${externalSkill}`} title="Skills of yours on this computer" summary={String(machineSkills.length)} open={externalSkill}>
                  <div className="chip-row" role="group" aria-label="Skills on this computer">
                    {machineSkills.map((s) => (
                      <button key={s.path} type="button" className={`pick ${node.skill === s.path ? 'on' : ''}`} aria-pressed={node.skill === s.path} onClick={() => onChange({ skill: s.path })} title={`${s.path}${s.description ? `\n${s.description}` : ''}`}>
                        {s.name}
                        <span className="pick-repo"> · {s.repo}</span>
                      </button>
                    ))}
                  </div>
                </Fold>
              )}
              {repoSkills.length === 0 && machineSkills.length === 0 && <div className="field-hint">No skills were found. Choose a folder or type a path.</div>}
            </>
          )}
        </Field>

        <Field label={node.skill?.trim() ? 'Prompt (optional with a skill)' : 'Prompt'} htmlFor="ns-prompt" hint={undefined}>
          {({ id }) => (
            <>
              <textarea id={id} ref={promptRef} className="textarea" rows={6} value={node.prompt ?? ''} placeholder="Tell the agent what to do in this step." onChange={(e) => onChange({ prompt: e.target.value })} />
              <details className="help">
                <summary>Placeholders you can use</summary>
                <p className="small muted">The app fills these in before the agent starts. Press one to insert it at the cursor.</p>
                <div className="chip-row">
                  {refs.map((r) => (
                    <button key={r.value} type="button" className="pick" onClick={() => insertAtCursor(`{{${r.value}}}`)} title={r.label}>
                      {`{{${r.value}}}`}
                    </button>
                  ))}
                </div>
                <p className="small muted">A step can only use the output of steps before it.</p>
              </details>
            </>
          )}
        </Field>

        <Fold
          key={`inputs-${node.id}`}
          title={
            <>
              Inputs{' '}
              <HelpTip label="More about inputs">
                What this step receives. With nothing ticked it gets the defaults: the task input for the first step, and the previous step's output after that.
              </HelpTip>
            </>
          }
          summary={(node.inputs ?? []).length ? `${(node.inputs ?? []).length} chosen` : 'Defaults'}
          open={(node.inputs ?? []).length > 0}
        >
          <div className="check-list">
            {refs.map((r) => (
              <label key={r.value} className="check">
                <input type="checkbox" checked={(node.inputs ?? []).includes(r.value)} onChange={(e) => toggleInput(r.value, e.target.checked)} />
                <span>{r.label}</span>
                <code className="muted">{r.value}</code>
              </label>
            ))}
            {unknownInputs.map((r) => (
              <label key={r} className="check bad">
                <input type="checkbox" checked onChange={() => toggleInput(r, false)} />
                <span>
                  <Icon name="alert" size={13} /> Unknown input, untick to remove
                </span>
                <code>{r}</code>
              </label>
            ))}
          </div>
        </Fold>
      </section>

      <section className="set-section">
        <h3>Agent</h3>
        <div className="grid-2">
          <Field label="Agent" htmlFor="ns-agent">
            {({ id }) => (
              <select id={id} className="select" value={node.agent ?? ''} onChange={(e) => onChange({ agent: (e.target.value || undefined) as AgentId | undefined })}>
                <option value="">Workflow default ({AGENT_LABELS[project.defaultAgent]})</option>
                {AGENT_IDS.map((a) => {
                  const info = agentInfo(a)
                  return (
                    <option key={a} value={a}>
                      {AGENT_LABELS[a]}
                      {info && !info.installed ? ' (not installed)' : ''}
                    </option>
                  )
                })}
              </select>
            )}
          </Field>
          <Field
            label="Model"
            htmlFor="ns-model"
            // An agent that picks its own model says so right under the box, since the box is disabled. For the others the rule is behind the "?".
            hint={!agentUsesModel(node.agent ?? project.defaultAgent) ? `${AGENT_LABELS[node.agent ?? project.defaultAgent]} uses the model set in its own configuration.` : undefined}
            help={
              agentUsesModel(node.agent ?? project.defaultAgent)
                ? node.model?.trim()
                  ? 'Used for this step only. Clear it to use the workflow default.'
                  : `Empty means the workflow default: ${project.defaultModel?.trim() || "the agent's own default model"}.`
                : undefined
            }
          >
            {({ id, describedBy }) => (
              <div className="row">
                <input id={id} className="input grow" value={node.model ?? ''} placeholder="Project default" disabled={!agentUsesModel(node.agent ?? project.defaultAgent)} aria-describedby={describedBy} onChange={(e) => onChange({ model: e.target.value })} />
                {node.model && agentUsesModel(node.agent ?? project.defaultAgent) && <IconButton icon="x" label="Clear the model and use the project default" onClick={() => onChange({ model: '' })} />}
              </div>
            )}
          </Field>
        </div>
        <Field
          label="Permissions"
          htmlFor="ns-perm"
          hint={PERMISSION_INFO[node.permissions].description}
          help="What the agent may do without asking you. Anything beyond this still asks you first. A question or permission request is never answered automatically."
        >
          {({ id, describedBy }) => (
            <select id={id} className="select" aria-describedby={describedBy} value={node.permissions} onChange={(e) => onChange({ permissions: e.target.value as Permissions })}>
              {PERMISSION_ORDER.map((p: Permissions) => (
                <option key={p} value={p}>
                  {PERMISSION_INFO[p].label}
                </option>
              ))}
            </select>
          )}
        </Field>
      </section>

      <section className="set-section">
        <h3>When the step ends</h3>
        <fieldset className="field plain">
          <legend className="field-label">Gate</legend>
          <div className="radio-list">
            {GATE_ORDER.map((g: GateMode) => (
              <label key={g} className={`radio ${node.gate === g ? 'on' : ''}`}>
                <input type="radio" name={`gate-${node.id}`} checked={node.gate === g} onChange={() => onChange({ gate: g })} />
                <span>
                  <strong>{GATE_INFO[g].label}</strong>
                  <span className="small muted block-text">{GATE_INFO[g].description}</span>
                </span>
              </label>
            ))}
          </div>
        </fieldset>
      </section>

      <section className="set-section">
        <div className="section-title">
          <h3>Checks</h3>
          <HelpTip label="More about checks">Objective tests of the step result. With the gate "Auto unless blocked" they decide whether the run continues.</HelpTip>
        </div>
        {(node.checks ?? []).length > 0 && (
        <ul className="check-editor">
          {(node.checks ?? []).map((c, i) => (
            <li key={i} className="check-row">
              <div className="row">
                <select
                  className="select grow"
                  aria-label={`Check ${i + 1} kind`}
                  value={c.kind}
                  onChange={(e) => setCheck(i, defaultCheck(e.target.value as Check['kind']))}
                >
                  {(Object.keys(CHECK_LABELS) as Check['kind'][]).map((kind) => (
                    <option key={kind} value={kind}>
                      {CHECK_LABELS[kind]}
                    </option>
                  ))}
                </select>
                <IconButton icon="trash" label={`Remove check ${i + 1}`} onClick={() => removeCheck(i)} />
              </div>
              {c.kind === 'command' ? (
                <div className="grid-cmd">
                  <input className="input mono" aria-label={`Check ${i + 1} command`} placeholder="npm test" value={c.command} onChange={(e) => setCheck(i, { ...c, command: e.target.value })} />
                  <label className="inline-label">
                    <span className="small muted">Timeout (s)</span>
                    <input
                      className="input"
                      type="number"
                      min={1}
                      aria-label={`Check ${i + 1} timeout in seconds`}
                      placeholder={String(DEFAULT_COMMAND_TIMEOUT_SEC)}
                      value={c.timeoutSec ?? ''}
                      onChange={(e) => setCheck(i, { ...c, timeoutSec: e.target.value === '' ? undefined : Number(e.target.value) })}
                    />
                  </label>
                  {multi && (
                    <label className="inline-label span-2">
                      <span className="small muted">Run in</span>
                      <select
                        className="select"
                        aria-label={`Check ${i + 1} repository`}
                        value={c.repo ?? project.repos[0].name}
                        onChange={(e) => setCheck(i, withRepo(c, e.target.value === project.repos[0].name ? undefined : e.target.value))}
                      >
                        {project.repos.map((r, n) => (
                          <option key={r.name} value={r.name}>
                            {r.name}
                            {n === 0 ? ' (main)' : ''}
                          </option>
                        ))}
                      </select>
                    </label>
                  )}
                  <div className="field-hint span-2">
                    Passes on exit code 0.{' '}
                    <HelpTip label="More about command checks">
                      Runs in {multi ? 'the chosen repository' : 'the repository'}. After the timeout it counts as failed (default {DEFAULT_COMMAND_TIMEOUT_SEC / 60} minutes).
                    </HelpTip>
                  </div>
                </div>
              ) : (
                <>
                  <input
                    className="input mono"
                    aria-label={`Check ${i + 1} file path`}
                    placeholder={c.kind === 'file_exists' ? 'output.md (default)' : 'verdict.json (default)'}
                    value={c.path ?? ''}
                    onChange={(e) => setCheck(i, { ...c, path: e.target.value })}
                  />
                  <div className="field-hint">
                    {c.kind === 'file_exists' ? 'A non-empty file in the attempt folder.' : 'A verdict written by the step.'}{' '}
                    <HelpTip label={c.kind === 'file_exists' ? 'More about file checks' : 'More about verdict checks'}>
                      {c.kind === 'file_exists'
                        ? 'A non-empty file in the attempt folder. Empty means the main output file.'
                        : 'JSON written by the step: {"verdict":"pass" or "fail","issues":[...]}. Empty means verdict.json.'}
                    </HelpTip>
                  </div>
                </>
              )}
            </li>
          ))}
        </ul>
        )}
        <div className="row wrap" role="group" aria-label="Add a check">
          {(Object.keys(CHECK_LABELS) as Check['kind'][]).map((kind) => (
            <Button key={kind} small icon="plus" onClick={() => addCheck(kind)} title={CHECK_LABELS[kind]}>
              {ADD_CHECK_LABELS[kind]}
            </Button>
          ))}
        </div>
      </section>

      <section className="set-section">
        <div className="section-title">
          <h3>Loop back</h3>
          <HelpTip label="More about looping back">When a check fails, the run can go back to an earlier step and try again, up to a number of passes. Then it pauses and asks you.</HelpTip>
        </div>
        <label className={`check ${index === 0 ? 'disabled' : ''}`}>
          <input
            type="checkbox"
            checked={!!node.onFail}
            disabled={index === 0}
            onChange={(e) => onChange({ onFail: e.target.checked ? defaultOnFail(def, index) : undefined })}
          />
          <span>Go back to an earlier step when a check fails</span>
        </label>
        {index === 0 && <div className="field-hint">The first step has no earlier step to go back to.</div>}
        {node.onFail && (
          <div className="stack">
            <div className="grid-2">
              <Field label="Go back to" htmlFor="ns-goto">
                {({ id }) => (
                  <select id={id} className="select" value={node.onFail?.goto ?? ''} onChange={(e) => onChange({ onFail: { goto: e.target.value, maxIterations: node.onFail?.maxIterations ?? DEFAULT_MAX_ITERATIONS } })}>
                    {!earlier.some((n) => n.id === node.onFail?.goto) && <option value={node.onFail?.goto ?? ''}>Choose a step...</option>}
                    {earlier.map((n, i) => (
                      <option key={n.id} value={n.id}>
                        {i + 1}. {n.name || n.id}
                      </option>
                    ))}
                  </select>
                )}
              </Field>
              <Field label="Maximum passes" htmlFor="ns-max" hint="From 1 to 20.">
                {({ id, describedBy }) => (
                  <input
                    id={id}
                    className="input"
                    type="number"
                    min={1}
                    max={20}
                    aria-describedby={describedBy}
                    value={Number.isFinite(node.onFail?.maxIterations) ? node.onFail?.maxIterations : ''}
                    onChange={(e) => onChange({ onFail: { goto: node.onFail?.goto ?? '', maxIterations: e.target.value === '' ? NaN : Number(e.target.value) } })}
                  />
                )}
              </Field>
            </div>
            {node.gate !== 'auto_unless_blocked' && (
              <div className="inline-warning">
                <Icon name="alert" size={15} />
                <span>The loop-back only triggers on its own with the gate "Auto unless blocked".</span>
                <Button small onClick={() => onChange({ gate: 'auto_unless_blocked' })}>
                  Set that gate
                </Button>
              </div>
            )}
          </div>
        )}
      </section>
    </div>
  )
}
