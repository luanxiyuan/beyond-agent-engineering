// Canned content for the mock Api: the seed workflow, skills, agent scripts and step outputs.

import type { AgentEvent, AgentInfo, AgentQuestion, PermissionRequest, SkillInfo, UserError, WorkflowDef } from '@shared/types'

export const SEED_WORKFLOW: WorkflowDef = {
  version: 1,
  name: 'Delivery',
  nodes: [
    {
      id: 'tech-design',
      name: 'Tech design',
      skill: '.claude/skills/tech-design',
      prompt: 'Write the technical design for the ticket in {{task.input}}. Ask me when a decision is unclear.',
      inputs: ['task.input'],
      gate: 'review',
      permissions: 'edit'
    },
    {
      id: 'plan',
      name: 'Implementation plan',
      prompt: 'Break the approved design into small, testable steps.\n\nDesign:\n{{steps.tech-design.output}}',
      inputs: ['steps.tech-design.output'],
      gate: 'auto',
      permissions: 'edit'
    },
    {
      id: 'implement',
      name: 'Implement',
      skill: '.claude/skills/implement',
      inputs: ['steps.plan.output'],
      gate: 'auto',
      permissions: 'edit_and_run',
      checks: [{ kind: 'file_exists' }]
    },
    {
      id: 'local-review',
      name: 'Local review',
      skill: '.claude/skills/code-review',
      agent: 'codex',
      inputs: ['steps.implement.output'],
      gate: 'auto_unless_blocked',
      permissions: 'read_only',
      checks: [{ kind: 'verdict_file' }, { kind: 'command', command: 'npm test', timeoutSec: 600 }],
      onFail: { goto: 'implement', maxIterations: 3 }
    },
    {
      id: 'open-pr',
      name: 'Open pull request',
      skill: '.claude/skills/open-pr',
      inputs: ['steps.implement.output', 'steps.local-review.output'],
      gate: 'review',
      permissions: 'edit_and_run'
    }
  ]
}

/** Skills of the main repo of the demo workflow. The mock adds the repo name. */
export const SEED_SKILLS: Omit<SkillInfo, 'repo'>[] = [
  { path: '.claude/skills/tech-design', name: 'tech-design', description: 'Write a technical design from a ticket.' },
  { path: '.claude/skills/implement', name: 'implement', description: 'Implement an approved plan with tests.' },
  { path: '.claude/skills/code-review', name: 'code-review', description: 'Review the working tree and write a verdict.' },
  { path: '.claude/skills/open-pr', name: 'open-pr', description: 'Commit, push and open a pull request.' }
]

export const SEED_AGENTS: AgentInfo[] = [
  { id: 'claude', label: 'Claude Code', installed: true, version: '2.1.4', path: '/usr/local/bin/claude', questionsSupported: true },
  { id: 'codex', label: 'Codex', installed: true, version: '0.47.0', path: '/usr/local/bin/codex', questionsSupported: true },
  {
    id: 'copilot',
    label: 'Copilot CLI',
    installed: false,
    questionsSupported: false,
    problem: 'Not installed.',
    fix: 'Install it with: npm install -g @github/copilot, then sign in with: copilot login'
  },
  {
    id: 'gemini',
    label: 'Gemini CLI',
    installed: true,
    version: '0.9.2',
    path: '/usr/local/bin/gemini',
    questionsSupported: false,
    problem: 'Installed but not signed in.',
    fix: 'Run "gemini" once in a terminal and sign in, then refresh.'
  },
  { id: 'opencode', label: 'OpenCode', installed: true, version: '1.18.27', path: '/usr/local/bin/opencode', questionsSupported: false },
  { id: 'dsh', label: 'DeepSeek Harness', installed: false, questionsSupported: false, problem: 'Not installed.', fix: 'Install the DeepSeek Harness CLI, then restart this app.' }
]

// ------------------------------------------------------------------ scripted agent behaviour

