# Architecture and Core Plan: AgentLanes desktop client

Status: the design the app was built to. Sections 1–14 are the plan as agreed; sections 15–16 record what was verified and what changed while building. Where this file and the code disagree, the code and [SPEC.md](SPEC.md) win, and this file should be corrected.
Input: [requirement-desc.md](requirement-desc.md). Decisions and their reasons: [decisions.md](decisions.md).

## 1. What we are building

A locally installed desktop client that runs a user-defined, mostly linear workflow of **agent runs** against a local repo. The client owns the sequence, the data passing, the gates and the task folders. The agents (Claude Code, Codex, Copilot CLI, Gemini CLI, OpenCode, DeepSeek Harness) do the actual work inside each step.

Three ideas drive the design:

1. **The client is an orchestrator, not an agent.** It never talks to a model API itself. It drives the user's own agent CLIs (BYOA), so their login, config, skills and MCP servers are reused.
2. **A step is one agent run with a contract.** Input documents go in, one primary output file comes out, and a gate decides what happens next.
3. **Everything is files plus an event log.** Workflows are plain files that can be shared. Task artifacts are plain files in one folder. Run state is an append-only log, so a run survives an app restart.

## 2. What we verified locally

On 2026-12-08, the original CLI checks ran on this machine; DeepSeek Harness was checked on 2026-12-19 with `dsh --version` and `dsh --profile acp --help`. No model was run during these checks.

| Agent | Version | Headless / structured output | Interactive control channel |
|---|---|---|---|
| Claude Code | 2.1.330 | `-p` with `--output-format stream-json`, `--input-format stream-json`, `--include-partial-messages`, `--resume` | `--permission-prompts host` lets the host answer permission prompts |
| Codex | 0.171.0 | `codex exec --json` (JSONL events), `--output-schema`, `exec resume` | `codex app-server` (experimental JSON-RPC, can generate TS bindings and a JSON schema) |
| Copilot CLI | 1.0.71 | `-p/--prompt` | `--acp` (Agent Client Protocol server) |
| Gemini CLI | 0.44.1 | `-p`, `--output-format stream-json`, `--resume` | `--acp` (Agent Client Protocol server) |
| OpenCode | 1.18.27 | `opencode run` | `acp` subcommand (no model option, no `--add-dir`) |
| DeepSeek Harness (`dsh`) | 0.3.0-rc.4 | `dsh --profile acp` (ACP stdio) | ACP permission requests and `session/resume`; no in-app questions or additional directories |

Not verified, and treated as risks in section 10:
- Whether an agent's own clarifying question (for example Claude's `AskUserQuestion`) can be intercepted and answered by the host in headless mode.
- Whether Claude Code and Codex can be driven over ACP (through third-party adapters).

## 3. Architecture overview

```
┌─────────────────────────── Desktop app ───────────────────────────┐
│  Renderer (UI)                                                      │
│  Projects · Workflow canvas · Task board · Run view · Review panel  │
│        ▲  typed IPC (commands down, events up)                      │
│  ──────┴────────────────────────────────────────────────────────    │
│  Main process                                                       │
│   ┌──────────────┐  ┌──────────────┐  ┌────────────────────────┐   │
│   │ Workflow     │  │ Engine       │  │ Agent adapters         │   │
│   │ store        │  │ state machine│──│ claude · codex · acp   │   │
│   │ (YAML files) │  │ gates, loops │  │ (normalized events)    │   │
│   └──────────────┘  └──────┬───────┘  └───────────┬────────────┘   │
│   ┌──────────────┐  ┌──────┴───────┐              │ spawn / stdio  │
│   │ Run store    │  │ Task         │              ▼                │
│   │ (JSON+JSONL) │  │ workspace    │      agent CLI subprocesses   │
│   └──────────────┘  └──────────────┘                               │
└─────────────────────────────────────────────────────────────────────┘
```

Key boundaries:
- **Engine** is a pure library with no UI imports. It can run headless, so it can be tested without the app and later exposed as a CLI.
- **Agent adapters** are the only place that knows a specific CLI's flags and protocol. The engine sees one normalized event stream.
- **UI** never touches the filesystem or subprocesses. It sends commands to the main process and renders events.

## 4. Core concepts

