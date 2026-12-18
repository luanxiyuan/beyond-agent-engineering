# Change record

What was asked for, in the owner's words, and what was built. Newest last. The project has no git history and no release versions (`package.json` stays at 0.1.0), so this file is the only record of how the app grew. Add an entry here when a piece of work is finished (see [engineering-method.md](engineering-method.md), step 9).

How to read an entry: **Asked** is the request, shortened, in the language it was written in (the owner writes Chinese and English). **Built** is what exists now. **Where** points at the SPEC ids (the contract, [SPEC.md](SPEC.md)) and the main files. Questions that were only answered, with no code change, are in the last section; they hold decisions too.

The tests count was 218 at the end of the first build, 404 on 2026-12-15, and 420 on 2026-12-17.

---

## 2026-12-08: from a requirement note to a working app

The day the project started. Order of events:

1. **Requirement note formatted** ("help me to format this document"). Result: [requirement-desc.md](requirement-desc.md), later extended with the points below. It ends with four build phases (clarify and write SPEC; clickable UI skeleton; milestones with tests; packaging and README). That is the working method, see [engineering-method.md](engineering-method.md).
2. **A step may have no skill** ("the tool should allow the step can be executed without any skill binded"). Built: the skill is optional; a step with only a prompt is valid. SPEC F2.3.
3. **Prior art checked twice** ("check if any existing open source tool is actually doing the same thing"). Result: nothing covers the whole need; build a thin runner of our own and borrow ideas. Details: [prior-art.md](prior-art.md).
4. **Project binding merged into workflow setup** ("3.1 Project binding is not mandatory, ... combine it in 3.2"). It is done once and rarely changed.
5. **No chat window in the MVP** ("ok, then let's don't consider this chat window"). What replaces it: a live activity stream, answering agent questions in the UI, and redo with feedback. SPEC "Out of scope".
6. **Not a fully human-in-the-loop pipeline** ("it can be executed automatically if no pending input from user?"). Built: the three gate modes `review`, `auto`, `auto_unless_blocked`; questions and errors always stop the run; loop-backs have a maximum (default 3); checks are objective (file exists, command exit code, verdict file), never LLM scoring. SPEC F6, F7.
7. **"I don't care if you build a thin runner ... I want a tool which perfectly satisfies my requirement. Do the architecture and core plan first."** Result: [architecture.md](architecture.md), then [SPEC.md](SPEC.md) (F1–F12). The owner approved both ("同意 继续", "go ahead") and the build ran through milestones M0 to M6.
8. **Milestones M0–M6** (see SPEC section 9 and architecture sections 14–16):
   - M0 spikes S1–S5 (Claude SDK questions and permissions work; Codex asks in plain text only, so it is "questions unsupported"; skills by path work; resume by session id works).
   - M1 clickable UI with mock data. M2 engine with a fake agent. M3 Claude adapter. M4 workflow editor and `.flow` export/import. M5 Codex and the generic ACP adapter (Copilot CLI, Gemini CLI). M6 error messages, packaging, README.
   - Two changes to the plan while building: run state is JSON plus a JSONL event log instead of SQLite; the workflow canvas is a plain vertical node list instead of a graph library. See [decisions.md](decisions.md).
9. **Moved and a launcher** ("move the project to `01.Tools/beyond-agent-engineering` and write a restart.sh"). Built: `restart.sh` (stop, install, build, start in the background; `dev`, `stop`, `--no-build`, `--clean`).
10. **Run again** ("when the task is done the user cannot redo; allow redo through the whole flow"). Built: **Run again** archives the finished run into `previous-runs/` and starts over with the same input. SPEC F4.8.
11. **History of runs** ("the user can see the several runs of one task and what each did"). Built: a run picker; earlier runs open read-only with their own steps and attempts. SPEC F4.9.
12. **Multi-repo workflows** (a client and a server repo; "considering both gives more accurate results"). The owner's decisions: every repo is writable; a run again cannot change the workflow (make a new task for that); the task board is per workflow; the workflow settings are a separate tab from the tasks. Built: a workflow has one or more repos, the first is the main one, other repos are named `<repo>:<path>` in skills and checks, and the extra repos are handed to each agent through its own option. SPEC F1.1–F1.7, F9.8.
13. **Small UI fixes from screenshots.** Duplicate Name field removed from the Workflow tab (edit it in Edit settings). Import and export icons were swapped. A small marker added (user: "加一个小标记吧").
14. **Share workflows** ("add a workflow by hand or import a file someone shared; a zip"). Built: **Add workflow** offers an empty workflow or **a shared workflow file**; export writes a `.flow` file. SPEC F9.1–F9.7.