export type Beat =
  | { type: 'agent'; event: AgentEvent; wait?: number }
  | { type: 'ask'; questions: AgentQuestion[]; wait?: number }
  | { type: 'permit'; request: PermissionRequest; wait?: number }
  | { type: 'fail'; error: UserError; wait?: number }

export interface BeatContext {
  taskName: string
  nodeId: string
  nodeName: string
  attempt: number
  /** Attempts of this node that already ran in this run, before this one. */
  earlierAttempts: number
  /** Earlier attempts of this node that finished. Questions and permission requests happen on the first finished pass only. */
  earlierDone: number
  /** Loop passes used by the node that loops back to this one. */
  iteration: number
  feedback?: string
  outputPath: string
  attemptDir: string
  /** "crash" makes `implement` fail on its first attempt. "loop" makes the review never pass. */
  scenario: 'normal' | 'crash' | 'loop'
  /** Whether the agent can surface questions in the UI. */
  questionsSupported: boolean
}

const call = (id: string, name: string, summary: string): Beat => ({ type: 'agent', event: { type: 'tool_call', id, name, summary }, wait: 500 })
const result = (id: string, ok: boolean, summary: string): Beat => ({ type: 'agent', event: { type: 'tool_result', id, ok, summary }, wait: 350 })
const reasoning = (text: string, wait = 600): Beat => ({ type: 'agent', event: { type: 'reasoning', text }, wait })
const text = (t: string, wait = 450): Beat => ({ type: 'agent', event: { type: 'text', text: t }, wait })
const file = (path: string, wait = 400): Beat => ({ type: 'agent', event: { type: 'file_written', path }, wait })
const notice = (t: string): Beat => ({ type: 'agent', event: { type: 'notice', text: t }, wait: 300 })

