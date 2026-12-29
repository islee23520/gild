param(
  [string]$ConsentPath = (Join-Path $env:USERPROFILE ".config\gild-remote\consent.json")
)

Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName System.Drawing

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
  ($obj | ConvertTo-Json -Depth 4) | Set-Content -Encoding UTF8 -Path $tmp
  Move-Item -Force -Path $tmp -Destination $ConsentPath
}

$init = Read-Consent
Save-Consent $init

$gilddExe = Join-Path $env:USERPROFILE ".local\bin\gildd.exe"
$daemonProc = $null
if (Test-Path $gilddExe) {
  $daemonProc = Start-Process -FilePath $gilddExe -ArgumentList "start" -WindowStyle Hidden -PassThru
}

$tray = New-Object System.Windows.Forms.NotifyIcon
$tray.Icon = [System.Drawing.SystemIcons]::Application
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

function Sync-Menu {
  $st = Read-Consent
  $now = [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()
  $paused = ([int64]$st.pausedUntilMs) -gt $now
  $shareItem.Checked = [bool]$st.screenShareEnabled
  $ctrlItem.Checked = [bool]$st.remoteControlEnabled
  $ctrlItem.Enabled = [bool]$st.screenShareEnabled
  if (-not $st.screenShareEnabled) {
    $hdr.Text = "상태: 화면 공유 꺼짐 (비공개)"
    $tray.Text = "Gild Remote Host: 꺼짐"
  } elseif ($paused) {
    $hdr.Text = "상태: 일시중단 (Human Takeover)"
    $tray.Text = "Gild Remote Host: 일시중단"
  } elseif ($st.remoteControlEnabled) {
    $hdr.Text = "상태: 화면 공유 + 원격 제어 활성"
    $tray.Text = "Gild Remote Host: 제어 활성"
  } else {
    $hdr.Text = "상태: 보기 전용 화면 공유 활성"
    $tray.Text = "Gild Remote Host: 보기 전용"
  }
  $pauseItem.Text = if ($paused) { "일시중단 해제 (재개)" } else { "원격 제어 즉시 일시중단 (30초 Takeover)" }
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

$quitItem.Add_Click({
  $tray.Visible = $false
  if ($daemonProc -and -not $daemonProc.HasExited) { try { $daemonProc.Kill() } catch {} }
  [System.Windows.Forms.Application]::Exit()
})

Sync-Menu
[System.Windows.Forms.Application]::Run()
