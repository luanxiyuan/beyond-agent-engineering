# SPEC: AgentLanes desktop client (MVP)

Status: **approved and built** (MVP finished 2026-12-08; features added since are listed in [CHANGELOG.md](CHANGELOG.md)). This file is the contract: when behaviour changes, change it here in the same piece of work.
Sources: [requirement-desc.md](requirement-desc.md) (what and why), [architecture.md](architecture.md) (how). Where they overlap, this file is the contract.

## 1. Product summary

A desktop app for one person (the developer) that runs a repeatable delivery process against one or more local repos (for example a client and its server). The user defines the process once as a list of steps. Each step is one run of a local coding agent (Claude Code, Codex, Copilot CLI, Gemini CLI, OpenCode or DeepSeek Harness), optionally using a skill. The user creates a task per ticket, and the app runs the steps in order. Each step either pauses for the user's review or continues on its own.

The app is a local client. It does not call any model API itself and needs no account.

## 2. Scope

### In the MVP
1. Workflow setup (repos, output folder, default agent and model)
2. Workflow editor (nodes and their settings)
3. Task creation with typed and/or file input, in a workflow, with its own folder
4. Running a task with a live progress view
5. Agent questions and permission requests answered in the UI
6. Gate modes and the review panel (approve, edit, redo with feedback)
7. Loop-back with a maximum, and objective checks
8. Clear error reporting
9. Workflow export and import
10. Agent support: Claude Code, Codex, and Copilot CLI / Gemini CLI / OpenCode / DeepSeek Harness through ACP
11. Persistence, restart and recovery
12. First-run detection of installed agents

### Out of scope
- A general chat window
- LLM scoring of step output
- Parallel or branching nodes (the flow is linear, with loop-backs only)
- Multiple users, accounts, cloud sync, or a hosted version
- Telemetry
- Auto-update
- Editing or creating skills inside the app

## 3. Desktop user flow

**First run (once per workflow)**
1. Open the app. The empty state shows "Add a workflow"; the agents found on this machine are behind the Agents entry at the bottom of the sidebar.
2. Choose one or more repos with the native folder picker (the first is the main repo). Set the output folder, default agent and default model.
3. The Workflow tab opens, with the setup at the top and the step editor below. Add nodes, bind an optional skill to each, set inputs, gate mode and checks. Save.

**Per ticket**
4. Click **New task**. Enter a name (a ticket number or any text), type the input and/or drag in files. The app creates the task folder.
5. Click **Start**. The run view opens.
6. The step rail shows the current step. The centre shows the live stream: reasoning, tool calls, files written.
7. If the agent asks a question, the run pauses and the question appears inline. The user answers and the step continues.
8. When a step ends, its gate decides what happens:
   - **Review:** the review panel opens. The user approves, edits the output, or redoes the step with feedback.
   - **Auto:** the run continues to the next step.
   - **Auto unless blocked:** the run continues if the checks pass. If they fail it loops back, or pauses once the loop limit is reached.
9. At the end, the run view shows the final result (for the delivery flow, the PR link) and a link to the task folder.

**Sharing**
10. In the workflow editor, click **Export**. A teammate clicks **Import**, resolves anything the app reports as missing, and runs it.

## 4. Features and acceptance criteria

Each criterion is a pass or fail check. IDs are used in the test plan.

### F1. Workflow setup
A workflow is the list of steps plus the local setup it runs with: its repos, output folder, default agent and default model. The sidebar lists workflows; each has a **Tasks** tab (the task board) and a **Workflow** tab (the setup and the steps).

