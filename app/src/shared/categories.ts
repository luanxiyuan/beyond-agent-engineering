// Categories group the workflows in the sidebar. A category is just a name the user makes up: it exists while at least
// one workflow has it. Pure, so the engine and the renderer apply the same rules.

export const MAX_CATEGORY_LENGTH = 40

/**
 * The category name to store: spaces trimmed and collapsed, cut to the maximum length. An empty name means "no category".
 * A name that only differs in case from an existing one reuses that spelling, so "payments" joins "Payments".
 */
export function normalizeCategory(raw: string | null | undefined, existing: readonly string[] = []): string | undefined {
  const name = (raw ?? '').replace(/\s+/g, ' ').trim().slice(0, MAX_CATEGORY_LENGTH).trim()
  if (!name) return undefined
  return existing.find((c) => c.toLowerCase() === name.toLowerCase()) ?? name
}