## 2026-12-09: sidebar, layout and control

- **Compact Workflow tab** ("Settings takes too much space; move it up; merge repeated info; put the 'No problems found' pill on the Undo row"). Built.
- **Sidebar**: draggable width, a better icon, a color per workflow, a steps icon on the right of each workflow that opens its Workflow tab. SPEC F1.9–F1.11.
- **Step settings width draggable** ("workflow 面板区右侧 step setup 的宽度也可以通过拖拽改变"). SPEC F2.10.
- **Categories and order** ("add the workflow in a specific category with a DIY name; change the sequence of the workflows"). Empty categories are not shown ("when there's no record in a category, no need to display it"). SPEC F1.12, F1.13.
- **Stop a running task** ("user should be able to abort the task which is executing"). SPEC F4.6.
- **Run view**: the attempt panel no longer squeezes Activity and Output; the blue "The run is stopped" note can be closed; the Checks line is folded by default; only the Activity list scrolls, not the whole page.
- **Task folder opens in the code editor** instead of Finder (`openInEditor`).

## 2026-12-10: redo, example input, the name

- **Redo with feedback on a finished step** ("已经完成的step也可以redo with feedback"), also when the run stopped at a later step ("我停在了step5 ... 选择step4的时候看不到redo with feedback"). SPEC F4.10.
- **Example input for a workflow** ("set the example input of a workflow when create and edit"), used as the **starting text** of the task input, not a placeholder. SPEC F4.12.
- **The list of steps in the run view can be resized.** SPEC F4.13.
- **Name**: the tool was "Skill Workflow Client". The owner chose **AgentLanes** and the tagline **"Put your daily work in lanes. Let AI run it."** The first start copies data from the old folder (`src/main/migrate.ts`). The Dock, menu bar and app search show "AgentLanes"; the window title carries the tagline.

## 2026-12-11

- Ready-to-start card fills the width. Task list shows the exact time and "N d ago".

## 2026-12-15: OpenCode, Ask, narrow sidebar, outside skills, open repos, step editor

- **Output toolbar** (Formatted / Source / Copy) moved onto the Activity/Output row so it does not scroll. The owner picked option A of the proposals.
- **OpenCode** as the fifth agent ("想要接入opencode"; "用 OpenCode 自己配置的默认模型即可 --pure不加"). Built on the generic ACP adapter, no model option, default model of OpenCode itself. SPEC F10.1.
- **Ask about an output** (select a passage, an Ask button appears, or type a question; continuous follow-ups; short answers that start with the conclusion). The owner's rules: the agent only answers and changes nothing; commands that do not modify files are allowed and there is **no allow-list** ("不要作白名单这种后期维护很费劲的事情"); say that files cannot be changed directly, in general terms that every agent can follow; answer with the agent of that attempt; shown only on the Output tab. SPEC F4.14; [architecture.md](architecture.md) 6.5.
- **Narrow sidebar strip** (52 px), with tooltips and snap-to-strip when dragged past the minimum. SPEC F4.15.
- **Task list dates without the year.**
- **Skills from any folder on the computer** ("每个step的skill选择目前只支持项目里面的skill, 是否可以支持本地其他任意位置的skill"). Built: a snapshot copy per attempt (so a later edit of the folder does not change what ran), export rewrites to `.agent/skills/<name>`, import never writes outside the repos. SPEC F2.5, F9.2.
- **Open repo / Open repos** button ("open the workflow's repositories in VS Code; several repositories in one window"; "don't name VS Code, other IDEs may come"). Built: one folder, or a generated multi-root `.code-workspace` stored with the workflow. SPEC F1.8.
- **Import compares skills that already exist** ("导入预览里对路径已存在的 skill 比较内容, 不一致时标出, 由导入者选择保留还是覆盖"). Built: **Keep mine** (default) or **Use the packaged one**, per skill. SPEC F9.9.
- **Step editor redesign** (complex and hard to scan). Permissions moved into the Agent section; long explanations behind a "?" popover; long lists foldable (default open for "Skills in the repository"); folder icon button instead of "Choose folder"; no ">" chevron; model hint behind a "?"; a balanced empty Checks area. SPEC F2.6.
- **Ask answered in the wrong language** (English question, Chinese answer). Fixed by naming the language at the question: `## Question (answer in English)`. `src/engine/ask.ts`, `questionLanguage()`.

