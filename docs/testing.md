# Testing

Run everything from `app/`. A change is done only when `npm run typecheck`, `npm test` and (for anything the UI shows or the app starts) `npm run test:e2e` pass. State in your report what you did not run.

| Command | What it checks | Time | Costs money |
|---|---|---|---|
| `npm run typecheck` | Main and renderer, strict | seconds | no |
| `npm test` | All unit and engine tests (`tests/**/*.test.ts`, about 423 tests) with scripted fake agents | about 40 s | no |
| `npx vitest run tests/ask.test.ts` | One file while you work | seconds | no |
| `npm run test:e2e` | Builds, then drives the real Electron app with Playwright and fake agents through the whole SPEC section 3 flow. Ends with `E2E PASSED` and prints a folder of screenshots | a few minutes | no |
| `npm run test:real` | Real Claude Code and Codex on the machine (question, redo, permission, code, review verdict, loop-back, PR step) | about 1 minute | a few cents |
| `SWC_APP_EXECUTABLE=release/mac-arm64/AgentLanes.app/Contents/MacOS/AgentLanes node tests/e2e/real-claude.mjs` | The packaged app with the real Claude CLI (checks the bundled SDK inside Electron) | a minute | a few cents |

## Layers

1. **Engine tests** (`tests/*.test.ts`): `RunController`, `RunManager`, `Store`, `FlowService`, `AskService`, adapters, with `makeEnv()` from `tests/helpers.ts`. It makes a temporary git repo, a store, fake agents for every agent id, and a manager. Useful pieces: `node(id, extra)` and `workflow(...nodes)` build definitions; `env.save(def)`, `env.newTask(name)`, `env.manager.startRun(id)`, `env.waitStatus(id, 'done')`; `env.agents.claude.behave = (options) => ...` scripts what the agent does (write `output.md` with `writeOut`, a verdict with `writeVerdict`, ask a question through `options.host.askQuestions`, wait for `options.signal`); `env.agents.claude.calls` records what the engine sent (prompt, permissions, writable dirs); `until(fn, what)` waits for a condition (never use fixed sleeps for state). Examples: `runner.test.ts` (gates, loops, questions, errors, redo, stop and resume, queue, run again), `ask.test.ts`, `multi-repo.test.ts`.
2. **Rule tests with a platform passed in** (`platform.test.ts`): the Windows behaviour is tested on any computer because the functions take the platform, the environment and a file-exists function as arguments.
3. **UI logic tests** (`tests/ui/*.test.ts`): the pure functions in `renderer/src/lib` and `shared`, plus `mockApi.test.ts` for the in-memory `Api`. There is no React component test setup; keep decisions in `lib/` so they can be tested there.
4. **End-to-end** (`tests/e2e/run.mjs`): one long script, one `step('...')` line per behaviour. Native dialogs cannot be driven, so the script replaces `dialog.showOpenDialog` and `showSaveDialog`; `queueFolder(path)`, `queueFile(path)` and `setSaveTarget(path)` choose what the next dialog returns. It uses `SWC_DATA_DIR` (a fresh data folder) and `SWC_FAKE_AGENTS=1` (the scripted agents of `agents/fake.ts`: a question in a "design" step, a first review verdict of fail then pass). Add a step here for every visible feature. **Never click the real "Open repo(s)" button in it** (it would open VS Code on the machine); the engine side is covered by `open-editor.test.ts`.
5. **Real-agent tests** (`tests/real/*.real.ts`, `tests/e2e/real-claude.mjs`): opt in, because they use models. Run them before a release or when an adapter changes, not on every edit.

## Habits that keep the suite honest

- Write the test for the behaviour in the SPEC sentence, then the code (see [engineering-method.md](engineering-method.md)). A test that cannot fail is not a test: break the code on purpose once, or check the test fails before the fix.
- Tests never touch the real home folder or the machine's real skills. The scan of `~/.claude` style folders happens in the `listSkills` handler, not in `Store`, for this reason. Use `env.root` (a temp folder).
- Compare paths after `realpath` on macOS: a temp folder is `/private/var/...` but may be written `/var/...`. Use `env.project.repos[0].path`.
- Test names say what the person sees, in plain words (`'a follow-up repeats the conversation so far and the output'`).
- Keep tests free of Unix-only assumptions where the code is cross-platform. Check commands such as `true`, `exit 1`, `sleep 5` work because checks run in bash (Git Bash on Windows). Creating a symlink needs a try/catch on Windows.
- A flaky e2e: run it again once; if it fails at the same step twice, it is a real failure. One unexplained failure at the early "Add repository…" dialog step happened once and did not come back.
- The e2e uses `getByLabel(name, { exact: true })` and role locators; Playwright's strict mode fails when a locator matches two elements (for example a heading and a button with the same word).
- Status the user asks about must exist in the UI as text, not colour alone (the e2e looks for the text).
