<#
  Relay Hub — Windows always-on installer.
  Run from an elevated PowerShell in this folder:
      powershell -ExecutionPolicy Bypass -File deploy\install-windows.ps1
  Optional: -PublicUrl https://relay.example.com
  Requires Node.js 22.14+ on PATH (https://nodejs.org).

  What it does:
    * creates relayhub.config.json (port 8787, host 127.0.0.1, data in .\data) if missing
    * creates .env with a generated RELAYHUB_ADMIN_TOKEN if missing
    * registers a Scheduled Task "RelayHub" that starts the hub at boot as SYSTEM,
      restarts it on failure, never stops on battery
    * starts it now and waits for /healthz
#>
param(
  [string]$PublicUrl = ''
)
$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
$node = (Get-Command node -ErrorAction SilentlyContinue).Source
if (-not $node) { throw 'Node.js is not on PATH. Install Node 22.14+ from https://nodejs.org and reopen this shell.' }
$ver = & $node -p "process.versions.node.split('.')[0]"
if ([int]$ver -lt 22) { throw "Node 22.14+ is required; found $(& $node --version)." }

$cfg = Join-Path $root 'relayhub.config.json'
$envFile = Join-Path $root '.env'
$data = Join-Path $root 'data'
New-Item -ItemType Directory -Force -Path $data | Out-Null

if (-not (Test-Path $cfg)) {
  & $node (Join-Path $root 'bin\relayhub.js') init --config $cfg --dir $data --port 8787 --host 127.0.0.1 | Out-Null
}
if ($PublicUrl) {
  $json = Get-Content $cfg -Raw | ConvertFrom-Json
  $json.publicUrl = $PublicUrl
  $json | ConvertTo-Json -Depth 5 | Set-Content $cfg -Encoding UTF8
}
if (-not (Test-Path $envFile)) {
  $token = & $node -e "console.log(require('crypto').randomBytes(32).toString('base64url'))"
  "RELAYHUB_ADMIN_TOKEN=$token`nRELAYHUB_CONFIG=$cfg" | Set-Content $envFile -Encoding UTF8
}
$token = ((Get-Content $envFile | Where-Object { $_ -match '^RELAYHUB_ADMIN_TOKEN=' }) -split '=',2)[1]

# Serve wrapper: sets the admin token then runs the hub (SYSTEM tasks need env set in the command).
$wrapper = Join-Path $root 'deploy\serve-relayhub.cmd'
@(
  '@echo off',
  'set RELAYHUB_CONFIG=' + $cfg,
  'set RELAYHUB_ADMIN_TOKEN=' + $token,
  'cd /d "' + $root + '"',
  '"' + $node + '" bin\relayhub.js serve --config "' + $cfg + '"'
) | Set-Content $wrapper -Encoding ASCII

# Stop a previous instance, if any.
Get-CimInstance Win32_Process -Filter "Name='node.exe'" | Where-Object { $_.CommandLine -match 'relayhub\.js serve' } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }
Start-Sleep -Milliseconds 400

$action = New-ScheduledTaskAction -Execute 'cmd.exe' -Argument '/c "' + $wrapper + '"'
$trigger = New-ScheduledTaskTrigger -AtStartup
$settings = New-ScheduledTaskSettingsSet -RestartCount 999 -RestartInterval (New-TimeSpan -Minutes 1) `
  -ExecutionTimeLimit ([TimeSpan]::Zero) -MultipleInstances IgnoreNew -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries `
  -StartWhenAvailable
Register-ScheduledTask -TaskName 'RelayHub' -Action $action -Trigger $trigger -Settings $settings -User 'SYSTEM' -RunLevel Highest -Force | Out-Null
Start-ScheduledTask -TaskName 'RelayHub'

$ok = $false
for ($i = 0; $i -lt 20; $i++) {
  Start-Sleep -Milliseconds 500
  try { $h = Invoke-RestMethod 'http://127.0.0.1:8787/healthz' -TimeoutSec 2; if ($h.ok) { $ok = $true; break } } catch {}
}
if (-not $ok) { throw 'Relay Hub did not answer on http://127.0.0.1:8787/healthz. Check the task: Get-ScheduledTaskInfo RelayHub' }
Write-Host ''
Write-Host 'Relay Hub is running as Scheduled Task "RelayHub".'
Write-Host '  Brochure : http://127.0.0.1:8787/brochure'
Write-Host '  Enroll   : http://127.0.0.1:8787/join'
Write-Host '  Dashboard: http://127.0.0.1:8787/dashboard'
Write-Host '  Admin token is in .env next to this folder (keep it private).'
