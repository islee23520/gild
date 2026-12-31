param(
  [switch]$NoStart
)

$ErrorActionPreference = "Stop"
$ScriptDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$RelayDir = Resolve-Path (Join-Path $ScriptDir "..\..\..")
$DestDir = Join-Path $env:USERPROFILE ".local\share\gild-remote"

New-Item -ItemType Directory -Path $DestDir -Force | Out-Null
Copy-Item -Force (Join-Path $RelayDir "probes\remote_view_consent.py") $DestDir
Copy-Item -Force (Join-Path $RelayDir "probes\remote_view_displays.py") $DestDir
Copy-Item -Force (Join-Path $RelayDir "probes\remote_view_input.py") $DestDir
Copy-Item -Force (Join-Path $RelayDir "probes\remote_view_probe.py") $DestDir
Copy-Item -Force (Join-Path $RelayDir "probes\rv_ime.py") $DestDir
Copy-Item -Force (Join-Path $RelayDir "probes\rv_input.py") $DestDir
Copy-Item -Force (Join-Path $RelayDir "probes\rv_win_display.py") $DestDir
Copy-Item -Force (Join-Path $RelayDir "probes\rv_display_fit.py") $DestDir
Copy-Item -Force (Join-Path $ScriptDir "gild-remote-tray.ps1") $DestDir

$IconSrc = Join-Path $ScriptDir "..\assets\gild-remote-host.ico"
if (Test-Path $IconSrc) {
  Copy-Item -Force $IconSrc (Join-Path $DestDir "gild-remote-host.ico")
}

$TrayScript = Join-Path $DestDir "gild-remote-tray.ps1"
$Action = New-ScheduledTaskAction -Execute "powershell.exe" -Argument "-NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File `"$TrayScript`""
$Trigger = New-ScheduledTaskTrigger -AtLogOn -User $env:USERNAME
$Principal = New-ScheduledTaskPrincipal -UserId $env:USERNAME -LogonType Interactive -RunLevel Limited
$Settings = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -MultipleInstances IgnoreNew

Register-ScheduledTask -TaskName "GildRemoteHostTray" -Action $Action -Trigger $Trigger -Principal $Principal -Settings $Settings -Force | Out-Null

# Replace any previously running tray instance so updated icon/logic loads immediately
Get-CimInstance Win32_Process -Filter "Name = 'powershell.exe'" -ErrorAction SilentlyContinue |
  Where-Object { $_.CommandLine -like "*gild-remote-tray.ps1*" } |
  ForEach-Object { try { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue } catch {} }

if (-not $NoStart) {
  try {
    Start-ScheduledTask -TaskName "GildRemoteHostTray" -ErrorAction Stop
  } catch {
    Start-Process -FilePath "powershell.exe" -ArgumentList "-NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File `"$TrayScript`"" -WindowStyle Hidden
  }
}

Write-Host "Installed Gild Remote Host Tray (Interactive Logon Session)."
Write-Host "Icon & consent tray active in Windows notification area."
