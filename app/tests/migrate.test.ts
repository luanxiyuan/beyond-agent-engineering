// The first start after the rename copies the data of "Skill Workflow Client" into the new data folder.
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { migrateLegacyData } from '../src/main/migrate'

let root: string
let oldDir: string
let newDir: string
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'swc-migrate-'))
  oldDir = join(root, 'Skill Workflow Client')
  newDir = join(root, 'AgentLanes')
})
afterEach(() => rmSync(root, { recursive: true, force: true }))

function oldData() {
  mkdirSync(join(oldDir, 'workflows', 'p1'), { recursive: true })
  mkdirSync(join(oldDir, 'Local Storage', 'leveldb'), { recursive: true })
  mkdirSync(join(oldDir, 'Cache'), { recursive: true })
  writeFileSync(join(oldDir, 'projects.json'), '[{"id":"p1"}]')
  writeFileSync(join(oldDir, 'workflows', 'p1', 'default.yaml'), 'version: 1\n')
  writeFileSync(join(oldDir, 'window-state.json'), '{"width":1000,"height":700}')
  writeFileSync(join(oldDir, 'Local Storage', 'leveldb', '000003.log'), 'prefs')
  writeFileSync(join(oldDir, 'Cache', 'junk'), 'cache')
  writeFileSync(join(oldDir, 'SingletonLock'), 'lock')
}

describe('migrateLegacyData', () => {
  it('copies the workflows and settings, and leaves the old folder as it was', () => {
    oldData()
    expect(migrateLegacyData(oldDir, newDir)).toBe('copied')
    expect(readFileSync(join(newDir, 'projects.json'), 'utf8')).toBe('[{"id":"p1"}]')
    expect(readFileSync(join(newDir, 'workflows', 'p1', 'default.yaml'), 'utf8')).toBe('version: 1\n')
    expect(readFileSync(join(newDir, 'window-state.json'), 'utf8')).toContain('1000')
    expect(readFileSync(join(newDir, 'Local Storage', 'leveldb', '000003.log'), 'utf8')).toBe('prefs')
    // nothing was removed from the old folder
    expect(existsSync(join(oldDir, 'projects.json'))).toBe(true)
    expect(existsSync(join(oldDir, 'workflows', 'p1', 'default.yaml'))).toBe(true)
  })

  it('leaves caches and the lock files of the old app behind', () => {
    oldData()
    migrateLegacyData(oldDir, newDir)
    expect(existsSync(join(newDir, 'Cache'))).toBe(false)
    expect(existsSync(join(newDir, 'SingletonLock'))).toBe(false)
  })

  it('does nothing when the new folder already has its workflows (so it never overwrites newer work)', () => {
    oldData()
    mkdirSync(newDir, { recursive: true })
    writeFileSync(join(newDir, 'projects.json'), '[{"id":"mine"}]')
    expect(migrateLegacyData(oldDir, newDir)).toBe('already-there')
    expect(readFileSync(join(newDir, 'projects.json'), 'utf8')).toBe('[{"id":"mine"}]')
    expect(existsSync(join(newDir, 'workflows'))).toBe(false)
  })

  it('does nothing when there is no old data, and a second start does not copy again', () => {
    expect(migrateLegacyData(oldDir, newDir)).toBe('nothing-to-copy')
    expect(existsSync(newDir)).toBe(false)
    oldData()
    expect(migrateLegacyData(oldDir, newDir)).toBe('copied')
    writeFileSync(join(oldDir, 'projects.json'), '[{"id":"changed-later"}]')
    expect(migrateLegacyData(oldDir, newDir)).toBe('already-there')
    expect(readFileSync(join(newDir, 'projects.json'), 'utf8')).toBe('[{"id":"p1"}]')
  })

  it('finishes with projects.json, so a copy that was cut off is done again at the next start', () => {
    oldData()
    // a half-made copy: the workflows came across, the marker did not
    mkdirSync(join(newDir, 'workflows'), { recursive: true })
    expect(migrateLegacyData(oldDir, newDir)).toBe('copied')
    expect(existsSync(join(newDir, 'workflows', 'p1', 'default.yaml'))).toBe(true)
  })
})
