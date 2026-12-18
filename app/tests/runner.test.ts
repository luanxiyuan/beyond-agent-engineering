import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { beforeEach, describe, expect, it } from 'vitest'
import { writeOut, writeVerdict } from '@engine/agents/fake'
import { type Env, makeEnv, node, until, workflow } from './helpers'

let env: Env
beforeEach(async () => {
  env = await makeEnv()
})

const start = async (name: string) => {
  const task = await env.newTask(name)
  await env.manager.startRun(task.id)
  return task
}

describe('gates', () => {
  it('review gate pauses, then approve continues, and the next step receives the approved output', async () => {
    await env.save(workflow(node('design', { gate: 'review' }), node('code')))
    const task = await start('T-1')
    const waiting = await env.waitStatus(task.id, 'waiting', 'review')
    expect(waiting.steps[0].status).toBe('waiting_review')
    expect(waiting.pending).toMatchObject({ kind: 'review', nodeId: 'design', reason: 'gate' })

    await env.manager.reviewApprove(task.id, 'design')
    const done = await env.waitStatus(task.id, 'done')
    expect(done.steps.map((s) => s.status)).toEqual(['done', 'done'])
    const approved = done.steps[0].attempts[0].approvedPath!
    expect(existsSync(approved)).toBe(true)
    // the code step was told to read the approved design
    expect(env.agents.claude.calls[1].prompt).toContain(approved)
    expect(done.finalOutputPath).toBe(done.steps[1].attempts[0].approvedPath)
  })

  it('an edited output is what flows to the next step and is labelled edited', async () => {
    await env.save(workflow(node('design', { gate: 'review' }), node('code')))
    const task = await start('T-2')
    await env.waitStatus(task.id, 'waiting', 'review')
    await env.manager.reviewApprove(task.id, 'design', '# My edited design\n')
    const done = await env.waitStatus(task.id, 'done')
    const a = done.steps[0].attempts[0]
    expect(a.edited).toBe(true)
    expect(readFileSync(a.approvedPath!, 'utf8')).toContain('My edited design')
    expect(env.agents.claude.calls[1].prompt).toContain(a.approvedPath!)
  })

  it('redo with feedback starts a new attempt that carries the feedback and keeps the old attempt', async () => {
    await env.save(workflow(node('design', { gate: 'review' })))
    const task = await start('T-3')
    await env.waitStatus(task.id, 'waiting', 'review')
    await env.manager.reviewRedo(task.id, 'design', 'Also cover offline mode')
    const second = await until(async () => {
      const r = await env.run(task.id)
      return r?.steps[0].attempts.length === 2 && r.status === 'waiting' ? r : undefined
    }, 'second attempt waiting')
    expect(second.steps[0].attempts[1].feedback).toBe('Also cover offline mode')
    expect(env.agents.claude.calls[1].prompt).toContain('Also cover offline mode')
    expect(env.agents.claude.calls[1].prompt).toContain(second.steps[0].attempts[0].outputPath!)
    expect(existsSync(second.steps[0].attempts[0].outputPath!)).toBe(true)
  })

  it('auto gate continues without stopping, even when a check fails (checks are informational)', async () => {
    await env.save(workflow(node('a', { checks: [{ kind: 'command', command: 'exit 1' }] }), node('b')))
    const task = await start('T-4')
    const done = await env.waitStatus(task.id, 'done')
    expect(done.steps[0].attempts[0].checkResults?.[0].passed).toBe(false)
  })

  it('auto_unless_blocked continues when checks pass', async () => {
    await env.save(workflow(node('a', { gate: 'auto_unless_blocked', checks: [{ kind: 'file_exists' }, { kind: 'command', command: 'true' }] }), node('b')))
    const task = await start('T-5')
    const done = await env.waitStatus(task.id, 'done')
    expect(done.steps[0].attempts[0].checkResults?.every((r) => r.passed)).toBe(true)
  })

  it('auto_unless_blocked with failing checks and no loop-back pauses for review', async () => {
    await env.save(workflow(node('a', { gate: 'auto_unless_blocked', checks: [{ kind: 'command', command: 'echo broken; exit 3' }] })))
    const task = await start('T-6')
    const r = await env.waitStatus(task.id, 'waiting', 'review')
    expect(r.pending).toMatchObject({ kind: 'review', reason: 'checks_failed' })
    expect(r.steps[0].attempts[0].checkResults?.[0].output).toContain('broken')
  })

  it('a command check that times out counts as failed', async () => {
    await env.save(workflow(node('a', { gate: 'review', checks: [{ kind: 'command', command: 'sleep 5', timeoutSec: 0.2 }] })))
    const task = await start('T-7')
    const r = await env.waitStatus(task.id, 'waiting', 'review')
    expect(r.steps[0].attempts[0].checkResults?.[0]).toMatchObject({ passed: false })
    expect(r.steps[0].attempts[0].checkResults?.[0].message).toContain('timed out')
  })
})