| Concept | Meaning |
|---|---|
| **Workflow** | The unit the user adds and selects in the sidebar: one or more local repos (the first is the main repo), an output folder, a default agent and model, and one ordered list of nodes with optional loop-back edges. Added once, rarely changed. The steps are stored as a file; the local setup is stored in the app data folder. In the code this record is still called `Project`. |
| **Node** | One step. Settings: agent (optional override), model (optional override), skill (optional), prompt, input documents, gate mode, optional checks, optional loop-back. |
| **Task** | One ticket or free-text job in a workflow. Has a name, an initial input file, and its own folder. |
| **Run** | One execution of a task's workflow. A task can have more than one run. |
| **Attempt** | One execution of one node. A redo or a loop creates a new attempt. Earlier attempts are kept. |
| **Artifact** | A file in the task folder: an attempt's primary output, or any other file the agent wrote. |
| **Event** | An append-only record of everything that happened: agent messages, tool calls, questions, gate decisions, errors. |

### Node settings

| Setting | Required | Notes |
|---|---|---|
| `skill` | No | A path or name. A node with no skill runs on its prompt and inputs alone (Step 3 of the delivery flow). |
| `prompt` | Yes if no skill | Free text with variables such as `{{task.input}}` and `{{steps.tech-design.output}}`. |
| `inputs` | No | Documents given to the step. Defaults to the task input and the previous step's output. |
| `agent`, `model` | No | Fall back to the project defaults. |
| `gate` | Yes | `review`, `auto` or `auto_unless_blocked`. New nodes default to `review`. |
| `checks` | No | Objective pass conditions (section 6.3). Only `auto_unless_blocked` uses them to decide. |
| `on_fail` | No | Loop-back target plus `max_iterations` (default 3). |
| `permissions` | Yes | What the agent may do without asking: `read_only`, `edit`, or `edit_and_run`. Default `edit`. |

### Workflow file (example)

```yaml
version: 1
name: Android delivery
defaults: { agent: claude, model: default }
nodes:
  - id: tech-design
    skill: .agent/skills/req-2-tech-design
    inputs: [task.input]
    gate: review
  - id: code
    prompt: "Implement the change described in {{steps.tech-design.output}}."
    gate: auto
    permissions: edit_and_run
  - id: local-review
    skill: .agent/skills/kj-android-main-local-change-reviewer
    agent: codex            # a different agent reviews
    gate: auto_unless_blocked
    checks: [{ verdict_file: verdict.json, expect: pass }]
    on_fail: { goto: code, max_iterations: 3 }
  - id: pr
    skill: .agent/skills/kj-android-main-pr-creator
    gate: review
    permissions: edit_and_run
```

The file stores skill references, not skill contents. Exporting a workflow therefore produces the file plus a list of skills it needs (section 8).

## 5. Task workspace layout

Each task gets one folder under the project's output folder, so everything is viewable in one place:

```
<output-folder>/<task-name>/
  input/                    # the initial input files, copied in
  steps/
    01-tech-design/
      attempt-1/
        output.md           # the primary artifact the node must produce
        transcript.jsonl    # normalized events for this attempt
      attempt-2/            # created by a redo or a loop
      approved.md           # the version that flowed to the next step
    02-code/ ...
  run.json                  # workflow snapshot, status, current step
```

- The workflow is **snapshotted** into `run.json` at start, so editing the workflow later does not change a run in progress.
- A user edit in the review panel writes a new version of `output.md` and marks it as user-edited. The edited version is the one passed on.
- Code changes themselves live in the repo (or a worktree, section 9), not in the task folder. The task folder holds their description and review results.

## 6. Execution engine

### 6.1 Step lifecycle

```
pending → running ──► waiting_input ──► running      (agent asked a question)
              │
              ├────► failed                          (error; always stops)
              ▼
         checking → waiting_review → done            (gate = review)
                 └─────────────────► done            (gate = auto, or checks passed)
                 └─────────────────► looping/waiting (checks failed)
```

### 6.2 Gate decision (when a step ends)

| Gate | Checks pass | Checks fail |
|---|---|---|
| `review` | Pause for approve / edit / redo | Pause for approve / edit / redo, with the failure shown |
| `auto` | Continue | Continue (checks are informational) |
| `auto_unless_blocked` | Continue | Loop back if `on_fail` allows, otherwise pause for the user |

