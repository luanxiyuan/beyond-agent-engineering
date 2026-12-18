# AgentLanes

**Put your daily work in lanes. Let AI run it.**

(AgentLanes was called "Skill Workflow Client" before. On the first start it copies your workflows and settings from the old data folder; see "Where things are stored" below.)

A desktop app that runs a repeatable delivery process against one or more local git repos (for example
a client and its server). You define the
process once as a list of steps. Each step is one run of a local coding agent (Claude Code,
Codex, Copilot CLI, Gemini CLI, OpenCode or DeepSeek Harness), optionally using a skill. For each ticket you create a task and
the app runs the steps in order. Each step either pauses for your review (approve, edit, or redo with
feedback) or continues on its own.

It does not call any model API itself and needs no account. It drives the agent CLIs you already
have installed and configured.

Requirements and design: [../docs/requirement-desc.md](../docs/requirement-desc.md), [../docs/SPEC.md](../docs/SPEC.md),
[../docs/architecture.md](../docs/architecture.md). For the history and how to continue development, start at [../AGENTS.md](../AGENTS.md).

## Run it

The quickest way is the script at the project root. It stops any running instance, installs
dependencies if needed, builds, and starts the client in the background:

```bash
../restart.sh            # build and start (logs: app/.logs/client.log)
../restart.sh dev        # dev mode with hot reload, in the foreground
../restart.sh stop       # stop a running instance
```

Or by hand:

```bash
npm install
npm run dev
```

You need Node 20.19 or newer, git, and at least one agent CLI that works in a terminal
(`claude`, `codex`, `copilot`, `gemini`, `opencode` or `dsh`).