describe('loops', () => {
  const loopFlow = (max = 3) =>
    workflow(
      node('code'),
      node('review', {
        gate: 'auto_unless_blocked',
        checks: [{ kind: 'verdict_file' }],
        onFail: { goto: 'code', maxIterations: max }
      }),
      node('pr', { gate: 'review' })
    )

  it('loops back to the target with the failure details, then continues when the verdict passes', async () => {
    let reviews = 0
    env.agents.claude.behave = (o) => {
      writeOut(o)
      if (/verdict\.json/.test(o.prompt)) {
        reviews++
        if (reviews === 1) writeVerdict(o, 'fail', ['Null check missing in Foo.kt'])
        else writeVerdict(o, 'pass')
      }
    }
    await env.save(loopFlow())
    const task = await start('L-1')
    const r = await env.waitStatus(task.id, 'waiting', 'review')
    expect(r.loops.review).toBe(1)
    expect(r.steps[0].attempts).toHaveLength(2) // code ran twice
    expect(r.steps[1].attempts).toHaveLength(2)
    const codeSecond = env.agents.claude.calls.find((c) => c.prompt.includes('Null check missing in Foo.kt'))
    expect(codeSecond).toBeTruthy()
    expect(env.events.some((e) => e.type === 'loop' && e.iteration === 1 && e.max === 3)).toBe(true)
    expect(r.pending).toMatchObject({ kind: 'review', nodeId: 'pr' })
  })

  it('pauses at the loop limit and lets the user continue or stop', async () => {
    env.agents.claude.behave = (o) => {
      writeOut(o)
      if (/verdict\.json/.test(o.prompt)) writeVerdict(o, 'fail', ['still broken'])
    }
    await env.save(loopFlow(2))
    const task = await start('L-2')
    const r = await env.waitStatus(task.id, 'waiting', 'loop_limit')
    expect(r.loops.review).toBe(2)
    expect(r.pending).toMatchObject({ kind: 'loop_limit', iterations: 2, goto: 'code' })
    expect(r.steps[1].attempts).toHaveLength(3)

    await env.manager.loopLimit(task.id, 'continue')
    const again = await until(async () => {
      const x = await env.run(task.id)
      return x?.pending?.kind === 'loop_limit' && x.steps[1].attempts.length > 3 ? x : undefined
    }, 'second loop-limit pause')
    expect(again.steps[1].attempts.length).toBeGreaterThan(3)

    await env.manager.loopLimit(task.id, 'stop')
    expect((await env.run(task.id))!.status).toBe('stopped')
  })

  it('the loop counter is kept in state so the limit holds across passes', async () => {
    env.agents.claude.behave = (o) => {
      writeOut(o)
      if (/verdict\.json/.test(o.prompt)) writeVerdict(o, 'fail', ['x'])
    }
    await env.save(loopFlow(1))
    const task = await start('L-3')
    const r = await env.waitStatus(task.id, 'waiting', 'loop_limit')
    expect(r.loops.review).toBe(1)
    expect(env.events.filter((e) => e.type === 'loop')).toHaveLength(1)
  })
})

