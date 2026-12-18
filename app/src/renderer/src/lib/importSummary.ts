// Plain-language lines for the summary shown when a workflow is created from a shared file.
// Skills can only be checked once the repos are chosen, so nothing here says that skills are fine.
import type { FlowManifest } from '@shared/types'

/** What the file says about the skills its steps use. Null when no step uses a skill. */
export function skillsLine(manifest: Pick<FlowManifest, 'skills' | 'bundled'>): string | null {
  if (!manifest.skills?.length) return null
  return manifest.bundled
    ? 'The skill folders are bundled in the file. They are copied into your repositories when the workflow is created, if they are not there yet.'
    : 'The skill folders are not bundled. They must exist in your repositories; this is checked once the workflow is created.'
}

/** A note for steps that refer to repositories other than the main one by name. Null when none do. */
export function otherReposNote(manifest: Pick<FlowManifest, 'repos'>): string | null {
  const names = manifest.repos ?? []
  if (!names.length) return null
  return `The steps refer to other repositories by name: ${names.join(', ')}. Add repositories whose folder names match, otherwise skills in them will not be found.`
}

/** "3 steps", "1 step". */
export function stepsLine(count: number): string {
  return `${count} ${count === 1 ? 'step' : 'steps'}`
}
