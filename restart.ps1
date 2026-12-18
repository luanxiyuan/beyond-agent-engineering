<#
.SYNOPSIS
  Restart AgentLanes on Windows: stop any running instance, make sure the dependencies are in place, build, and start it
  in the background. The same as restart.sh does on a Mac.

.DESCRIPTION
  .\restart.ps1               build and start (production build, in the background, log in app\.logs\client.log)
  .\restart.ps1 dev           start in dev mode with hot reload (stays in the window, Ctrl+C stops it)
  .\restart.ps1 stop          just stop a running instance
  .\restart.ps1 -NoBuild      start the last build without building again
  .\restart.ps1 -Clean        reinstall the dependencies first (use after switching Node versions)

  If PowerShell refuses to run the script, start it with:
    powershell -ExecutionPolicy Bypass -File .\restart.ps1
#>
param(
  [Parameter(Position = 0)]
  [ValidateSet('prod', 'dev', 'stop')]
  [string]$Mode = 'prod',
  [switch]$NoBuild,
  [switch]$Clean
)

$ErrorActionPreference = 'Stop'

function Say($text) { Write-Host $text -ForegroundColor Cyan }
function Fail($text) { Write-Host "Error: $text" -ForegroundColor Red; exit 1 }
# A program that fails does not stop a PowerShell script by itself, so every call is checked.
function Run($label, [scriptblock]$command) {
  & $command
  if ($LASTEXITCODE -ne 0) { Fail "$label failed (exit code $LASTEXITCODE). See the output above." }
}

if ($env:OS -ne 'Windows_NT') { Fail 'This script is for Windows. On a Mac or Linux use ./restart.sh.' }

$root = Split-Path -Parent $MyInvocation.MyCommand.Path
$app = Join-Path $root 'app'
$logDir = Join-Path $app '.logs'
$log = Join-Path $logDir 'client.log'

# ---------------------------------------------------------------- stop a running instance
# The patterns are this project's own paths, so other Electron apps (VS Code, Slack...) are never touched.
function Get-Instances {
  $patterns = @(
    (Join-Path $app 'node_modules\electron\dist'),
    (Join-Path $app 'node_modules\electron-vite'),
    (Join-Path $app 'node_modules\.bin\electron-vite'),
    (Join-Path $app 'release\win-unpacked\AgentLanes.exe')
  )
  Get-CimInstance Win32_Process | Where-Object {
    $p = $_
    if ($p.ProcessId -eq $PID) { return $false }
    $text = "$($p.CommandLine) $($p.ExecutablePath)"
    foreach ($pattern in $patterns) { if ($text -like "*$pattern*") { return $true } }
    return $false
  }
}

function Stop-Running {
  $found = @(Get-Instances)
  if ($found.Count -eq 0) { Write-Host 'No running instance.'; return }
  Say 'Stopping the running instance...'
  foreach ($p in $found) { & taskkill /PID $p.ProcessId /T /F *> $null }
  for ($i = 0; $i -lt 50; $i++) {
    if (@(Get-Instances).Count -eq 0) { Write-Host 'Stopped.'; return }
    Start-Sleep -Milliseconds 100
  }
  Write-Host 'Some processes are still running; try again in a moment.' -ForegroundColor Yellow
}

Stop-Running
if ($Mode -eq 'stop') { exit 0 }

# ---------------------------------------------------------------- toolchain
if (-not (Get-Command node -ErrorAction SilentlyContinue)) { Fail 'Node.js was not found. Install Node 20.19 or newer from https://nodejs.org, then open a new PowerShell window.' }
if (-not (Get-Command git -ErrorAction SilentlyContinue)) { Fail 'git was not found. Install Git for Windows (https://git-scm.com); the client needs it to work with your repos.' }
$nodeVersion = [version](node -p 'process.versions.node')
if ($nodeVersion -lt [version]'20.19') { Fail "Node $nodeVersion is too old. This app needs Node 20.19 or newer." }

Set-Location $app

# ---------------------------------------------------------------- dependencies
if ($Clean) {
  Say 'Reinstalling dependencies...'
  if (Test-Path 'node_modules') { Remove-Item -Recurse -Force 'node_modules' }
}
$stamp = Join-Path $app 'node_modules\.package-lock.json'
$viteBin = Join-Path $app 'node_modules\.bin\electron-vite.cmd'
if (-not (Test-Path 'node_modules') -or -not (Test-Path $viteBin) -or -not (Test-Path $stamp) -or ((Get-Item 'package.json').LastWriteTime -gt (Get-Item $stamp).LastWriteTime)) {
  Say 'Installing dependencies (first run takes a few minutes)...'
  Run 'npm install' { npm install --no-audit --no-fund }
}

# ---------------------------------------------------------------- dev mode
if ($Mode -eq 'dev') {
  Say 'Starting in dev mode (Ctrl+C to stop)...'
  npm run dev
  exit $LASTEXITCODE
}

# ---------------------------------------------------------------- build and start
if (-not $NoBuild -or -not (Test-Path 'out\main\index.js')) {
  Say 'Building...'
  Run 'The build' { npm run build --silent }
}

New-Item -ItemType Directory -Force -Path $logDir | Out-Null
Say 'Starting the client...'
# cmd.exe does the redirect, so that one file gets both the output and the errors.
$proc = Start-Process -FilePath 'cmd.exe' -ArgumentList '/c', "npx --no-install electron-vite preview > `"$log`" 2>&1" -WorkingDirectory $app -WindowStyle Hidden -PassThru

# Give it a moment, then make sure it did not die right away.
Start-Sleep -Seconds 3
if ($proc.HasExited) {
  Write-Host '---- last log lines ----' -ForegroundColor Red
  if (Test-Path $log) { Get-Content $log -Tail 20 }
  Fail "The client exited right after starting. The full log is at $log"
}

Write-Host "Running (pid $($proc.Id)). Log: $log"
Write-Host "Stop it with: $root\restart.ps1 stop"