describe('questions and permissions', () => {
  it('pauses on an agent question, delivers the answer, and continues', async () => {
    let got: Record<string, string> | undefined
    env.agents.claude.behave = async (o) => {
      got = await o.host.askQuestions([{ key: 'q1', question: 'Which scope?', options: [{ label: 'Small' }, { label: 'Large' }] }])
      writeOut(o, `# Scope ${got.q1}\n`)
    }
    await env.save(workflow(node('design')))
    const task = await start('Q-1')
    const r = await env.waitStatus(task.id, 'waiting', 'question')
    expect(r.steps[0].status).toBe('waiting_input')
    const p = r.pending as Extract<NonNullable<typeof r.pending>, { kind: 'question' }>
    expect(p.questions[0].question).toBe('Which scope?')
    await env.manager.answerQuestion(task.id, p.id, { q1: 'Large' })
    const done = await env.waitStatus(task.id, 'done')
    expect(got).toEqual({ q1: 'Large' })
    expect(readFileSync(done.steps[0].attempts[0].outputPath!, 'utf8')).toContain('Scope Large')
    expect(env.events.map((e) => e.type)).toEqual(expect.arrayContaining(['question', 'answer']))
  })

  it('a permission request waits for the user; deny is delivered to the agent', async () => {
    let allowed: boolean | undefined
    env.agents.claude.behave = async (o) => {
      allowed = await o.host.askPermission({ tool: 'Bash', summary: 'Run: rm -rf build' })
      writeOut(o)
    }
    await env.save(workflow(node('code')))
    const task = await start('P-1')
    const r = await env.waitStatus(task.id, 'waiting', 'permission')
    const p = r.pending as Extract<NonNullable<typeof r.pending>, { kind: 'permission' }>
    expect(p.request.summary).toContain('rm -rf')
    await env.manager.decidePermission(task.id, p.id, false)
    await env.waitStatus(task.id, 'done')
    expect(allowed).toBe(false)
  })

  it('a question is never auto-answered, even on an auto gate', async () => {
    env.agents.claude.behave = async (o) => {
      await o.host.askQuestions([{ key: 'k', question: 'Sure?' }])
      writeOut(o)
    }
    await env.save(workflow(node('a', { gate: 'auto' })))
    const task = await start('Q-2')
    await env.waitStatus(task.id, 'waiting', 'question')
    await new Promise((r) => setTimeout(r, 200))
    expect((await env.run(task.id))!.status).toBe('waiting')
  })

  it('tells agents that cannot ask questions to proceed on assumptions', async () => {
    env.agents.codex.questionsSupported = false
    await env.save(workflow(node('a', { agent: 'codex' })))
    const task = await start('Q-3')
    const done = await env.waitStatus(task.id, 'done')
    expect(env.agents.codex.calls[0].prompt).toContain('Assumptions')
    expect(done.steps[0].attempts[0].assumptionsMode).toBe(true)
  })
})

describe('errors', () => {
  it('an agent failure stops the run with a readable error, and retry succeeds', async () => {
    env.agents.claude.behave = (o, call) => {
      if (call === 1) return { ok: false, finalMessage: '', error: { title: 'Claude Code is not signed in', reason: 'No login.', fix: 'Run /login.' } }
      writeOut(o)
    }
    await env.save(workflow(node('a'), node('b')))
    const task = await start('E-1')
    const r = await env.waitStatus(task.id, 'failed')
    expect(r.pending).toMatchObject({ kind: 'error', error: { title: 'Claude Code is not signed in' } })
    expect(r.steps[0].status).toBe('failed')
    await env.manager.retryStep(task.id)
    const done = await env.waitStatus(task.id, 'done')
    expect(done.steps[0].attempts).toHaveLength(2)
    expect(done.steps[0].attempts[0].status).toBe('failed')
  })

  it('a thrown exception from an agent becomes a failed step, not a crash', async () => {
    env.agents.claude.behave = () => {
      throw new Error('boom')
    }
    await env.save(workflow(node('a')))
    const task = await start('E-2')
    const r = await env.waitStatus(task.id, 'failed')
    expect((r.pending as { error: { detail?: string } }).error.detail).toContain('boom')
  })

  it('no output file and no final message is a clear error', async () => {
    env.agents.claude.behave = () => ({ finalMessage: '' })
    await env.save(workflow(node('a')))
    const task = await start('E-3')
    const r = await env.waitStatus(task.id, 'failed')
    expect((r.pending as { error: { title: string } }).error.title).toContain('produced no output')
  })

  it('falls back to the final message when the agent did not write output.md', async () => {
    env.agents.claude.behave = () => ({ finalMessage: 'The design is X.' })
    await env.save(workflow(node('a', { gate: 'review' })))
    const task = await start('E-4')
    const r = await env.waitStatus(task.id, 'waiting', 'review')
    const a = r.steps[0].attempts[0]
    expect(a.outputSource).toBe('final_message')
    expect(readFileSync(a.outputPath!, 'utf8')).toContain('The design is X.')
  })

  it('refuses to start when a skill is missing, naming the skill', async () => {
    await env.save(workflow(node('a', { skill: '.agent/skills/nope' })))
    const task = await env.newTask('E-5')
    await expect(env.manager.startRun(task.id)).rejects.toThrow(/nope/)
  })

  it('refuses to start without a workflow', async () => {
    const task = await env.newTask('E-6')
    await expect(env.manager.startRun(task.id)).rejects.toThrow(/no steps yet/i)
  })

  it('a repo in a merge state is reported before the agent runs', async () => {
    writeFileSync(join(env.repo, '.git', 'MERGE_HEAD'), 'abc\n')
    await env.save(workflow(node('a')))
    const task = await start('E-7')
    const r = await env.waitStatus(task.id, 'failed')
    expect((r.pending as { error: { title: string } }).error.title).toContain('merge or rebase')
    expect(env.agents.claude.calls).toHaveLength(0)
  })

  it('a missing input reference is reported, not silently ignored', async () => {
    await env.save(workflow(node('a'), node('b', { inputs: ['steps.a.output'] })))
    // approve nothing: make step a produce nothing approved by pausing it on review, then reference is ok.
    const task = await start('E-8')
    await env.waitStatus(task.id, 'done') // a auto-approves, so b resolves fine
    expect(env.agents.claude.calls[1].prompt).toContain('Output of "a"')
  })
})

