---
name: add-feature
description: Add or change a behaviour of AgentLanes (a new feature, a UI change, a fix that changes what the person sees). Follows the project's loop - understand the request, SPEC first, failing test, code across the layers, verify, update docs and CHANGELOG. Use whenever the owner asks for a change to this app.
---

# Add or change a feature of AgentLanes

Work from the repo root (`beyond-agent-engineering/`). Read `AGENTS.md` first if you have not. The detail behind each step is in `docs/engineering-method.md`, `docs/code-map.md` and `docs/testing.md`.

## 0. Is it a question?
If the message only asks something ("why", "does it", "how", "不需要改代码"), answer it and stop. End with a one-line offer if a change is the obvious next step. Do not edit files, build, or start the app.

## 1. Understand
- Search `docs/SPEC.md` and the code for the feature; the request often touches something that exists. `docs/code-map.md` says where things live.
- If the message mentions a screenshot, look at it and name the element you think the owner means.
- If there are several good designs (especially UI), give a short proposal (an ASCII mock helps) with a recommendation, and wait for the owner's pick. A clear request needs no proposal.

## 2. Spec first
- Add numbered, checkable sentences to the right F-section of `docs/SPEC.md` (next free id; check with `grep -o "F[0-9]*\.[0-9]*" docs/SPEC.md | sort -u`; never reuse an id). Plain English, short sentences, what the person sees. Update the matching section of `docs/architecture.md` if the design changes.

## 3. Test first
- Engine behaviour: a test in `app/tests/` using `makeEnv()` and the fake agent (`docs/testing.md`). Pure UI decisions: a function in `app/src/renderer/src/lib/` and a test in `app/tests/ui/`. Anything visible: a `step('...')` in `app/tests/e2e/run.mjs`.
- Run it and see it fail for the right reason: `cd app && npx vitest run tests/<file>.test.ts`.

## 4. Build across the layers
- Types and pure helpers in `src/shared`; logic in `src/engine`; for a new `Api` method touch all five places (`shared/api.ts`, `shared/ipc.ts`, `main/api.ts`, `renderer/src/mockApi.ts`, a test); UI in `src/renderer/src/components` with CSS in `styles.css`.
- Cross-platform: programs and paths only through `engine/util.ts` (`run`, `runShell`), `engine/platform.ts` (`spawnProgram`, `resolveCommand`) and `node:path`. No `/bin/sh`, no hard-coded `/`.
- UI text: plain words, no product names where a neutral one exists, long explanations behind a `HelpTip`, status never colour alone, labels or `aria-label` on every control.

## 5. Verify (the `verify` skill has the commands)
`npm run typecheck`, `npm test`, and for visible changes `npm run test:e2e`. Look at the result for visible changes (`npm run dev:web`, or `package:dir` and open the app). Never click the real "Open repo(s)" in a test.

## 6. Docs and record
Update `docs/SPEC.md`, `docs/architecture.md` (if the design changed), `app/README.md` (if user-facing behaviour or commands changed), `docs/decisions.md` (if you chose something a later change could undo), and add an entry to `docs/CHANGELOG.md` with the owner's request in their own words and where it lives.

## 7. Report
Short, in the owner's language (usually Chinese): what changed, what was verified (counts of tests, e2e result), what was not (real agents, real Windows, real VS Code), and a question only if the answer changes your next step. Do not repackage unless asked or unless the change is a UI change the owner will try (then say where the build is).
