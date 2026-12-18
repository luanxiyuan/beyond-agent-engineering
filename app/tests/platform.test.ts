// Finding and starting programs on Windows, macOS and Linux. The Windows rules are tested on any computer by passing the platform in.
import { describe, expect, it } from 'vitest'
import { findGitBash, findOnWindowsPath, resolveCommand, shellSpec, spawnSpec } from '@engine/platform'
import { rebaseRunPaths } from '@engine/store'
import { safeFolderName } from '@shared/workflow'

const has = (...files: string[]) => (p: string) => files.includes(p)

describe('finding a program on the Windows PATH', () => {
  const env = { Path: 'C:\\Tools;C:\\Users\\me\\AppData\\Roaming\\npm' }

  it('finds a .cmd shim of npm, also when the variable is called "Path"', () => {
    expect(findOnWindowsPath('claude', env, has('C:\\Users\\me\\AppData\\Roaming\\npm\\claude.cmd'))).toBe('C:\\Users\\me\\AppData\\Roaming\\npm\\claude.cmd')
  })
  it('prefers a real program over a script shim, and an earlier folder over a later one', () => {
    const files = has('C:\\Tools\\codex.cmd', 'C:\\Users\\me\\AppData\\Roaming\\npm\\codex.exe')
    expect(findOnWindowsPath('codex', env, files)).toBe('C:\\Users\\me\\AppData\\Roaming\\npm\\codex.exe')
    expect(findOnWindowsPath('codex', env, has('C:\\Tools\\codex.cmd', 'C:\\Users\\me\\AppData\\Roaming\\npm\\codex.cmd'))).toBe('C:\\Tools\\codex.cmd')
  })
  it('does not take the extension-less script that npm leaves next to the shim', () => {
    expect(findOnWindowsPath('gemini', env, has('C:\\Tools\\gemini'))).toBeUndefined()
  })
  it('knows a name with an extension and an absolute path', () => {
    expect(findOnWindowsPath('code.cmd', env, has('C:\\Tools\\code.cmd'))).toBe('C:\\Tools\\code.cmd')
    expect(findOnWindowsPath('C:\\x\\agent', env, has('C:\\x\\agent.exe'))).toBe('C:\\x\\agent.exe')
  })
  it('reports a missing program', () => {
    expect(findOnWindowsPath('nope', env, () => false)).toBeUndefined()
  })
})

describe('starting a program', () => {
  it('starts anything but a .cmd file as it is, and everything as it is on macOS and Linux', () => {
    expect(spawnSpec('C:\\x\\claude.exe', ['--version'], 'win32')).toEqual({ command: 'C:\\x\\claude.exe', args: ['--version'], verbatim: false })
    expect(spawnSpec('/usr/local/bin/x.cmd', ['a b'], 'darwin')).toEqual({ command: '/usr/local/bin/x.cmd', args: ['a b'], verbatim: false })
  })
  it('runs a .cmd file through cmd.exe, with every argument quoted', () => {
    const s = spawnSpec('C:\\Users\\me\\npm\\claude.cmd', ['--version'], 'win32', { ComSpec: 'C:\\Windows\\System32\\cmd.exe' })
    expect(s.command).toBe('C:\\Windows\\System32\\cmd.exe')
    expect(s.verbatim).toBe(true)
    expect(s.args.slice(0, 3)).toEqual(['/d', '/s', '/c'])
    expect(s.args[3]).toBe('"C:\\Users\\me\\npm\\claude.cmd ^"--version^""')
  })
  it('keeps spaces, quotes and cmd.exe characters inside one argument', () => {
    const line = spawnSpec('C:\\a\\x.cmd', ['--add-dir', 'C:\\My Repos\\a&b', 'say "hi" %PATH%'], 'win32').args[3]
    expect(line).toContain('^"C:\\My^ Repos\\a^&b^"')
    expect(line).toContain('^"say^ \\^"hi\\^"^ ^%PATH^%^"') // the quote is escaped for the program, the percent signs for cmd.exe
    expect(line).not.toMatch(/[^^]&/) // no bare ampersand that cmd.exe would take as a command separator
  })
  it('doubles the escaping for a shim under node_modules\\.bin, which passes the line on once more', () => {
    const plain = spawnSpec('C:\\a\\x.cmd', ['a b'], 'win32').args[3]
    const shim = spawnSpec('C:\\p\\node_modules\\.bin\\x.cmd', ['a b'], 'win32').args[3]
    expect(plain).toContain('^"a^ b^"')
    expect(shim).toContain('^^^"a^^^ b^^^"')
  })
})

