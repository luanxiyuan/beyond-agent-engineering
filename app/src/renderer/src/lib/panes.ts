// Widths of the panes the user can drag (the sidebar, the step settings next to the canvas, the steps of a task). Pure, so it can be tested.

export interface PaneSpec {
  /** Where the width is remembered. */
  key: string
  min: number
  max: number
  default: number
}

export const SIDEBAR: PaneSpec = { key: 'swc.sidebarWidth', min: 200, max: 480, default: 248 }
export const STEP_PANEL: PaneSpec = { key: 'swc.stepPanelWidth', min: 320, max: 760, default: 400 }
/** The list of steps on the left of a task. */
export const STEP_RAIL: PaneSpec = { key: 'swc.stepRailWidth', min: 170, max: 480, default: 226 }
/** The questions about an output, next to the output. */
export const ASK_PANEL: PaneSpec = { key: 'swc.askPanelWidth', min: 280, max: 640, default: 360 }
/** The output next to the questions never gets narrower than this. */
export const OUTPUT_MIN = 300
/** The run next to the list of steps never gets narrower than this. */
export const RUN_MIN = 320
/** The canvas next to the step settings never gets narrower than this. */
export const CANVAS_MIN = 300
/** How far one arrow key press moves a divider. */
export const KEY_STEP = 16

export function clampWidth(spec: PaneSpec, px: number): number {
  if (!Number.isFinite(px)) return spec.default
  return Math.min(spec.max, Math.max(spec.min, Math.round(px)))
}

/** The remembered width, or the default when nothing sensible was stored. */
export function parseWidth(spec: PaneSpec, raw: string | null): number {
  const n = raw === null || raw.trim() === '' ? NaN : Number(raw)
  return clampWidth(spec, n)
}
