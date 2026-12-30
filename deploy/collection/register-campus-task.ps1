<#
.SYNOPSIS
Register a daily Windows Scheduled Task for the four university employment-site collectors.

.NOTES
The task runs `server/collection/cli.js campus` from the repository root so that
config/collection.json and .env resolve correctly. The database must already be
reachable through DATABASE_URL in .env.
#>
[CmdletBinding(SupportsShouldProcess = $true)]
param(
  [string]$TaskName = 'CampusEmploymentCollection',
  [string]$Time = '08:30',
  [string]$NodePath,
  [switch]$Unregister
)

$ErrorActionPreference = 'Stop'
$root = (Resolve-Path (Join-Path $PSScriptRoot '..\..')).Path

if ($Unregister) {
  $existing = Get-ScheduledTask -TaskName $TaskName -ErrorAction SilentlyContinue
  if ($null -eq $existing) {
    Write-Host "Scheduled task '$TaskName' does not exist."
    exit 0
  }
  if ($PSCmdlet.ShouldProcess($TaskName, 'Unregister scheduled task')) {
    Unregister-ScheduledTask -TaskName $TaskName -Confirm:$false
    Write-Host "Removed scheduled task '$TaskName'."
  }
  exit 0
}

if (-not (Test-Path (Join-Path $root '.env'))) {
  throw ".env not found at $root. Copy .env.example and set DATABASE_URL before registering the task."
}
$envText = Get-Content (Join-Path $root '.env') -Raw -Encoding UTF8
if ($envText -notmatch '(?m)^\s*DATABASE_URL\s*=\s*\S+') {
  throw 'DATABASE_URL is missing from .env; the scheduled task would fail every day.'
}
if (-not $NodePath) {
  $nodeCommand = Get-Command node -ErrorAction SilentlyContinue
  if ($null -eq $nodeCommand) { throw 'node was not found on PATH. Pass -NodePath with the full node.exe path.' }
  $NodePath = $nodeCommand.Source
}
if (-not (Test-Path $NodePath)) { throw "node.exe not found: $NodePath" }
try {
  [void][datetime]::ParseExact($Time, 'HH:mm', [System.Globalization.CultureInfo]::InvariantCulture)
} catch {
  throw 'Time must use 24-hour HH:mm format, for example 08:30.'
}
if (-not (Test-Path (Join-Path $root 'server\collection\cli.js'))) {
  throw "Collection CLI not found under $root"
}

$action = New-ScheduledTaskAction -Execute $NodePath `
  -Argument '--env-file-if-exists=.env server/collection/cli.js campus' `
  -WorkingDirectory $root
$trigger = New-ScheduledTaskTrigger -Daily -At $Time
$settings = New-ScheduledTaskSettingsSet -StartWhenAvailable -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries
$principal = New-ScheduledTaskPrincipal -UserId "$env:USERDOMAIN\$env:USERNAME" -LogonType Interactive -RunLevel Limited

if ($PSCmdlet.ShouldProcess($TaskName, "Register daily campus collection at $Time")) {
  Register-ScheduledTask -TaskName $TaskName -Action $action -Trigger $trigger -Settings $settings `
    -Principal $principal -Description 'Collect public university employment-site announcements for the configured 30-day window.' | Out-Null
  Write-Host "Registered '$TaskName' daily at $Time."
  Write-Host "Run it now with: Start-ScheduledTask -TaskName '$TaskName'"
  Write-Host 'The task runs only while this Windows user is logged on. PostgreSQL must be reachable from .env.'
}
