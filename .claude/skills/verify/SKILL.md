---
name: verify
description: Run the full verification of AgentLanes (type check, unit tests, end-to-end test) and report honestly what passed and what was not run. Use before saying a change is done, or when the owner asks to check the project.
---

# Verify AgentLanes

Run from `app/` (`cd beyond-agent-engineering/app`). Run the steps in order; stop and fix at the first failure.

1. `npm run typecheck`. Must print nothing after the two `tsc` lines.
2. `npm test`. About 40 s, about 420 tests. Report the "Test Files" and "Tests" lines. A single file: `npx vitest run tests/<name>.test.ts`.
3. `npm run test:e2e` (builds first; a few minutes; run it in the background and wait for it). It ends with `E2E PASSED` and a screenshots folder. If it fails at the same step twice it is real; one unexplained failure at the early "Add repository…" dialog step happened once and did not repeat, so a single rerun is fine. Do this step for any change the UI shows or that affects start-up, IPC or the engine's flow.
4. Only when an adapter (`src/engine/agents/*`) changed, or before a release: `npm run test:real` (real Claude and Codex, a few cents). Ask first if the machine is not signed in.

Rules for the report:
- Say which commands ran and their results. If you skipped one, say why.
- Always list what is **not** verified when relevant: real agents (Copilot, Gemini, OpenCode were never run against the real service), a real Windows PC (never run there), real VS Code opening, signed installers.
- Do not start or install anything on the owner's devices or repos beyond this, and do not click the real "Open repo(s)" in a test.
- If tests fail, show the failing output; do not weaken a test to make it pass.
