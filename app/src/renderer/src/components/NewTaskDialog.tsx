import { useRef, useState, type DragEvent } from 'react'
import type { Project, Task, TaskSummary } from '@shared/types'
import { api } from '../api'
import { baseName } from '../lib/format'
import { taskInputError, taskNameError } from '../lib/tasks'
import { Banner, Button, Dialog, Field, Icon, IconButton, useAction } from './ui'

interface Props {
  project: Project
  tasks: TaskSummary[]
  onClose: () => void
  onCreated: (task: Task) => void | Promise<void>
}

export function NewTaskDialog({ project, tasks, onClose, onCreated }: Props) {
  const [name, setName] = useState('')
  const [files, setFiles] = useState<string[]>([])
  // The example input of the workflow is where a new task starts; the user replaces or edits it.
  const [text, setText] = useState(project.exampleInput ?? '')
  const [dragging, setDragging] = useState(false)
  const [touched, setTouched] = useState(false)
  const create = useAction()
  const pick = useAction()
  const dropRef = useRef<HTMLDivElement>(null)

  const nameError = taskNameError(name, tasks)
  const shownError = touched || name ? nameError : null
  const inputError = taskInputError(files, text)
  const shownInputError = touched ? inputError : null

  const addFiles = (paths: string[]) => setFiles((cur) => [...cur, ...paths.filter((p) => p && !cur.includes(p))])

  const onDrop = (e: DragEvent) => {
    e.preventDefault()
    setDragging(false)
    const dropped = Array.from(e.dataTransfer.files)
    if (!dropped.length) return
    addFiles(api.pathsForFiles(dropped))
  }

  const choose = () =>
    pick.run(async () => {
      addFiles(await api.pickFiles('Choose the input files'))
    })

  const submit = () => {
    setTouched(true)
    if (nameError || inputError) return
    void create.run(async () => {
      const task = await api.createTask(project.id, name.trim(), files, { inputText: text.trim() ? text : undefined })
      await onCreated(task)
    })
  }

  return (
    <Dialog
      title="New task"
      onClose={onClose}
      width={540}
      description={`One task per ticket, run with the steps of "${project.name}". The app creates a folder for it and keeps the input there: the text you write and copies of the files you add. Your originals are not moved.`}
      footer={
        <>
          <Button onClick={onClose}>Cancel</Button>
          <Button variant="primary" onClick={submit} busy={create.busy} disabled={touched && (!!nameError || !!inputError)}>
            Create task
          </Button>
        </>
      }
    >
      <form
        className="stack"
        onSubmit={(e) => {
          e.preventDefault()
          submit()
        }}
      >
        {create.error && (
          <Banner tone="danger" title="The task could not be created">
            {create.error}
          </Banner>
        )}
        <Field label="Task name" hint="A ticket number or any text, for example ABC-123." error={shownError} htmlFor="nt-name">
          {({ id, describedBy }) => (
            <input
              id={id}
              className="input"
              value={name}
              data-autofocus
              aria-invalid={!!shownError}
              aria-describedby={describedBy}
              onChange={(e) => {
                setName(e.target.value)
                create.setError(null)
              }}
              onBlur={() => setTouched(true)}
              autoComplete="off"
            />
          )}
        </Field>

        <Field
          label="Input text"
          hint={project.exampleInput ? 'Starts with the example input of this workflow. Replace it with the requirement of this task.' : 'Write or paste the requirement here. Optional if you add files.'}
          help="What you write here is saved as input.md in the task folder."
          error={shownInputError}
          htmlFor="nt-text"
        >
          {({ id, describedBy }) => (
            <textarea
              id={id}
              className="textarea"
              rows={7}
              value={text}
              placeholder={'For example:\n# Requirement\nAdd a dark mode toggle to the settings screen.'}
              aria-invalid={!!shownInputError}
              aria-describedby={describedBy}
              spellCheck={false}
              onChange={(e) => {
                setText(e.target.value)
                create.setError(null)
              }}
            />
          )}
        </Field>

        <div className="field">
          <span className="field-label" id="nt-files-label">
            Input files (optional)
          </span>
          <div
            ref={dropRef}
            className={`dropzone ${dragging ? 'drag' : ''}`}
            role="button"
            tabIndex={0}
            aria-labelledby="nt-files-label"
            aria-describedby="nt-files-hint"
            onClick={choose}
            onKeyDown={(e) => {
              if (e.key === 'Enter' || e.key === ' ') {
                e.preventDefault()
                void choose()
              }
            }}
            onDragOver={(e) => {
              e.preventDefault()
              setDragging(true)
            }}
            onDragLeave={() => setDragging(false)}
            onDrop={onDrop}
          >
            <Icon name="upload" size={22} />
            <span>
              <strong>Drop files here</strong> or press to choose
            </span>
          </div>
          <div id="nt-files-hint" className="field-hint">
            The ticket, a spec, screenshots. Steps refer to the text and the files together as <code>{'{{task.input}}'}</code>.
          </div>
          {pick.error && <div className="field-error" role="alert">{pick.error}</div>}
          {files.length > 0 && (
            <ul className="file-list" aria-label="Chosen input files">
              {files.map((f) => (
                <li key={f}>
                  <Icon name="file" />
                  <span className="grow" title={f}>
                    {baseName(f)}
                  </span>
                  <IconButton icon="x" label={`Remove ${baseName(f)}`} onClick={() => setFiles((cur) => cur.filter((x) => x !== f))} />
                </li>
              ))}
            </ul>
          )}
        </div>
        <button type="submit" hidden />
      </form>
    </Dialog>
  )
}
