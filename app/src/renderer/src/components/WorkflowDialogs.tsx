import { useState } from 'react'
import { AGENT_LABELS, type ImportPreview, type WorkflowDef } from '@shared/types'
import { api } from '../api'
import { GATE_INFO } from '../lib/status'
import { Banner, Button, Chip, Dialog, Icon, useAction } from './ui'

// ------------------------------------------------------------------ export

export function ExportDialog({
  projectId,
  def,
  onClose
}: {
  projectId: string
  def: WorkflowDef
  onClose: () => void
}) {
  const [bundle, setBundle] = useState(false)
  const [savedTo, setSavedTo] = useState<string | null>(null)
  const action = useAction()
  const skills = [...new Set(def.nodes.map((n) => n.skill).filter((s): s is string => !!s))]

  const run = () =>
    action.run(async () => {
      const path = await api.exportWorkflow(projectId, { bundleSkills: bundle })
      if (path) setSavedTo(path)
    })

  return (
    <Dialog
      title="Export workflow"
      description="Writes one .flow file with the workflow and a list of the skills and agents it needs. Skill paths in it are relative to the repositories. Your local folders are not included."
      onClose={onClose}
      width={520}
      footer={
        savedTo ? (
          <>
            <Button icon="folder" onClick={() => void api.revealInFinder(savedTo)}>
              Show in Finder
            </Button>
            <Button variant="primary" onClick={onClose}>
              Done
            </Button>
          </>
        ) : (
          <>
            <Button onClick={onClose}>Cancel</Button>
            <Button variant="primary" icon="upload" onClick={run} busy={action.busy}>
              Choose where to save...
            </Button>
          </>
        )
      }
    >
      <div className="stack">
        {action.error && (
          <Banner tone="danger" title="The workflow could not be exported">
            {action.error}
          </Banner>
        )}
        {savedTo ? (
          <Banner tone="ok" title="Exported">
            <span className="mono">{savedTo}</span>
          </Banner>
        ) : (
          <>
            <p>
              <strong>{def.name}</strong>: {def.nodes.length} {def.nodes.length === 1 ? 'step' : 'steps'}, {skills.length} {skills.length === 1 ? 'skill' : 'skills'}.
            </p>
            <label className="check">
              <input type="checkbox" checked={bundle} onChange={(e) => setBundle(e.target.checked)} />
              <span>
                <strong>Include the skill folders in the file</strong>
                <span className="small muted block-text">
                  Your teammate then does not need the skills in their repositories. {skills.length === 0 ? 'This workflow uses no skills.' : `Skills: ${skills.join(', ')}.`}
                </span>
              </span>
            </label>
          </>
        )}
      </div>
    </Dialog>
  )
}

// ------------------------------------------------------------------ import