In every mode, a question from the agent or an error stops the run until the user acts. When the loop limit is reached, the run pauses and asks the user.

### 6.3 Checks

Cheap and objective only. Three kinds in the first version:
- `file_exists`: the expected output exists and is not empty.
- `command`: a command exits with 0 (build, lint, tests).
- `verdict_file`: the step wrote a small JSON verdict (`pass` or `fail`, plus a list of blocking issues). The reviewer step needs this, so the node's prompt contract tells the agent to write it.

There is no LLM scoring of outputs.

### 6.4 Persistence and recovery

- Every state change is appended to the event log (`events.jsonl`) and saved in `run.json` before it takes effect.
- On app restart, a run that was `running` is marked `interrupted`. The user can resume it. The adapter reuses the agent's own session id where the CLI supports resume, using ACP `session/load` or `session/resume` when advertised, and otherwise starts a fresh attempt with the same inputs.
- One task per repo may be active at a time, unless the workflow uses worktrees (section 9). A task holds all repos of its workflow, so tasks of different workflows that share a repo also queue. Agents start in the main repo; the other repos are passed as extra directories (`additionalDirectories` for Claude, writable roots for Codex, `--add-dir` for Copilot, `--include-directories` for Gemini) and listed in the prompt. Changed files are snapshotted per repo.

### 6.5 Questions about an output

`engine/ask.ts` (`AskService`) answers a question about one attempt's output without touching the run. It finds the attempt by its folder (`RunManager.findAttempt`, the current run or an archived one), builds a prompt (rules, repos, the output inline up to 60 000 characters, the conversation so far, the selected passage, the question) and calls the attempt's adapter with `permissions: 'read_only'`, `writableDirs: []` and the other repos as read-only dirs. A follow-up does not resume the agent's session: the whole conversation is sent again, because an ACP agent without `loadSession` would silently start a new session and lose the output. `host.askPermission` refuses write tools (`Write`, `Edit`, `MultiEdit`, `NotebookEdit`, ACP kinds `edit`, `delete`, `move`) and allows everything else, so commands that only read work; `host.askQuestions` answers nothing. No command list is kept. Whether a command writes cannot be told from its text, so the rule is enforced by the read-only mode of each adapter where there is one (Codex sandbox) and checked afterwards: the repos are snapshotted before and after (only while no step is running) and a difference is shown as a warning on the answer.

It takes no repo lock, so a question can be asked while a step runs or waits for review. At most 3 answers run at once. Stopping aborts the adapter and resolves at once with the text so far. A conversation is stored in `<attempt>/qa.json` (written one change at a time per file); an answer that was streaming when the app closed is read back as stopped. Progress reaches the UI through `ask:update` (the whole conversation, in memory while it streams, written to disk when it ends). The renderer keeps the newest copy of a conversation (`lib/ask.ts`).

## 7. Agent adapter layer

### 7.1 Interface

Every adapter implements the same small contract:

```
start(attempt, cwd, prompt, model, permissions) → AsyncStream<AgentEvent>
answer(questionId, text)            // reply to an agent question
decide(permissionId, allow|deny)    // reply to a permission request
interrupt()                         // stop the attempt
```

Normalized `AgentEvent` types: `text`, `reasoning`, `tool_call`, `tool_result`, `question`, `permission_request`, `file_written`, `usage`, `error`, `done`. The UI and engine only see these.

### 7.2 Binding a skill agent-neutrally

Skills live in different places per agent (this repo uses `.agent/skills/`). To make them work with every agent, the engine **injects the skill into the prompt by path** ("Follow the instructions in `<path>/SKILL.md`") and gives the agent read access. Where an agent has native skill invocation (Claude), the adapter may use that instead as an optimization. This keeps the skill binding the same across agents, including those with no skill feature.

A skill may also be a folder anywhere on the computer (`/abs/path` or `~/path`; `engine/skills.ts`). It is not read in place: `runner.ts` copies it into `<attempt>/skill/` (no `node_modules`, `.git` or links; 20 MB and 2000 files at most) and the prompt points at the copy. That needs no extra access for the agent (OpenCode has no way to add directories), keeps the exact version with the attempt, and makes a redo after a change to the skill use the new version. The prompt adds that relative paths refer to the skill's own folder. `.flow` export never writes such a path: bundled skills become `.agent/skills/<name>` in the main repo (`externalSkillsToRepoPaths`), and import rejects absolute paths and never writes for `~/` entries. The skills found under the usual per-agent folders (`GLOBAL_SKILL_DIRS`) are listed after the repo skills by the `listSkills` handler, not by `Store.listSkills`.

