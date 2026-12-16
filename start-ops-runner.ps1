# Same launch policy as start-command-center.ps1. Vasco may use:
# powershell -ExecutionPolicy Bypass -File C:\Users\vasco\vasco-command-center\start-ops-runner.ps1
# No persistent execution-policy changes or secrets.
param([switch]$Foreground)
$ErrorActionPreference = 'Stop'
$AppRoot = $PSScriptRoot
$env:VASCO_PYTHON = 'C:\Users\vasco\AppData\Local\Programs\Python\Python312\python.exe'
$env:VASCO_OS_ROOT = 'C:\Users\vasco\vasco-os'
Remove-Item Env:DATABASE_PATH -ErrorAction SilentlyContinue
Remove-Item Env:VASCO_OPS_DATABASE_PATH -ErrorAction SilentlyContinue

$existing = Get-CimInstance Win32_Process -Filter "Name = 'node.exe'" |
    Where-Object { $_.CommandLine -match 'dist-server[\\/]server[\\/]runner[\\/]index\.js' }
if ($existing) { throw 'An ops runner process is already running.' }
$entry = Join-Path $AppRoot 'dist-server\server\runner\index.js'
if (-not (Test-Path -LiteralPath $entry -PathType Leaf)) { throw 'Compiled runner missing. Ask Claude to build the server first.' }
if (-not (Test-Path -LiteralPath $env:VASCO_PYTHON -PathType Leaf)) { throw 'VASCO_PYTHON does not exist.' }
$logDir = Join-Path $AppRoot 'logs'
New-Item -ItemType Directory -Force -Path $logDir | Out-Null
$log = Join-Path $logDir 'ops-runner.log'
if ($Foreground) {
    Push-Location $AppRoot
    try { & node $entry *>> $log; $runnerExit = $LASTEXITCODE } finally { Pop-Location }
    exit $runnerExit
}
# Wait so Task Scheduler observes failures and can apply its restart policy.
$proc = Start-Process -FilePath 'cmd.exe' -WorkingDirectory $AppRoot -WindowStyle Hidden -PassThru -Wait `
    -ArgumentList '/d', '/s', '/c', "`"node `"$entry`" >> `"$log`" 2>&1`""
exit $proc.ExitCode
