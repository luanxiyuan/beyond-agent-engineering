// Skills that live outside the repos (a folder anywhere on this computer). They are named by their folder,
// and every attempt works from its own copy, so the agent can always read it and the version that was used is kept.
import { promises as fs } from 'node:fs'
import { homedir } from 'node:os'
import { basename, dirname, join, relative, resolve, sep } from 'node:path'
import YAML from 'yaml'
import type { SkillInfo } from '@shared/types'
import { ensureDir } from './util'

/** Folders where agents keep skills for a person (relative to the home folder). Those that do not exist are ignored. */
export const GLOBAL_SKILL_DIRS = ['.claude/skills', '.codex/skills', '.agents/skills', '.copilot/skills', '.gemini/skills', '.config/opencode/skills']
/** Label of the skills that are not in a repo. */
export const MACHINE_LABEL = 'On this computer'

export const MAX_SKILL_BYTES = 20 * 1024 * 1024
export const MAX_SKILL_FILES = 2000
const SKIP = new Set(['node_modules', '.git'])

export class SkillCopyError extends Error {}

/** "~/x" to "<home>/x". Other paths are returned as they are. */
export function expandHome(p: string, home = homedir()): string {
  const t = p.trim()
  return t === '~' ? home : /^~[\\/]/.test(t) ? join(home, t.slice(2)) : t
}

/** A folder under the home folder as "~/x" (the same on every computer that has such a folder), any other path as it is. */
export function contractHome(abs: string, home = homedir()): string {
  const rel = relative(home, abs)
  if (rel === '' || rel.startsWith('..') || resolve(home, rel) !== resolve(abs)) return abs.split(sep).join('/')
  return `~/${rel.split(sep).join('/')}`
}

const MAX_DESCRIPTION = 220

/** One line of text from a front matter value: line breaks and runs of spaces become a single space, and it is cut when very long. */
function oneLine(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined
  const text = value.replace(/\s+/g, ' ').trim()
  if (!text) return undefined
  return text.length > MAX_DESCRIPTION ? `${text.slice(0, MAX_DESCRIPTION - 1)}…` : text
}

/**
 * The name and description in the front matter of a SKILL.md. The front matter is YAML, so a description can be written over
 * several lines (`description: >`, `description: |`) or quoted. If the YAML cannot be read, the plain "key: value" lines are used.
 */
export function skillMeta(text: string): { name?: string; description?: string } {
  const fm = /^---\r?\n([\s\S]*?)\r?\n---/.exec(text)?.[1] ?? ''
  try {
    const data = YAML.parse(fm) as Record<string, unknown> | null
    if (data && typeof data === 'object') return { name: oneLine(data.name), description: oneLine(data.description) }
  } catch {
    /* fall through to the plain lines */
  }
  const get = (k: string) => {
    const v = new RegExp(`^${k}:\\s*(.+)$`, 'm').exec(fm)?.[1]?.trim().replace(/^["']|["']$/g, '')
    return v && !/^[>|][+-]?$/.test(v) ? v : undefined // a block marker is not a value
  }
  return { name: get('name'), description: get('description') }
}

/** A skill folder anywhere on this computer. Rejects a folder without SKILL.md. */
export async function inspectSkillFolder(folder: string): Promise<SkillInfo> {
  const dir = resolve(expandHome(folder))
  let text: string
  try {
    text = await fs.readFile(join(dir, 'SKILL.md'), 'utf8')
  } catch {
    throw new Error(`There is no SKILL.md in "${dir}". Choose the folder that contains SKILL.md.`)
  }
  const meta = skillMeta(text)
  return { path: contractHome(dir), repo: MACHINE_LABEL, external: true, name: meta.name ?? basename(dir), description: meta.description }
}

const isDirEntry = async (parent: string, e: { name: string; isDirectory(): boolean; isSymbolicLink(): boolean }) =>
  e.isDirectory() || (e.isSymbolicLink() && (await fs.stat(join(parent, e.name)).then((s) => s.isDirectory(), () => false)))

/** Skills in the folders where agents keep a person's own skills. */
export async function listMachineSkills(home = homedir(), limit = 200): Promise<SkillInfo[]> {
  const found: SkillInfo[] = []
  const seen = new Set<string>()
  for (const rel of GLOBAL_SKILL_DIRS) {
    const root = join(home, rel)
    const walk = async (dir: string, depth: number) => {
      if (found.length >= limit || depth > 3) return
      let entries
      try {
        entries = await fs.readdir(dir, { withFileTypes: true })
      } catch {
        return
      }
      if (dir !== root && entries.some((e) => e.name === 'SKILL.md')) {
        const real = await fs.realpath(dir).catch(() => dir)
        if (!seen.has(real)) {
          seen.add(real)
          const meta = skillMeta(await fs.readFile(join(dir, 'SKILL.md'), 'utf8').catch(() => ''))
          found.push({ path: contractHome(dir, home), repo: `~/${rel}`, external: true, name: meta.name ?? basename(dir), description: meta.description })
        }
        return // a skill folder is not searched for more skills
      }
      for (const e of entries) {
        if (SKIP.has(e.name) || e.name.startsWith('.')) continue
        if (await isDirEntry(dir, e)) await walk(join(dir, e.name), depth + 1)
      }
    }
    await walk(root, 0)
  }
  return found.sort((a, b) => a.repo.localeCompare(b.repo) || a.name.localeCompare(b.name))
}

/**
 * Copies a skill folder into `dest`. Symbolic links inside it are not followed, and `node_modules` and `.git` are left out.
 * Refuses a folder that is too large, so a wrong choice (such as a whole home folder) cannot fill the disk.
 */
export async function snapshotSkill(src: string, dest: string): Promise<void> {
  const root = await fs.realpath(src).catch(() => src)
  const files: string[] = []
  let bytes = 0
  const walk = async (dir: string) => {
    for (const e of await fs.readdir(dir, { withFileTypes: true })) {
      const abs = join(dir, e.name)
      if (e.isDirectory()) {
        if (!SKIP.has(e.name)) await walk(abs)
      } else if (e.isFile()) {
        bytes += (await fs.stat(abs)).size
        if (bytes > MAX_SKILL_BYTES || files.length >= MAX_SKILL_FILES) throw new SkillCopyError(`The skill folder "${src}" is too large to copy (more than 20 MB or ${MAX_SKILL_FILES} files).`)
        files.push(abs)
      }
    }
  }
  try {
    await walk(root)
    for (const abs of files) {
      const target = join(dest, relative(root, abs))
      await ensureDir(dirname(target))
      await fs.copyFile(abs, target)
    }
  } catch (e) {
    if (e instanceof SkillCopyError) throw e
    throw new SkillCopyError(`The skill folder "${src}" could not be copied: ${(e as Error).message}`)
  }
}
