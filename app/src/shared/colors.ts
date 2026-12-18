// The colors a workflow can be marked with. Pure, so the engine and the renderer use the same rules.
import { WORKFLOW_COLORS, type WorkflowColor } from './types'

export const isWorkflowColor = (c: unknown): c is WorkflowColor => (WORKFLOW_COLORS as readonly unknown[]).includes(c)

/** The color used least so far (the first of the palette on a tie), so neighbouring workflows look different. */
export function leastUsedColor(used: (WorkflowColor | undefined)[]): WorkflowColor {
  const count = (c: WorkflowColor) => used.filter((u) => u === c).length
  return WORKFLOW_COLORS.reduce((best, c) => (count(c) < count(best) ? c : best))
}