export function beatsFor(c: BeatContext): Beat[] {
  const feedbackBeats: Beat[] = c.feedback
    ? [reasoning(`There is feedback to address first: ${firstLine(c.feedback)}`), notice('Using the feedback and the previous output as extra input.')]
    : []

  switch (c.nodeId) {
    case 'tech-design': {
      const ask: Beat[] =
        c.earlierDone === 0 && c.questionsSupported
          ? [
              text('The ticket affects the refund flow. I need two decisions before writing the design.'),
              {
                type: 'ask',
                questions: [
                  {
                    key: 'api',
                    header: 'API version',
                    question: 'Which API version should the new refund endpoint use?',
                    options: [
                      { label: 'v2', description: 'The current version used by all new clients.' },
                      { label: 'v1', description: 'Legacy version, still used by the old mobile app.' }
                    ]
                  },
                  { key: 'notes', header: 'Constraints', question: 'Is there anything the design must not change?' }
                ]
              }
            ]
          : c.questionsSupported
            ? []
            : [notice('This agent cannot ask questions here. Proceeding on stated assumptions, listed in the output.')]
      return [
        reasoning('Reading the ticket and the code around the refund flow before proposing anything.'),
        call('t1', 'Read', `Read ${c.taskName}.md`),
        result('t1', true, '48 lines'),
        call('t2', 'Grep', 'Search "RefundService" in src/ (14 matches)'),
        result('t2', true, '14 matches in 6 files'),
        ...feedbackBeats,
        ...ask,
        text('Drafting the design. '),
        text('It covers the endpoint, the data model, error handling and the rollout.', 700),
        file(c.outputPath)
      ]
    }
    case 'plan':
      return [
        reasoning('Turning the approved design into steps that can each be tested on their own.'),
        call('t1', 'Read', 'Read the approved tech design'),
        result('t1', true, '62 lines'),
        ...feedbackBeats,
        text('Splitting the work into four steps: model, service, endpoint, tests.', 700),
        file(c.outputPath)
      ]
    case 'implement': {
      const crash: Beat[] =
        c.scenario === 'crash' && c.earlierAttempts === 0
          ? [
              {
                type: 'fail',
                wait: 900,
                error: {
                  title: 'The agent stopped unexpectedly',
                  reason: 'The Claude Code process exited with code 1 while editing files. This usually means it lost its login or ran out of quota.',
                  fix: 'Check that "claude" works in a terminal, then retry this step. Nothing from earlier steps is lost.',
                  action: { label: 'Open the attempt folder', kind: 'open_path', target: c.attemptDir },
                  detail: 'claude: error: authentication required\n  at refresh (cli.js:1042)\nexit code 1'
                }
              }
            ]
          : []
      const permit: Beat[] =
        c.earlierDone === 0
          ? [{ type: 'permit', request: { tool: 'Bash', summary: 'Run: npm test -- --run refunds', detail: 'cwd: repo root\ncommand: npm test -- --run refunds' }, wait: 600 }]
          : []
      return [
        reasoning(c.feedback ? 'Fixing what the review found before touching anything else.' : 'Starting with the data model, then the service, then the endpoint.'),
        call('t1', 'Read', 'Read the implementation plan'),
        result('t1', true, '4 steps'),
        ...feedbackBeats,
        call('t2', 'Edit', 'Edit src/refunds/RefundService.ts'),
        result('t2', true, '+42 -3'),
        file('src/refunds/RefundService.ts'),
        ...crash,
        call('t3', 'Edit', 'Edit src/refunds/refundRoutes.ts'),
        result('t3', true, '+18 -0'),
        file('src/refunds/refundRoutes.ts'),
        ...permit,
        call('t4', 'Bash', 'npm test -- --run refunds'),
        result('t4', true, '12 passed'),
        text('Implementation finished and the focused tests pass.', 600),
        file(c.outputPath)
      ]
    }
    case 'local-review':
      return [
        reasoning('Reviewing the working tree against the plan.'),
        call('t1', 'Bash', 'git diff --stat'),
        result('t1', true, '3 files changed, 63 insertions(+), 3 deletions(-)'),
        call('t2', 'Read', 'Read src/refunds/RefundService.ts'),
        result('t2', true, '118 lines'),
        text('Checking validation, error handling and tests.', 700),
        file(`${c.attemptDir}/verdict.json`),
        file(c.outputPath)
      ]
    case 'open-pr':
      return [
        reasoning('Preparing the commit and the pull request description.'),
        call('t1', 'Bash', 'git switch -c feature/refunds'),
        result('t1', true, 'Switched to a new branch'),
        call('t2', 'Bash', 'git push -u origin feature/refunds'),
        result('t2', true, 'Branch pushed'),
        call('t3', 'Bash', 'gh pr create --fill'),
        result('t3', true, 'https://github.com/acme/payments-service/pull/218'),
        file(c.outputPath)
      ]
    default:
      return [
        reasoning(`Reading the inputs for "${c.nodeName}".`),
        call('t1', 'Read', 'Read the inputs'),
        result('t1', true, 'ok'),
        ...feedbackBeats,
        text(`Working on "${c.nodeName}".`, 700),
        file(c.outputPath)
      ]
  }
}

function firstLine(s: string): string {
  const l = s.split('\n').find((x) => x.trim()) ?? s
  return l.length > 140 ? `${l.slice(0, 137)}...` : l
}

// ------------------------------------------------------------------ outputs

export interface OutputContext {
  taskName: string
  nodeId: string
  nodeName: string
  attempt: number
  feedback?: string
  /** Whether this pass of a review should pass. */
  reviewPasses: boolean
  answers?: Record<string, string>
  assumptions: boolean
}

