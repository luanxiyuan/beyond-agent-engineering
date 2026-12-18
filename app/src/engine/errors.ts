// Builders for human-readable errors: what happened, the likely reason, and what to do.
import { AGENT_LABELS, agentUsesModel, type AgentId, type UserError } from '@shared/types'

export const err = (title: string, reason: string, fix: string, extra: Partial<UserError> = {}): UserError => ({
  title,
  reason,
  fix,
  ...extra
})

export const agentNotInstalled = (agent: AgentId): UserError =>
  err(
    `${AGENT_LABELS[agent]} is not installed`,
    `The "${agent}" command was not found on this machine.`,
    `Install ${AGENT_LABELS[agent]}, make sure the command works in a terminal, then retry. You can also pick another agent for this step.`,
    { action: { label: 'Edit workflow', kind: 'edit_workflow' } }
  )

export const agentNotLoggedIn = (agent: AgentId, detail?: string): UserError => {
  const how: Record<AgentId, string> = {
    claude: 'Open a terminal, run `claude`, and sign in with /login.',
    codex: 'Open a terminal and run `codex login`.',
    copilot: 'Open a terminal, run `copilot`, and sign in with /login.',
    gemini: 'Open a terminal, run `gemini`, and choose a sign-in method.',
    opencode: 'Open a terminal and run `opencode auth login`.',
    dsh: 'Set up a working provider and model in DeepSeek Harness, and make sure its ACP profile is available with `dsh --profile acp`.'
  }
  return err(
    `${AGENT_LABELS[agent]} is not signed in`,
    'The agent rejected the request because it has no valid login.',
    `${how[agent]} Then retry this step.`,
    { action: { label: 'Retry step', kind: 'retry' }, detail }
  )
}

export const modelUnavailable = (agent: AgentId, model: string | undefined, detail?: string): UserError => {
  const usesWorkflowModel = agentUsesModel(agent)
  const fix = usesWorkflowModel
    ? 'Choose another model for this step (or the project default), or clear the model field to use the agent default.'
    : agent === 'dsh'
      ? 'Choose a working provider and model in the DeepSeek Harness ACP profile, then retry.'
      : `Choose a working model in ${AGENT_LABELS[agent]}'s own configuration, then retry.`
  return err(
    `The model ${usesWorkflowModel && model ? `"${model}" ` : ''}is not available`,
    `${AGENT_LABELS[agent]} could not use the ${usesWorkflowModel ? 'selected model' : 'model from its own configuration'}.`,
    fix,
    { action: { label: 'Edit workflow', kind: 'edit_workflow' }, detail }
  )
}

export const repoMissing = (path: string): UserError =>
  err(
    'The repo folder was not found',
    `"${path}" does not exist any more (moved, renamed or on a disconnected drive).`,
    'Use Locate on the project to point it to the new folder, then resume the run.',
    { action: { label: 'Open project settings', kind: 'open_settings' } }
  )

export const repoConflicted = (path: string): UserError =>
  err(
    'The repo is in the middle of a merge or rebase',
    'Git reports unresolved conflicts or an operation in progress, so an agent cannot safely edit files.',
    'Finish or abort the git operation in a terminal, then retry the step.',
    { action: { label: 'Open repo folder', kind: 'open_path', target: path } }
  )

export const skillNotFound = (skill: string, nodeName: string, external = false): UserError =>
  err(
    `Skill not found for "${nodeName}"`,
    external ? `There is no SKILL.md in the folder "${skill}" on this computer.` : `There is no SKILL.md at "${skill}" in this repo.`,
    external ? 'Choose the skill folder again in the workflow, or put the folder back.' : 'Fix the skill path in the workflow, or add the skill folder to the repo.',
    { action: { label: 'Edit workflow', kind: 'edit_workflow' } }
  )

export const skillNotCopied = (nodeName: string, detail: string): UserError =>
  err(`The skill of "${nodeName}" could not be copied`, detail, 'Choose a smaller skill folder, or use a skill that is inside a repo.', { action: { label: 'Edit workflow', kind: 'edit_workflow' } })

export const outputNotWritable = (path: string, detail?: string): UserError =>
  err(
    'Cannot write to the output folder',
    `The app could not create files in "${path}".`,
    'Choose a different output folder in the project settings, or fix the folder permissions.',
    { action: { label: 'Open project settings', kind: 'open_settings' }, detail }
  )

export const noOutput = (nodeName: string, logPath: string): UserError =>
  err(
    `"${nodeName}" produced no output`,
    'The agent finished without writing output.md and without a final message.',
    'Open the log to see what the agent did, then retry. If it keeps happening, make the prompt more explicit about the result you expect.',
    { action: { label: 'Open log', kind: 'open_log', target: logPath } }
  )

export const agentExited = (agent: AgentId, detail: string, logPath?: string): UserError =>
  err(
    `${AGENT_LABELS[agent]} stopped unexpectedly`,
    'The agent process ended with an error before finishing the step.',
    'Open the log for the exact message. Retry the step; if it repeats, check that the agent works in a terminal.',
    { action: { label: 'Open log', kind: 'open_log', target: logPath }, detail }
  )

export const inputMissing = (nodeName: string, ref: string): UserError =>
  err(
    `An input for "${nodeName}" is missing`,
    `The reference "${ref}" has no file yet.`,
    'Check that the earlier step finished and was approved, then retry. Edit the workflow if the reference is wrong.',
    { action: { label: 'Edit workflow', kind: 'edit_workflow' } }
  )

/** Map raw agent output to the most helpful message. */
export function classifyAgentFailure(agent: AgentId, model: string | undefined, text: string, logPath?: string): UserError {
  const t = text.toLowerCase()
  if (/enoent|command not found|spawn .* enoent/.test(t)) return agentNotInstalled(agent)
  if (/api key.*(missing|not configured)|authentication required|not logged in|please run \/login|\/login|invalid api key|authentication|unauthori[sz]ed|401|sign in|not signed in|login required|credentials/.test(t))
    return agentNotLoggedIn(agent, text)
  if (/model.*(not found|not available|invalid|unknown|does not exist|unsupported)|(unknown|invalid|unsupported) model/.test(t))
    return modelUnavailable(agent, model, text)
  if (/rate.?limit|429|overloaded|quota|usage limit/.test(t))
    return err(
      `${AGENT_LABELS[agent]} hit a usage limit`,
      'The service is rate limiting or out of quota right now.',
      'Wait a few minutes (or until your quota resets), then retry the step.',
      { action: { label: 'Retry step', kind: 'retry' }, detail: text }
    )
  return agentExited(agent, text, logPath)
}