### 7.3 Integration plan per agent

| Agent | Approach | Notes |
|---|---|---|
| Claude Code | Claude Agent SDK, or `-p` with `stream-json` in and out | The daily-driver case. Built first. Question and permission interception is the main spike (S1). |
| Codex | `codex app-server` (JSON-RPC) if it supports approvals and questions, otherwise `codex exec --json` | Experimental protocol, so it is isolated behind the adapter. |
| Copilot CLI, Gemini CLI, OpenCode | Generic ACP adapter (`--acp`, or `opencode acp`) | One adapter covers all three. Any future ACP agent comes for free. OpenCode runs with its own configuration (no `--pure`) and its own default model; other repos are named in the prompt, and a request to leave the folder goes through the normal permission handling. |
| DeepSeek Harness (`dsh`) | Generic ACP adapter (`dsh --profile acp`) | Uses the model configured by the DSH ACP profile. DSH advertises `session/resume`, which the adapter uses for interrupted runs. Its ACP surface has no elicitation or additional directories; questions are unsupported and extra repos are named in the prompt. |

If an agent cannot surface a question to the host, the node is flagged "questions unsupported" in the UI. The adapter then tells the agent to proceed on stated assumptions and list them in its output, so nothing silently hangs.

## 8. Sharing workflows

- **Export** produces one `.flow` file: the workflow YAML plus a manifest of the skills and agents it needs. An option bundles the skill folders so a teammate does not need the same repo layout.
- **Import** validates the file, shows what it will add, resolves skill paths against the target repo, and reports anything missing (skill not found, agent not installed) before the user can run it.
- Paths in a shared workflow are repo-relative, never absolute.

## 9. Repo handling

| Option | Behaviour | Trade-off |
|---|---|---|
| **Work in the repo** (default) | Agents edit the working tree directly. | Matches the current manual flow. Only one active task per repo. |
| **Worktree per task** (per-workflow setting) | Each task gets its own git worktree and branch. | Allows parallel tickets on one repo. Adds setup and disk use. |

## 10. UI structure

| Screen | Purpose |
|---|---|
| **Workflows** | The sidebar lists workflows (it can shrink to a 52 px strip of squares, F4.15). Adding one picks several repos (native folder picker), the output folder, default agent and model. Empty state offers "Add a workflow". |
| **Workflow editor** | The Workflow tab: the setup (repos, output folder, agent) on top, then a canvas of nodes in sequence. Selecting a node opens its settings panel. Loop-back edges are drawn as arrows. Import and export live here. |
| **Task board** | The Tasks tab: tasks of the selected workflow with status chips. "New task" takes a name and an input file (drag-and-drop). |
| **Run view** | A step rail on the left showing the current step and each step's state. The centre shows the live stream (reasoning, tool calls, files written). Agent questions appear inline with a reply box. Errors show what happened, why, and a suggested fix with a link to the relevant file or setting. |
| **Ask panel** | Opens next to the output of an attempt (Ask button, or the button beside a selected passage). Conversations about that attempt: quote, questions, streamed answers, Stop, copy, add an answer to the feedback of a redo. |
| **Review panel** | Shown at a `review` gate. Rendered output, an editor, **Approve**, and **Redo with feedback**. The previous attempt can be compared with the new one. |

There is no general chat window. The only conversations are the questions about one output (section 6.5).

## 11. Stack

| Layer | Choice | Why |
|---|---|---|
| Shell | **Electron** | The Claude Agent SDK and the ACP SDK are TypeScript. Electron keeps agent integration and UI in one language and one process model, and Node handles child processes and streams well. Tauri would be lighter, but needs a Node sidecar for the SDKs, which adds a moving part in the riskiest area. |
| Language | TypeScript, strict | One language across engine, adapters and UI. |
| UI | React + a node-graph library | Node canvas, panels, live streaming lists. |
| Run state | JSONL event log + JSON state files | Append-only, readable, no native module to rebuild for Electron (changed from the first plan, which was SQLite; see section 15). |
| Definitions and artifacts | Plain files (YAML, Markdown, JSON) | Shareable, diffable, readable without the app. |
| Tests | Vitest for engine and adapters, with a scripted fake agent. Playwright for UI. | The fake agent makes gate, loop and recovery tests deterministic. |