## 2026-12-17: Windows, installers, archive

- **Windows support** ("需要支持windows"). Built `src/engine/platform.ts` (finding agents on the PATH incl. `.cmd` shims, starting `.cmd` through `cmd.exe` with quoting, ending a process tree, Git Bash for check commands), reserved folder names (`CON`, `NUL`...), `\` paths in archived runs, Windows window details. Not yet run on a real Windows PC. SPEC section 5 (Platform).
- **Two packaging scripts**: `package-mac.sh` (`.dmg`) and `package-win.ps1` (NSIS installer `.exe`). The Windows installer can also be built on a Mac.
- **`restart.ps1`**, the Windows version of `restart.sh`.
- SPEC ids that were used twice were renumbered (F1.14, F2.11, F2.12).
- **Archive**: this documentation set, `AGENTS.md` and the project skills in `.claude/skills/`.

## 2026-12-19: DeepSeek Harness

- **"pls check this project, make it support a new agent dsh cli (deepseek cli)"** Built: DeepSeek Harness (`dsh`) in the agent selectors through its official ACP profile (`dsh --profile acp`). It uses the model configured in DSH, surfaces permission requests through the app and resumes with ACP `session/resume`; in-app questions are unsupported. SPEC F10.6.

---

## Questions that were answered without changing code

Useful because they state how the app behaves.

- **Why does a Codex step print "gh is not authenticated" and still finish?** The message comes from the PR-review skill's own script (its `gh auth status` pre-check returned non-zero, probably because the Codex sandbox differs from a normal terminal). Codex then used `gh pr view` directly and finished. The app only shows a command that exited non-zero as a failed result. (2026-12-08)
- **Does a workflow keep a copy of its skills, or read them from the path each time?** From the path, each time a step starts; a redo after editing the skill file uses the new text. (Since 2026-12-15, a skill that is a folder outside the repos is copied per attempt.) (2026-12-10)
- **What is the Compare tab for?** It compares an attempt with the previous one; it is disabled until a redo has produced a second attempt. (2026-12-10)
- **Which agents are supported, and does OpenCode / DeepSeek come for free?** Claude Code, Codex and the ACP agents (Copilot CLI, Gemini CLI, OpenCode). Another agent needs its own `AcpConfig` if it speaks ACP, or an adapter. A model is chosen inside an agent, not by the app. (2026-12-15)
- **When is "Questions are not shown in the app. It proceeds on assumptions." displayed?** In the Agents popover of the sidebar, for an agent that is installed and healthy and whose adapter has `questionsSupported = false` (Codex, Copilot, Gemini, OpenCode). It is a static statement about the agent (SPEC F5.4), not a sign of a failed run. (2026-12-15)
- **What is the small dot on the Agents icon of the narrow sidebar?** The strip has no room for the text "5 of 5 ready", so the dot stands for it: green = every agent is installed and signed in, yellow = at least one is missing or has a problem, grey = still detecting. A tooltip and an aria-label say the same in words. (2026-12-15)
- **When a skill-bundled workflow is imported, where do the skills go and are the paths relative?** Into the repos under `.agent/skills/<name>`, referenced by relative path; import refuses absolute paths and never writes outside a repo. (2026-12-15)
- **Does the project run on Windows?** Not at the time (2026-12-17 morning); it does now in code, see above.
