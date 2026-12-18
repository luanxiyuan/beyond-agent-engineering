# Code map

Where things are, and the recipe for the changes that come up most. All paths are under `app/`. TypeScript is strict. Style: no semicolons, single quotes, two spaces, lines up to about 140 characters, comments that say *why*. There is no linter or formatter; match the file you are in. Path aliases: `@shared` = `src/shared`, `@engine` = `src/engine` (renderer: `@` = `src/renderer/src`).

## Three processes, one contract

```
renderer (React)  --window.api (preload)-->  main (Electron)  -->  engine (no UI imports)  -->  agent CLIs / git / files
   mockApi (browser)                         src/main/api.ts        src/engine/*
```

The contract is `src/shared/api.ts` (`Api`). The list of methods that cross the process border is `src/shared/ipc.ts`. Events go the other way (`run:update`, `run:event`, `ask:update`).

## `src/shared` (pure, no Node or Electron imports; the renderer uses it too)

| File | Holds |
|---|---|
| `types.ts` | Every domain type: `WorkflowDef`, `NodeDef`, `Project`, `Task`, `RunState`, `AttemptState`, `Pending`, `RunEvent`, `AgentEvent`, `AskThread`, `UserError`, agent ids and labels |
| `api.ts` | The `Api` interface (what the UI can ask of the app) |
| `ipc.ts` | `INVOKE_METHODS` and event names |
| `workflow.ts` | Validation (`validateWorkflowDef`), `newNode`, `slugify`, `safeFolderName` (also Windows reserved names), placeholders and references (`parseRef`) |
| `repos.ts` | `<repo>:<path>` references, `isExternalSkill`, display of paths relative to a repo |
| `categories.ts`, `colors.ts`, `exampleInput.ts` | Small helpers for the sidebar and workflow settings |

## `src/engine` (the core; runs headless)

| File | Holds |
|---|---|
| `store.ts` | Files on disk: projects, workflows, tasks, run state, events, archiving a run (`previous-runs/`), `rebaseRunPaths`, skill lookup |
| `runner.ts` | `RunController`: the state machine of one task (steps, gates, loops, checks, questions, redo, stop, resume) |
| `manager.ts` | `RunManager`: all runs, the one-active-task-per-repo queue, recovery of interrupted runs, `findAttempt` |
| `prompt.ts` | Builds the prompt of an attempt and its output contract |
| `checks.ts` | `file_exists`, `command`, `verdict_file` |
| `errors.ts` | Builders of `UserError` (what happened, why, what to do). New failure = new builder here |
| `ask.ts` | `AskService`: questions about an output (read-only, stateless prompt replay, `qa.json` per attempt) |
| `flowfile.ts` | `.flow` export and import (zip), preview, skill comparison, `replaceSkills` |
| `skills.ts` | Skill folders: scan, `SKILL.md` front matter, snapshot copy, `~` paths |
| `git.ts` | Read-only git helpers (snapshots, changed files) |
| `platform.ts` | **Everything that differs on Windows**: finding commands, `.cmd` starting, shell for checks, killing a process tree |
| `util.ts` | `run` (execFile), `runShell` (check commands), JSON and atomic file helpers |
| `agents/claude.ts` | Claude Code through the Claude Agent SDK |
| `agents/codex.ts` | Codex through `codex exec --json` |
| `agents/acp.ts` | Generic Agent Client Protocol adapter; `COPILOT_CONFIG`, `GEMINI_CONFIG`, `OPENCODE_CONFIG` |
| `agents/index.ts` | `createAdapters()`, `detectAll()` |
| `agents/fake.ts` | Scripted agents for tests (`FakeAgent`, `createFakeAdapters()` for `SWC_FAKE_AGENTS=1`) |
| `agents/types.ts` | `AgentAdapter`, `AgentRunOptions`, `AgentHost` |

## `src/main`, `src/preload`

`main/index.ts` creates the window, the dialogs (`Platform` object), notifications, and wires the services. `main/api.ts` implements `Api` on the engine (dialogs and shell are injected, so it is testable). `main/path.ts` merges the login shell PATH on macOS and Linux. `main/migrate.ts` copies data from the old app name. `preload/index.ts` exposes `window.api`.

## `src/renderer/src`