describe('the shell of a check command', () => {
  it('is the login shell on macOS and Linux', () => {
    expect(shellSpec('npm test', 'darwin', { SHELL: '/bin/zsh' })).toMatchObject({ command: '/bin/zsh', args: ['-lc', 'npm test'] })
    expect(shellSpec('npm test', 'linux', {})).toMatchObject({ command: '/bin/sh', args: ['-lc', 'npm test'] })
  })
  it('is the bash of Git for Windows, in the folder the check runs in', () => {
    const env = { Path: 'C:\\Program Files\\Git\\cmd;C:\\Windows' }
    const s = shellSpec('test -f a && grep b a', 'win32', env, has('C:\\Program Files\\Git\\cmd\\git.exe', 'C:\\Program Files\\Git\\bin\\bash.exe'))
    expect(s).toMatchObject({ command: 'C:\\Program Files\\Git\\bin\\bash.exe', args: ['-lc', 'test -f a && grep b a'], verbatim: false })
    expect(s.env.CHERE_INVOKING).toBe('1')
  })
  it('finds bash for a git in the mingw64 folder, and in the usual install folder when git is not on the PATH', () => {
    expect(findGitBash({ Path: 'C:\\G\\mingw64\\bin' }, has('C:\\G\\mingw64\\bin\\git.exe', 'C:\\G\\bin\\bash.exe'))).toBe('C:\\G\\bin\\bash.exe')
    expect(findGitBash({ Path: '', ProgramFiles: 'C:\\Program Files' }, has('C:\\Program Files\\Git\\bin\\bash.exe'))).toBe('C:\\Program Files\\Git\\bin\\bash.exe')
  })
  it('falls back to cmd.exe when Git for Windows is not there', () => {
    const s = shellSpec('npm test', 'win32', { Path: 'C:\\Windows', ComSpec: 'C:\\Windows\\System32\\cmd.exe' }, () => false)
    expect(s).toMatchObject({ command: 'C:\\Windows\\System32\\cmd.exe', args: ['/d', '/s', '/c', '"npm test"'], verbatim: true })
  })
})

describe('finding an agent command', () => {
  it('asks the login shell on macOS and Linux', async () => {
    const calls: string[][] = []
    const found = await resolveCommand('claude', async (cmd, args) => (calls.push([cmd, ...args]), { code: 0, stdout: '/opt/bin/claude\n' }), 'darwin')
    expect(found).toBe('/opt/bin/claude')
    expect(calls).toEqual([['/bin/sh', '-lc', 'command -v claude']])
    expect(await resolveCommand('claude', async () => ({ code: 1, stdout: '' }), 'linux')).toBeUndefined()
  })
})

describe('names and paths that differ on Windows', () => {
  it('a task name that Windows reserves gets a prefix, with or without an extension', () => {
    for (const n of ['CON', 'nul', 'Com1', 'LPT9', 'aux.txt']) expect(safeFolderName(n)).toBe(`_${n}`)
    expect(safeFolderName('CONFIG')).toBe('CONFIG')
    expect(safeFolderName('ABC-123')).toBe('ABC-123')
  })
  it('the paths of an archived run are moved to the archive from either kind of separator', () => {
    const run = { path: 'C:\\Users\\me\\out\\T-1\\steps\\01-design\\attempt-1\\output.md', other: '/old/T-1/steps/02-build/attempt-2', plain: 'C:\\x\\readme.md' }
    expect(rebaseRunPaths(run, '/new/previous-runs/run-1')).toEqual({
      path: '/new/previous-runs/run-1/steps/01-design/attempt-1/output.md',
      other: '/new/previous-runs/run-1/steps/02-build/attempt-2',
      plain: 'C:\\x\\readme.md'
    })
  })
})
