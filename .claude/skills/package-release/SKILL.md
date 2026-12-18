---
name: package-release
description: Build the AgentLanes installers - a .dmg on macOS or a Windows .exe installer (also buildable from a Mac) - or a quick .app folder for trying a build. Use when the owner asks to package, build an installer, or hand the app to someone.
---

# Package AgentLanes

Only do this when asked, or after a UI change the owner will try (then `package:dir` is enough). Run from the repo root. Installers are unsigned and have the default Electron icon.

| Goal | Command | Output (in `app/release/`) |
|---|---|---|
| macOS installer | `./package-mac.sh` (options `--arch arm64|x64|universal`, `--test`, `--skip-install`) | `AgentLanes-<version>-<arch>.dmg` |
| Windows installer on Windows | `.\package-win.ps1` (`-Test`, `-SkipInstall`; if PowerShell blocks scripts: `powershell -ExecutionPolicy Bypass -File .\package-win.ps1`) | `AgentLanes-Setup-<version>-x64.exe` |
| Windows installer on a Mac | `cd app && npm run package:win` (first run downloads the Windows Electron, a few minutes) | same `.exe` |
| Just the app folder, for trying | `cd app && npm run package:dir` | `release/mac-arm64/AgentLanes.app` |

Notes:
- The scripts install dependencies when `package.json` is newer than `node_modules`, then `npm run build`, then `electron-builder`. Run `./package-mac.sh --test` (or `-Test`) before handing an installer to someone.
- Packaging needs a clean build: `npm run build` runs inside the scripts. The e2e test also builds `out/`; do not run both at the same time.
- Windows: if the build stops with "Cannot create symbolic link", turn on Developer Mode or use an administrator shell. The installer is per user, so it needs no administrator rights to install. SmartScreen warns because it is unsigned ("More info", "Run anyway"). On macOS the first open is a right click, Open.
- The packaged app can be checked against the real Claude CLI: `SWC_APP_EXECUTABLE=release/mac-arm64/AgentLanes.app/Contents/MacOS/AgentLanes node tests/e2e/real-claude.mjs` (costs a few cents).
- The version is in `app/package.json` (0.1.0). Bump it by hand when a release is meant; there is no automation, no signing, no notarisation, no auto-update.
- Report the path and size of each file that was produced, and say that nothing was installed or opened on Windows unless you really did.
