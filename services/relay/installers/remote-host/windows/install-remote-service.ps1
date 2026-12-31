#Requires -Version 5.1
<#
.SYNOPSIS
  Installs GildRemoteHostService (NT AUTHORITY\SYSTEM) so Windows keeps an active
  console desktop session automatically without requiring an open RDP connection.
#>
param(
  [switch]$AttachOnly,
  [switch]$SkipElevation
)

$ErrorActionPreference = 'Stop'
$SvcDir = Join-Path $env:ProgramData 'GildRemoteHost'
$AttachScript = Join-Path $SvcDir 'attach-console.ps1'
$TaskName = 'GildRemoteHostService'

function Test-IsAdmin {
  $id = [Security.Principal.WindowsIdentity]::GetCurrent()
  return (New-Object Security.Principal.WindowsPrincipal($id)).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)
}

function Invoke-ConsoleAttach {
  $lines = (& quser 2>$null) -split "`r?`n"
  $attached = @()
  foreach ($line in $lines) {
    if ($line -match '^\s*>?\S+\s+(?:\S+\s+)?(\d+)\s+(?:Disc|디스크|Disconnected)\b') {
      $sid = $Matches[1]
      & "$env:SystemRoot\System32\tscon.exe" $sid /dest:console 2>$null
      if ($LASTEXITCODE -eq 0) { $attached += $sid }
    }
  }
  return $attached
}

if ($AttachOnly) {
  $ids = Invoke-ConsoleAttach
  Write-Output ("ATTACHED=" + ($ids -join ','))
  exit 0
}

if (-not (Test-IsAdmin)) {
  if ($SkipElevation) {
    Write-Error 'Administrator privileges are required once to register GildRemoteHostService.'
    exit 5
  }
  $argList = @('-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', "`"$PSCommandPath`"")
  Start-Process -FilePath 'powershell.exe' -Verb RunAs -ArgumentList $argList -Wait
  exit $LASTEXITCODE
}

New-Item -ItemType Directory -Path $SvcDir -Force | Out-Null
@'
$ErrorActionPreference = 'SilentlyContinue'
$lines = (& quser 2>$null) -split "`r?`n"
foreach ($line in $lines) {
  if ($line -match '^\s*>?\S+\s+(?:\S+\s+)?(\d+)\s+(?:Disc|디스크|Disconnected)\b') {
    & "$env:SystemRoot\System32\tscon.exe" $Matches[1] /dest:console 2>$null
  }
}
'@ | Set-Content -Path $AttachScript -Encoding UTF8

# Register SYSTEM Scheduled Task with Startup + Session-Disconnect Event triggers (ID 24 & 40)
$xml = @"
<?xml version="1.0" encoding="UTF-16"?>
<Task version="1.4" xmlns="http://schemas.microsoft.com/windows/2004/02/mit/task">
  <RegistrationInfo><Description>Gild Remote Host Console Keep-Alive Service (no RDP required)</Description></RegistrationInfo>
  <Triggers>
    <BootTrigger><Enabled>true</Enabled></BootTrigger>
    <EventTrigger>
      <Enabled>true</Enabled>
      <Subscription>&lt;QueryList&gt;&lt;Query Id="0" Path="Microsoft-Windows-TerminalServices-LocalSessionManager/Operational"&gt;&lt;Select Path="Microsoft-Windows-TerminalServices-LocalSessionManager/Operational"&gt;*[System[(EventID=24 or EventID=40)]]&lt;/Select&gt;&lt;/Query&gt;&lt;/QueryList&gt;</Subscription>
    </EventTrigger>
    <SessionStateChangeTrigger>
      <Enabled>true</Enabled>
      <StateChange>RemoteDisconnect</StateChange>
    </SessionStateChangeTrigger>
  </Triggers>
  <Principals>
    <Principal id="Author">
      <UserId>S-1-5-18</UserId>
      <RunLevel>HighestAvailable</RunLevel>
    </Principal>
  </Principals>
  <Settings>
    <MultipleInstancesPolicy>IgnoreNew</MultipleInstancesPolicy>
    <DisallowStartIfOnBatteries>false</DisallowStartIfOnBatteries>
    <StopIfGoingOnBatteries>false</StopIfGoingOnBatteries>
    <ExecutionTimeLimit>PT2M</ExecutionTimeLimit>
    <AllowHardTerminate>true</AllowHardTerminate>
    <StartWhenAvailable>true</StartWhenAvailable>
    <Enabled>true</Enabled>
    <Hidden>true</Hidden>
  </Settings>
  <Actions Context="Author">
    <Exec>
      <Command>powershell.exe</Command>
      <Arguments>-NoProfile -WindowStyle Hidden -ExecutionPolicy Bypass -File "$AttachScript"</Arguments>
    </Exec>
  </Actions>
</Task>
"@

$xmlPath = Join-Path $SvcDir 'task.xml'
[System.IO.File]::WriteAllText($xmlPath, $xml, [System.Text.Encoding]::Unicode)
& schtasks.exe /Create /TN $TaskName /XML $xmlPath /F | Out-Null

# Allow Gild Remote View direct H.264 stream through Windows Firewall for node.exe
$nodePath = (Get-Command node -ErrorAction SilentlyContinue | Select-Object -First 1 -ExpandProperty Source)
if ($nodePath -and (Test-Path $nodePath)) {
  if (-not (Get-NetFirewallRule -DisplayName 'Gild Remote View Direct Stream' -ErrorAction SilentlyContinue)) {
    New-NetFirewallRule -DisplayName 'Gild Remote View Direct Stream' -Direction Inbound -Program $nodePath -Action Allow -Profile Any -Protocol TCP | Out-Null
  }
}

# Run immediately so any currently disconnected session attaches to console right now
Invoke-ConsoleAttach | Out-Null
& schtasks.exe /Run /TN $TaskName | Out-Null
Write-Output 'GILD_REMOTE_SERVICE_INSTALLED=1'
