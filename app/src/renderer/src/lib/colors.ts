import type { WorkflowColor } from '@shared/types'

export const COLOR_LABELS: Record<WorkflowColor, string> = {
  blue: 'Blue',
  teal: 'Teal',
  green: 'Green',
  amber: 'Amber',
  orange: 'Orange',
  red: 'Red',
  pink: 'Pink',
  purple: 'Purple',
  slate: 'Gray'
}

/** The CSS class that sets the color of a workflow's icon (see `.wf-*` in styles.css). */
export const colorClass = (c: WorkflowColor): string => `wf-${c}`