export function ImportDialog({
  projectId,
  preview,
  hasSteps,
  onClose,
  onApplied
}: {
  projectId: string
  preview: ImportPreview
  /** True when the workflow already has saved steps, which the import replaces. */
  hasSteps: boolean
  onClose: () => void
  onApplied: (name: string, preview: ImportPreview) => void | Promise<void>
}) {
  const action = useAction()
  const missingSkills = preview.missing.filter((m) => m.kind === 'skill')
  const missingAgents = preview.missing.filter((m) => m.kind === 'agent')
  const differing = preview.differingSkills ?? []
  // Skills of the person's own that differ from the bundled ones are kept, unless they choose to replace them.
  const [replace, setReplace] = useState<Set<string>>(new Set())
  const setReplacing = (skill: string, on: boolean) =>
    setReplace((prev) => {
      const next = new Set(prev)
      if (on) next.add(skill)
      else next.delete(skill)
      return next
    })

  const apply = () =>
    action.run(async () => {
      const res = await api.importApply(projectId, preview.token, replace.size ? { replaceSkills: [...replace] } : undefined)
      await onApplied(res.name, preview)
    })

  return (
    <Dialog
      title={hasSteps ? 'Replace the current steps?' : 'Import workflow'}
      description={`From ${preview.fileName}. Nothing has changed yet. Check what will be added, then import.`}
      onClose={onClose}
      width={640}
      footer={
        <>
          <Button onClick={onClose}>Cancel</Button>
          <Button variant={hasSteps ? 'danger' : 'primary'} icon="download" onClick={() => void apply()} busy={action.busy}>
            {hasSteps ? 'Replace and import' : 'Import'}
          </Button>
        </>
      }
    >
      <div className="stack">
        {action.error && (
          <Banner tone="danger" title="The workflow could not be imported">
            {action.error}
          </Banner>
        )}

        {hasSteps && (
          <div className="inline-warning">
            <Icon name="alert" size={15} />
            <span>This overwrites the saved steps of this workflow. The old version is not kept. Export it first if you want a copy.</span>
          </div>
        )}

        <section aria-labelledby="imp-add">
          <h3 id="imp-add">What will be added</h3>
          <p>
            <strong>{preview.workflow.name}</strong>, {preview.workflow.nodes.length} {preview.workflow.nodes.length === 1 ? 'step' : 'steps'}:
          </p>
          <ol className="import-steps">
            {preview.workflow.nodes.map((n) => (
              <li key={n.id}>
                <span>{n.name}</span>
                <Chip icon={GATE_INFO[n.gate].icon}>{GATE_INFO[n.gate].short}</Chip>
                {n.skill && <Chip icon="file">{n.skill}</Chip>}
                {n.agent && <Chip icon="bot">{AGENT_LABELS[n.agent]}</Chip>}
                {n.onFail && <Chip icon="loop">loop, max {n.onFail.maxIterations}</Chip>}
              </li>
            ))}
          </ol>
          <p className="small muted">
            Needs {preview.manifest.agents.map((a) => AGENT_LABELS[a]).join(', ') || 'no specific agent'}.{' '}
            {preview.manifest.bundled ? 'The skill folders are included in the file.' : preview.manifest.skills.length ? 'The skill folders are not included.' : ''}
          </p>
        </section>

        {differing.length > 0 && (
          <Banner tone="warn" icon="alert" title={differing.length === 1 ? 'A skill here is not the same as the packaged one' : `${differing.length} skills here are not the same as the packaged ones`}>
            <p className="small">These skills are in your repositories already, with other content than in the file. Your version is kept unless you choose to replace it.</p>
            <ul className="differ-list">
              {differing.map((d) => (
                <li key={d.skill}>
                  <div>
                    <span className="mono">{d.skill}</span>
                    <div className="small muted">
                      {d.count === 1 ? '1 file differs' : `${d.count} files differ`}: <span className="mono">{d.files.join(', ')}</span>
                      {d.count > d.files.length ? ', …' : ''}
                    </div>
                  </div>
                  <div className="segmented" role="radiogroup" aria-label={`What to do with ${d.skill}`}>
                    <button type="button" role="radio" aria-checked={!replace.has(d.skill)} className={`seg ${!replace.has(d.skill) ? 'active' : ''}`} onClick={() => setReplacing(d.skill, false)}>
                      Keep mine
                    </button>
                    <button type="button" role="radio" aria-checked={replace.has(d.skill)} className={`seg ${replace.has(d.skill) ? 'active' : ''}`} onClick={() => setReplacing(d.skill, true)}>
                      Use the packaged one
                    </button>
                  </div>
                </li>
              ))}
            </ul>
            {replace.size > 0 && <p className="small">The packaged files overwrite your files with the same names. Other files in your skill folder stay. The old content is not kept.</p>}
          </Banner>
        )}

        {preview.missing.length > 0 ? (
          <Banner tone="warn" icon="alert" title="Something is missing in this workflow's repositories">
            <p className="small">You can import now. The workflow cannot run until each item is resolved.</p>
            <ul className="missing-list">
              {[...missingSkills, ...missingAgents].map((m) => (
                <li key={`${m.kind}-${m.name}`}>
                  <strong>{m.kind === 'skill' ? 'Skill not found' : 'Agent not installed'}:</strong> <span className="mono">{m.name}</span>
                  <div className="small">{m.fix}</div>
                </li>
              ))}
            </ul>
          </Banner>
        ) : (
          <Banner tone="ok" title="Nothing is missing">
            Every skill and agent this workflow needs is available here.
          </Banner>
        )}
      </div>
    </Dialog>
  )
}