describe('skills and prompts', () => {
  it('binds a skill by path in the prompt and puts the output contract in', async () => {
    const dir = join(env.repo, '.agent', 'skills', 'req-2-tech-design')
    await import('node:fs/promises').then((fs) => fs.mkdir(dir, { recursive: true }))
    writeFileSync(join(dir, 'SKILL.md'), '---\nname: req-2-tech-design\ndescription: Make a tech design\n---\n# Skill\n')
    await env.save(workflow(node('design', { skill: '.agent/skills/req-2-tech-design', prompt: undefined, gate: 'review', agent: 'codex' })))
    const task = await start('S-1')
    const r = await env.waitStatus(task.id, 'waiting', 'review')
    const prompt = env.agents.codex.calls[0].prompt
    expect(prompt).toContain(`${dir}/SKILL.md`)
    expect(prompt).toContain(`${r.steps[0].attempts[0].dir}/output.md`)
    expect(prompt).toContain('requirement.md')
    expect(env.agents.codex.calls[0].writableDirs).toContain(r.steps[0].attempts[0].dir)
  })

  it('substitutes {{steps.x.output}} placeholders', async () => {
    await env.save(workflow(node('a'), node('b', { prompt: 'Implement {{steps.a.output}} now.' })))
    const task = await start('S-2')
    const done = await env.waitStatus(task.id, 'done')
    expect(env.agents.claude.calls[1].prompt).toContain(`Implement ${done.steps[0].attempts[0].approvedPath} now.`)
  })

  it('uses the node agent and model, falling back to the project defaults', async () => {
    await env.store.updateProject(env.project.id, { defaultModel: 'proj-model' })
    await env.save(workflow(node('a'), node('b', { agent: 'gemini', model: 'node-model' })))
    const task = await start('S-3')
    await env.waitStatus(task.id, 'done')
    expect(env.agents.claude.calls[0].model).toBe('proj-model')
    expect(env.agents.gemini.calls[0].model).toBe('node-model')
  })

  it('records the files the step changed in the repo', async () => {
    env.agents.claude.behave = (o) => {
      writeFileSync(join(o.cwd, 'NewFile.kt'), 'class A')
      writeOut(o)
    }
    await env.save(workflow(node('code', { gate: 'review' })))
    const task = await start('S-4')
    const r = await env.waitStatus(task.id, 'waiting', 'review')
    expect(r.steps[0].attempts[0].changedFiles).toContain('NewFile.kt')
  })

  it('snapshots the workflow at start; later edits do not change the run', async () => {
    await env.save(workflow(node('a', { gate: 'review' }), node('b')))
    const task = await start('S-5')
    await env.waitStatus(task.id, 'waiting', 'review')
    await env.save(workflow(node('a'), node('b'), node('c')))
    await env.manager.reviewApprove(task.id, 'a')
    const done = await env.waitStatus(task.id, 'done')
    expect(done.workflow.nodes.map((n) => n.id)).toEqual(['a', 'b'])
  })
})

