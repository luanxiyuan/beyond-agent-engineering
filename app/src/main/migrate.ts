// The app used to be called "Skill Workflow Client". Electron keeps its data in a folder named after the app, so the new
// name starts with an empty folder. On the first start the data is copied over. The old folder is never touched.
import { cpSync, existsSync, mkdirSync } from 'node:fs'
import { join } from 'node:path'

/** The folder name of the app before it was renamed (below the system's application data folder). */
export const LEGACY_APP_NAME = 'Skill Workflow Client'

/** What the app keeps in its data folder and has to come along. The window state and the screen settings are a convenience. */
const NICE_TO_HAVE = ['window-state.json', 'Local Storage']
const WORKFLOWS = 'workflows'
/** Written last: its presence tells that the copy is complete. */
const MARKER = 'projects.json'

export type MigrationResult = 'copied' | 'nothing-to-copy' | 'already-there' | 'failed'

const copy = (from: string, to: string) => cpSync(from, to, { recursive: true, force: true, errorOnExist: false })

/**
 * Copies the workflows and settings of the old data folder into the new one, once. Does nothing when the new folder already
 * has its workflows or the old one has none. Never throws: when it fails, the app starts with an empty folder and the old
 * data stays where it was, so the copy is tried again at the next start.
 */
export function migrateLegacyData(oldDir: string, newDir: string): MigrationResult {
  if (existsSync(join(newDir, MARKER))) return 'already-there'
  if (!existsSync(join(oldDir, MARKER))) return 'nothing-to-copy'
  try {
    mkdirSync(newDir, { recursive: true })
    if (existsSync(join(oldDir, WORKFLOWS))) copy(join(oldDir, WORKFLOWS), join(newDir, WORKFLOWS))
    for (const name of NICE_TO_HAVE) {
      try {
        if (existsSync(join(oldDir, name))) copy(join(oldDir, name), join(newDir, name))
      } catch {
        /* a locked or half-written settings file is not worth stopping for */
      }
    }
    copy(join(oldDir, MARKER), join(newDir, MARKER))
    return 'copied'
  } catch (e) {
    console.error(`Could not copy the data of "${LEGACY_APP_NAME}": ${String(e)}`)
    return 'failed'
  }
}