DeepSeek Harness runs through its ACP profile (`dsh --profile acp`). Install the [DeepSeek Harness CLI](https://github.com/deepseek-ai/deepseek-harness#run), make sure `dsh` is on your PATH, and configure a provider and model in its ACP profile. AgentLanes uses that profile's model; workflow and step model fields do not apply. DSH cannot surface questions in AgentLanes yet.

On Windows use `..\restart.ps1` in PowerShell instead (`..\restart.ps1 dev`, `..\restart.ps1 stop`, `-NoBuild`, `-Clean`; logs in `app\.logs\client.log`), or install the app (see "Build and package"). See "Windows" below for what the app needs there.

## Build and package

Two scripts at the project root build an installer. Each one installs the dependencies when needed, builds, and prints where the file is:

```bash
../package-mac.sh                  # on a Mac: app/release/AgentLanes-<version>-<arch>.dmg
../package-mac.sh --arch universal # one .dmg for Apple silicon and Intel (also: arm64, x64); --test runs the tests first
```

```powershell
..\package-win.ps1                 # on Windows: app\release\AgentLanes-Setup-<version>-x64.exe; -Test runs the tests first
```

The same through npm: `npm run package:mac` (.dmg), `npm run package:win` (.exe; this also works on a Mac, which builds the installer without Windows), `npm run package` (.dmg and .zip), `npm run package:dir` (just the .app folder, faster, for local testing).

The installers are not signed. On a Mac, right-click the app and choose Open the first time. On Windows, SmartScreen warns: choose "More info", then "Run anyway". The Windows installer lets the person choose the folder and installs for the current user, so it needs no administrator rights.

## Windows

The app runs on Windows 10 and 11 (64-bit). What it needs there:

- **Git for Windows** (https://git-scm.com). The app uses git for the repos, and runs the command checks of a step in the `bash` that comes with it, so a check such as `test -f out.md && npm test` means the same as on a Mac and a shared workflow keeps working. Without Git for Windows, checks run in `cmd.exe`, which does not understand most Unix commands.
- An agent CLI that works in a terminal (PowerShell or Command Prompt). Agents installed with npm are `.cmd` files; the app starts them through `cmd.exe` and ends the whole process tree when you press Stop.
- Windows keeps some names for itself (`CON`, `NUL`, `COM1`...). A task with such a name gets a `_` in front in its folder name.

The app was written and tested on macOS. The Windows parts are covered by unit tests of the rules (finding programs, quoting, paths), but a full run on a real Windows PC is not part of the automated tests yet.

## Use it

1. **Add a workflow.** Start empty, or from a shared file (see "Share a workflow"). Pick one or more git repos (the first is the main repo, where agents start; the
   others are extra context the agents can read and change, such as the backend that goes with a client),
   an output folder (where task folders are created) and a default agent and model.
2. **Build the steps.** In the Workflow tab (the setup is at the top, the steps below), add steps. Each step has an optional skill (a folder
   with a `SKILL.md`), a prompt, input documents, an optional agent and model, a gate mode and
   optional checks.
3. **Create a task** in the Tasks tab of that workflow, with a ticket number and an input: type or paste it into the text box, add files
   (for example `requirement.md`), or both. Then press Start. Typed input is saved as `input/input.md`
   in the task folder.
4. **Follow the run.** The step rail shows where you are, the centre shows what the agent is doing.
   Answer questions, allow or deny permission requests, and review each result.

### Run again

When a task is done (or failed, stopped or interrupted), **Run again** starts it over from the first step with
the same input. It uses the same workflow; to use another one, create a new task in it. The earlier run is not deleted: it is moved to
`previous-runs/` in the task folder. When a task has run more than once, a run picker next to the task name lets you
open any earlier run and read everything it did (steps, attempts, activity, outputs, your answers). Earlier runs are
read-only.

### Open the repositories in your editor

**Open repo** (**Open repos** when the workflow has several) in the header of a workflow opens its repository in your code editor (VS Code for now). For a workflow with several repositories it opens one window with all of them (a workspace file kept with the workflow, not in your repos).

### Narrow sidebar

The button at the top of the sidebar (or Ctrl/Cmd+B) shrinks the sidebar to a strip with one colored square per workflow. Click a square to open that workflow; hover to see its name and repos. Dragging the edge of the sidebar well past its narrowest width does the same when you let go. Use the same button to bring the full sidebar back. Dragging workflows and renaming categories need the full sidebar.

### Ask about an output

Press **Ask** in the Activity / Output row of an attempt, or select a passage of the output and press the small **Ask** button that appears beside it. A panel opens next to the output. Type a question and press Enter; the agent that ran the attempt answers briefly, with the key point first, and you can keep asking in the same conversation. The agent only answers: it is told not to change anything, it can read files and run read-only commands, and a warning is shown on the answer if a file in a repo changed anyway. Press **Stop** to stop an answer; what was written stays. Conversations are kept with the attempt, so you can read them later from the list at the top of the panel. **Add to redo feedback** puts an answer into the Redo with feedback box. Because the agent starts a new session for each question and gets the output again, a long output costs tokens every time.

### Gate modes

| Mode | What happens when the step finishes |
|------|-------------------------------------|
| Review | Pauses. You approve, edit the output, or redo with feedback. |
| Auto | Continues to the next step. |
| Auto unless blocked | Continues if the checks pass. Otherwise it loops back (up to the limit), or pauses. |

A question from the agent or an error always stops the run until you act.

### Checks

`file_exists` (the output exists), `command` (a command exits with 0; it runs in the main repo, or in the repo you pick when the workflow has several) and
`verdict_file` (the step wrote `verdict.json` with `"verdict": "pass"`).

### Where things are stored

| What | Where |
|------|-------|
| Workflows (repos, output folder, agent, steps), window state | The app data folder (`~/Library/Application Support/AgentLanes` on macOS, `%APPDATA%\\AgentLanes` on Windows) |
| Task input, step outputs, transcripts, run state | `<output folder>/<task name>/` |

The app was called "Skill Workflow Client" before. The first time AgentLanes starts, it copies the workflows (`projects.json`, `workflows/`) and the window and screen settings from `~/Library/Application Support/Skill Workflow Client` into its own folder. The old folder is not changed or deleted, so it can be removed by hand once everything looks right. If the new folder already has workflows, nothing is copied.

Each task folder holds `previous-runs/` (earlier runs, kept when you press Run again), `input/` (typed text as `input.md`, plus copies of added files), `steps/NN-<step>/attempt-N/` (with `output.md`, `approved.md`,
`prompt.md`, `agent.log`, and `qa.json` when you asked questions), `run.json` and `events.jsonl`. They are plain files.

## Share a workflow

In the Workflow tab, choose Export to save a `.flow` file. A teammate can create a new workflow from that file with **Add workflow > A shared workflow file** (a `.flow` file, or the same zip renamed to `.zip`), or replace the steps of an existing workflow with Import in its Workflow tab. They choose their own repos, review what
will be added, and fix anything reported as missing (a skill not in their repos, an agent not
installed). If a skill with the same path is already in your repos but its content is not the same, the import dialog shows which files differ and lets you keep yours (the default) or use the packaged one, per skill. Tick "bundle skills" on export to include the skill folders (also those from folders outside your repos, which are never shared by their path). If the workflow uses several repos, the
file refers to the other ones by folder name (for example `backend:skills/api-design`), so the teammate needs
repos with the same folder names.

## Tests

```bash
npm test               # unit and engine tests, using a scripted fake agent (no model calls)
npm run typecheck
npm run test:real      # end-to-end with the real Claude Code CLI and demo skills (a few cheap model calls)
npm run test:e2e       # drives the packaged-style app with fake agents
```

## Troubleshooting

| Symptom | What to do |
|---------|------------|
| "Claude Code is not signed in" (or Codex, and so on) | Open a terminal, run the agent once and sign in, then retry the step. |
| An agent shows as not installed (see the Agents entry at the bottom left) | Check that the command works in a terminal. The app reads your login shell's PATH when it starts (on Windows, the PATH of the user), so restart the app after installing. |
| DeepSeek Harness is not detected or cannot start | Check `dsh --version` and `dsh --profile acp --help` in a terminal, then restart AgentLanes. Configure a working provider and model in the DSH ACP profile. |
| Windows: a command check fails with "'test' is not recognized" or similar | The check ran in `cmd.exe` because Git for Windows was not found. Install it, then restart the app. |
| "The repo is in the middle of a merge or rebase" | Finish or abort the git operation, then retry the step. |
| A step says no output | Open the attempt's `agent.log`. Make the prompt or skill clearer about the result you expect. |
| Codex, Copilot, Gemini, OpenCode or DeepSeek Harness steps never ask questions | Those agents cannot surface questions in the app yet. They proceed on stated assumptions and list them in the output. |
| Steps with "edit and run" permission on Codex run without a sandbox | This is intentional, so that commands such as `git push` can reach the network. Use `edit` if you do not need that. |
| The app was closed during a run | Open the task. It shows as interrupted. Press Resume. |
