# Requirement: AgentLanes desktop client

## 1. Background

In `apps-android-japan`, I have built a set of skills. Each one covers a specific phase of the delivery process. A typical Android delivery goes through these steps:

| Step | Action | Skill / Input |
|------|--------|---------------|
| 1 | Start with a requirement file as input | `requirement.md` |
| 2 | Generate the tech design for review. If the review is OK, go to the next step. I can also add to or correct the design first. | `.agent/skills/req-2-tech-design` |
| 3 | Ask the AI to generate the code change, referring to the output of Step 2 | None (no skill needed, a plain prompt with the Step 2 output as input) |
| 4 | Review the local code change. This is normally done by a different agent. If changes are required, repeat Step 3. Otherwise go to the next step. | `.agent/skills/kj-android-main-local-change-reviewer` |
| 5 | Raise the PR and get the PR link for the team to review | `.agent/skills/kj-android-main-pr-creator` |

I work through this flow every day. Today it is all manual: each time, I have to tell the agent which skill to use and which document to refer to.

## 2. Goal

Build a tool that helps me set up a working process. The tool runs these steps in sequence. For each step, I choose whether it pauses for my review or continues automatically. When I review a step, I can edit the result or ask for a redo, until I get the final result.

## 3. Functional Requirements

### 3.0 BYOA (Bring Your Own Agent)
- Support local agents such as Codex, Claude Code and Copilot.

### 3.1 Workflow configuration (project setup)
Project binding is not a separate feature. It is part of workflow setup, done once and rarely changed, like adding a project in Codex.

- Set up a workflow for a local repo: choose the repo, then configure its process in one place.
- Support multiple projects (one workflow setup per repo), because delivery may be needed for more than one project.
- Project-level settings:
  - the output folder
  - the default model
- Show each step as a **node in the UI**, and let the user configure each node:
  - the bound skill, which is **optional**. A node can run without any skill (for example, Step 3 code generation), using only a prompt and its input documents, such as the output of a previous step.
  - the default input for the node (and for its skill, if one is bound)
  - an optional node-specific model, for cases such as a review task that needs a different model. If it is not set, the node uses the project-level default model.
  - the **gate mode**, which controls what happens when the step finishes (see 3.3).

### 3.2 Task creation
- The user creates a task named with a ticket number or free text.
- The user gives the initial input for the task and starts the process. The input can be typed or pasted into a text box, added as files (for example, the `requirement.md` above), or both. It is stored in the task folder together with the other artifacts.
- A dedicated folder is created for each task, so that all of its artifacts can be viewed in one place.

### 3.3 Execution and feedback
- **Progress:** show clearly which step is running and what is going on, such as the reasoning output in Codex or Claude Code.
- **Clarification:** if an input is unclear, the skill should ask for confirmation. Use the local agent's own capability for this, and surface the question in the UI so the user can answer.
- **Errors:** show clearly what the error is. The user should know what happened, how to fix it, and where to do it.

#### Gate modes: when does a step wait for me?

The workflow is not fully human-in-the-loop. It runs on its own as long as nothing needs my input. Each node has a gate mode that decides what happens when the step finishes:

| Mode | Behavior |
|------|----------|
| **Review** (default for new nodes) | Pause after the step. I can approve, edit the result, or request a redo (optionally with feedback, such as "redo, but also cover X"). |
| **Auto** | Continue to the next step as soon as the step finishes. |
| **Auto unless blocked** | Same as Auto, but pause if the agent asks a question, the step fails, or an automated check fails. |

Rules that apply in every mode:
- A clarifying question from the agent or an error always stops the run and waits for me, even in Auto.
- Steps that cannot be undone, such as pushing or opening a PR, should default to Review.

Example setup for the delivery flow in section 1:

| Step | Gate mode | Reason |
|------|-----------|--------|
| 2. Tech design | Review | A wrong design makes every later step wasted work. |
| 3. Code change | Auto | I review the result in Step 4. |
| 4. Local review | Auto unless blocked | Continue only when the reviewer finds no blocking issues. Otherwise loop back to Step 3. |
| 5. Create PR | Review | The PR is visible to the team. |

#### Loops and limits

- A step can loop back to an earlier step, for example Step 4 back to Step 3 when the review finds issues.
- Each loop has a maximum number of iterations (default 3). When the limit is reached, the run stops and asks me what to do, so it cannot loop forever.

#### Automated checks (optional, after MVP)

"Auto unless blocked" needs an objective way to decide that a step is not good enough. A node can define a pass condition such as:
- the expected output file exists and is not empty
- the build, lint or tests pass (for code steps)
- the reviewer step reports no blocking issues

LLM-based scoring of the output is out of scope. Models tend to rate their own work highly, so a score gives false confidence, and it adds an extra model call to every step.

### 3.4 Export and share
- The user can export a working process and share it with other members, so they can use it directly.

## 4. Build Instructions

This tool must be a **locally installed desktop client**, not a hosted web app.

**Do NOT write any application code yet.** Follow this 4-phase workflow, so that the final client matches my vision, feels native and effortless to use, and runs reliably.

### Phase 1: Clarify and lock down the spec (do this first)

1. Ask me 5–8 targeted, easy-to-answer questions, each with a sensible default suggestion. Cover:
   - target OS (macOS, Windows, Linux, or cross-platform)
   - core workflow, inputs and outputs
   - local system interactions needed (for example reading and writing local files, drag-and-drop, system tray, global hotkeys, background tasks)
   - edge cases and failure handling
2. Once I answer, generate a clear `SPEC.md` that summarizes:
   - core features (MVP only, no bloat)
   - the step-by-step desktop user flow
   - the recommended desktop stack (for example Tauri, Electron, or Python + PySide6/CustomTkinter). Pick the lightest, most reliable option for this use case.
   - the local storage and config strategy (for example local SQLite or a JSON config file)
   - acceptance criteria for every feature
3. Wait for my explicit approval of `SPEC.md` before moving to Phase 2.

### Phase 2: Desktop-native UX and interface design

- Design the UI specifically for a local desktop client:
  - a clean, distraction-free window layout with a clear primary action
  - native desktop ergonomics: drag-and-drop, keyboard shortcuts, persistent settings and paths, native file/folder picker dialogs, and responsive window resizing
  - clear visual states: an empty state with a quick-start action, progress indicators for local tasks, and human-readable error alerts
  - fast startup and full offline capability, unless external APIs are explicitly required
- Before wiring up the full backend logic, build a clean, clickable UI skeleton with mock data. This lets me verify that the desktop layout and workflow feel intuitive.

### Phase 3: Step-by-step build with automated verification

- Build the client in small, testable milestones, not as one giant code dump.
- After implementing each milestone:
  1. Write automated tests covering core logic, local file edge cases, and error states.
  2. Run the tests, type-checks and build verification yourself.
  3. Fix any issues immediately before moving to the next milestone.

### Phase 4: Local packaging and handoff

- Configure a clean build script that packages the app into a standalone local installer or executable (for example `.dmg`/`.app`, `.exe`/`.msi`, or `.AppImage`).
- Provide a concise `README.md` with:
  - a one-command dev run
  - a one-command build/package
  - troubleshooting tips

---

**Start now with Phase 1: ask me your clarifying questions.**
