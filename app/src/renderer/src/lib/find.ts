// Finding words on the page (Ctrl/Cmd+F). The matching itself is pure so it can be tested; the FindBar component
// applies it to the text of the page.

/** Where `needle` starts in `haystack`, ignoring case. Matches do not overlap. An empty needle matches nothing. */
export function findAll(haystack: string, needle: string): number[] {
  if (!needle) return []
  const n = needle.toLowerCase()
  // Lower-casing can change the length of a text (for example "İ"), so keep track of where each character came from.
  let lowered = ''
  const origin: number[] = []
  for (let i = 0; i < haystack.length; i++) {
    const piece = haystack[i].toLowerCase()
    for (let k = 0; k < piece.length; k++) origin.push(i)
    lowered += piece
  }
  const out: number[] = []
  for (let at = lowered.indexOf(n); at >= 0 && out.length < MAX_MATCHES; at = lowered.indexOf(n, at + n.length)) out.push(origin[at])
  return out
}

/** More matches than this are not highlighted: a page cannot be read through thousands of them. */
export const MAX_MATCHES = 2000

/** The index to select after moving one step from `current` in a list of `count` matches, wrapping around. */
export function stepIndex(current: number, count: number, direction: 1 | -1): number {
  if (count <= 0) return 0
  return (current + direction + count) % count
}

/** "3 of 12", "No results", or nothing while the box is empty. */
export function findLabel(query: string, count: number, active: number): string {
  if (!query) return ''
  if (count === 0) return 'No results'
  return `${active + 1} of ${count}${count >= MAX_MATCHES ? '+' : ''}`
}