export function outputFor(c: OutputContext): string {
  switch (c.nodeId) {
    case 'tech-design':
      return techDesign(c)
    case 'plan':
      return [
        `# Implementation plan: ${c.taskName}`,
        '',
        '1. **Model.** Add a `Refund` entity and a migration.',
        '2. **Service.** `RefundService.create()` validates the amount against the captured amount.',
        '3. **Endpoint.** `POST /v2/payments/:id/refunds` returns `201` with the refund.',
        '4. **Tests.** Unit tests for the service, one integration test for the endpoint.',
        '',
        '- [ ] Migration reviewed',
        '- [ ] Feature flag `refunds_v2` created'
      ].join('\n')
    case 'implement':
      return [
        `# Implementation summary: ${c.taskName}`,
        '',
        c.feedback ? `Pass ${c.attempt}. Addressed the review findings:\n\n> ${firstLineOf(c.feedback)}\n` : `Pass ${c.attempt}.`,
        '',
        '## Changed files',
        '',
        '- `src/refunds/RefundService.ts`',
        '- `src/refunds/refundRoutes.ts`',
        '- `src/refunds/__tests__/RefundService.test.ts`',
        '',
        '## Tests',
        '',
        '`npm test -- --run refunds`: 12 passed.'
      ].join('\n')
    case 'local-review':
      return c.reviewPasses
        ? [`# Code review: ${c.taskName}`, '', 'Verdict: **pass**', '', 'No blocking issues.', '', '- Amount validation is covered by tests.', '- Error responses use the shared error format.'].join('\n')
        : [
            `# Code review: ${c.taskName}`,
            '',
            'Verdict: **fail**',
            '',
            '## Blocking issues',
            '',
            '1. `RefundService.create()` does not reject a refund larger than the captured amount.',
            '2. The endpoint returns `500` instead of `409` when the payment was already refunded.',
            '',
            '## Suggestions',
            '',
            '- Add a test for a partial refund.'
          ].join('\n')
    case 'open-pr':
      return [
        `# Pull request: ${c.taskName}`,
        '',
        'Opened **https://github.com/acme/payments-service/pull/218**',
        '',
        '## Summary',
        '',
        '- Adds `POST /v2/payments/:id/refunds`.',
        '- Validates the refund amount and rejects double refunds.',
        '',
        '## Checks',
        '',
        '| Check | Result |',
        '|---|---|',
        '| Unit tests | 12 passed |',
        '| Local review | pass |'
      ].join('\n')
    default:
      return [`# ${c.nodeName}`, '', `Output of attempt ${c.attempt} for ${c.taskName}.`, c.feedback ? `\nFeedback taken into account: ${c.feedback}` : ''].join('\n')
  }
}

function firstLineOf(s: string): string {
  return s.split('\n').find((x) => x.trim()) ?? s
}

function techDesign(c: OutputContext): string {
  const api = c.answers?.api ?? 'v2'
  const notes = c.answers?.notes?.trim()
  const lines = [
    `# Tech design: ${c.taskName}`,
    '',
    '## Goal',
    '',
    'Let support staff refund a captured payment, fully or partially, through the API.',
    '',
    '## Approach',
    '',
    `- New endpoint \`POST /${api}/payments/:id/refunds\`.`,
    '- A `Refund` table with the amount, the reason and the actor.',
    '- Refunds are idempotent. The client sends an `Idempotency-Key` header.',
    ''
  ]
  if (c.assumptions) lines.push('## Assumptions', '', '- The agent could not ask questions, so it assumed API v2 and no extra constraints.', '')
  if (notes) lines.push('## Constraints from you', '', `- ${notes}`, '')
  lines.push(
    '## Risks',
    '',
    '| Risk | Mitigation |',
    '|---|---|',
    '| Double refund on retry | Idempotency key plus a unique index |',
    '| Refund above captured amount | Validate in the service, not only in the route |',
    ''
  )
  if (c.attempt > 1 || c.feedback) {
    lines.push('## Changes since the previous attempt', '', c.feedback ? `- Addressed your feedback: "${firstLineOf(c.feedback)}"` : '- Reworked after a redo.', '- Added a rollout section.', '')
    lines.push('## Rollout', '', '1. Ship behind the `refunds_v2` flag.', '2. Enable for internal accounts, then for everyone.', '')
  }
  lines.push('## Open points', '', '- Do we notify the customer by email? Out of scope for this ticket.')
  return lines.join('\n')
}

export function verdictJson(passes: boolean): string {
  return JSON.stringify(
    passes
      ? { verdict: 'pass', issues: [] }
      : { verdict: 'fail', issues: ['RefundService.create() does not reject a refund larger than the captured amount.', 'The endpoint returns 500 instead of 409 for a double refund.'] },
    null,
    2
  )
}
