// Objective pass conditions evaluated after a step. No model is involved.
import { promises as fs } from 'node:fs'
import { isAbsolute, join } from 'node:path'
import type { Check, CheckResult, Repo } from '@shared/types'
import { fileHasContent, runShell, tail } from './util'

export interface CheckContext {
  /** The repos of the workflow. Commands run in the first one unless the check names another. */
  repos: Pick<Repo, 'name' | 'path'>[]
  attemptDir: string
  signal?: AbortSignal
}

const DEFAULT_TIMEOUT_SEC = 600

const resolveIn = (base: string, p: string | undefined, fallback: string) => {
  const rel = p?.trim() || fallback
  return isAbsolute(rel) ? rel : join(base, rel)
}

export async function runCheck(check: Check, ctx: CheckContext): Promise<CheckResult> {
  switch (check.kind) {
    case 'file_exists': {
      const path = resolveIn(ctx.attemptDir, check.path, 'output.md')
      const ok = await fileHasContent(path)
      return { check, passed: ok, message: ok ? `${path} exists and is not empty.` : `${path} is missing or empty.` }
    }
    case 'command': {
      const timeoutSec = check.timeoutSec ?? DEFAULT_TIMEOUT_SEC
      const repo = (check.repo && ctx.repos.find((r) => r.name === check.repo)) || ctx.repos[0]
      if (check.repo && repo.name !== check.repo)
        return { check, passed: false, message: `The check runs in the repo "${check.repo}", which is not one of the repos of this workflow: ${check.command}` }
      const res = await runShell(check.command, { cwd: repo.path, timeoutMs: timeoutSec * 1000, signal: ctx.signal })
      const output = tail(`${res.stdout}\n${res.stderr}`, 3000)
      if (res.timedOut)
        return { check, passed: false, message: `Command timed out after ${timeoutSec}s: ${check.command}`, output }
      return {
        check,
        passed: res.code === 0,
        message: res.code === 0 ? `Command passed: ${check.command}` : `Command exited with ${res.code}: ${check.command}`,
        output
      }
    }
    case 'verdict_file': {
      const path = resolveIn(ctx.attemptDir, check.path, 'verdict.json')
      let raw: string
      try {
        raw = await fs.readFile(path, 'utf8')
      } catch {
        return { check, passed: false, message: `The step did not write the verdict file ${path}.` }
      }
      try {
        const v = JSON.parse(raw) as { verdict?: string; issues?: unknown }
        const issues = Array.isArray(v.issues) ? v.issues.map(String) : []
        if (v.verdict === 'pass') return { check, passed: true, message: 'The reviewer reported no blocking issues.' }
        if (v.verdict === 'fail')
          return {
            check,
            passed: false,
            message: issues.length ? `Blocking issues reported (${issues.length}).` : 'The step reported a failing verdict.',
            output: issues.map((i) => `- ${i}`).join('\n')
          }
        return { check, passed: false, message: `${path} has no valid "verdict" ("pass" or "fail").` }
      } catch {
        return { check, passed: false, message: `${path} is not valid JSON.` }
      }
    }
  }
}

export async function runChecks(checks: Check[] | undefined, ctx: CheckContext): Promise<CheckResult[]> {
  const results: CheckResult[] = []
  for (const c of checks ?? []) results.push(await runCheck(c, ctx))
  return results
}

/** Text passed to the step that loops back, describing what failed. */
export function describeFailures(stepName: string, results: CheckResult[]): string {
  const failed = results.filter((r) => !r.passed)
  if (!failed.length) return ''
  const lines = [`The step "${stepName}" did not pass its checks. Fix the problems below.`]
  for (const f of failed) {
    lines.push(`\n### ${f.message}`)
    if (f.output) lines.push(f.output)
  }
  return lines.join('\n')
}
