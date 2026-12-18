// Drives the app UI with the REAL Claude Code CLI (a couple of cheap haiku calls). Use it against the
// packaged app to check that the bundled SDK works inside Electron:
//   SWC_APP_EXECUTABLE="release/mac-arm64/AgentLanes.app/Contents/MacOS/AgentLanes" node tests/e2e/real-claude.mjs
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { _electron as electron } from 'playwright-core'

const root = mkdtempSync(join(tmpdir(), 'swc-real-ui-'))
const repo = join(root, 'repo')
mkdirSync(repo)
execFileSync('git', ['init', '-q'], { cwd: repo })
const requirement = join(root, 'requirement.md')
writeFileSync(requirement, '# Requirement\nAdd a dark mode toggle.\n')
const step = (m) => console.log('•', m)

const exe = process.env.SWC_APP_EXECUTABLE
const app = await electron.launch(
  exe
    ? { executablePath: exe, env: { ...process.env, SWC_DATA_DIR: join(root, 'data') } }
    : { args: ['out/main/index.js'], env: { ...process.env, SWC_DATA_DIR: join(root, 'data') } }
)
await app.evaluate(({ dialog }, paths) => {
  dialog.showOpenDialog = async (a, b) => {
    const o = b ?? a
    return { canceled: false, filePaths: o.properties.includes('openDirectory') ? [paths.repo] : [paths.requirement] }
  }
}, { repo, requirement })
const page = await app.firstWindow()
const errors = []
page.on('pageerror', (e) => errors.push(e.message))
await page.waitForLoadState('domcontentloaded')

try {
  step(`launched ${exe ? 'the packaged app' : 'the built app'}; Claude should be detected as installed`)
  await page.getByRole('button', { name: /^Agents/ }).click()
  const agentsDlg = page.getByRole('dialog', { name: 'Agents on this machine' })
  await agentsDlg.getByText(/Installed, version 2\./).first().waitFor({ timeout: 20000 })
  await page.keyboard.press('Escape')

  step('add the workflow with haiku as the default model')
  await page.getByRole('button', { name: 'Add a workflow', exact: true }).click()
  const dlg = page.getByRole('dialog')
  await dlg.getByRole('button', { name: 'Add repository…' }).click()
  await dlg.getByRole('list', { name: 'Repositories' }).getByRole('listitem').first().waitFor()
  await dlg.locator('#pd-model').fill('haiku')
  await dlg.getByRole('button', { name: 'Add workflow' }).click()

  step('one-step workflow that writes PONG')
  await page.getByRole('button', { name: 'Add the first step' }).click() // creates the first step and selects it
  await page.waitForFunction(() => document.activeElement?.id === 'ns-name')
  await page.keyboard.type('Ping')
  await page.locator('#ns-prompt').fill('Read the input file, then write the single word PONG as the whole result.')
  await page.locator('label.radio', { hasText: 'Continue to the next step right away' }).click()
  await page.keyboard.press('Control+s')
  await page.getByText('Workflow saved.').waitFor()

  step('create the task and start it')
  await page.getByRole('tab', { name: /Tasks/ }).click()
  await page.getByRole('button', { name: 'New task' }).last().click()
  await page.locator('#nt-name').fill('REAL-1')
  await page.locator('.dropzone').click()
  await page.locator('.file-list li').first().waitFor()
  await page.getByRole('dialog').getByRole('button', { name: 'Create task' }).click()
  await page.getByRole('heading', { name: 'REAL-1' }).waitFor()
  await page.getByRole('button', { name: 'Start' }).click()

  step('wait for the real agent to finish (it may ask for a permission, which we allow)')
  const done = page.getByText('All steps finished').first()
  for (let i = 0; i < 180; i++) {
    if (await done.isVisible().catch(() => false)) break
    const allow = page.getByRole('button', { name: 'Allow once' })
    if (await allow.isVisible().catch(() => false)) await allow.click()
    await page.waitForTimeout(1000)
  }
  await done.waitFor({ timeout: 5000 })

  const taskDir = join(root, 'repo-flow-output', 'REAL-1')
  const run = JSON.parse(readFileSync(join(taskDir, 'run.json'), 'utf8'))
  assert.equal(run.status, 'done')
  const out = readFileSync(run.steps[0].attempts[0].outputPath, 'utf8')
  assert.match(out, /PONG/i)
  assert.ok(existsSync(join(run.steps[0].attempts[0].dir, 'agent.log')))
  assert.deepEqual(errors, [])
  console.log(`\nREAL UI E2E PASSED (output: ${JSON.stringify(out.trim())}, cost $${run.steps[0].attempts[0].costUsd ?? '?'})`)
} catch (e) {
  await page.screenshot({ path: join(root, 'failure.png') }).catch(() => undefined)
  console.error(`\nREAL UI E2E FAILED: ${e.stack ?? e}\nScreenshot: ${join(root, 'failure.png')}`)
  process.exitCode = 1
} finally {
  await app.close().catch(() => undefined)
}
