# Gild One-Shot Installer for Windows PowerShell
# Usage: irm {{RELAY_URL}}/install.ps1 | iex
param(
  [string]$RelayUrl = "{{RELAY_URL}}",
  [string]$PairCode = "",
  [switch]$SkipDesktop,
  [switch]$NoLogin,
  [switch]$RegisterTask
)

$ErrorActionPreference = "Stop"

function Write-Gild($Msg) { Write-Host "[gild] $Msg" -ForegroundColor Green }
function Write-GildWarn($Msg) { Write-Host "[gild] $Msg" -ForegroundColor Yellow }

if (-not (Get-Command node -ErrorAction SilentlyContinue)) {
  throw "[gild] Node.js 20+ is required. Install from https://nodejs.org and re-run."
}

$NodeMajor = [int]((node -p "process.versions.node.split('.')[0]").Trim())
if ($NodeMajor -lt 20) {
  throw "[gild] Node.js 20+ is required (found $(node -v))."
}

$InstallDir = Join-Path $env:LOCALAPPDATA "gild-host"
$BinDir = Join-Path $env:USERPROFILE ".local\bin"
New-Item -ItemType Directory -Force -Path $InstallDir, $BinDir | Out-Null

$TmpTgz = Join-Path $env:TEMP ("gild-host-" + [Guid]::NewGuid().ToString("N") + ".tgz")
try {
  Write-Gild "Downloading Gild host bundle from $RelayUrl..."
  Invoke-WebRequest -UseBasicParsing -Uri ($RelayUrl.TrimEnd('/') + "/download/gild-host.tgz") -OutFile $TmpTgz
  tar -xzf $TmpTgz -C $InstallDir
} finally {
  if (Test-Path $TmpTgz) { Remove-Item -Force $TmpTgz }
}

$CmdPath = Join-Path $BinDir "gild-host.cmd"
@"
@echo off
if "%GILD_RELAY_URL%"=="" set GILD_RELAY_URL=$RelayUrl
node "$InstallDir\host\gild-host.mjs" %*
"@ | Set-Content -Encoding ASCII -Path $CmdPath

$UserPath = [Environment]::GetEnvironmentVariable("Path", "User")
if (-not ($UserPath -split ';' | Where-Object { $_ -eq $BinDir })) {
  [Environment]::SetEnvironmentVariable("Path", ($UserPath.TrimEnd(';') + ";" + $BinDir), "User")
  $env:Path = "$env:Path;$BinDir"
  Write-Gild "Added $BinDir to User PATH."
}

$HerdrDir = Join-Path $env:APPDATA "herdr-app"
if (-not $SkipDesktop -and (Test-Path $HerdrDir) -and (Get-Command git -ErrorAction SilentlyContinue) -and (Get-Command python -ErrorAction SilentlyContinue)) {
  $LayoutDir = Join-Path $env:LOCALAPPDATA "gild"
  if (Test-Path (Join-Path $LayoutDir ".git")) {
    git -C $LayoutDir pull --ff-only | Out-Null
  } else {
    git clone --depth 1 "{{LAYOUT_REPO}}" $LayoutDir | Out-Null
  }
  $DesktopDir = if (Test-Path (Join-Path $LayoutDir "apps\desktop\install.py")) { Join-Path $LayoutDir "apps\desktop" } else { $LayoutDir }
  $InstallPy = Join-Path $DesktopDir "install.py"
  if (Test-Path $InstallPy) {
    python -B $InstallPy | Out-Null
    @{ relayUrl = $RelayUrl; repoDir = $DesktopDir; autoApply = $true } | ConvertTo-Json -Compress | Set-Content -Encoding UTF8 -Path (Join-Path $HerdrDir "chat-layout-update.json")
    Write-Gild "Updated Gild desktop chat-layout mod (auto-update enabled)."
  }
}

if ($RegisterTask) {
  $NodeExe = (Get-Command node).Source
  $Action = New-ScheduledTaskAction -Execute $NodeExe -Argument "`"$InstallDir\host\gild-host.mjs`" start --relay `"$RelayUrl`""
  $Trigger = New-ScheduledTaskTrigger -AtLogOn
  Register-ScheduledTask -TaskName "GildHostConnector" -Action $Action -Trigger $Trigger -Force | Out-Null
  Write-Gild "Registered Scheduled Task: GildHostConnector"
}

Write-Gild "Installed gild-host -> $CmdPath"
& $CmdPath doctor --relay $RelayUrl

if (-not $NoLogin) {
  if ($PairCode) {
    & $CmdPath start --relay $RelayUrl --pair $PairCode
  } else {
    Write-Gild "Run: gild-host login --relay $RelayUrl"
    Write-Gild "Then: gild-host start --relay $RelayUrl"
  }
}
