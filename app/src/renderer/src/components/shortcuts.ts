const isMac = typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent)

/** Label of the platform's command key, for hints such as "⌘N". */
export const MOD = isMac ? '⌘' : 'Ctrl+'
export const shortcut = (key: string) => `${MOD}${key}`
