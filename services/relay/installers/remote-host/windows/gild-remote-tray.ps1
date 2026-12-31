param(
  [string]$ConsentPath = (Join-Path $env:USERPROFILE ".config\gild-remote\consent.json")
)

Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName System.Drawing
Add-Type -TypeDefinition @"
using System;
using System.Runtime.InteropServices;
public static class GildTrayNative {
  [DllImport("user32.dll", SetLastError = true)]
  public static extern bool DestroyIcon(IntPtr hIcon);
}
"@

$createdNew = $false
$mutex = New-Object System.Threading.Mutex($true, "Local\GildRemoteHostTray", [ref]$createdNew)
if (-not $createdNew) {
  exit 0
}

function Read-Consent {
  if (Test-Path $ConsentPath) {
    try { return (Get-Content -Raw -Encoding UTF8 $ConsentPath | ConvertFrom-Json) } catch {}
  }
  return [pscustomobject]@{
    version = 1
    screenShareEnabled = $false
    remoteControlEnabled = $false
    notifyOnConnect = $true
    hostAppInstalled = $true
    hostAppKind = "windows-tray-session"
    pausedUntilMs = [int64]0
    pauseReason = ""
    updatedAt = [int64]0
  }
}

function Save-Consent($obj) {
  $dir = Split-Path -Parent $ConsentPath
  if (-not (Test-Path $dir)) { New-Item -ItemType Directory -Path $dir -Force | Out-Null }
  $obj.version = 1
  $obj.hostAppInstalled = $true
  $obj.hostAppKind = "windows-tray-session"
  $obj.updatedAt = [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()
  $tmp = "$ConsentPath.tmp"
  [System.IO.File]::WriteAllText($tmp, ($obj | ConvertTo-Json -Depth 4), (New-Object System.Text.UTF8Encoding $false))
  Move-Item -Force -Path $tmp -Destination $ConsentPath
}

$scriptDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$iconCandidates = @(
  (Join-Path $scriptDir "gild-remote-host.ico"),
  (Join-Path $scriptDir "..\assets\gild-remote-host.ico")
)
$baseIconPath = $iconCandidates | Where-Object { Test-Path $_ } | Select-Object -First 1
$baseBitmap = $null
if ($baseIconPath) {
  try {
    $ico = New-Object System.Drawing.Icon($baseIconPath, 32, 32)
    $baseBitmap = $ico.ToBitmap()
    $ico.Dispose()
  } catch {}
}

$script:lastMode = ""
$script:currentTrayIcon = $null

function New-StatusTrayIcon([string]$mode) {
  $bmp = New-Object System.Drawing.Bitmap(32, 32, [System.Drawing.Imaging.PixelFormat]::Format32bppArgb)
  $g = [System.Drawing.Graphics]::FromImage($bmp)
  $g.SmoothingMode = [System.Drawing.Drawing2D.SmoothingMode]::AntiAlias
  $g.InterpolationMode = [System.Drawing.Drawing2D.InterpolationMode]::HighQualityBicubic
  $g.Clear([System.Drawing.Color]::Transparent)

  if ($baseBitmap) {
    $g.DrawImage($baseBitmap, 0, 0, 32, 32)
  } else {
    $bgBrush = New-Object System.Drawing.SolidBrush([System.Drawing.Color]::FromArgb(255, 22, 36, 48))
    $g.FillEllipse($bgBrush, 1, 1, 30, 30)
    $bgBrush.Dispose()
    $pen = New-Object System.Drawing.Pen([System.Drawing.Color]::FromArgb(255, 142, 232, 206), 2.5)
    $g.DrawRectangle($pen, 6, 8, 20, 14)
    $pen.Dispose()
  }

  $dotColor = switch ($mode) {
    "control" { [System.Drawing.Color]::FromArgb(255, 242, 92, 84) }
    "view"    { [System.Drawing.Color]::FromArgb(255, 52, 211, 153) }
    "paused"  { [System.Drawing.Color]::FromArgb(255, 245, 184, 46) }
    default   { [System.Drawing.Color]::FromArgb(255, 148, 163, 184) }
  }
  $ringBrush = New-Object System.Drawing.SolidBrush([System.Drawing.Color]::FromArgb(245, 16, 20, 26))
  $g.FillEllipse($ringBrush, 19, 19, 13, 13)
  $ringBrush.Dispose()
  $dotBrush = New-Object System.Drawing.SolidBrush($dotColor)
  $g.FillEllipse($dotBrush, 21, 21, 9, 9)
  $dotBrush.Dispose()
  $g.Dispose()

  $hIcon = $bmp.GetHicon()
  $rawIcon = [System.Drawing.Icon]::FromHandle($hIcon)
  $cloned = [System.Drawing.Icon]$rawIcon.Clone()
  $rawIcon.Dispose()
  [void][GildTrayNative]::DestroyIcon($hIcon)
  $bmp.Dispose()
  return $cloned
}

$init = Read-Consent
Save-Consent $init

$gilddExe = Join-Path $env:USERPROFILE ".local\bin\gildd.exe"
$daemonProc = $null
if (Test-Path $gilddExe) {
  $daemonProc = Start-Process -FilePath $gilddExe -ArgumentList "start" -WindowStyle Hidden -PassThru
}

$tray = New-Object System.Windows.Forms.NotifyIcon
$tray.Visible = $true

$menu = New-Object System.Windows.Forms.ContextMenuStrip
$hdr = New-Object System.Windows.Forms.ToolStripMenuItem "Gild Remote Host"
$hdr.Enabled = $false
$shareItem = New-Object System.Windows.Forms.ToolStripMenuItem "이 PC 화면 공유 허용"
$ctrlItem = New-Object System.Windows.Forms.ToolStripMenuItem "원격 마우스·키보드 제어 허용"
$pauseItem = New-Object System.Windows.Forms.ToolStripMenuItem "원격 제어 즉시 일시중단 (30초 Takeover)"
$quitItem = New-Object System.Windows.Forms.ToolStripMenuItem "종료"

[void]$menu.Items.Add($hdr)
[void]$menu.Items.Add((New-Object System.Windows.Forms.ToolStripSeparator))
[void]$menu.Items.Add($shareItem)
[void]$menu.Items.Add($ctrlItem)
[void]$menu.Items.Add($pauseItem)
[void]$menu.Items.Add((New-Object System.Windows.Forms.ToolStripSeparator))
[void]$menu.Items.Add($quitItem)
$tray.ContextMenuStrip = $menu

$tray.Add_MouseClick({
  param($sender, $e)
  if ($e.Button -eq [System.Windows.Forms.MouseButtons]::Left) {
    $mi = [System.Windows.Forms.NotifyIcon].GetMethod("ShowContextMenu", [System.Reflection.BindingFlags]::Instance -bor [System.Reflection.BindingFlags]::NonPublic)
    if ($mi) { $mi.Invoke($tray, $null) }
  }
})

function Sync-Menu {
  $st = Read-Consent
  $now = [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()
  $paused = ([int64]$st.pausedUntilMs) -gt $now
  $shareItem.Checked = [bool]$st.screenShareEnabled
  $ctrlItem.Checked = [bool]$st.remoteControlEnabled
  $ctrlItem.Enabled = [bool]$st.screenShareEnabled

  $mode = "off"
  if (-not $st.screenShareEnabled) {
    $hdr.Text = "상태: 화면 공유 꺼짐 (비공개)"
    $tray.Text = "Gild Remote Host: 꺼짐 (비공개)"
    $mode = "off"
  } elseif ($paused) {
    $hdr.Text = "상태: 일시중단 (Human Takeover)"
    $tray.Text = "Gild Remote Host: 일시중단"
    $mode = "paused"
  } elseif ($st.remoteControlEnabled) {
    $hdr.Text = "상태: 화면 공유 + 원격 제어 활성"
    $tray.Text = "Gild Remote Host: 공유 + 제어 활성"
    $mode = "control"
  } else {
    $hdr.Text = "상태: 보기 전용 화면 공유 활성"
    $tray.Text = "Gild Remote Host: 보기 전용 활성"
    $mode = "view"
  }
  $pauseItem.Text = if ($paused) { "일시중단 해제 (재개)" } else { "원격 제어 즉시 일시중단 (30초 Takeover)" }

  if ($mode -ne $script:lastMode) {
    $nextIcon = New-StatusTrayIcon $mode
    $tray.Icon = $nextIcon
    if ($script:currentTrayIcon) { $script:currentTrayIcon.Dispose() }
    $script:currentTrayIcon = $nextIcon
    $script:lastMode = $mode
  }
}

$shareItem.Add_Click({
  $st = Read-Consent
  $st.screenShareEnabled = -not [bool]$st.screenShareEnabled
  if (-not $st.screenShareEnabled) { $st.remoteControlEnabled = $false }
  $st.pausedUntilMs = [int64]0
  Save-Consent $st
  Sync-Menu
})

$ctrlItem.Add_Click({
  $st = Read-Consent
  $st.remoteControlEnabled = -not [bool]$st.remoteControlEnabled
  if ($st.remoteControlEnabled) { $st.screenShareEnabled = $true }
  Save-Consent $st
  Sync-Menu
})

$pauseItem.Add_Click({
  $st = Read-Consent
  $now = [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()
  if (([int64]$st.pausedUntilMs) -gt $now) {
    $st.pausedUntilMs = [int64]0
    $st.pauseReason = ""
  } else {
    $st.pausedUntilMs = $now + 30000
    $st.pauseReason = "human_takeover"
  }
  Save-Consent $st
  Sync-Menu
})

$timer = New-Object System.Windows.Forms.Timer
$timer.Interval = 3000
$timer.Add_Tick({ Sync-Menu })
$timer.Start()

$quitItem.Add_Click({
  $timer.Stop()
  $tray.Visible = $false
  if ($script:currentTrayIcon) { $script:currentTrayIcon.Dispose() }
  if ($baseBitmap) { $baseBitmap.Dispose() }
  if ($daemonProc -and -not $daemonProc.HasExited) { try { $daemonProc.Kill() } catch {} }
  $mutex.ReleaseMutex()
  [System.Windows.Forms.Application]::Exit()
})

Sync-Menu
[System.Windows.Forms.Application]::Run()