- **F1.1** A workflow is created by picking one or more folders that each contain a git repo. A folder that is not a git repo is rejected with a message saying why. The same repo cannot be listed twice in one workflow, but it can belong to several workflows.
- **F1.8** **Open repo** (**Open repos** when there are several) in the header of a workflow opens its repositories in the code editor (VS Code at the moment; the wording does not name it, so that other editors can be supported): the folder itself when there is one repository, and one window with all of them (a multi-root workspace) when there are several, each shown under its repo name. The workspace file is written next to the workflow's steps in the app data folder (never inside a repo) and is written again at each opening, so it follows changes to the repositories. A repository whose folder is missing is left out; when none is found the app says so. When the editor is not installed the folder is shown in the file manager.
- **F1.2** The first repo is the main repo: agents start there, and relative skill paths and check commands resolve against it. All repos are writable by the agents, within each step's permission level. The other repos are context the agent can read and change, for example the backend that goes with a client. Repos can be added, removed and reordered later; a repo keeps its name while it stays in the list.
- **F1.3** A workflow stores an output folder, a default agent and a default model. The output folder defaults to a folder inside the main repo's parent that the user can change, and the app creates it if it is missing.
- **F1.4** Multiple workflows can exist. Selecting one shows its own task board and steps. Tasks are separate per workflow. A task cannot change workflow; to use another one the user creates a new task in it.
- **F1.5** A workflow can be removed. Removing it never deletes the repos or the task folders on disk.
- **F1.6** If a repo path no longer exists, the workflow is shown as "missing" and the missing repos are listed, each with a **Locate** action. Its tasks stay viewable. A task cannot start until every repo is found.
- **F1.7** A workflow can be started empty or from a shared file (F9.7). After creation it is an ordinary workflow: the steps, the repos and the settings can all be changed.
- **F1.9** Every workflow has a color (one of nine) shown on its icon in the sidebar and next to its name. A new workflow gets the color that is used least so far; it can be changed in the workflow settings. Workflows saved before colors existed get one on the next start.
- **F1.10** Each workflow in the sidebar has a small steps icon on its right. Clicking it selects the workflow and opens its Workflow tab directly; clicking the name opens its tasks.
- **F1.11** The sidebar can be resized by dragging its right edge (or with the arrow keys when the edge has focus). The width stays between 200 and 480 px, a double click restores the default, and the width is remembered.
- **F1.12** A workflow can be put in a category with a name of your own (up to 40 characters; shown with its spelling, and the same name in a different case is the same category). The Category field in the workflow settings suggests the existing categories; typing a new name creates one, and leaving it empty means no category. A new workflow starts in the category of the selected workflow and is listed last in it. The sidebar lists the workflows without a category first, then one section per category with a header: a collapse arrow (remembered), the name, the number of workflows and a rename button. The "No category" header appears once there is at least one category. Renaming a category renames it for all its workflows; an empty name removes it, and a name that matches another category merges the two.
- **F1.13** The order of the workflows in the sidebar can be changed, and is remembered. Drag a workflow onto another one (a line shows where it will land) to put it before or after it, in that category, or onto a category header to put it at the top of that section. Drag a category header onto another header to move the whole section; "No category" stays first. With the keyboard, Alt+Up and Alt+Down on a workflow move it within its category, and on a category header move the whole category; the focus stays and the move is announced to screen readers.
- **F1.14** Data from older versions (one repo per project, several workflow files per project) is migrated on first start: every workflow file becomes a workflow of its own with the same repo, output folder and agent, and its tasks move with it. Nothing is deleted.

