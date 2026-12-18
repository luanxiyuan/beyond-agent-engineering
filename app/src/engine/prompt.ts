// Builds the prompt for one attempt. The output contract is what lets the engine pass results
// between steps and run checks, so the wording here matters.
import { placeholdersIn, parseRef } from '@shared/workflow'
import type { NodeDef, Repo } from '@shared/types'

export interface PromptInput {
  label: string
  /** Absolute path of a file. */
  path: string
}

export interface PromptContext {
  node: NodeDef
  /** The repos of the workflow. The first is the main one. */
  repos: Pick<Repo, 'name' | 'path'>[]
  attemptDir: string
  /** Absolute path of the skill folder, when the node has one. */
  skillDir?: string
  /** The skill is a copy of a folder outside the repos. */
  skillExternal?: boolean
  inputs: PromptInput[]
  /** Resolves a reference such as steps.code.output to absolute paths. */
  resolveRef: (ref: string) => string[]
  needsVerdict: boolean
  questionsSupported: boolean
  /** Feedback from a redo, or failure details from a later step that looped back here. */
  feedback?: string
  previousOutputPath?: string
  /** True when continuing an interrupted session. */
  resuming?: boolean
}

export function renderPlaceholders(text: string, resolveRef: (ref: string) => string[]): string {
  return text.replace(/\{\{\s*([^}]+?)\s*\}\}/g, (whole, ref: string) => {
    if (!parseRef(ref)) return whole
    const paths = resolveRef(ref)
    return paths.length ? paths.join(', ') : whole
  })
}

export function buildPrompt(ctx: PromptContext): string {
  const { node } = ctx
  const out = `${ctx.attemptDir}/output.md`
  const parts: string[] = []

  parts.push(
    `You are running one step ("${node.name}") of an automated delivery workflow. ` +
      (ctx.repos.length > 1
        ? `The work spans ${ctx.repos.length} repositories. The main one, where you start, is ${ctx.repos[0].path}. `
        : `The repository you work in is ${ctx.repos[0].path}. `) +
      'A person reviews your result afterwards, so be precise and keep to the task.'
  )
  if (ctx.repos.length > 1) {
    parts.push(
      '## Repositories\nTake all of them into account: read the other repositories for context and change any of them when the task needs it (for example a client and its server).\n' +
        ctx.repos.map((r, i) => `- ${r.name}${i === 0 ? ' (main)' : ''}: ${r.path}`).join('\n')
    )
  }

  if (ctx.resuming) {
    parts.push(
      '## Continue\nThis step was interrupted earlier. Continue from where you stopped and finish it. Write the output file described below when done.'
    )
  }

  if (node.skill && ctx.skillDir) {
    parts.push(
      `## Skill\nFollow the instructions in ${ctx.skillDir}/SKILL.md. Read that file first, together with any files it refers to, and apply it to the task below.` +
        (ctx.skillExternal ? ' Relative paths in the skill refer to the folder that contains SKILL.md.' : '')
    )
  }

  if (node.prompt?.trim()) {
    parts.push(`## Task\n${renderPlaceholders(node.prompt.trim(), ctx.resolveRef)}`)
  } else if (node.skill) {
    parts.push('## Task\nApply the skill to the inputs below.')
  }

  if (ctx.inputs.length) {
    parts.push('## Inputs\nRead these files first:\n' + ctx.inputs.map((i) => `- ${i.label}: ${i.path}`).join('\n'))
  }

  if (ctx.previousOutputPath && ctx.feedback) {
    parts.push(`## Previous attempt\nYour earlier result is in ${ctx.previousOutputPath}. Improve it using the feedback below; do not start from nothing unless the feedback says so.`)
  }
  if (ctx.feedback) {
    parts.push(`## Feedback to address\n${ctx.feedback.trim()}`)
  }

  const contract = [
    '## Output contract',
    `Write your primary result as Markdown to this exact file: ${out}`,
    'It is passed to the next step and shown to the reviewer, so make it complete and self-contained. Do the actual work (editing code, running commands) in the repository as the task requires; the output file is the written result of the step (design, summary, review findings, links, and so on).'
  ]
  if (ctx.needsVerdict) {
    contract.push(
      `Also write ${ctx.attemptDir}/verdict.json as JSON: {"verdict":"pass"|"fail","issues":["blocking issue", ...]}. Use "fail" only when there are blocking issues that must be fixed before moving on, and list each one.`
    )
  }
  parts.push(contract.join('\n'))

  parts.push(
    ctx.questionsSupported
      ? '## Questions\nIf something essential is unclear and you cannot reasonably proceed, ask the user a concise question instead of guessing.'
      : '## Questions\nYou cannot ask the user questions during this step. If something is unclear, proceed on the most reasonable assumptions and list them under an "Assumptions" heading in the output file.'
  )

  return parts.join('\n\n') + '\n'
}

/** The placeholder references used in a node, for dependency checks. */
export function referencesOf(node: NodeDef): string[] {
  return [...(node.inputs ?? []), ...placeholdersIn(node.prompt ?? '')]
}