## 12. Risks and spikes

Do these before committing to the engine design:

| # | Spike | Question | Fail fallback |
|---|---|---|---|
| S1 | Agent questions in headless mode | Can Claude and Codex surface a clarifying question to the host, and accept an answer, without a terminal? | Instruct agents to proceed on stated assumptions, and offer "open in terminal" to resume that session natively. |
| S2 | Skill by path injection | Does an agent reliably follow a `SKILL.md` given only by path, for the three skills in this repo? | Use native skill invocation for agents that have it. |
| S3 | Output contract | Does a step reliably write `output.md` and `verdict.json` at the requested location? | Have the adapter capture the final message as the output instead. |
| S4 | ACP coverage | Do Copilot and Gemini over `--acp` give questions, permissions and file events? Is there a usable adapter for Claude and Codex? | Native adapters only for those two. |
| S5 | Resume | Does session resume work after a crash for each agent? | Restart the attempt with the same inputs. |

Other risks:
- **Agent CLI changes.** The protocols are young (Codex `app-server` is marked experimental). Adapters are isolated and covered by contract tests, so a breaking change is a one-adapter fix.
- **Unattended edits.** In `auto` steps the agent edits and runs commands without a person watching. Mitigations: per-node `permissions`, `pr` defaults to `review`, and the repo's git state is recorded before each step so the user can see and undo what changed.

## 13. Decisions to confirm

| # | Decision | Recommended default |
|---|---|---|
| 1 | Target OS | macOS and Windows (the engine keeps everything that differs between them in `engine/platform.ts`); Linux is not packaged but needs nothing else. |
| 2 | Stack | Electron + TypeScript. |
| 3 | Repo handling | Work in the repo by default, with worktree per task as a per-workflow option. |
| 4 | First agent | Claude Code first, then Codex, then the generic ACP adapter. |
| 5 | Skill packaging on export | Reference by path, with an optional "bundle skills" checkbox. |
| 6 | Loop limit default | 3 iterations. |
| 7 | Default `permissions` for new nodes | `edit`. Running commands needs `edit_and_run`, set explicitly. |
| 8 | Telemetry | None. Fully local and offline apart from the agents' own network use. |

## 14. Milestones

| M | Deliverable | Done when |
|---|---|---|
| M0 | Spikes S1–S5 | Each has a yes or fallback decision, recorded in this file. |
| M1 | Clickable UI skeleton with mock data | The whole flow (workflow → task → run → review) can be clicked through and feels right. |
| M2 | Engine core, headless | The state machine, gates, loops, checks and recovery pass tests with a fake agent. |
| M3 | Claude adapter, end to end | The real five-step delivery flow runs on a real ticket, including a question and a redo. |
| M4 | Workflow editor and export/import | A workflow can be built in the UI, exported, and imported by another machine. |
| M5 | Codex adapter, then ACP adapter | A node can run on Codex, and another on Copilot or Gemini. |
| M6 | Error UX, packaging, README | A signed installer builds with one command, and every error shows what, why and where to fix. |

## 15. M0 spike results (2026-12-08)

Run in a scratch repo under `/tmp/m0`, with the cheapest Claude model. Scripts: `/tmp/m0/s1-claude.mjs`, `s2-s5-claude.mjs`, `s1-codex.mjs`.

