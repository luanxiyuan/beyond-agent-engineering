import type { AgentId, AgentInfo } from '@shared/types'
import { AGENT_IDS } from '@shared/types'
import { AcpAdapter, COPILOT_CONFIG, DSH_CONFIG, GEMINI_CONFIG, OPENCODE_CONFIG } from './acp'
import { ClaudeAdapter } from './claude'
import { CodexAdapter } from './codex'
import type { AdapterRegistry, AgentAdapter } from './types'

export function createAdapters(): AdapterRegistry {
  const all: Record<AgentId, AgentAdapter> = {
    claude: new ClaudeAdapter(),
    codex: new CodexAdapter(),
    copilot: new AcpAdapter(COPILOT_CONFIG),
    gemini: new AcpAdapter(GEMINI_CONFIG),
    opencode: new AcpAdapter(OPENCODE_CONFIG),
    dsh: new AcpAdapter(DSH_CONFIG)
  }
  return (id) => all[id]
}

export async function detectAll(adapters: AdapterRegistry): Promise<AgentInfo[]> {
  return Promise.all(AGENT_IDS.map((id) => adapters(id).detect()))
}
