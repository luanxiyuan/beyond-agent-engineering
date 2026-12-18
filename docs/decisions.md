# Decisions

The choices that shaped the app and why, so a later change does not undo one by accident. Each has a short **Why** and, where it matters, **What it rules out**. For the order they were made in, see [CHANGELOG.md](CHANGELOG.md). The product contract is [SPEC.md](SPEC.md); the design is [architecture.md](architecture.md).

## Product

1. **The app orchestrates; it is not an agent.** It never calls a model API and stores no credentials. It drives the agent CLIs the user already has, so their login, skills and MCP servers are reused. *Rules out:* a built-in model client, an API key field.
2. **A step is one agent run with a contract.** Inputs go in; one primary output file (`output.md`) comes out; a gate decides what happens next. If the agent did not write the file, the final message is used and the UI says so.
3. **A linear flow with loop-backs.** No parallel or branching steps. A loop-back points only to an earlier step and has a maximum (default 3); at the limit the run stops and asks.
4. **Gates: `review`, `auto`, `auto_unless_blocked`.** A question or an error always stops the run. Anything that cannot be undone (push, PR) should default to `review`. *Why:* the owner does not want a fully human-in-the-loop pipeline, and does not trust self-scored output.
5. **Checks are objective: file exists, command exits 0, verdict file says pass.** *Rules out:* LLM scoring of output (models rate their own work high; an extra model call per step).
6. **No chat window.** Live activity, answering agent questions, redo with feedback and Ask about an output cover the need. A general chat would let people wander off the pipeline.
7. **The skill is optional.** A step with only a prompt and its inputs is valid.
8. **Skills are bound by path in the prompt** ("follow the instructions in `<path>/SKILL.md`"), not through each agent's native skill feature. *Why:* it behaves the same for every agent. Spike S2 passed on Claude.
9. **A task has a folder; every attempt has a folder.** Redo and loops add attempts and never overwrite. An edited output is marked and is what the next step receives. **Run again** moves the run into `previous-runs/`.
10. **One active task per repo,** across workflows that share a repo; others queue.
11. **A workflow has one or more repos; the first is the main one.** Other repos are written `<repo name>:<path>` in skills and checks. All repos are writable. A task cannot change workflow; make a new task. Workflows are plain YAML in the app data folder, so the user's repos get no extra files (the `.code-workspace` file for **Open repos** also lives there).
12. **Sharing is a `.flow` file (a zip):** the workflow, a manifest of needed skills and agents, optionally the skill folders. Paths inside are relative to a repo, never to a machine. Import validates first, never overwrites silently, and for a skill that already exists with other content the importer chooses **Keep mine** (default) or **Use the packaged one**.
13. **A skill from any folder on the computer** is copied into the attempt folder when the attempt starts (a snapshot), so editing the folder later does not change what ran. Export writes such a skill into the file as `.agent/skills/<name>` and never by its machine path; import refuses absolute paths and never writes outside a repo.
14. **Ask about an output answers only.** The agent runs in its read-only mode; write tools are refused and everything else (reading, commands that look) is allowed, **with no allow-list** (too costly to maintain). The prompt says files cannot be changed and may only be read through commands. The question is stateless: the output (up to 60,000 characters) and the earlier exchanges (up to 12,000) are put in the prompt, so every agent works the same way. The language of the answer is named at the question (`## Question (answer in English)`), because a long non-English output pulls answers into its language.
15. **UI wording does not name a product** where another could take its place: **Open repo(s)**, not "Open in VS Code".
16. **The step editor stays short.** Long explanations live behind a "?" popover, long lists fold, permissions sit with the agent settings. Do not add inline paragraphs of help text.
17. **Name: AgentLanes**, tagline "Put your daily work in lanes. Let AI run it." in the window title only; the application name stays AgentLanes. The old name "Skill Workflow Client" survives in `SWC_*` environment variables (test hooks) and in the data migration. *Do not rename those casually.*

## Engineering

18. **Electron + TypeScript.** *Why:* the Claude Agent SDK and the ACP SDK are TypeScript; Tauri would need a Node sidecar exactly where the risk is highest.
19. **Engine is a library with no UI imports** (`src/engine`). It runs headless and is the unit-tested core. The UI never touches the file system or subprocesses; it calls the typed `Api`.
20. **Run state is `run.json` plus an append-only `events.jsonl`,** not SQLite (a native module would need rebuilding for Electron; the files stay readable). Every state change is stored before it takes effect, so a restart resumes exactly like a click.
21. **The workflow canvas is a plain vertical list,** not a graph library: the flow is linear with loop-back edges.
22. **Adapters:** Claude through the Claude Agent SDK (`canUseTool` delivers questions and permissions); Codex through `codex exec --json` (questions unsupported, permissions map to sandbox modes; `edit_and_run` runs without a sandbox on purpose so `git push` works); Copilot CLI, Gemini CLI, OpenCode and DeepSeek Harness through one generic ACP adapter with a small config each. DeepSeek Harness uses `dsh --profile acp` and the model configured in that profile. A new ACP agent is a config, not an adapter. Agents that cannot surface questions are told to proceed on stated assumptions and list them (SPEC F5.4).
23. **A scripted fake agent exists so the engine and the whole app can be tested without a model** (`src/engine/agents/fake.ts`, `SWC_FAKE_AGENTS=1`). Real-agent tests exist but are opt-in because they cost money.
24. **The renderer has a mock `Api` (`mockApi.ts`)** so the UI runs in a plain browser (`npm run dev:web`). Every new `Api` method needs a mock version.
25. **Windows:** everything that differs from macOS is in `src/engine/platform.ts`. Agent commands are found by walking the PATH with `.exe/.com/.cmd/.bat`; a `.cmd` shim is started through `cmd.exe` with the quoting of the cross-spawn package; a kill ends the process tree (`taskkill /T /F`). **Command checks run in the bash of Git for Windows** (which the app needs anyway for git), so a check means the same on both systems and shared workflows keep working; `cmd.exe` is only a fallback. Task folders named `CON`, `NUL`, `COM1`... get a `_` prefix.
26. **Installers are unsigned** (`identity: null` on macOS; no certificate on Windows). The Windows installer is NSIS, per user, no administrator rights. Signing, notarising and auto-update are out of scope.
27. **No telemetry, no accounts, offline apart from the agents' own network use.**

## Process (how the owner wants to work)

28. **Questions are not instructions.** When the owner only asks ("为什么…", "是否…", "不需要改代码，让我知道原因先"), answer and stop; offer the change in one line.
29. **Proposals before UI changes that have several good answers.** The owner picked option A of an output-toolbar proposal and approved the narrow-sidebar design before it was built.
30. **Read the screenshot.** Several rounds were lost by guessing which element a remark meant (a ">" that was a datalist arrow, a fold chevron, then a different element). When a UI remark is unclear, ask which element, or look at the picture again.
31. **Requirements are written as prose and tables, not as a pitch,** and every change to behaviour is written into SPEC in the same piece of work.
