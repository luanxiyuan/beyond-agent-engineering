import { execFileSync } from 'node:child_process'

/**
 * A GUI app on macOS and Linux starts with a minimal PATH, so `claude`, `git`, `gh`, `node` and the
 * user's own tools would not be found. Ask the login shell for its PATH once at startup and use it.
 */
export function ensureLoginPath(): void {
  if (process.platform === 'win32') return
  try {
    const shell = process.env.SHELL || '/bin/zsh'
    const out = execFileSync(shell, ['-ilc', 'printf "__SWC_PATH__%s__SWC_END__" "$PATH"'], {
      encoding: 'utf8',
      timeout: 6000,
      stdio: ['ignore', 'pipe', 'ignore']
    })
    const m = /__SWC_PATH__(.*?)__SWC_END__/s.exec(out)
    if (m?.[1]) {
      const merged = new Set([...m[1].split(':'), ...(process.env.PATH ?? '').split(':')].filter(Boolean))
      process.env.PATH = [...merged].join(':')
    }
  } catch {
    /* keep the inherited PATH */
  }
}
