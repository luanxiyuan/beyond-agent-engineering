// The order and grouping of the workflows in the sidebar. Pure functions: each takes the workflows as listed and returns
// the whole new placement (what `api.arrangeProjects` expects). The flat order is always: workflows without a category
// first, then one section per category in the order of its first workflow.
import type { ProjectPlacement } from '@shared/api'
import { normalizeCategory } from '@shared/categories'
import type { Project } from '@shared/types'

type Placed = Pick<Project, 'id' | 'category'>

export interface WorkflowGroup<T extends Placed = Project> {
  /** Missing for the workflows that are not in a category. */
  category?: string
  items: T[]
}

/** The no-category group comes first (it can be empty), then the categories. A category only exists while it has workflows. */
export function groupProjects<T extends Placed>(projects: T[]): WorkflowGroup<T>[] {
  const groups: WorkflowGroup<T>[] = [{ items: [] }]
  for (const p of projects) {
    if (!p.category) {
      groups[0].items.push(p)
      continue
    }
    let g = groups.find((x) => x.category === p.category)
    if (!g) groups.push((g = { category: p.category, items: [] }))
    g.items.push(p)
  }
  return groups
}

/** The groups to show in the list: an empty "no category" group is left out (categories only exist while they have workflows). */
export function visibleGroups<T extends Placed>(groups: WorkflowGroup<T>[]): WorkflowGroup<T>[] {
  return groups.filter((g) => g.category !== undefined || g.items.length > 0)
}

export function flatten(groups: WorkflowGroup<Placed>[]): ProjectPlacement[] {
  return groups.flatMap((g) => g.items.map((p) => ({ id: p.id, ...(g.category ? { category: g.category } : {}) })))
}

/** The category names in the order they are shown. */
export const categoryNames = (projects: Placed[]): string[] => groupProjects(projects).flatMap((g) => (g.category ? [g.category] : []))

const placement = (projects: Placed[]): ProjectPlacement[] => flatten(groupProjects(projects))

export interface DropTarget {
  /** Put it right before / after this workflow, in the category of that workflow. */
  beforeId?: string
  afterId?: string
  /** Put it at the top of this section (a category name, or nothing for "no category"). Needs `top`. */
  category?: string
  top?: boolean
}

/** Moves one workflow. An unknown id or target leaves everything as it is. */
export function moveWorkflow(projects: Placed[], id: string, target: DropTarget): ProjectPlacement[] {
  const groups = groupProjects(projects)
  const from = groups.find((g) => g.items.some((p) => p.id === id))
  const item = from?.items.find((p) => p.id === id)
  if (!from || !item) return flatten(groups)
  const anchorId = target.beforeId ?? target.afterId
  if (anchorId === id) return flatten(groups)

  let to: WorkflowGroup<Placed> | undefined
  let at = 0
  if (anchorId !== undefined) {
    const owner = groups.find((g) => g.items.some((p) => p.id === anchorId))
    if (!owner) return flatten(groups)
    from.items = from.items.filter((p) => p.id !== id)
    to = owner
    const i = owner.items.findIndex((p) => p.id === anchorId)
    at = target.beforeId !== undefined ? i : i + 1
  } else if (target.top) {
    from.items = from.items.filter((p) => p.id !== id)
    to = groups.find((g) => g.category === (target.category || undefined))
    if (!to) groups.push((to = { category: target.category, items: [] }))
    at = 0
  } else {
    return flatten(groups)
  }
  to.items.splice(at, 0, item)
  return flatten(groups.filter((g) => g.items.length > 0 || !g.category))
}

/** Moves a whole category before another one (`beforeName` missing: to the end). The "no category" section never moves. */
export function moveCategory(projects: Placed[], name: string, beforeName?: string): ProjectPlacement[] {
  const groups = groupProjects(projects)
  const moving = groups.find((g) => g.category === name)
  if (!moving || name === beforeName) return flatten(groups)
  const rest = groups.filter((g) => g !== moving)
  let at = rest.length
  if (beforeName !== undefined) {
    const i = rest.findIndex((g) => g.category === beforeName)
    if (i < 1) return flatten(groups) // an unknown name, or the "no category" section: stays where it is
    at = i
  }
  rest.splice(at, 0, moving)
  return flatten(rest)
}

/** Moves a whole category one place up or down among the categories. */
export function moveCategoryBy(projects: Placed[], name: string, delta: -1 | 1): ProjectPlacement[] {
  const names = categoryNames(projects)
  const i = names.indexOf(name)
  const j = i + delta
  if (i < 0 || j < 0 || j >= names.length) return placement(projects)
  return delta < 0 ? moveCategory(projects, name, names[j]) : moveCategory(projects, name, names[j + 1])
}

/** Swaps a workflow with its neighbour inside its own section. At the ends nothing changes. */
export function moveWithinCategory(projects: Placed[], id: string, delta: -1 | 1): ProjectPlacement[] {
  const groups = groupProjects(projects)
  const g = groups.find((x) => x.items.some((p) => p.id === id))
  if (!g) return flatten(groups)
  const i = g.items.findIndex((p) => p.id === id)
  const j = i + delta
  if (j < 0 || j >= g.items.length) return flatten(groups)
  ;[g.items[i], g.items[j]] = [g.items[j], g.items[i]]
  return flatten(groups)
}

/**
 * Renames a category for all its workflows. An empty name removes the category; a name that matches another category
 * (ignoring case) merges into it.
 */
export function renameCategory(projects: Placed[], from: string, to: string): ProjectPlacement[] {
  const others = categoryNames(projects).filter((c) => c !== from)
  const name = normalizeCategory(to, others)
  const renamed = projects.map((p) => (p.category === from ? { id: p.id, category: name } : p))
  return placement(renamed)
}

/** Where a workflow stands inside its section, for announcing a move ("2 of 3 in Backend"). */
export function positionOf(projects: Placed[], id: string): { index: number; count: number; category?: string } | null {
  const g = groupProjects(projects).find((x) => x.items.some((p) => p.id === id))
  if (!g) return null
  return { index: g.items.findIndex((p) => p.id === id) + 1, count: g.items.length, category: g.category }
}
