<#
.SYNOPSIS
  Build AgentLanes for Windows and produce the installer (.exe). Run it on a Windows PC, in PowerShell.

.DESCRIPTION
  .\package-win.ps1                 build the installer for 64-bit Windows
  .\package-win.ps1 -Test           run the type check and the unit tests first
  .\package-win.ps1 -SkipInstall    do not run npm install

  The result is in app\release\ (AgentLanes-Setup-<version>-x64.exe). The installer is not signed, so Windows
  SmartScreen shows a warning the first time: choose "More info" > "Run anyway".

  If the build stops with "Cannot create symbolic link", turn on Developer Mode (Settings > System > For developers)
  or start PowerShell as administrator, then run the script again.

  If PowerShell refuses to run the script, start it with:
    powershell -ExecutionPolicy Bypass -File .\package-win.ps1
#>
param(
  [switch]$Test,
  [switch]$SkipInstall
)

$ErrorActionPreference = 'Stop'

function Say($text) { Write-Host $text -ForegroundColor Cyan }
function Fail($text) { Write-Host "Error: $text" -ForegroundColor Red; exit 1 }
# A program that fails does not stop a PowerShell script by itself, so every call is checked.
function Run($label, [scriptblock]$command) {
  & $command
  if ($LASTEXITCODE -ne 0) { Fail "$label failed (exit code $LASTEXITCODE). See the output above." }
}

if ($env:OS -ne 'Windows_NT') { Fail 'This script is for Windows. On a Mac use ./package-mac.sh.' }

$root = Split-Path -Parent $MyInvocation.MyCommand.Path
$app = Join-Path $root 'app'

if (-not (Get-Command node -ErrorAction SilentlyContinue)) { Fail 'Node.js was not found. Install Node 20.19 or newer from https://nodejs.org, then open a new PowerShell window.' }
$nodeVersion = [version](node -p 'process.versions.node')
if ($nodeVersion -lt [version]'20.19') { Fail "Node $nodeVersion is too old. This app needs Node 20.19 or newer." }
if (-not (Get-Command git -ErrorAction SilentlyContinue)) { Write-Host 'Note: git was not found. Building works without it, but AgentLanes needs Git for Windows to run.' -ForegroundColor Yellow }

Set-Location $app

$stamp = Join-Path $app 'node_modules\.package-lock.json'
if (-not $SkipInstall) {
  if (-not (Test-Path 'node_modules') -or -not (Test-Path $stamp) -or ((Get-Item 'package.json').LastWriteTime -gt (Get-Item $stamp).LastWriteTime)) {
    Say 'Installing dependencies...'
    Run 'npm install' { npm install --no-audit --no-fund }
  }
}

if ($Test) {
  Say 'Checking types and running the tests...'
  Run 'The type check' { npm run typecheck --silent }
  Run 'The tests' { npm test --silent }
}

Say 'Building the app and the installer (.exe)...'
Get-ChildItem -Path 'release' -Filter '*-Setup-*.exe*' -ErrorAction SilentlyContinue | Remove-Item -Force
Run 'The build' { npm run build --silent }
Run 'electron-builder' { npx --no-install electron-builder --win nsis --x64 }

$exe = Get-ChildItem -Path 'release' -Filter '*-Setup-*.exe' -ErrorAction SilentlyContinue
if (-not $exe) { Fail 'The build finished but no installer was produced. See the output above.' }
Write-Host ''
Say 'Done:'
foreach ($f in $exe) { '  {0}  ({1:N1} MB)' -f $f.FullName, ($f.Length / 1MB) }