| # | Result | Evidence | Decision |
|---|---|---|---|
| S1 Claude | **Pass** | With the Claude Agent SDK's `canUseTool` callback, the host received `AskUserQuestion` (with its options), answered it, and the agent continued. `Write` permission requests were also delivered to the host. | Claude adapter uses the SDK. Questions and permissions are fully supported. |
| S1 Codex | **Partial** | `codex app-server` defines `item/tool/requestUserInput` and command, file and permission approval requests. In default mode the model did not use the structured question tool: it asked in plain text, and the turn then stalled with no server request. | Codex adapter uses `codex exec --json`, marked "questions unsupported" (F5.4). Permissions map to Codex's sandbox modes. Revisit `app-server` after the MVP. |
| S2 Claude | **Pass** | Prompt "Follow the instructions in `.agent/skills/demo-skill/SKILL.md`" produced the exact marker line and the summary. | Skill-by-path injection stands. |
| S3 Claude, Codex | **Pass** | Both wrote the requested file in the working directory (`output.md`, `result.md`). | Output-contract design stands. The final-message fallback stays as a safety net. |
| S5 Claude | **Pass** | `resume: <session id>` in a new process kept the context (it remembered the earlier answer). | Resume by session id. Codex: `codex exec resume <thread_id>`. |
| S4 ACP | **In progress** | `@agentclientprotocol/sdk` 2.13.0 exists. `copilot --acp` and `gemini --acp` are present. Adapter packages `@zed-industries/claude-code-acp` and `codex-acp` exist on npm. | Verified while building the generic ACP adapter (M5). |

Codex's `exec --json` stream is clean JSONL: `thread.started` (with `thread_id`), `item.started`/`item.completed` (`agent_message`, `command_execution`), `turn.completed` (with usage).

### Changes to the plan made while building

- **Run state is an append-only JSONL event log plus JSON state files, not SQLite.** This avoids a native module that must be rebuilt for Electron, and the logs stay readable. The behaviour in SPEC F11 is unchanged.
- **The workflow canvas is a custom vertical node list**, not a graph library. The flow is linear with loop-back edges, so a library adds weight without benefit.

## 16. Build status (2026-12-08)

Multi-repo workflows (several repos per workflow, one workflow per sidebar entry) are built and covered by the fake-agent tests and the Electron e2e. They have not been run against real agents with two repos: the extra repos reach each agent through the options it already supported (Claude `additionalDirectories`, Codex writable roots, Copilot `--add-dir`, Gemini `--include-directories`), but only a single-repo run with real Claude and Codex was checked.

The MVP is built and runs. Code: `app/`. How to run it: `app/README.md`.

| Check | Result |
|---|---|
| `npm run typecheck` (main and renderer, strict) | Clean |
| `npm test` (engine, adapters, store, export/import, UI logic; scripted fake agent, no model calls) | 218 tests pass |
| `npm run test:real` (real Claude Code, demo skills: question, redo with feedback, permission, code, review verdict, loop-back, PR step) | Pass, about 1 minute, a few cents |
| Real Codex adapter (`tests/real/agents.real.ts`) | Pass |
| ACP adapter against a mock ACP agent (prompt, events, permission allow and deny, cancel, silent authenticate) | Pass |
| `npm run test:e2e` (built Electron app, real window, real IPC and engine, fake agents: whole SPEC section 3 flow, restart and recovery) | Pass |
| Packaged `.app` driven through the UI with the real Claude CLI (`tests/e2e/real-claude.mjs`) | Pass |
| `npm run dev` | Starts |
| `npm run package` | Builds an unsigned `.dmg` and `.zip`; `package:dir` builds the `.app` (284 MB, mostly Electron). `package-mac.sh` builds the `.dmg`, `package-win.ps1` the Windows installer (`.exe`, NSIS) |

### Not verified on this machine

- **Copilot CLI and Gemini CLI against the real services.** Neither is signed in here. The real CLIs answered `initialize` and `session/new` correctly and returned an authentication error, which the app shows as "not signed in". The rest of the ACP path is covered by the mock agent only.
- **DeepSeek Harness against a real model.** Its installed CLI version and ACP help were checked, but no real ACP session or model request was run. DSH session resumption is covered by the mock ACP test.
- A signed or notarised installer, and a Linux build.
- **A run on a real Windows PC.** The Windows rules (finding `.cmd` shims, quoting for `cmd.exe`, the Git Bash for checks, killing a process tree, paths) are unit-tested with the platform passed in, and the Windows installer was built from macOS, but nothing was started on Windows.

### Known gaps against the SPEC

- **F12.2:** an installed agent that is not signed in is detected at run time (the step fails with a clear "not signed in" message and a fix), not at startup.
- **F5.1 for Codex, Copilot, Gemini, OpenCode and DeepSeek Harness:** these cannot surface clarifying questions yet. They proceed on stated assumptions (F5.4), and the UI says so.
- **F5.5 desktop notifications** are implemented but not covered by an automated test.