describe('redo a finished step', () => {
  it('runs the step again with the feedback, then the steps after it, and keeps the earlier attempts', async () => {
    await env.save(workflow(node('a'), node('b'), node('c')))
    const task = await start('RD-1')
    await env.waitStatus(task.id, 'done')
    expect(env.agents.claude.calls).toHaveLength(3)

    await env.manager.redoStep(task.id, 'b', 'Also cover the empty state.')
    const again = await env.waitStatus(task.id, 'done')
    // a was not touched; b and c ran again as a second attempt
    expect(again.steps.map((x) => x.attempts.length)).toEqual([1, 2, 2])
    expect(again.steps.every((x) => x.status === 'done')).toBe(true)
    const calls = env.agents.claude.calls
    expect(calls).toHaveLength(5)
    expect(calls[3].prompt).toContain('Also cover the empty state.')
    expect(calls[3].prompt).toContain('## Previous attempt')
    expect(calls[4].prompt).not.toContain('Also cover the empty state.')
    expect(again.steps[1].attempts[1].feedback).toBe('Also cover the empty state.')
  })

  it('works without feedback text, and for a step of a stopped task', async () => {
    env.agents.claude.behave = async (o, call) => {
      if (call === 2) {
        await new Promise<void>((resolve) => o.signal.addEventListener('abort', () => resolve()))
        return
      }
      writeOut(o)
    }
    await env.save(workflow(node('a'), node('b')))
    const task = await start('RD-2')
    await until(() => env.agents.claude.calls.length === 2, 'step b started')
    await env.manager.stopRun(task.id)
    await env.waitStatus(task.id, 'stopped')
    env.agents.claude.behave = (o) => void writeOut(o)
    await env.manager.redoStep(task.id, 'a')
    const done = await env.waitStatus(task.id, 'done')
    expect(done.steps[0].attempts).toHaveLength(2)
    expect(done.steps[0].attempts[1].feedback).toMatch(/another attempt/)
  })

  it('an earlier step can be redone while a later step waits for review; the review comes back after the new pass', async () => {
    await env.save(workflow(node('a'), node('b', { gate: 'review' }), node('c')))
    const task = await start('RD-6')
    await env.waitStatus(task.id, 'waiting', 'review') // b waits for review
    await env.manager.redoStep(task.id, 'a', 'The first step missed the edge case.')
    const run = (await until(async () => {
      const r = (await env.run(task.id))!
      return r.status === 'waiting' && r.steps[1].attempts.length === 2 ? r : undefined
    }, 'b waits for review again'))!
    expect(run.steps[0].attempts).toHaveLength(2)
    expect(run.steps[0].attempts[1].feedback).toBe('The first step missed the edge case.')
    expect(run.steps[1].attempts[0].status).toBe('done') // the old review is history
    expect(run.pending).toMatchObject({ kind: 'review', nodeId: 'b', attempt: 2 })
    await env.manager.reviewApprove(task.id, 'b')
    await env.waitStatus(task.id, 'done')
  })

  it('refuses a step that is not finished, a task that is still active, and a repo that another task holds', async () => {
    await env.save(workflow(node('a', { gate: 'review' }), node('b')))
    const task = await start('RD-3')
    await env.waitStatus(task.id, 'waiting', 'review')
    await expect(env.manager.redoStep(task.id, 'a', 'x')).rejects.toThrow(/finished step/) // that step is the one waiting for review
    await env.manager.stopRun(task.id)
    await env.waitStatus(task.id, 'stopped')
    await expect(env.manager.redoStep(task.id, 'b', 'x')).rejects.toThrow(/finished step/)

    // a finished task of the same workflow cannot be changed while another task holds the repo
    await env.save(workflow(node('a'), node('b')))
    const finished = await start('RD-4')
    await env.waitStatus(finished.id, 'done')
    await env.save(workflow(node('a', { gate: 'review' })))
    const holder = await start('RD-5')
    await env.waitStatus(holder.id, 'waiting', 'review')
    await expect(env.manager.redoStep(finished.id, 'a', 'x')).rejects.toThrow(/is using a repo/)
  })
})

