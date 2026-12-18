#!/usr/bin/env bash
# Build AgentLanes for macOS and produce the installer image (.dmg). Run it on a Mac.
#
#   ./package-mac.sh                 build for this Mac's chip (Apple silicon or Intel)
#   ./package-mac.sh --arch arm64    Apple silicon
#   ./package-mac.sh --arch x64      Intel
#   ./package-mac.sh --arch universal   one image that runs on both
#   ./package-mac.sh --test          run the unit tests and the type check first
#   ./package-mac.sh --skip-install  do not run npm install
#
# The result is in app/release/ (AgentLanes-<version>-<arch>.dmg). The app is not signed or notarized: on another Mac,
# open it the first time with a right click > Open.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
APP="$ROOT/app"

ARCH=""
TEST=0
INSTALL=1
while [ $# -gt 0 ]; do
  case "$1" in
    --arch) ARCH="${2:-}"; shift 2 || { echo "--arch needs a value: arm64, x64 or universal" >&2; exit 2; } ;;
    --test) TEST=1; shift ;;
    --skip-install) INSTALL=0; shift ;;
    -h|--help) sed -n '2,12p' "$0" | sed 's/^# \{0,1\}//'; exit 0 ;;
    *) echo "Unknown option: $1 (try --help)" >&2; exit 2 ;;
  esac
done

say() { printf '\033[1m%s\033[0m\n' "$*"; }
die() { printf '\033[31mError:\033[0m %s\n' "$*" >&2; exit 1; }

[ "$(uname)" = "Darwin" ] || die "A .dmg can only be built on macOS. On Windows use package-win.ps1."
case "$ARCH" in ""|arm64|x64|universal) ;; *) die "Unknown --arch \"$ARCH\". Use arm64, x64 or universal." ;; esac

if ! command -v node >/dev/null 2>&1; then
  # shellcheck disable=SC1091
  [ -s "${NVM_DIR:-$HOME/.nvm}/nvm.sh" ] && . "${NVM_DIR:-$HOME/.nvm}/nvm.sh" >/dev/null 2>&1 || true
fi
command -v node >/dev/null 2>&1 || die "Node.js was not found. Install Node 20.19 or newer, then run this script again."
node -e '
  const [maj, min] = process.versions.node.split(".").map(Number)
  process.exit(maj > 20 || (maj === 20 && min >= 19) ? 0 : 1)
' || die "Node $(node -p 'process.versions.node') is too old. This app needs Node 20.19 or newer."

cd "$APP"

if [ "$INSTALL" -eq 1 ] && { [ ! -d node_modules ] || [ package.json -nt node_modules/.package-lock.json ]; }; then
  say "Installing dependencies..."
  npm install --no-audit --no-fund
fi

if [ "$TEST" -eq 1 ]; then
  say "Checking types and running the tests..."
  npm run typecheck --silent
  npm test --silent
fi

say "Building the app and the .dmg${ARCH:+ ($ARCH)}..."
rm -f release/*.dmg release/*.dmg.blockmap
npm run build --silent
if [ -n "$ARCH" ]; then
  npx --no-install electron-builder --mac dmg "--$ARCH"
else
  npx --no-install electron-builder --mac dmg
fi

echo
DMGS=$(ls -1 release/*.dmg 2>/dev/null || true)
[ -n "$DMGS" ] || die "The build finished but no .dmg was produced. See the output above."
say "Done:"
while IFS= read -r f; do printf '  %s/%s  (%s)\n' "$APP" "$f" "$(du -h "$f" | cut -f1)"; done <<<"$DMGS"