| Area | Files |
|---|---|
| Shell | `App.tsx` (layout, sidebar state, shortcuts), `components/Sidebar.tsx` (list, categories, narrow strip, tooltips, Agents popover), `lib/sidebar.ts`, `useSidebarCollapsed.ts` |
| Workflow tab | `ProjectView.tsx` (header, tabs, Open repo(s)), `WorkflowEditor.tsx`, `NodeCanvas.tsx`, `NodeSettings.tsx` (the step editor), `WorkflowDialogs.tsx` (import preview and skill comparison), `ProjectDialog.tsx` |
| Tasks tab | `TaskBoard.tsx`, `NewTaskDialog.tsx`, `RunView.tsx` (the run page), `StepRail.tsx`, `PendingCards.tsx` (questions, permissions, errors, loop limit), `ReviewPanel.tsx`, `ArtifactView.tsx` (formatted/source output), `Stream.tsx` (activity), `AskPanel.tsx` + `useAsk.ts` (Ask) |
| Shared UI | `ui.tsx` (`Button`, `IconButton`, `Banner`, `HelpTip`, `Fold`, `Field`, dialogs), `Markdown.tsx`, `FindBar.tsx`, `PaneResizer.tsx`, `styles.css` (one file) |
| Pure logic | `lib/*.ts`: `workflowEdit`, `runView` (events to stream items), `status`, `layout`, `panes`, `tasks`, `find`, `diff`, `markdown`, `ask`, `format`, `importSummary`, `viewState`. Put logic here so it can be unit-tested |
| Data hooks | `useRunData.ts`, `useRunHistory.ts` |
| Browser mode | `api.ts` picks `window.api` or `mockApi.ts`; `mock/content.ts` is sample content |

## Files the app writes

App data folder (`userData`; `~/Library/Application Support/AgentLanes`, `%APPDATA%\AgentLanes`): `projects.json`, `workflows/<id>/default.yaml`, `window-state.json`, a `.code-workspace` per multi-repo workflow.

Task folder `<output folder>/<task name>/`: `task.json`, `input/`, `steps/NN-<step id>/attempt-N/` (`prompt.md`, `output.md`, `approved.md` when edited, `agent.log`, `skill/` for an outside skill, `qa.json` and `ask/` for questions), `run.json`, `events.jsonl`, `seq-base`, `previous-runs/run-N-<time>/`.

## Recipes

**Add a method to the `Api`** (the most common change). Five places, and the compiler tells you which one you forgot: (1) `shared/api.ts` the signature, (2) `shared/ipc.ts` add the name to `INVOKE_METHODS` (it is checked with `satisfies readonly (keyof Api)[]`), (3) `main/api.ts` the handler, (4) `renderer/src/mockApi.ts` a mock that behaves like the real one, (5) a test (engine test through `makeEnv()`, and a step in the e2e when it has UI). A pushed event also needs a name in `ipc.ts` and a line in `preload/index.ts`.

**Add a setting to a step (`NodeDef`).** `shared/types.ts` (type), `shared/workflow.ts` (validation), `renderer/src/lib/workflowEdit.ts` (normalise on save; the unit test `tests/ui/workflowEdit.test.ts` shows what is dropped), `NodeSettings.tsx` (form field; keep it short, explanation in a `HelpTip`), `engine/runner.ts` or `prompt.ts` (use it), `flowfile.ts` if it must survive export and import, `mockApi.ts`, SPEC F2.2.

**Add an agent that speaks ACP.** One `AcpConfig` in `agents/acp.ts` (command, args, model option if any, environment), register in `agents/index.ts`, add the id to `AGENT_IDS` and `AGENT_LABELS` in `shared/types.ts`, `tests/helpers.ts` (the explicit list of fake agents), `tests/acp.test.ts`, the UI mock and e2e, README and SPEC F10.1. `agents/fake.ts` is agent-id agnostic. If it supports resuming, the generic adapter handles either advertised `loadSession` or `sessionCapabilities.resume`.

**Add an agent that does not speak ACP.** A new adapter implementing `AgentAdapter` (see `codex.ts` for a process that prints JSON lines, `claude.ts` for an SDK). Use `resolveCommand` and `spawnProgram` from `platform.ts`, never `spawn` or `/bin/sh` directly, or it will not work on Windows.

**Add a kind of check.** `Check` type in `shared/types.ts`, `checks.ts`, validation, the editor (`NodeSettings.tsx`, `ADD_CHECK_LABELS`), SPEC F7.1.

**Add a user-facing error.** A builder in `engine/errors.ts` with the three parts (what, why, what to do), used where the failure is detected, shown by `PendingCards.tsx` or the banner; add the case to SPEC F8.2 and a test that the message names a fix.

**Add a screen, dialog or control.** Look for the closest existing one first (`ui.tsx` has the building blocks). Pure decisions go to `lib/`. Every control needs a visible label or an `aria-label`; status is never colour alone. Check the narrow sidebar and a narrow window.

**Run something on the user's machine from the engine.** Through `run()` or `spawnProgram()` in `engine/util.ts` and `engine/platform.ts`. These handle Windows. A new shell-out that bypasses them is a bug on Windows.