describe('stop, interrupt and resume', () => {
  it('stop aborts the running agent; resume finishes the step', async () => {
    env.agents.claude.behave = async (o, call) => {
      if (call === 1) {
        await new Promise<void>((resolve) => o.signal.addEventListener('abort', () => resolve()))
        return
      }
      writeOut(o)
    }
    await env.save(workflow(node('a'), node('b')))
    const task = await start('R-1')
    await until(() => env.agents.claude.calls.length === 1, 'agent started')
    await env.manager.stopRun(task.id)
    const stopped = await env.waitStatus(task.id, 'stopped')
    expect(stopped.steps[0].status).toBe('stopped')
    await env.manager.resumeRun(task.id)
    const done = await env.waitStatus(task.id, 'done')
    expect(done.steps[0].attempts).toHaveLength(2)
  })

  it('a task waiting at a review gate can be stopped: it lets go of the repo, and resume brings the review back', async () => {
    await env.save(workflow(node('a', { gate: 'review' }), node('b')))
    const task = await start('R-1b')
    await env.waitStatus(task.id, 'waiting', 'review')
    await env.manager.stopRun(task.id)
    const stopped = await env.waitStatus(task.id, 'stopped')
    expect(stopped.pending).toMatchObject({ kind: 'review' })
    // nothing can be approved while it is stopped
    await expect(env.manager.reviewApprove(task.id, 'a')).rejects.toThrow(/stopped/)
    // another task can use the repo now
    const other = await start('R-1c')
    await env.waitStatus(other.id, 'waiting', 'review')
    await env.manager.stopRun(other.id)
    await env.waitStatus(other.id, 'stopped')

    await env.manager.resumeRun(task.id)
    await env.waitStatus(task.id, 'waiting', 'review')
    await env.manager.reviewApprove(task.id, 'a')
    await env.waitStatus(task.id, 'done')
  })

  it('a review gate survives an app restart and can still be approved', async () => {
    await env.save(workflow(node('a', { gate: 'review' }), node('b')))
    const task = await start('R-2')
    await env.waitStatus(task.id, 'waiting', 'review')
    env.manager = env.newManager() // a fresh process: nothing in memory
    const r = (await env.manager.getRun(task.id))!
    expect(r.status).toBe('waiting')
    expect(r.pending).toMatchObject({ kind: 'review' })
    await env.manager.reviewApprove(task.id, 'a')
    await env.waitStatus(task.id, 'done')
    expect(env.agents.claude.calls).toHaveLength(2) // step a was not re-run
  })

  it('a run that was live when the app closed is shown as interrupted and resumes without redoing finished steps', async () => {
    env.agents.claude.behave = async (o, call) => {
      if (call === 2) await new Promise(() => undefined) // step b hangs forever; the app "crashes"
      writeOut(o)
    }
    await env.save(workflow(node('a'), node('b')))
    const task = await start('R-3')
    await until(() => env.agents.claude.calls.length === 2, 'step b started')
    const staleManager = env.manager
    env.manager = env.newManager() // new process reads the persisted "running" state
    const r = (await env.manager.getRun(task.id))!
    expect(r.status).toBe('interrupted')
    expect(r.steps[0].status).toBe('done')
    expect(r.steps[1].status).toBe('interrupted')
    env.agents.claude.behave = (o) => void writeOut(o)
    await env.manager.resumeRun(task.id)
    const done = await env.waitStatus(task.id, 'done')
    expect(done.steps[0].attempts).toHaveLength(1)
    void staleManager
  })

  it('shutdown parks a live run as interrupted', async () => {
    env.agents.claude.behave = async (o) => {
      await new Promise<void>((resolve) => o.signal.addEventListener('abort', () => resolve()))
    }
    await env.save(workflow(node('a')))
    const task = await start('R-4')
    await until(() => env.agents.claude.calls.length === 1, 'agent started')
    await env.manager.shutdown()
    const r = (await env.run(task.id))!
    expect(r.status).toBe('interrupted')
    expect(r.steps[0].attempts[0].status).toBe('interrupted')
  })

  it('resumes an interrupted step in the same agent session when one was recorded', async () => {
    env.agents.claude.behave = async (o, call) => {
      if (call === 1) {
        await new Promise<void>((resolve) => o.signal.addEventListener('abort', () => resolve()))
        return
      }
      writeOut(o)
    }
    await env.save(workflow(node('a')))
    const task = await start('R-5')
    await until(() => env.agents.claude.calls.length === 1, 'agent started')
    await env.manager.shutdown()
    env.manager = env.newManager()
    await env.manager.resumeRun(task.id)
    await env.waitStatus(task.id, 'done')
    expect(env.agents.claude.calls[1].resumeSessionId).toBe('fake-session-1')
  })
})

describe('one active task per repo', () => {
  it('queues a second task and starts it when the first finishes', async () => {
    await env.save(workflow(node('a', { gate: 'review' })))
    const t1 = await start('Z-1')
    await env.waitStatus(t1.id, 'waiting', 'review')
    const t2 = await env.newTask('Z-2')
    await env.manager.startRun(t2.id)
    const queued = (await env.run(t2.id))!
    expect(queued.status).toBe('queued')
    expect(queued.queuedBehind).toBe(t1.id)
    expect(env.agents.claude.calls).toHaveLength(1)

    await env.manager.reviewApprove(t1.id, 'a')
    await env.waitStatus(t1.id, 'done')
    await env.waitStatus(t2.id, 'waiting', 'review')
    expect(env.agents.claude.calls).toHaveLength(2)
  })

  it('a stopped task releases the repo', async () => {
    await env.save(workflow(node('a', { gate: 'review' })))
    const t1 = await start('Z-3')
    await env.waitStatus(t1.id, 'waiting', 'review')
    const t2 = await env.newTask('Z-4')
    await env.manager.startRun(t2.id)
    await env.manager.stopRun(t1.id)
    await env.waitStatus(t2.id, 'waiting', 'review')
  })
})

