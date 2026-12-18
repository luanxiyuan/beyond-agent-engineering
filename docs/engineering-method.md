# How this was built, and how to continue

The owner gave a four-phase method in [requirement-desc.md](requirement-desc.md) (section 4) and the app was built with it. For new work the same spirit applies, in smaller pieces. There are **no skill files that were used to build the app**: the process was followed by hand. The skills in `.claude/skills/` (`add-feature`, `verify`, `package-release`) were written afterwards from this method, so that an agent can follow it directly.

## The four phases of the first build (2026-12-08)

1. **Clarify and lock down the spec.** The agent asked 5–8 targeted questions, each with a default (target OS, workflow, system interaction, edge cases). Then it wrote `SPEC.md`: MVP features, the user flow, the stack, local storage, and **acceptance criteria for every feature** (numbered F1.1, F2.3, ...). Nothing was built until the owner approved the SPEC. The architecture and the risk list (spikes S1–S5) came first as [architecture.md](architecture.md); the open decisions were listed with a recommended default each, and the owner approved them in one go.
2. **Spikes before commitments (M0).** The riskiest assumptions were tried on a scratch repo with the cheapest model before design depended on them: can a host answer an agent's question in headless mode, do skills work by path, does resume work. Each got a yes or a written fallback (architecture section 15).
3. **A clickable skeleton with mock data (M1).** The whole flow was clickable in a browser before any engine existed (`mockApi.ts`, `npm run dev:web`). The owner signed off on layout and flow with screenshots. This is why the renderer has a complete mock of the `Api` to this day.
4. **Small milestones, each ending green (M2–M6).** Engine with a fake agent; then the Claude adapter end to end; editor and export/import; Codex and ACP; error messages, packaging and README. After each milestone: write the tests (core logic, file edge cases, error states), **run the tests, the type check and the build yourself**, fix at once, only then continue. Packaging and the README came last: one command to run, one to package, a troubleshooting table.

## The loop for every change after that

This is what was done for each of the ~40 requests since (see [CHANGELOG.md](CHANGELOG.md)). The `add-feature` skill is the same list.

1. **Read the message for what it is.** A question gets an answer and nothing else (offer the change in one line). A request with several good solutions gets a short proposal (text or a small ASCII mock), and waits for a pick. A clear request is done. If the request refers to a screenshot, look at it before you decide what the element is.
2. **Check what exists.** Search the SPEC and the code for the feature; many requests touch something already there (see [code-map.md](code-map.md)). Look for an existing component or helper before writing a new one.
3. **Write the behaviour into SPEC.md first,** as numbered, checkable sentences in the right F-section (next free number; never reuse an id). If the design changes, update the matching architecture section. Use plain English: short sentences, no pitch, say what the person sees.
4. **Write the test, watch it fail, then write the code.**
   - Engine behaviour: a test in `tests/` with `makeEnv()` and the fake agent (see [testing.md](testing.md)).
   - UI decisions: a pure function in `renderer/src/lib/` with a test in `tests/ui/`.
   - Anything the person can see or click: a new `step('...')` in `tests/e2e/run.mjs`.
5. **Build it across the layers:** types in `shared/`, engine, `Api` + `ipc.ts` + `main/api.ts` + `mockApi.ts`, component, CSS in `styles.css`. Cross-platform: starting programs and paths go through `platform.ts` and `node:path`, never a hard-coded `/` or `/bin/sh`.
6. **Verify, in this order:** `npm run typecheck`, `npm test`, `npm run test:e2e`. For a visible change, also look at it: `npm run dev:web` in a browser, or `package:dir` and open the app. Say exactly what was verified and what was not (for example "not tried with a real agent", "not run on Windows").
7. **Update the docs in the same piece of work:** SPEC (the contract), architecture (if the design changed), `app/README.md` (if the user-facing behaviour or the commands changed), [decisions.md](decisions.md) (if a choice was made that a later change could undo), and a [CHANGELOG.md](CHANGELOG.md) entry with the owner's request in their own words.
8. **Repackage only when asked or when a release is the point** (`package-release` skill). The owner usually tries the packaged app, so a short "repackaged, in `app/release/...`" line is expected after a UI change.
9. **Report briefly, in the owner's language** (usually Chinese; code, docs and UI text are English): what changed, what was verified, what is still open, and a question only when the answer changes what you do next.

## Rules the owner has stated, in effect

- Never put the next step in motion on a question; "Questions are not instructions".
- No allow-lists or per-agent special cases where a general rule works ("尽量做到通用的适配").
- Tell the truth about verification. Several things were never run against real services; they are listed in architecture section 16 and must stay listed until they are.
- Do not leave a half result: if tests fail, fix them or say so with the output.
- Wording in the UI is for non-technical people too (the tool is meant to help technical and non-technical staff automate a fixed daily process): plain words, nothing named after a product when a neutral word exists.
- Keep the step editor and other forms short: details behind a "?", long lists foldable.

## Known gaps and open items

- **Windows has never been run on a real PC.** Start with the checklist in [architecture.md](architecture.md) section 16, then `npm run test:e2e` on Windows (the e2e has not been run there; expect small path and quoting problems).
- Copilot CLI, Gemini CLI and OpenCode were never run end to end; DeepSeek Harness was checked for CLI availability and ACP help, but not run against a model.
- The quality of Ask answers and the language fix were not checked with a real Claude; real VS Code opening of a multi-root workspace was not checked.
- No git history, no release versions, no CI, no signing or notarisation, no auto-update, no app icon (the Electron default is used).
- Codex, Copilot, Gemini, OpenCode and DeepSeek Harness cannot surface clarifying questions (they proceed on stated assumptions).
