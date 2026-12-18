import type { Api } from './api'

/** Methods forwarded to the main process with ipcRenderer.invoke("api:<name>"). */
export const INVOKE_METHODS = [
  'detectAgents', 'pickFolder', 'pickFiles', 'revealInFinder', 'openInEditor', 'openPath', 'openProjectInEditor',
  'listProjects', 'addProject', 'updateProject', 'arrangeProjects', 'removeProject', 'relocateRepo', 'listSkills', 'inspectSkill',
  'getWorkflow', 'saveWorkflow', 'validateWorkflow', 'exportWorkflow', 'importPreview', 'importApply',
  'listTasks', 'createTask', 'getRun', 'listRuns', 'getPastRun', 'getEvents', 'startRun', 'rerunTask', 'stopRun', 'resumeRun', 'retryStep',
  'answerQuestion', 'decidePermission', 'reviewApprove', 'reviewRedo', 'redoStep', 'loopLimit', 'readArtifact',
  'askList', 'askSend', 'askStop', 'askDelete'
] as const satisfies readonly (keyof Api)[]

export type InvokeMethod = (typeof INVOKE_METHODS)[number]

export const EVENT_RUN_UPDATE = 'run:update'
export const EVENT_RUN_EVENT = 'run:event'
export const EVENT_ASK_UPDATE = 'ask:update'