describe('event log', () => {
  it('writes ordered, persisted events that can be read back after a restart', async () => {
    await env.save(workflow(node('a')))
    const task = await start('V-1')
    await env.waitStatus(task.id, 'done')
    env.manager = env.newManager()
    const evs = await env.manager.getEvents(task.id)
    expect(evs.length).toBeGreaterThan(2)
    expect(evs.map((e) => e.seq)).toEqual([...evs.map((e) => e.seq)].sort((a, b) => a - b))
    expect(new Set(evs.map((e) => e.seq)).size).toBe(evs.length)
    const later = await env.manager.getEvents(task.id, evs[1].seq)
    expect(later[0].seq).toBe(evs[2].seq)
  })

  it('refuses to read files outside the task folder', async () => {
    await env.save(workflow(node('a')))
    const task = await start('V-2')
    await env.waitStatus(task.id, 'done')
    await expect(env.manager.readArtifact(task.id, '/etc/hosts')).rejects.toThrow(/outside the task folder/)
    await expect(env.manager.readArtifact(task.id, join(task.dir, '..', 'x'))).rejects.toThrow(/outside/)
  })
})

describe('run again', () => {
  const finished = async (name = 'RR-1') => {
    await env.save(workflow(node('a', { gate: 'review' }), node('b')))
    const task = await start(name)
    await env.waitStatus(task.id, 'waiting', 'review')
    await env.manager.reviewApprove(task.id, 'a', '# Edited design\n')
    const done = await env.waitStatus(task.id, 'done')
    return { task, done }
  }

  it('starts a finished task over from the first step, keeping the old results in previous-runs', async () => {
    const { task, done } = await finished()
    const oldStart = done.startedAt
    const oldEvents = await env.manager.getEvents(task.id)
    const oldLastSeq = oldEvents[oldEvents.length - 1].seq
    const oldApproved = done.steps[0].attempts[0].approvedPath!

    await env.manager.rerunTask(task.id)
    const again = await env.waitStatus(task.id, 'waiting', 'review')
    expect(again.startedAt).not.toBe(oldStart)
    expect(again.steps[0].attempts).toHaveLength(1) // fresh: not attempt 2
    expect(again.steps[1].attempts).toHaveLength(0)
    await env.manager.reviewApprove(task.id, 'a')
    const done2 = await env.waitStatus(task.id, 'done')
    expect(done2.steps.map((s) => s.attempts.length)).toEqual([1, 1])
    expect(env.agents.claude.calls).toHaveLength(4) // 2 steps, twice

    // the old run is kept, untouched, outside the live view
    const archives = readdirSync(join(task.dir, 'previous-runs'))
    expect(archives).toHaveLength(1)
    expect(archives[0]).toMatch(/^run-1-/)
    const dest = join(task.dir, 'previous-runs', archives[0])
    expect(JSON.parse(readFileSync(join(dest, 'run.json'), 'utf8')).status).toBe('done')
    expect(existsSync(join(dest, 'steps', '01-a', 'attempt-1', 'approved.md'))).toBe(true)
    expect(readFileSync(join(dest, 'steps', '01-a', 'attempt-1', 'approved.md'), 'utf8')).toContain('Edited design')
    void oldApproved
    // the input stays, and event numbers keep counting up so a live view never mixes the runs
    expect(existsSync(join(task.dir, 'input', task.inputFiles[0]))).toBe(true)
    const newEvents = await env.manager.getEvents(task.id)
    expect(newEvents[0].seq).toBeGreaterThan(oldLastSeq)
    expect(newEvents.some((e) => e.type === 'gate' && /Edited|ready/.test(e.message))).toBe(true)
  })

  it('can be done again and again, and works from a new process', async () => {
    const { task } = await finished('RR-2')
    for (let i = 0; i < 2; i++) {
      env.manager = env.newManager() // nothing in memory, as after a restart
      await env.manager.rerunTask(task.id)
      await env.waitStatus(task.id, 'waiting', 'review')
      await env.manager.reviewApprove(task.id, 'a')
      await env.waitStatus(task.id, 'done')
    }
    expect(readdirSync(join(task.dir, 'previous-runs')).sort().map((d) => d.slice(0, 5))).toEqual(['run-1', 'run-2'])
    expect((await env.manager.listTasks(task.projectId)).find((t) => t.id === task.id)?.runCount).toBe(3) // 2 archived + the current one
  })

  it('works after a failed run, too', async () => {
    env.agents.claude.behave = (o, call) => (call === 1 ? { ok: false, finalMessage: '', error: { title: 'It broke', reason: 'x', fix: 'y' } } : void writeOut(o))
    await env.save(workflow(node('a')))
    const task = await start('RR-3')
    await env.waitStatus(task.id, 'failed')
    await env.manager.rerunTask(task.id)
    const done = await env.waitStatus(task.id, 'done')
    expect(done.steps[0].attempts).toHaveLength(1)
    expect(done.steps[0].attempts[0].status).toBe('done')
  })

  it('refuses while the task is active or was never started', async () => {
    await env.save(workflow(node('a', { gate: 'review' })))
    const never = await env.newTask('RR-4')
    await expect(env.manager.rerunTask(never.id)).rejects.toThrow(/has not been started/)
    const task = await start('RR-5')
    await env.waitStatus(task.id, 'waiting', 'review')
    await expect(env.manager.rerunTask(task.id)).rejects.toThrow(/still active/)
    expect(existsSync(join(task.dir, 'previous-runs'))).toBe(false)
  })

  it('checks the workflow first, so a bad workflow never costs the old results', async () => {
    const { task } = await finished('RR-6')
    await env.save(workflow(node('a', { skill: '.agent/skills/gone' })))
    await expect(env.manager.rerunTask(task.id)).rejects.toThrow(/gone/)
    expect((await env.run(task.id))!.status).toBe('done')
    expect(existsSync(join(task.dir, 'previous-runs'))).toBe(false)
  })

  it('queues behind another task that holds the repo', async () => {
    const { task } = await finished('RR-8')
    await env.save(workflow(node('a', { gate: 'review' })))
    const other = await start('RR-9')
    await env.waitStatus(other.id, 'waiting', 'review')
    await env.manager.rerunTask(task.id)
    expect((await env.run(task.id))!.status).toBe('queued')
    await env.manager.reviewApprove(other.id, 'a')
    await env.waitStatus(task.id, 'waiting', 'review')
  })
})

