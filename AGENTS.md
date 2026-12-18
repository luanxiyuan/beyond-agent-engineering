# Agent instructions: AgentLanes

AgentLanes is a local desktop app (Electron 41, electron-vite, React 19, strict TypeScript) that runs a user-defined, linear workflow of steps through local coding agents (Claude Code, Codex, Copilot CLI, Gemini CLI, OpenCode, DeepSeek Harness) against one or more git repos. Each step is one agent run with an optional skill; each step either pauses for review or continues. It never calls a model API; it drives the agent CLIs the user already has. Tagline: "Put your daily work in lanes. Let AI run it."

The owner (a single developer) works alone on it, writes **Chinese and English mixed**, and reads your replies in the language they wrote (usually Chinese). Code, comments, docs and UI text are **English**. You should be able to continue development from this repo without asking for background; if something below is wrong or missing, fix this file as part of your work.

## Read first

| You need | Read |
|---|---|
| What the product must do (the contract, numbered F1.1…F12.3) | [docs/SPEC.md](docs/SPEC.md) |
| How it is designed, risks and what was verified | [docs/architecture.md](docs/architecture.md) |
| Why things are the way they are (do not undo these casually) | [docs/decisions.md](docs/decisions.md) |
| What was asked for and built, by date | [docs/CHANGELOG.md](docs/CHANGELOG.md) |
| Where code lives, and recipes (add an Api method, a step setting, an agent) | [docs/code-map.md](docs/code-map.md) |
| How to work: the loop for every change, owner's rules | [docs/engineering-method.md](docs/engineering-method.md) |
| Tests: layers, helpers, habits | [docs/testing.md](docs/testing.md) |
| Using the app, building, packaging, troubleshooting | [app/README.md](app/README.md) |
| The original brief and the prior-art check | [docs/requirement-desc.md](docs/requirement-desc.md), [docs/prior-art.md](docs/prior-art.md) |

Project skills (Claude Code reads `.claude/skills/`; other agents can read the same files as instructions): `add-feature` (the full loop), `verify` (the checks), `package-release` (installers).

## Commands (run in `app/`)

```bash
npm install
npm run dev                # Electron with hot reload
npm run dev:web            # the UI alone in a browser, with the mock Api (fast for layout work)
npm run typecheck          # strict, main + renderer
npm test                   # ~423 unit/engine tests with fake agents, ~40 s
npm run test:e2e           # builds, then drives the real Electron app (fake agents); ends "E2E PASSED"
npm run test:real          # real Claude/Codex, costs a few cents; only when an adapter changes
npm run package:dir        # just the .app folder, for trying a build
../package-mac.sh          # .dmg      (macOS)      ../package-win.ps1   # .exe installer (Windows; also `npm run package:win` on a Mac)
../restart.sh              # stop, build, start in the background (macOS/Linux);  ..\restart.ps1 on Windows
```

Node 20.19 or newer, git. Agents are optional for development (tests use fakes).

## Where things are

```
app/src/shared    types, the Api contract (api.ts, ipc.ts), pure helpers; no Node/Electron imports
app/src/engine    the core, no UI imports: runner (state machine), manager, store, prompt, checks, ask, flowfile, skills, git,
                  platform (all Windows differences), agents/ (claude, codex, acp, fake)
app/src/main      Electron main: window, dialogs, wiring (index.ts), Api implementation (api.ts)
app/src/preload   exposes window.api
app/src/renderer  React UI; lib/ holds the pure, tested logic; mockApi.ts is a full in-memory Api
app/tests         *.test.ts (engine), ui/ (pure UI logic), e2e/ (Playwright _electron), real/ (real agents)
docs/             the documents above      .claude/skills/   project skills
```

## How to work (summary; the full loop is in docs/engineering-method.md)

1. **A question is not an instruction.** If the owner asks (why, whether, how, "不需要改代码"), answer and stop; offer the change in one line. Do not build, launch the app, install, or touch a device or the owner's repos unless asked.
2. **When a UI request has several good answers, propose first** (short, with an ASCII mock if it helps) and wait. When a message refers to a screenshot, look at it and name the element before changing anything.
3. **Spec, test, code, docs, in that order.** Write the behaviour into `docs/SPEC.md` as a numbered sentence (next free id, never reuse one). Write the test and see it fail. Then the code. Then update the docs and add a `docs/CHANGELOG.md` entry with the request in the owner's words.
4. **Done means green and honest:** `npm run typecheck`, `npm test`, and for anything visible `npm run test:e2e` pass; say what you did not or could not run (real agents, real Windows, real VS Code).
5. **Report short, in the owner's language:** what changed, what was verified, what is open.

## Rules that are easy to break

- **Cross-platform.** macOS and Windows are both supported. Never spawn with `child_process.spawn/execFile` directly, never call `/bin/sh`, never build paths with `'/'` strings in the engine. Use `run`/`runShell` (`engine/util.ts`) and `spawnProgram`/`resolveCommand` (`engine/platform.ts`) and `node:path`. Windows has not been run on a real PC yet: do not claim it works beyond "unit-tested rules".
- **The `Api` has five places** (`shared/api.ts`, `shared/ipc.ts`, `main/api.ts`, `renderer/src/mockApi.ts`, a test). Forgetting `mockApi.ts` breaks `dev:web` and the UI tests.
- **The engine has no UI imports; the renderer has no Node.** `src/shared` has neither.
- **Agents change files; the engine only observes** (`git.ts` is read-only). Ask-about-an-output must stay read-only: write tools are refused, no allow-list of commands.
- **Never delete or overwrite user data silently:** repos, task folders and previous runs are never removed by the app; import never overwrites without a choice and never writes outside a repo.
- **Do not edit `tests/e2e/run.mjs` to click the real "Open repo(s)"** (opens the owner's VS Code), and do not let tests read the real home folder.
- **Names that look wrong but are intended:** the `SWC_*` env variables (`SWC_DATA_DIR`, `SWC_FAKE_AGENTS`, `SWC_APP_EXECUTABLE`) and the legacy "Skill Workflow Client" data migration come from the old name. Keep them.
- **UI text:** plain words for technical and non-technical people; no product names where a neutral word exists ("Open repo", not "Open in VS Code"); long explanations behind a `HelpTip` "?", not inline; status is never colour alone; every control has a visible label or an `aria-label`.
- **Do not commit secrets.** An agent's `agent.log` can contain whatever the agent printed (a token in a git remote URL has shown up in one). Do not copy logs into the repo or the docs.
- **SPEC ids are stable.** The SPEC once had duplicate ids; they were renumbered on 2026-12-17 (F1.14, F2.11, F2.12). Check the next free number with `grep -o "F[0-9]*\.[0-9]*" docs/SPEC.md | sort -u` before adding one.

## State of the project (2026-12-19)

MVP and everything in the CHANGELOG are built; 423 unit tests and the e2e pass on macOS. DeepSeek Harness is supported through its ACP profile; a real DSH model run has not been tested. The folder is **not a git repository** and has no version history; `package.json` is 0.1.0. Not done: a run on a real Windows PC, real-service checks of Copilot/Gemini/OpenCode/DeepSeek Harness, signing/notarising, an app icon, Linux packaging. The list is in [docs/engineering-method.md](docs/engineering-method.md) "Known gaps".
