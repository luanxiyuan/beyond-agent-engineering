import type {
  AgentEvent,
  AgentId,
  AgentInfo,
  AgentQuestion,
  PermissionRequest,
  Permissions,
  UserError
} from '@shared/types'

/** How an adapter reaches the user. The engine implements this. */
export interface AgentHost {
  /** Ask clarifying questions. Resolves with answers keyed by question key. */
  askQuestions(questions: AgentQuestion[]): Promise<Record<string, string>>
  /** Ask whether a tool call beyond the node's permissions may proceed. */
  askPermission(request: PermissionRequest): Promise<boolean>
}

export interface AgentRunOptions {
  cwd: string
  prompt: string
  model?: string
  permissions: Permissions
  /** Folders the agent may write to besides the repo (the attempt folder and the task folder). */
  writableDirs: string[]
  /**
   * The other repos of the workflow. The agent can read them and edit them as far as `permissions` allow
   * (unlike `writableDirs`, they are not always writable).
   */
  extraDirs: string[]
  resumeSessionId?: string
  host: AgentHost
  signal: AbortSignal
  onEvent: (event: AgentEvent) => void
  /** Folder for raw logs of this attempt. */
  logDir: string
}

export interface AgentResult {
  ok: boolean
  aborted?: boolean
  finalMessage: string
  sessionId?: string
  costUsd?: number
  error?: UserError
}

export interface AgentAdapter {
  id: AgentId
  /** Whether clarifying questions reach the UI. If false, the prompt asks for stated assumptions instead. */
  questionsSupported: boolean
  detect(): Promise<AgentInfo>
  run(options: AgentRunOptions): Promise<AgentResult>
}

export type AdapterRegistry = (id: AgentId) => AgentAdapter

/** Shorten tool input for one-line display in the stream. */
export function summarizeTool(name: string, input: unknown): string {
  const i = (input ?? {}) as Record<string, unknown>
  const pick = (k: string) => (typeof i[k] === 'string' ? (i[k] as string) : undefined)
  const s =
    pick('command') ??
    pick('file_path') ??
    pick('path') ??
    pick('pattern') ??
    pick('url') ??
    pick('query') ??
    pick('description') ??
    JSON.stringify(i)
  const one = s.replace(/\s+/g, ' ').trim()
  return one.length > 200 ? one.slice(0, 197) + '…' : one
}
