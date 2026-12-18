// The sidebar can be a narrow strip of icons. Pure parts, so they can be tested.

/** Where the choice is remembered: "true" or "false". Missing means the person never chose. */
export const SIDEBAR_COLLAPSED_KEY = 'swc.sidebarCollapsed'
/** Width of the strip. */
export const SIDEBAR_STRIP = 52
/** Without a choice, a window narrower than this starts with the strip. */
export const AUTO_COLLAPSE_BELOW = 900

/** Dragging the edge this far past the narrowest full width turns the sidebar into the strip when it is let go. */
export const SNAP_DISTANCE = 40

/** True when the edge was dragged (to pointer position `px`) far enough beyond `minWidth` to ask for the strip. */
export function shouldSnapToStrip(px: number, minWidth: number): boolean {
  return Number.isFinite(px) && px < minWidth - SNAP_DISTANCE
}

export type CollapsedChoice = boolean | null

export function parseChoice(raw: string | null): CollapsedChoice {
  return raw === 'true' ? true : raw === 'false' ? false : null
}

/** Whether the strip is shown: the person's choice, or (without one) whether the window is narrow. */
export function isCollapsed(choice: CollapsedChoice, windowWidth: number): boolean {
  return choice ?? windowWidth < AUTO_COLLAPSE_BELOW
}

/** One or two letters for a workflow in the strip: the first letters of the first two words, or the first letter of a single word. */
export function initials(name: string): string {
  const words = name.split(/[\s_\-./]+/).filter(Boolean)
  const first = (w: string) => Array.from(w)[0] ?? ''
  const text = words.length >= 2 ? first(words[0]) + first(words[1]) : first(words[0] ?? '')
  return (text || '?').toUpperCase()
}
