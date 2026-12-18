// End-to-end check of the whole delivery flow with the REAL Claude Code adapter and tiny demo skills:
// tech design (asks a question, one redo with feedback) -> code -> review (verdict, loop-back) -> PR step.
// Nothing is pushed anywhere: the "PR" skill only writes a link into its output.
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import type { RunEvent, RunState } from '@shared/types'
import { ClaudeAdapter } from '@engine/agents/claude'
import { RunManager } from '@engine/manager'
import { Store } from '@engine/store'
import { until } from '../helpers'

const MODEL = process.env.SWC_REAL_MODEL ?? 'haiku'

function skill(repo: string, name: string, body: string) {
  const dir = join(repo, '.agent', 'skills', name)
  mkdirSync(dir, { recursive: true })
  writeFileSync(join(dir, 'SKILL.md'), `---\nname: ${name}\ndescription: demo\n---\n${body}\n`)
}

describe('real delivery flow with Claude Code', () => {
  it('runs design -> code -> review -> pr with a question, a redo and a review loop', async () => {
    const root = mkdtempSync(join(tmpdir(), 'swc-real-'))
    const repo = join(root, 'repo')
    mkdirSync(repo)
    const g = (...a: string[]) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...a], { cwd: repo })
    g('init', '-q')
    writeFileSync(join(repo, 'README.md'), '# demo\n')
    g('add', '-A')
    g('commit', '-qm', 'init')

    skill(
      repo,
      'demo-design',
      [
        '# Demo design skill',
        '1. Read the requirement file you were given.',
        '2. Use the AskUserQuestion tool to ask which programming language to use, with the options Kotlin and Java.',
        '3. Write a SHORT tech design (under 15 lines) that names the chosen language and one file to create, GreetingUtil, in the output file.'
      ].join('\n')
    )
    skill(
      repo,
      'demo-reviewer',
      [
        '# Demo reviewer skill',
        '1. Look at the repository files changed for this task (git status).',
        '2. If a file named GreetingUtil.* exists and contains a function that returns a greeting string, the verdict is "pass".',
        '3. Otherwise the verdict is "fail" with the issue "GreetingUtil is missing or has no greeting function".',
        '4. Write the verdict file as the output contract says, and a one-paragraph review in the output file.'
      ].join('\n')
    )
    skill(
      repo,
      'demo-pr',
      '# Demo PR skill\nDo NOT run git push or any network command. Write the output file with exactly one line: PR: https://example.com/pr/1 , followed by a one-line summary of the change.'
    )

    const store = new Store(join(root, 'data'))
    const claude = new ClaudeAdapter()
    const events: RunEvent[] = []
    const manager = new RunManager(store, () => claude, { onUpdate: () => undefined, onEvent: (_, e) => void events.push(e) })
    const project = await store.addProject({ repoPaths: [repo], outputFolder: join(root, 'out'), defaultAgent: 'claude', defaultModel: MODEL })
    await store.saveWorkflow(project.id, {
      version: 1,
      name: 'Demo delivery',
      nodes: [
        { id: 'design', name: 'Tech design', skill: '.agent/skills/demo-design', gate: 'review', permissions: 'edit' },
        {
          id: 'code',
          name: 'Code change',
          gate: 'auto',
          permissions: 'edit',
          prompt:
            'Implement the design in {{steps.design.output}}. Create the file it names in the repository root with a function that returns a greeting string. Keep it tiny. Do not commit.'
        },
        {
          id: 'review',
          name: 'Local review',
          skill: '.agent/skills/demo-reviewer',
          gate: 'auto_unless_blocked',
          permissions: 'read_only',
          checks: [{ kind: 'verdict_file' }],
          onFail: { goto: 'code', maxIterations: 2 }
        },
        { id: 'pr', name: 'Create PR', skill: '.agent/skills/demo-pr', gate: 'review', permissions: 'edit' }
      ]
    })

    const req = join(root, 'requirement.md')
    writeFileSync(req, '# Requirement\nAdd a utility that returns a greeting for a given name.\n')
    const task = await store.createTask(project.id, 'DEMO-1', [req])
    await manager.startRun(task.id)

    const state = (): Promise<RunState> => manager.getRun(task.id).then((r) => r!)
    let permissionsGranted = 0
    const wait = (pred: (r: RunState) => boolean, what: string) =>
      until(
        async () => {
          const r = await state()
          if (r.status === 'failed') throw new Error(`Run failed: ${JSON.stringify(r.pending)}`)
          if (r.pending?.kind === 'permission' && !pred(r)) {
            // commands beyond the node's permissions wait for the user: allow them like a person would
            permissionsGranted++
            await manager.decidePermission(task.id, r.pending.id, true)
            return undefined
          }
          return pred(r) ? r : undefined
        },
        what,
        300000
      )

    // 1. the design step asks a question
    let r = await wait((x) => x.pending?.kind === 'question', 'the design question')
    const q = r.pending as Extract<NonNullable<RunState['pending']>, { kind: 'question' }>
    expect(q.questions[0].options?.map((o) => o.label.toLowerCase())).toEqual(expect.arrayContaining(['kotlin', 'java']))
    const pick = q.questions[0].options!.find((o) => /kotlin/i.test(o.label))!.label
    await manager.answerQuestion(task.id, q.id, { [q.questions[0].key]: pick })

    // 2. review gate: ask for a redo with feedback, then approve
    r = await wait((x) => x.pending?.kind === 'review' && x.pending.nodeId === 'design', 'the design review')
    expect(readFileSync(r.steps[0].attempts[0].outputPath!, 'utf8').toLowerCase()).toContain('kotlin')
    await manager.reviewRedo(task.id, 'design', 'Add a short "Risks" section at the end.')
    r = await wait((x) => x.steps[0].attempts.length === 2 && (x.pending?.kind === 'review' || x.pending?.kind === 'question'), 'the second design attempt')
    if (r.pending?.kind === 'question') {
      const q2 = r.pending
      await manager.answerQuestion(task.id, q2.id, { [q2.questions[0].key]: pick })
      r = await wait((x) => x.pending?.kind === 'review', 'the second design review')
    }
    expect(readFileSync(r.steps[0].attempts[1].outputPath!, 'utf8').toLowerCase()).toContain('risk')
    await manager.reviewApprove(task.id, 'design')

    // 3. code and review run on their own; the PR step waits for review
    r = await wait((x) => x.pending?.kind === 'review' && x.pending.nodeId === 'pr', 'the PR review gate')
    expect(r.steps[1].attempts.some((a) => a.changedFiles?.some((f) => /GreetingUtil/.test(f)))).toBe(true)
    expect(r.steps[2].attempts.at(-1)!.checkResults?.[0].passed).toBe(true)
    expect(readFileSync(r.steps[3].attempts[0].outputPath!, 'utf8')).toContain('https://example.com/pr/1')

    await manager.reviewApprove(task.id, 'pr')
    r = await wait((x) => x.status === 'done', 'done')
    expect(existsSync(r.finalOutputPath!)).toBe(true)
    const cost = r.steps.flatMap((s) => s.attempts).reduce((a, x) => a + (x.costUsd ?? 0), 0)
    expect(permissionsGranted).toBeGreaterThan(0)
    console.log(`Real flow finished. permissionsGranted=${permissionsGranted} loops=${JSON.stringify(r.loops)} attempts=${JSON.stringify(r.steps.map((s) => s.attempts.length))} cost=$${cost.toFixed(4)}`)
  })
})
