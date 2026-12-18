# Documents

Reading order for someone new (or an AI agent starting a task):

1. [../README.md](../README.md): what the tool is, in one page.
2. [../AGENTS.md](../AGENTS.md): the working agreement: commands, map, rules that are easy to break.
3. [SPEC.md](SPEC.md): the contract. What the app does, as numbered acceptance criteria. **The source of truth for behaviour.**
4. [architecture.md](architecture.md): the design; sections 15–16 record the spikes and the build status (what was verified, what was not).
5. [decisions.md](decisions.md): why it is built this way; read before changing anything structural.
6. [code-map.md](code-map.md): where code lives and recipes for common changes.
7. [engineering-method.md](engineering-method.md) and [testing.md](testing.md): how work is done and verified.
8. [CHANGELOG.md](CHANGELOG.md): what was asked and built, by date, including questions that were answered.

Background: [requirement-desc.md](requirement-desc.md) (the original brief by the owner; its "Build Instructions" are the method of the first build) and [prior-art.md](prior-art.md) (the open-source check of 2026-12-08).

Other files in the project: [../app/README.md](../app/README.md) (user and developer README), scripts `restart.sh`, `restart.ps1`, `package-mac.sh`, `package-win.ps1`, and project skills in `../.claude/skills/`.

When you finish a piece of work, these are the files that must not be left behind: SPEC (behaviour), architecture (design), decisions (choices), CHANGELOG (record), app/README (user-facing).
