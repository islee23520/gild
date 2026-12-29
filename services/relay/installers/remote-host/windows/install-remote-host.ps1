param(
  [switch]$NoStart
)

$ErrorActionPreference = "Stop"
$ScriptDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$RelayDir = Resolve-Path (Join-Path $ScriptDir "..\..\..")
$DestDir = Join-Path $env:USERPROFILE ".local\share\gild-remote"

New-Item -ItemType Directory -Path $DestDir -Force | Out-Null
Copy-Item -Force (Join-Path $RelayDir "probes\remote_view_displays.py") $DestDir
Copy-Item -Force (Join-Path $RelayDir "probes\remote_view_input.py") $DestDir
Copy-Item -Force (Join-Path $RelayDir "probes\remote_view_probe.py") $DestDir
Copy-Item -Force (Join-Path $ScriptDir "gild-remote-tray.ps1") $DestDir

$TrayScript = Join-Path $DestDir "gild-remote-tray.ps1"
$Action = New-ScheduledTaskAction -Execute "powershell.exe" -Argument "-NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File `"$TrayScript`""
$Trigger = New-ScheduledTaskTrigger -AtLogOn -User $env:USERNAME
$Principal = New-ScheduledTaskPrincipal -UserId $env:USERNAME -LogonType Interactive -RunLevel Limited
$Settings = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -MultipleInstances IgnoreNew

Register-ScheduledTask -TaskName "GildRemoteHostTray" -Action $Action -Trigger $Trigger -Principal $Principal -Settings $Settings -Force | Out-Null

if (-not $NoStart) {
  Start-Process -FilePath "powershell.exe" -ArgumentList "-NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File `"$TrayScript`"" -WindowStyle Hidden
}

Write-Host "Installed Gild Remote Host Tray (Interactive Logon Session)."
Write-Host "Screen sharing remains OFF by default until you toggle it in the system tray."