### F2. Workflow editor
- **F2.1** The workflow is shown as nodes in sequence on a canvas. Nodes can be added, removed and reordered.
- **F2.2** Each node has these settings: name, optional skill, prompt, input documents, optional agent, optional model, gate mode, checks, loop-back, permissions.
- **F2.3** A node with no skill is valid if it has a prompt. A node with neither is flagged and the workflow cannot be saved as runnable.
- **F2.4** The skill picker lists skill folders found under every repo of the workflow (a folder containing `SKILL.md`), marking the repo of each when there is more than one. A skill of the main repo is stored as a path (`.agent/skills/design`), a skill of another repo as `<repo name>:<path>` (`backend:.agent/skills/api-design`).
- **F2.6** The step editor keeps the form short. Its sections are: the name and id; what the step runs (skill, prompt, inputs); the agent (agent, model and **permissions**); when the step ends (gate), the checks and the loop-back. Longer explanations sit behind a small "?" next to the label (click or Enter to open, Esc, a click elsewhere or scrolling to close) instead of in the form, and the lists of skills (those of the repos, and the person's own on this computer) and the inputs are folded blocks that show how many there are, or "Defaults" for the inputs. The same "?" is used in the workflow settings and in the New task dialog.
- **F2.5** A step's skill can also be a folder anywhere on this computer, not only one in the repos: **Choose a folder…** in the step settings (the folder must contain `SKILL.md`), or one of the skills found in the folders where agents keep a person's own skills (for example `~/.claude/skills`, `~/.codex/skills`), which are listed under "Skills of yours on this computer". It is stored as an absolute path, or as `~/...` for a folder under the home folder. Each attempt works from its own copy of the folder, made inside the attempt folder (`skill/`; `node_modules`, `.git` and links are left out; at most 20 MB and 2000 files), so the agent can always read it, no extra access to the original folder is needed, and the version that was used stays with the attempt (a redo after the skill changed uses the new version in its new attempt). Relative paths in such a skill refer to the skill's own folder. A missing folder is reported before the run starts.
- **F2.11** The model for a node defaults to the workflow's default. Clearing the node's model returns it to the default.
- **F2.12** New nodes default to gate `review` and permissions `edit`.
- **F2.7** A loop-back can point only to an earlier node, and has a maximum iteration count (default 3).
- **F2.8** The workflow is saved as a plain YAML file in the app data folder, one file per workflow, so the user's repos are never polluted with extra files. Reopening the app restores it exactly. Sharing is done with export and import (F9).
- **F2.9** Editing a workflow does not change a run that is already in progress.
- **F2.10** The step settings next to the canvas can be made wider or narrower by dragging their left edge (or with the arrow keys when the edge has focus). The width stays between 320 and 760 px, the canvas always keeps at least 300 px, a double click restores the default (400 px), and the width is remembered.

### F3. Task creation
- **F3.1** A task needs a name. The name can be any text, and is made safe for use as a folder name.
- **F3.2** Creating a task makes its folder under the workflow's output folder, with the input stored in it (typed text, and copies of any files). The original files are not moved. If creating the task fails part way, no half-made folder is left behind.
- **F3.3** The input can be typed or pasted into a text box, added as files (drag-and-drop or a file picker, one or more), or both. At least one of the two is required, and the dialog says so if neither is given. Typed text is saved as `input/input.md` in the task folder, next to copies of the files, so all input is in one place. A dropped file that is also called `input.md` is renamed (`input-2.md`), never overwriting the typed text.
- **F3.4** Two tasks in one output folder cannot share a name. The app reports it before creating anything.
- **F3.5** The task board lists tasks with a status: not started, running, waiting for you, failed, done.

### F4. Running and progress
- **F4.1** Starting a task snapshots the workflow into the task folder, then runs nodes in order.
- **F4.2** The step rail shows every step with its state and highlights the current one.
- **F4.3** The live stream shows agent text, reasoning, tool calls and written files as they arrive, without waiting for the step to finish.
- **F4.4** Each step's attempts and their transcripts can be reopened after the run.
- **F4.5** The output of a step is the file the node was told to write. If the agent did not write it, the app falls back to the agent's final message and says so.
- **F4.6** A running step can be stopped. The step becomes "stopped", and the user can retry it or end the run. The task can also be stopped while it waits in the queue, for an answer or permission, at a review gate or at a loop-limit pause. Stopping frees its repos for other tasks. A task stopped at a review gate or loop-limit pause shows no review controls until it is resumed. Resume then brings the review back, and no step is run again.
- **F4.11** Ctrl/Cmd+F opens a find bar over the page. It searches the text of the run view (steps, activity, output, review preview) or, on other pages, of the content area. Matches are highlighted and counted ("3 of 12"); Enter and Shift+Enter move to the next and previous match, Esc closes the bar and removes the highlights. Text selected beforehand becomes the search text. The search is not case sensitive, follows the page while a run adds text, and does not see the inside of text boxes.
- **F4.12** A workflow can have an example input (optional, up to 4000 characters), set when the workflow is created and in its settings. It is the starting text of the Input text box of every new task of that workflow: the user keeps, edits or replaces it, and what is in the box when the task is created is saved as `input.md`. The example is part of an exported workflow file and is filled in when a workflow is created from that file (it can be changed there).
- **F4.13** The width of the list of steps in the run view can be changed by dragging its edge (170 to 480 px, 226 by default; the run keeps at least 320 px). The arrow keys move the edge, Home and End jump to the limits, a double click restores the default, and the width is remembered. The output, the review and the result use the whole width of the run view.
- **F4.15** The sidebar can be shrunk to a narrow strip (52 px) with the button at the top of the sidebar or Ctrl/Cmd+B. The strip shows one square per workflow (its color, and the first letters of its name; a warning icon when a repo is missing) with a line between categories, the **Add workflow** button and the **Agents** button with a dot that is green when all agents are ready. Hovering a square shows the name, the category and the repos; clicking it opens the workflow like a click in the full sidebar, and Alt+Up / Alt+Down still move it in the order. Dragging, renaming categories and collapsing categories are only in the full sidebar. Dragging the edge of the full sidebar more than 40 px past its narrowest width (200 px) shows the strip while the button is held, and letting go there keeps it; the width from before the drag comes back when the sidebar is expanded. The choice is remembered; without a choice, a window narrower than 900 px starts with the strip. The full sidebar comes back with the width it had. The width changes smoothly unless the system asks for reduced motion.
- **F4.14** Questions about an output. Any attempt that has an output has an **Ask** button in the Activity / Output row, and a passage selected in the formatted or source output (or the review preview) shows a small **Ask** button beside it. Both open a panel next to the output (its width can be dragged, 280 to 640 px, and is remembered) with a conversation about that attempt: the first question can be about the selected passage (shown as a quote) or about the whole output, and follow-up questions continue the same conversation. A new conversation can be started at any time, and earlier ones are chosen from a list and can be deleted. The attempt's own agent (and model) answers, in a new session that is given the output (the version the user approved when it was edited), the step name, the repos, the conversation so far and the question. It is told to answer only, to put the key point first and keep it short (code, commands and lists are given in full), and not to change any file; it runs in the read-only mode of its adapter, requests to write are refused, reading and running commands are allowed, and it cannot ask the user questions. If a file in a repo changed while it answered (and no step was running), the answer carries a warning that lists the files; nothing is undone. The answer appears as it is written, shows what the agent is doing, and can be stopped at any time (what was written stays, marked as stopped). Questions can be asked while the step runs on, at a review gate, when the task is done, and for attempts of earlier runs; up to 3 answers are written at the same time. Conversations are saved with the attempt (`qa.json`) and can be read whenever the attempt is open; a note says when the output was edited after a conversation started. **Add to redo feedback** on an answer opens Redo with feedback with that answer in the feedback box. Conversations are not part of an exported workflow.
- **F4.10** A step that is finished can be redone with feedback: **Redo with feedback…** in the step details (shown for the latest attempt of a done step while the task is done, failed, stopped or interrupted, or waits for a review or loop-limit decision, which is where a problem in an earlier step is usually found; the waiting review is then replaced by the new pass). The dialog takes optional feedback. The step runs again as a new attempt with the original inputs, its previous result (the user's edited version when there is one) and the feedback. The steps after it run again too, since they were based on the old result; steps before it and all earlier attempts are kept, and the loop counters from that step on start fresh. It is refused while another task holds a repo of the workflow (F4.7) or a repo folder is missing.
- **F4.8** A task that is done, failed, stopped or interrupted can be run again with **Run again**: it starts over from the first step with the same input. The previous run is not deleted. Its steps, `run.json` and `events.jsonl` are moved to `previous-runs/run-<n>-<time>/` in the task folder. The workflow's steps are read again; the task always keeps its workflow. Everything is checked before anything is moved, so a workflow that cannot run never costs the old results. A task that is running or waiting for the user cannot be run again until it is stopped or finished. The live view starts clean, and event numbers keep counting up across runs. If another task holds the repo, the new run queues (F4.7).
- **F4.9** A task that has run more than once shows a run picker in the run view (for example "Run 2 (current)", "Run 1 (14:30)"). Choosing an earlier run opens it with the same views as a live run: the step rail with attempts and loops, each attempt's activity log and output (including edits made by the user), checks, changed files, the user's answers to questions, and the final result. It is read-only: no Start, Stop, Resume, Retry, review or question controls are shown, and a banner says so with a button back to the current run. Files of earlier runs open from `previous-runs/`. The picker is hidden while the task has only one run. In the task list, a task that has run more than once carries a small "N runs" marker next to its name.
- **F4.7** Only one task may be active per repo. A task holds every repo of its workflow, also across workflows that share a repo. Starting a task whose repos are busy puts it in a queue, shows which task holds them, and starts it automatically when that task is done, failed, stopped or interrupted. A task waiting at a review gate still holds the repo, until it is stopped (F4.6).

### F5. Questions and permissions
- **F5.1** When the agent asks a clarifying question, the run pauses, the step shows "waiting for you", and the question is shown with a reply box. The answer is passed to the same agent session.
- **F5.2** When the agent requests a permission beyond the node's `permissions`, the request is shown with allow and deny. The decision applies to that request only.
- **F5.3** A question or permission request is never auto-answered, in any gate mode.
- **F5.4** If an agent cannot surface questions to the host, the node is marked "questions unsupported". The agent is told to proceed on stated assumptions and to list them in its output. The step never hangs silently.
- **F5.5** A desktop notification fires when a run needs the user while the app is in the background.

*Depends on spike S1. If S1 fails for an agent, F5.4 applies to that agent.*

### F6. Gates and review
- **F6.1** Gate mode `review`: the run pauses after the step and opens the review panel.
- **F6.2** Gate mode `auto`: the run continues immediately after the step.
- **F6.3** Gate mode `auto_unless_blocked`: the run continues if all checks pass, and otherwise follows the failure rules in F7.
- **F6.4** The review panel shows the rendered output with an editor, plus **Approve** and **Redo**.
- **F6.5** If the user edits the output and approves, the edited version is what the next step receives. It is labelled as edited.
- **F6.6** **Redo** takes optional feedback text. It starts a new attempt that gets the original inputs, the previous output, and the feedback. Earlier attempts are kept.
- **F6.7** The user can compare the new attempt with the previous one.
- **F6.8** Closing the app at a review gate keeps the pending review. It is shown again on the next launch.

### F7. Loops and checks
- **F7.1** A node can define checks of three kinds: `file_exists`, `command` (exit code 0), `verdict_file` (JSON with `pass` or `fail` and a list of blocking issues).
- **F7.2** When a check fails in `auto_unless_blocked` and a loop-back is set, the run goes back to the target node. The failure details are passed to it as input.
- **F7.3** The iteration count is shown in the run view. When it reaches the maximum, the run pauses and asks the user to continue, edit, or stop.
- **F7.4** Each loop pass creates new attempts. Nothing from earlier passes is overwritten.
- **F7.5** A `command` check runs in the main repo, or in the repo it names when the workflow has several. It shows its output, and has a timeout (default 10 minutes) after which it counts as failed.

### F8. Errors
- **F8.1** Every error shows three parts: what happened, the likely reason, and what to do, with a button or link to the place to do it (open the settings, open the file, open the log).
- **F8.2** The error cases below each have a specific message, not a generic one:
  - agent CLI not found or not logged in
  - agent process exited unexpectedly
  - model not available
  - repo path missing, or the repo is in a conflicted git state
  - skill path not found
  - output folder not writable
  - workflow file invalid
  - check command timed out
- **F8.3** After an error the user can retry the step, edit the workflow and retry, or end the run. The run is never left in an unknown state.
- **F8.4** The raw agent log of a failed attempt is one click away.

### F9. Export and import
- **F9.1** Export writes one `.flow` file containing the workflow and a manifest of the skills and agents it needs. All paths in it are relative to a repo (skills of other repos carry the repo name), never absolute. Repo paths and the output folder are not exported: they belong to the machine.
- **F9.2** An optional checkbox bundles the skill folders into the file. A skill that is a folder on this computer (F2.5) is never written into the file by its path: with bundling it is put into the file and becomes `.agent/skills/<folder name>` in the main repo of whoever imports it; without bundling a `~/...` path stays as it is, and any other path becomes the same repo path, which the importer is told is missing. An imported file that names an absolute path is rejected, and nothing is ever written outside the repos when a file is imported.
- **F9.3** Import validates the file before changing anything and shows what will be added.
- **F9.9** When a workflow is imported into an existing workflow, a bundled skill whose folder already exists in the repos at the same path is compared with the packaged files. If any packaged file is missing there or has other content (files only the person has do not count), the import dialog lists the skill with the files that differ and, for each one, a choice: **Keep mine** (the default, nothing is written) or **Use the packaged one** (the packaged files overwrite the files with the same names; other files stay; the old content is not kept). When a workflow is created from a file the repos are not known yet, so nothing is compared there: existing skills are kept, and the file can be imported again from the Workflow tab to compare and replace.
- **F9.4** After import, the app reports anything missing: a skill not found in the repos of the workflow, an agent not installed. The imported workflow cannot run until these are resolved, and each one says how to fix it.
- **F9.5** Importing into a workflow that already has steps asks for confirmation before replacing them. It never overwrites silently. To keep both, create another workflow and import into it.
- **F9.7** The "Add workflow" dialog offers two starting points: an empty workflow, or **a shared workflow file** (a `.flow` file, or the same zip renamed to `.zip`). After choosing a file the dialog shows what is in it (name, steps, agents, skills, other repos it refers to) before anything is created. The user then picks their own repos, output folder and agent as for any workflow. Creating it applies the steps and adds the bundled skills that the chosen repos do not have yet. Existing skill files are never overwritten. If applying the file fails, no workflow is left behind. Skills and other repos can only be checked once the repos are chosen, so what is missing is shown as errors in the new workflow, each saying how to fix it.
- **F9.8** A workflow that uses several repos exports the names of the other repos its skills and checks refer to (`backend:skills/api`). The importing user needs repos with the same folder names for those references to resolve; the dialog says so.
- **F9.6** Export followed by import on a clean workflow produces identical steps.

### F10. Agents
- **F10.1** Claude Code and Codex are available through their adapters; ACP agents (Copilot CLI, Gemini CLI, OpenCode and DeepSeek Harness) are available through the generic ACP adapter, with the same behaviour in the UI.
- **F10.2** A node can use a different agent from the workflow default, so a review step can run on another agent.
- **F10.3** The skill is passed to every agent by path in the prompt, so skill binding works the same for all agents.
- **F10.4** The app never stores model credentials. It relies on each CLI's own login.
- **F10.5** A fake agent, used only in tests, can script every event type, so the engine can be tested without any real agent.
- **F10.6** DeepSeek Harness (`dsh`) is available through the generic ACP adapter, launched with `dsh --profile acp`. It uses the model configured in the DSH ACP profile, not a workflow or step model, resumes sessions through ACP `session/resume`, and does not offer in-app agent questions.

### F11. Persistence and recovery
- **F11.1** Every state change is stored before it takes effect. After a crash or force-quit, the task shows what it was doing.
- **F11.2** A run that was running at quit is shown as "interrupted". **Resume** continues from that step, using the agent's own session resume if available and otherwise a fresh attempt with the same inputs.
- **F11.3** Completed steps are never re-run on resume.
- **F11.4** The git state of every repo is recorded before each step that can edit files. The step's changed files are listed in the run view; files of repos other than the main one are shown as `<repo name>:<path>`.

### F12. First run and settings
- **F12.1** On launch, the app detects which of the four agents are installed. A compact entry at the bottom of the sidebar shows how many are ready (for example "4 of 4 ready") and opens a popup with each agent's version, problems and how to fix them, and a Check again button.
- **F12.2** An agent that is installed but not logged in is shown as such, with the command to fix it.
- **F12.3** Window size, last workflow and last view are restored on launch.

## 5. Non-functional requirements

| Area | Requirement |
|---|---|
| Platform | macOS and Windows 10/11. What differs between them (finding agent commands, starting `.cmd` shims, the shell of command checks, ending a process tree, reserved folder names) is in one module of the engine. On Windows, command checks run in the bash of Git for Windows when it is installed, so checks are written the same way on both. |
| Offline | Everything except the agents' own network use works offline. No account needed. |
| Startup | The window is usable within 2 seconds on a typical laptop, before agent detection finishes. |
| Responsiveness | The UI stays responsive during a run. A stream of thousands of events does not freeze it. |
| Privacy | No telemetry. Nothing leaves the machine except what the agents send. |
| Data safety | The app never deletes repo files or task folders on its own. Destructive actions need confirmation. |
| Accessibility | Every action is reachable by keyboard. Status is never shown by color alone. |

## 6. Technical decisions

| Topic | Decision |
|---|---|
| Shell | Electron, TypeScript (strict). |
| UI | React with a custom vertical node canvas (the flow is linear with loop-backs, so no graph library is needed). |
| Engine | A separate package with no UI imports. It runs headless and is the unit-tested core. |
| Agent adapters | One interface, three implementations: Claude (Agent SDK), Codex (`codex exec --json`), generic ACP (a small built-in JSON-RPC client) for Copilot, Gemini, OpenCode and DeepSeek Harness. OpenCode and DeepSeek Harness use the model in their own configuration; the model setting of a step or workflow is not passed to them. |
| Run state | `run.json` (written atomically) plus an append-only `events.jsonl` per task. No database, so there is no native module to rebuild for Electron. |
| Definitions and artifacts | Plain files: YAML, Markdown, JSON. |
| Tests | Vitest for engine and adapters, with the fake agent. Playwright for UI flows. |
| Repo handling | Work in the repo by default. Worktree per task as a per-workflow option. |

## 7. Local storage and config

| What | Where | Format |
|---|---|---|
| App settings (window, last workflow) | OS app-data folder | JSON |
| Workflows list (repos, output folder, agent) | OS app-data folder | JSON |
| Run state and events | The task folder (`run.json`, `events.jsonl`) | JSON, JSON lines |
| Workflow steps | OS app-data folder, one file per workflow | YAML |
| Task input, step outputs, transcripts | The workflow's output folder, under one folder per task | Files |
| Exported workflow | Where the user saves it | `.flow` (a zip containing the YAML and a manifest) |

Nothing is written into the user's repo except what the agents themselves change. Everything a person needs to read stays as plain files in the task folder.

## 8. Open items before build

These are resolved in milestone M0 and recorded in [architecture.md](architecture.md):

| # | Spike | Affects |
|---|---|---|
| S1 | Can agents surface clarifying questions and permission requests to the host in headless mode? | F5 |
| S2 | Does an agent reliably follow a skill given only by path? | F10.3 |
| S3 | Does a step reliably write its output and verdict files where told? | F4.5, F7.1 |
| S4 | Do Copilot and Gemini over ACP give questions, permissions and file events? | F10.1 |
| S5 | Does session resume work after a crash, per agent? | F11.2 |

## 9. Delivery milestones

| M | Deliverable | Exit criteria |
|---|---|---|
| M0 | Spikes S1–S5 | Each has a yes, or a chosen fallback, written down. |
| M1 | Clickable UI skeleton with mock data | The whole flow in section 3 can be clicked through. The user signs off on layout and flow. |
| M2 | Engine core, headless | F4, F6, F7, F11 pass their criteria against the fake agent. |
| M3 | Claude adapter end to end | The five-step delivery flow runs on a real ticket, including a question and a redo. |
| M4 | Workflow editor, export and import | F1, F2, F3, F9 pass. |
| M5 | Codex and ACP adapters | F10 passes. A node can run on each agent. |
| M6 | Error UX, packaging, README | F8, F12 pass. One command builds an installer: `package-mac.sh` a macOS `.dmg`, `package-win.ps1` a Windows `.exe`. The README covers dev run, build and troubleshooting. |

Every milestone ends with tests written, run and passing, and a type-check and build that succeed.
