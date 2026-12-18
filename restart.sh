#!/usr/bin/env bash
# Restart AgentLanes: stop any running instance, make sure dependencies are in
# place, build, and start it in the background.
#
#   ./restart.sh            build and start (production build, detached, logs to app/.logs/client.log)
#   ./restart.sh dev        start in dev mode with hot reload (runs in the foreground, Ctrl+C stops it)
#   ./restart.sh stop       just stop a running instance
#   ./restart.sh --no-build start the last build without rebuilding
#   ./restart.sh --clean    reinstall dependencies first (use after switching Node versions)
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
APP="$ROOT/app"
LOG_DIR="$APP/.logs"
LOG="$LOG_DIR/client.log"

MODE="prod"
BUILD=1
CLEAN=0
for arg in "$@"; do
  case "$arg" in
    dev) MODE="dev" ;;
    stop) MODE="stop" ;;
    --no-build) BUILD=0 ;;
    --clean) CLEAN=1 ;;
    -h|--help) sed -n '2,10p' "$0" | sed 's/^# \{0,1\}//'; exit 0 ;;
    *) echo "Unknown option: $arg (try --help)" >&2; exit 2 ;;
  esac
done

say() { printf '\033[1m%s\033[0m\n' "$*"; }
die() { printf '\033[31mError:\033[0m %s\n' "$*" >&2; exit 1; }

# ---------------------------------------------------------------- stop a running instance
# Patterns use this project's own paths, so other Electron apps (VS Code, Slack...) are never touched.
PATTERNS=(
  "$APP/node_modules/electron/dist"
  "$APP/node_modules/.bin/electron-vite"
  "$APP/node_modules/electron-vite"
  "$APP/release/.*/AgentLanes.app/Contents/MacOS"
  "$APP/release/.*/Skill Workflow Client.app/Contents/MacOS" # the name before the rename
)

stop_running() {
  local found=0 p
  for p in "${PATTERNS[@]}"; do
    pgrep -f "$p" >/dev/null 2>&1 && found=1
  done
  if [ "$found" -eq 0 ]; then
    echo "No running instance."
    return 0
  fi
  say "Stopping the running instance..."
  for p in "${PATTERNS[@]}"; do pkill -TERM -f "$p" 2>/dev/null || true; done
  for _ in $(seq 1 50); do
    local alive=0
    for p in "${PATTERNS[@]}"; do pgrep -f "$p" >/dev/null 2>&1 && alive=1; done
    [ "$alive" -eq 0 ] && { echo "Stopped."; return 0; }
    sleep 0.1
  done
  echo "Still running after 5s, forcing it to quit."
  for p in "${PATTERNS[@]}"; do pkill -KILL -f "$p" 2>/dev/null || true; done
  sleep 0.3
}

stop_running
[ "$MODE" = "stop" ] && exit 0

# ---------------------------------------------------------------- toolchain
if ! command -v node >/dev/null 2>&1; then
  # Not a login shell: try to load nvm, which is where Node usually comes from.
  # shellcheck disable=SC1091
  [ -s "${NVM_DIR:-$HOME/.nvm}/nvm.sh" ] && . "${NVM_DIR:-$HOME/.nvm}/nvm.sh" >/dev/null 2>&1 || true
fi
command -v node >/dev/null 2>&1 || die "Node.js was not found. Install Node 20.19 or newer, then run this script again."
command -v git  >/dev/null 2>&1 || die "git was not found. The client needs git to work with your repos."

NODE_VERSION="$(node -p 'process.versions.node')"
node -e '
  const [maj, min] = process.versions.node.split(".").map(Number)
  process.exit(maj > 20 || (maj === 20 && min >= 19) ? 0 : 1)
' || die "Node $NODE_VERSION is too old. This app needs Node 20.19 or newer."

cd "$APP"

# ---------------------------------------------------------------- dependencies
if [ "$CLEAN" -eq 1 ]; then
  say "Reinstalling dependencies..."
  rm -rf "$APP/node_modules"
fi
if [ ! -d node_modules ] || [ ! -x node_modules/.bin/electron-vite ] || [ package.json -nt node_modules/.package-lock.json ]; then
  say "Installing dependencies (first run takes a few minutes)..."
  npm install --no-audit --no-fund
fi

# ---------------------------------------------------------------- app name on macOS
# Run from the sources, the app is the Electron that came with the dependencies, and the Dock and the menu bar show the
# name in its bundle: "Electron". Give that bundle this app's name. (A packaged app already has its own name.)
APP_NAME="AgentLanes"
brand_electron() {
  [ "$(uname)" = "Darwin" ] || return 0
  local bundle="$APP/node_modules/electron/dist/Electron.app"
  local plist="$bundle/Contents/Info.plist"
  [ -f "$plist" ] || return 0
  [ "$(plutil -extract CFBundleName raw "$plist" 2>/dev/null)" = "$APP_NAME" ] && [ "$(plutil -extract CFBundleDisplayName raw "$plist" 2>/dev/null)" = "$APP_NAME" ] && return 0
  say "Naming the Electron host \"$APP_NAME\" (Dock and menu bar)..."
  plutil -replace CFBundleName -string "$APP_NAME" "$plist" || return 0
  plutil -replace CFBundleDisplayName -string "$APP_NAME" "$plist" || return 0
  # Let macOS read the new name instead of the one it remembers.
  /System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support/lsregister -f "$bundle" >/dev/null 2>&1 || true
  touch "$bundle"
}
brand_electron

# ---------------------------------------------------------------- dev mode
if [ "$MODE" = "dev" ]; then
  say "Starting in dev mode (Ctrl+C to stop)..."
  exec npm run dev
fi

# ---------------------------------------------------------------- build and start
if [ "$BUILD" -eq 1 ] || [ ! -f out/main/index.js ]; then
  say "Building..."
  npm run build --silent
fi

mkdir -p "$LOG_DIR"
say "Starting the client..."
nohup npx --no-install electron-vite preview >"$LOG" 2>&1 &
PID=$!
disown "$PID" 2>/dev/null || true

# Give it a moment, then make sure it did not die right away.
sleep 3
if ! kill -0 "$PID" 2>/dev/null; then
  echo "---- last log lines ----" >&2
  tail -n 20 "$LOG" >&2 || true
  die "The client exited right after starting. The full log is at $LOG"
fi

echo "Running (pid $PID). Log: $LOG"
echo "Stop it with: $ROOT/restart.sh stop"
