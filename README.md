# AgentLanes

**Put your daily work in lanes. Let AI run it.**

AgentLanes is a desktop app that turns a fixed daily process into a workflow of steps and lets your own coding agents run it. You define the process once: for example *tech design, code change, local review, create the pull request*. For every ticket you create a task; the app runs the steps in order, in your local repos (one or several, for example a client and its server). Each step either **pauses for your review** (approve, edit the result, or redo with feedback) or **continues on its own**. Steps can loop back (a review that finds problems sends the work back to the code step, up to a limit), run checks, ask you questions, and be shared with teammates as one file.

- **Bring your own agent.** Claude Code, Codex, Copilot CLI, Gemini CLI, OpenCode and DeepSeek Harness. The app calls no model API and stores no credentials; it uses the agent CLIs you already have installed and configured.
- **Skills are optional.** A step can follow a skill (`SKILL.md`) from your repos or any folder on your computer, or just a prompt plus the output of earlier steps.
- **Everything is a file.** Task input, every attempt's prompt, output and transcript are plain files in a task folder you can open, diff and keep.
- **Ask about an output.** Select a passage, ask a question, get a short read-only answer from the agent that wrote it.
- **macOS and Windows.** Local, offline apart from the agents themselves. No account, no telemetry.

## Try it

```bash
cd app
npm install
npm run dev            # or, from this folder, ./restart.sh (macOS/Linux) or .\restart.ps1 (Windows)
```

Needs Node 20.19+, git, and at least one agent CLI that works in a terminal. Installers: `./package-mac.sh` (`.dmg`) and `.\package-win.ps1` (`.exe`).

## Where to go next

- Using and building the app: [app/README.md](app/README.md)
- Continuing development (humans and AI agents): [AGENTS.md](AGENTS.md)
- All documents, in reading order: [docs/README.md](docs/README.md)
