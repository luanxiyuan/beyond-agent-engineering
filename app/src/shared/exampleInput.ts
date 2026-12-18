// The example input of a workflow: a sample of what its tasks are given (a ticket, a spec ...). It is shown in the
// New task dialog, where it can be used with one click. Pure, so the engine and the renderer apply the same rules.

export const MAX_EXAMPLE_INPUT_LENGTH = 4000

/** The text to store: line breaks as "\n", trailing spaces removed. Empty means "no example". */
export function normalizeExampleInput(raw: string | null | undefined): string | undefined {
  const text = (raw ?? '').replace(/\r\n?/g, '\n').trimEnd().replace(/^\n+/, '')
  return text.trim() ? text : undefined
}
