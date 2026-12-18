# Prior art

Checked on 2026-12-08 by reading GitHub READMEs, docs and source. Nothing was run. The GitHub search was rate-limited in the second pass, so the list is not exhaustive. Stars and licences are as seen on that day.

**Verdict: no open-source tool covers the requirement. The decision was to build a thin runner of our own** and borrow ideas from the closest ones.

## Workflow engines (closest on process)

| Tool | What it offers | What it lacks |
|---|---|---|
| Archon (coleam00/Archon, MIT, about 24k stars) | YAML workflows, approval and wait nodes, loops with a required `max_iterations`, per-run artifact folders, per-node model, shareable workflow files and packs. Claude Code, Codex and Pi. | Not a desktop app (CLI plus a local web console). Per-node skills work for Claude and Pi only. An approval gives approve or reject plus a comment, with no edit of the output. No gate-mode setting. The agent's own clarifying questions do not reach a UI. Artifacts are keyed by run id, not by ticket. No Copilot CLI or Gemini CLI. |
| Machinist (owainlewis/machinist, MIT) | YAML pipelines with `gate:` pauses and a per-step model | A web app with runner daemons. Steps run without mid-step questions. No skill binding. |

## Desktop apps (closest on experience)

| Tool | What it offers | What it lacks |
|---|---|---|
| CodeDen (leonvanzyl/codeden, MIT) | A real desktop app. Claude, Codex, OpenCode and Gemini. An inbox for agent questions and approvals. | Fixed pipelines tied to GitHub issues. No user-defined workflow, no skill binding, no export. |
| Emdash, Nimbalyst, Superset, Orchestrator.inc | Desktop apps for many agents | They run agents in parallel and have no workflow engine. |
| Vibe Kanban | Local web app | Its README says it is being sunset. |
| opcode | Desktop (Tauri) | Claude Code only, no workflow, AGPL. |

Dify, Langflow and n8n call model APIs and tools; they do not drive local coding agents or skills. spec-kit and BMAD are fixed processes with no GUI.

## What is unique to this tool

The combination of: a desktop app with a visual linear workflow; an optional skill per step; three gate modes; the agent's own clarifying questions answered in the UI; ticket-keyed task folders; bring-your-own-agent across several CLIs; export and import of workflows.

## Ideas that were borrowed

- Archon: a required maximum on loops; one artifact folder per run; workflows as shareable files.
- CodeDen: an inbox-like place where agent questions and approvals wait for the person.

## If this is ever revisited

The cheap check that was proposed and not done: a one-hour spike on Archon (per-node skills, edit and redo at an approval gate, Copilot support). If it passed, the alternative was to wrap Archon as the engine and build the desktop shell on top. The owner chose to build the runner directly.
