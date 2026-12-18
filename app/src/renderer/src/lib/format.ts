// Small pure formatting helpers. No DOM and no React in this file.

/** Human readable text of an error thrown by the Api (strips Electron's IPC prefix). */
export function errorText(e: unknown): string {
  const raw = e instanceof Error ? e.message : typeof e === 'string' ? e : 'Something went wrong.'
  const cleaned = raw
    .replace(/^Error invoking remote method '[^']*':\s*/i, '')
    .replace(/^(Error|UserError):\s*/i, '')
    .trim()
  return cleaned || 'Something went wrong.'
}

export function baseName(path: string): string {
  const p = path.replace(/[\\/]+$/, '')
  const i = Math.max(p.lastIndexOf('/'), p.lastIndexOf('\\'))
  return i >= 0 ? p.slice(i + 1) : p
}

export function dirName(path: string): string {
  const p = path.replace(/[\\/]+$/, '')
  const i = Math.max(p.lastIndexOf('/'), p.lastIndexOf('\\'))
  if (i < 0) return ''
  if (i === 0) return '/'
  return p.slice(0, i)
}

export function joinPath(...parts: string[]): string {
  const sep = parts[0]?.includes('\\') && !parts[0].includes('/') ? '\\' : '/'
  return parts
    .filter((p) => p !== '')
    .map((p, i) => (i === 0 ? p.replace(/[\\/]+$/, '') : p.replace(/^[\\/]+|[\\/]+$/g, '')))
    .join(sep)
}

/** The folder the app proposes for task output: "<repo parent>/<repo name>-flow-output". */
export function defaultOutputFolder(repoPath: string): string {
  const parent = dirName(repoPath)
  const name = baseName(repoPath) || 'project'
  return joinPath(parent || '.', `${name}-flow-output`)
}

/** Path shortened for display, for example "~/code/app" or ".../code/app". */
export function shortPath(path: string, max = 48): string {
  const home = path.replace(/^\/Users\/[^/]+/, '~').replace(/^\/home\/[^/]+/, '~')
  if (home.length <= max) return home
  const parts = home.split(/[\\/]/)
  let out = parts[parts.length - 1] ?? home
  for (let i = parts.length - 2; i >= 0; i--) {
    const next = `${parts[i]}/${out}`
    if (next.length + 4 > max) break
    out = next
  }
  return `.../${out}`
}

export function relativeTime(iso: string, now = Date.now()): string {
  const t = Date.parse(iso)
  if (Number.isNaN(t)) return ''
  const s = Math.max(0, Math.round((now - t) / 1000))
  if (s < 45) return 'just now'
  const m = Math.round(s / 60)
  if (m < 60) return `${m} min ago`
  const h = Math.round(m / 60)
  if (h < 24) return `${h} h ago`
  const d = Math.round(h / 24)
  if (d < 30) return `${d} d ago`
  return new Date(t).toISOString().slice(0, 10)
}

/** The date and time on this computer, for example "2026-12-11 14:32" (or "12-11 14:32" without the year). */
export function dateTime(iso: string, withYear = true): string {
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return ''
  const p = (n: number) => String(n).padStart(2, '0')
  return `${withYear ? `${d.getFullYear()}-` : ''}${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`
}

/** "2026-12-11 14:32 · 3 d ago". Older than a month there is no "ago": the date says it. */
export function timeWithAgo(iso: string, now = Date.now(), withYear = true): string {
  const exact = dateTime(iso, withYear)
  const ago = relativeTime(iso, now)
  return exact && ago && !/^\d{4}-\d{2}-\d{2}$/.test(ago) ? `${exact} · ${ago}` : exact
}

export function clockTime(iso: string): string {
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return ''
  const p = (n: number) => String(n).padStart(2, '0')
  return `${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`
}

export function formatDuration(ms: number): string {
  if (!(ms >= 0)) return ''
  const s = Math.round(ms / 1000)
  if (s < 60) return `${s}s`
  const m = Math.floor(s / 60)
  if (m < 60) return `${m}m ${String(s % 60).padStart(2, '0')}s`
  const h = Math.floor(m / 60)
  return `${h}h ${String(m % 60).padStart(2, '0')}m`
}

export function formatCost(usd: number | undefined): string {
  if (usd === undefined || !(usd >= 0)) return ''
  return usd < 0.01 ? '<$0.01' : `$${usd.toFixed(2)}`
}

export function plural(n: number, one: string, many = `${one}s`): string {
  return `${n} ${n === 1 ? one : many}`
}
