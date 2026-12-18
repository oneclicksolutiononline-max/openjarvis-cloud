# Installs the JARVIS agent to start silently at Windows sign-in (current user only,
# no administrator rights). Run from this folder:
#   powershell -ExecutionPolicy Bypass -File install.ps1 -Server https://YOUR-APP.vercel.app -Code 123456
param([Parameter(Mandatory=$true)][string]$Server, [Parameter(Mandatory=$true)][string]$Code, [string]$Bypass = "", [switch]$NoScreen)
$ErrorActionPreference = "Stop"
$node = (Get-Command node -ErrorAction SilentlyContinue)
if (-not $node) {
  Write-Host "Node.js runtime not found. Installing it once with winget (no restart needed)..." -ForegroundColor Cyan
  winget install --id OpenJS.NodeJS.LTS -e --silent --accept-source-agreements --accept-package-agreements
  $env:Path = [Environment]::GetEnvironmentVariable("Path", "Machine") + ";" + [Environment]::GetEnvironmentVariable("Path", "User")
  $node = (Get-Command node -ErrorAction SilentlyContinue)
  if (-not $node) { Write-Host "Could not install Node.js automatically. Install it from https://nodejs.org (LTS) and run this again." -ForegroundColor Yellow; exit 1 }
}
$major = [int]((& node -p "process.versions.node.split('.')[0]"))
if ($major -lt 22) { Write-Host "Node.js 22 or newer is required (found $major)." -ForegroundColor Yellow; exit 1 }
$target = Join-Path $env:LOCALAPPDATA "JARVIS\agent"
New-Item -ItemType Directory -Force -Path $target | Out-Null
Copy-Item -Force (Join-Path $PSScriptRoot "agent.mjs"), (Join-Path $PSScriptRoot "actions.mjs") $target
$pairArgs = @((Join-Path $target "agent.mjs"), "pair", $Server, $Code)
if ($Bypass) { $pairArgs += "--bypass=$Bypass" }
if ($NoScreen) { $pairArgs += "--screen=off" }
& node @pairArgs
if ($LASTEXITCODE -ne 0) { exit 1 }
# A tiny launcher keeps the console window hidden.
$vbs = Join-Path $target "start-hidden.vbs"
Set-Content -Path $vbs -Encoding ASCII -Value ('CreateObject("WScript.Shell").Run """' + $node.Source + '"" ""' + (Join-Path $target "agent.mjs") + '"" run", 0, False')
$action = New-ScheduledTaskAction -Execute "wscript.exe" -Argument ('"' + $vbs + '"')
$trigger = New-ScheduledTaskTrigger -AtLogOn -User $env:USERNAME
$settings = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -StartWhenAvailable -RestartCount 3 -RestartInterval (New-TimeSpan -Minutes 1) -ExecutionTimeLimit ([TimeSpan]::Zero)
Register-ScheduledTask -TaskName "JARVIS Agent" -Action $action -Trigger $trigger -Settings $settings -Force | Out-Null
Start-ScheduledTask -TaskName "JARVIS Agent"
Write-Host "JARVIS agent installed and running. It will start automatically at sign-in." -ForegroundColor Green
Write-Host "Emergency stop on this laptop:  node `"$target\agent.mjs`" stop"
Write-Host "Remove completely:              Unregister-ScheduledTask -TaskName 'JARVIS Agent' -Confirm:`$false"