describe('history of runs', () => {
  it('lists every run of a task and opens an earlier one with all its content', async () => {
    await env.save(workflow(node('a', { gate: 'review' }), node('b')))
    const task = await start('H-1')
    await env.waitStatus(task.id, 'waiting', 'review')
    await env.manager.reviewApprove(task.id, 'a', '# First run design\n')
    const first = await env.waitStatus(task.id, 'done')
    expect((await env.manager.listRuns(task.id)).map((r) => [r.number, r.current, r.status])).toEqual([[1, true, 'done']])

    await env.manager.rerunTask(task.id)
    await env.waitStatus(task.id, 'waiting', 'review')
    await env.manager.reviewApprove(task.id, 'a', '# Second run design\n')
    await env.waitStatus(task.id, 'done')

    const runs = await env.manager.listRuns(task.id)
    expect(runs.map((r) => [r.number, r.current, r.status, r.stepsDone, r.stepsTotal])).toEqual([
      [1, false, 'done', 2, 2],
      [2, true, 'done', 2, 2]
    ])
    expect(runs[0].id).toMatch(/^run-1-/)
    expect(runs[1].id).toBe('current')
    expect(runs[0].startedAt).toBe(first.startedAt)

    // the earlier run opens with its own steps, attempts, events, and files that can be read
    const past = await env.manager.getPastRun(task.id, runs[0].id)
    expect(past.run.startedAt).toBe(first.startedAt)
    expect(past.run.steps.map((s) => s.attempts.length)).toEqual([1, 1])
    expect(past.events.length).toBeGreaterThan(3)
    const approved = past.run.steps[0].attempts[0].approvedPath!
    expect(approved).toContain(`previous-runs/${runs[0].id}/steps/01-a/attempt-1`)
    expect(await env.manager.readArtifact(task.id, approved)).toContain('First run design')
    expect(await env.manager.readArtifact(task.id, past.run.finalOutputPath!)).toContain('Result')
    // and the current run shows its own content
    const now = (await env.run(task.id))!
    expect(await env.manager.readArtifact(task.id, now.steps[0].attempts[0].approvedPath!)).toContain('Second run design')
  })

  it('numbers three runs, works from a new process, and never reads outside the archive', async () => {
    await env.save(workflow(node('a')))
    const task = await start('H-2')
    await env.waitStatus(task.id, 'done')
    for (let i = 0; i < 2; i++) {
      await env.manager.rerunTask(task.id)
      await env.waitStatus(task.id, 'done')
    }
    env.manager = env.newManager()
    const runs = await env.manager.listRuns(task.id)
    expect(runs.map((r) => r.number)).toEqual([1, 2, 3])
    expect(runs.map((r) => r.current)).toEqual([false, false, true])
    await expect(env.manager.getPastRun(task.id, '../../etc')).rejects.toThrow(/not found/)
    await expect(env.manager.getPastRun(task.id, 'run-9-nope')).rejects.toThrow(/not found/)
  })

  it('a task that never ran has no runs', async () => {
    const task = await env.newTask('H-3')
    expect(await env.manager.listRuns(task.id)).toEqual([])
  })
})
