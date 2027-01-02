# Safe cutover and rollback from legacy gild-host to gildd on Windows.
# Never modifies or disables doriface-host.
param(
  [switch]$DryRun,
  [switch]$StopLegacy,
  [switch]$Rollback,
  [switch]$NoStart,
  [switch]$Scheduler,
  [int]$SchedulerIntervalSec = 0,
  [string[]]$SchedulerWorkspace = @(),
  [string]$StateDir = $(if ($env:GILD_STATE_DIR) { $env:GILD_STATE_DIR } else { Join-Path $HOME ".config\gild-host" }),
  [string]$DbPath = $(if ($env:GILD_DB_PATH) { $env:GILD_DB_PATH } else { "" }),
  [string]$BinDir = $(if ($env:GILD_BIN_DIR) { $env:GILD_BIN_DIR } else { Join-Path $HOME ".local\bin" }),
  [string]$GonowBin = $(if ($env:GILD_BIN) { $env:GILD_BIN } else { "" })
)

$ErrorActionPreference = "Stop"

$SkipServiceMgr = ($env:GILD_SKIP_SERVICE_MGR -eq "1")
$UseScheduler = $Scheduler.IsPresent -or ($env:GILD_SCHEDULER_ENABLED -eq "1")
if ($SchedulerIntervalSec -eq 0 -and $env:GILD_SCHEDULER_INTERVAL_SEC) {
  if ($env:GILD_SCHEDULER_INTERVAL_SEC -notmatch '^\d+$') { throw "Invalid GILD_SCHEDULER_INTERVAL_SEC" }
  $SchedulerIntervalSec = [int]$env:GILD_SCHEDULER_INTERVAL_SEC
}
if ($SchedulerIntervalSec -lt 0 -or ($SchedulerIntervalSec -gt 0 -and $SchedulerIntervalSec -lt 10)) {
  throw "Invalid -SchedulerIntervalSec (must be >= 10)"
}
if ($SchedulerWorkspace.Count -eq 0 -and $env:GILD_SCHEDULER_WORKSPACES) {
  $SchedulerWorkspace = @($env:GILD_SCHEDULER_WORKSPACES -split ';' | Where-Object { $_ -ne "" })
}
foreach ($Ws in $SchedulerWorkspace) {
  if ($Ws.StartsWith("-") -or ($Ws -match '["`\r\n]')) { throw "Unsafe characters in -SchedulerWorkspace: $Ws" }
}
$BackupRoot = if ($env:GILD_BACKUP_ROOT) { $env:GILD_BACKUP_ROOT } else { Join-Path $StateDir ".cutover-backups" }
$LockFile = Join-Path $StateDir "gild-host.lock"
$ShimPath = Join-Path $BinDir "gild-host.cmd"
$ShimMarker = "REM gildd-deprecated-shim"
$LegacyTasks = @("GildHost", "GildHostConnector")
$GonowTask = "GilddHost"

if (-not $DbPath) {
  $CandidateDb = Join-Path $StateDir "gild-saas.sqlite"
  if (Test-Path $CandidateDb) { $DbPath = $CandidateDb }
}
if (-not $GonowBin) {
  $LocalBin = Join-Path $BinDir "gildd.exe"
  if (Test-Path $LocalBin) {
    $GonowBin = $LocalBin
  } else {
    $Cmd = Get-Command gildd.exe -ErrorAction SilentlyContinue
    $GonowBin = if ($Cmd) { $Cmd.Source } else { $LocalBin }
  }
}

function Write-Cutover($Msg) { Write-Host "[gildd-cutover] $Msg" }
function Fail-Cutover($Msg, [int]$Code = 1) {
  [Console]::Error.WriteLine("[gildd-cutover] ERROR: $Msg")
  exit $Code
}

function Get-LegacyLockReason {
  if (-not (Test-Path $LockFile)) { return $null }
  $Raw = (Get-Content -Raw -Path $LockFile -ErrorAction SilentlyContinue)
  if ($null -eq $Raw) { $Raw = "" }
  $Trim = $Raw.Trim()
  if (-not $Trim) { return "empty lock file $LockFile" }
  if ($Trim -match '^\d+$') {
    $Proc = Get-Process -Id ([int]$Trim) -ErrorAction SilentlyContinue
    if ($Proc) { return "active lock $LockFile (pid $Trim)" }
    return $null
  }
  return "held lock file $LockFile"
}

function Get-LegacyTaskReason {
  if ($SkipServiceMgr) { return $null }
  foreach ($TaskName in $LegacyTasks) {
    $Task = Get-ScheduledTask -TaskName $TaskName -ErrorAction SilentlyContinue
    if ($Task -and ($Task.State -eq "Running" -or $Task.State -eq "Ready")) {
      return "Scheduled Task $TaskName ($($Task.State))"
    }
  }
  return $null
}

function Backup-SqliteFile([string]$Src, [string]$Dst) {
  $Sqlite = Get-Command sqlite3 -ErrorAction SilentlyContinue
  if ($DryRun) {
    if ($Sqlite) {
      Write-Cutover "[dry-run] sqlite3 `"$Src`" `".backup '$Dst'`""
    } else {
      Write-Cutover "[dry-run] Copy-Item `"$Src`" `"$Dst`" (sqlite3 unavailable)"
    }
    return
  }
  New-Item -ItemType Directory -Force -Path (Split-Path -Parent $Dst) | Out-Null
  if ($Sqlite) {
    $EscDst = $Dst.Replace("\", "/")
    & $Sqlite.Source $Src ".backup '$EscDst'"
    if ($LASTEXITCODE -ne 0) { Fail-Cutover "sqlite3 .backup failed for $Src" 1 }
  } else {
    Copy-Item -Force -Path $Src -Destination $Dst
  }
}

function Save-Snapshot {
  $Stamp = (Get-Date).ToUniversalTime().ToString("yyyyMMddTHHmmssZ")
  $SnapDir = Join-Path $BackupRoot $Stamp
  Write-Cutover "Snapshot target: $SnapDir"
  if ($DryRun) {
    Write-Cutover "[dry-run] snapshot state dir $StateDir -> $(Join-Path $SnapDir 'state')"
    if ($DbPath -and (Test-Path $DbPath)) {
      Backup-SqliteFile $DbPath (Join-Path (Join-Path $SnapDir "db") (Split-Path -Leaf $DbPath))
    }
    if ((Test-Path $ShimPath) -and -not ((Get-Content -Raw -Path $ShimPath) -like "*$ShimMarker*")) {
      Write-Cutover "[dry-run] backup legacy launcher $ShimPath"
    }
    Write-Cutover "[dry-run] update pointer $(Join-Path $BackupRoot 'latest') -> $SnapDir"
    return
  }

  $SnapState = Join-Path $SnapDir "state"
  New-Item -ItemType Directory -Force -Path $SnapState | Out-Null
  if (Test-Path $StateDir) {
    Get-ChildItem -Force -Path $StateDir | Where-Object { $_.Name -ne ".cutover-backups" } | ForEach-Object {
      Copy-Item -Recurse -Force -Path $_.FullName -Destination $SnapState
    }
  }
  if ($DbPath -and (Test-Path $DbPath)) {
    $DbDst = Join-Path (Join-Path $SnapDir "db") (Split-Path -Leaf $DbPath)
    Backup-SqliteFile $DbPath $DbDst
    Set-Content -Encoding UTF8 -Path (Join-Path $SnapDir "db.path") -Value $DbPath
  }
  if ((Test-Path $ShimPath) -and -not ((Get-Content -Raw -Path $ShimPath) -like "*$ShimMarker*")) {
    $SnapBin = Join-Path $SnapDir "bin"
    New-Item -ItemType Directory -Force -Path $SnapBin | Out-Null
    Copy-Item -Force -Path $ShimPath -Destination (Join-Path $SnapBin "gild-host.cmd")
  }
  Set-Content -Encoding UTF8 -Path (Join-Path $BackupRoot "latest") -Value $SnapDir
  Write-Cutover "Snapshot saved: $SnapDir"
}

function Stop-LegacyGildHost {
  if ($DryRun) {
    Write-Cutover "[dry-run] stop and disable legacy gild-host tasks/lock (doriface-host untouched)"
    return
  }
  if (-not $SkipServiceMgr) {
    foreach ($TaskName in $LegacyTasks) {
      $Task = Get-ScheduledTask -TaskName $TaskName -ErrorAction SilentlyContinue
      if ($Task) {
        Stop-ScheduledTask -TaskName $TaskName -ErrorAction SilentlyContinue
        Disable-ScheduledTask -TaskName $TaskName -ErrorAction SilentlyContinue | Out-Null
      }
    }
  }
  if (Test-Path $LockFile) {
    $Trim = ((Get-Content -Raw -Path $LockFile -ErrorAction SilentlyContinue) + "").Trim()
    if ($Trim -match '^\d+$' -and ([int]$Trim -ne $PID)) {
      $Proc = Get-Process -Id ([int]$Trim) -ErrorAction SilentlyContinue
      if ($Proc -and ($Proc.ProcessName -match 'gild-host|gild-host|node')) {
        Stop-Process -Id ([int]$Trim) -ErrorAction SilentlyContinue
      }
    }
    Remove-Item -Force -Path $LockFile -ErrorAction SilentlyContinue
  }
  Write-Cutover "Legacy gild-host stopped/disabled (doriface-host untouched)."
}

function Install-DeprecatedShim {
  if ($DryRun) {
    Write-Cutover "[dry-run] install deprecated shim $ShimPath -> $GonowBin"
    return
  }
  New-Item -ItemType Directory -Force -Path $BinDir | Out-Null
  @"
@echo off
$ShimMarker
echo [gild-host] DEPRECATED: gild-host has been replaced by gildd; forwarding to gildd. 1>&2
if "%GILD_BIN%"=="" (
  "$GonowBin" %*
) else (
  "%GILD_BIN%" %*
)
"@ | Set-Content -Encoding ASCII -Path $ShimPath
  Write-Cutover "Installed deprecated gild-host shim -> $ShimPath"
}

function Start-GilddService {
  if ($NoStart -or $SkipServiceMgr) {
    Write-Cutover "Skipping gildd Scheduled Task registration (-NoStart or GILD_SKIP_SERVICE_MGR=1)."
    return
  }
  $TaskArgs = "start --config-dir `"$StateDir`""
  if ($UseScheduler) {
    $TaskArgs += " --scheduler"
    if ($SchedulerIntervalSec -gt 0) { $TaskArgs += " --scheduler-interval-sec $SchedulerIntervalSec" }
    foreach ($Ws in $SchedulerWorkspace) {
      if ($Ws) { $TaskArgs += " --scheduler-workspace `"$Ws`"" }
    }
  }
  if ($DryRun) {
    Write-Cutover "[dry-run] register and start Scheduled Task $GonowTask using $GonowBin ($TaskArgs, doriface-host untouched)"
    return
  }
  $Action = New-ScheduledTaskAction -Execute $GonowBin -Argument $TaskArgs
  $Trigger = New-ScheduledTaskTrigger -AtLogOn
  Register-ScheduledTask -TaskName $GonowTask -Action $Action -Trigger $Trigger -Force | Out-Null
  Start-ScheduledTask -TaskName $GonowTask -ErrorAction SilentlyContinue
  Write-Cutover "Registered and started Scheduled Task: $GonowTask"
}

function Invoke-Rollback {
  $LatestFile = Join-Path $BackupRoot "latest"
  $SnapDir = if (Test-Path $LatestFile) { ((Get-Content -Raw -Path $LatestFile) + "").Trim() } else { "" }
  if ($DryRun) {
    Write-Cutover "[dry-run] rollback plan for state dir: $StateDir"
    if ($SnapDir -and (Test-Path $SnapDir)) {
      Write-Cutover "[dry-run] restore state snapshot from $(Join-Path $SnapDir 'state') -> $StateDir"
      $DbPtr = Join-Path $SnapDir "db.path"
      if (Test-Path $DbPtr) { Write-Cutover "[dry-run] restore SQLite backup -> $((Get-Content -Raw -Path $DbPtr).Trim())" }
    } else {
      Write-Cutover "[dry-run] no snapshot found at $LatestFile (would require snapshot before live rollback)"
    }
    Write-Cutover "[dry-run] stop $GonowTask, remove shim $ShimPath, re-enable legacy task (doriface-host untouched)"
    return
  }

  if (-not $SnapDir -or -not (Test-Path $SnapDir)) {
    Fail-Cutover "No cutover backup snapshot found at $LatestFile" 1
  }
  if (-not $SkipServiceMgr) {
    Stop-ScheduledTask -TaskName $GonowTask -ErrorAction SilentlyContinue
    Disable-ScheduledTask -TaskName $GonowTask -ErrorAction SilentlyContinue | Out-Null
  }
  if ((Test-Path $ShimPath) -and ((Get-Content -Raw -Path $ShimPath) -like "*$ShimMarker*")) {
    Remove-Item -Force -Path $ShimPath
  }
  $SavedBin = Join-Path (Join-Path $SnapDir "bin") "gild-host.cmd"
  if (Test-Path $SavedBin) {
    New-Item -ItemType Directory -Force -Path $BinDir | Out-Null
    Copy-Item -Force -Path $SavedBin -Destination $ShimPath
  }
  $SnapState = Join-Path $SnapDir "state"
  if (Test-Path $SnapState) {
    New-Item -ItemType Directory -Force -Path $StateDir | Out-Null
    Get-ChildItem -Force -Path $SnapState | ForEach-Object {
      Copy-Item -Recurse -Force -Path $_.FullName -Destination $StateDir
    }
  }
  $DbPtr = Join-Path $SnapDir "db.path"
  if (Test-Path $DbPtr) {
    $OrigDb = ((Get-Content -Raw -Path $DbPtr) + "").Trim()
    $DbBackup = Join-Path (Join-Path $SnapDir "db") (Split-Path -Leaf $OrigDb)
    if (Test-Path $DbBackup) { Backup-SqliteFile $DbBackup $OrigDb }
  }
  if (-not $SkipServiceMgr) {
    foreach ($TaskName in $LegacyTasks) {
      $Task = Get-ScheduledTask -TaskName $TaskName -ErrorAction SilentlyContinue
      if ($Task) {
        Enable-ScheduledTask -TaskName $TaskName -ErrorAction SilentlyContinue | Out-Null
        Start-ScheduledTask -TaskName $TaskName -ErrorAction SilentlyContinue
      }
    }
  }
  Write-Cutover "Rollback complete from $SnapDir (doriface-host untouched)."
}

if ($Rollback) {
  Invoke-Rollback
  exit 0
}

$LockReason = Get-LegacyLockReason
$TaskReason = Get-LegacyTaskReason
if (($LockReason -or $TaskReason) -and -not $StopLegacy) {
  $Reasons = @($LockReason, $TaskReason) | Where-Object { $_ }
  Fail-Cutover ("Legacy gild-host is still active (" + ($Reasons -join ", ") + "). Refusing to start gildd without -StopLegacy to prevent duplicate hostId reconnect thrashing on relay-hub. Re-run with -StopLegacy.") 2
}

Save-Snapshot
if ($StopLegacy) { Stop-LegacyGildHost }
Install-DeprecatedShim
Start-GilddService
Write-Cutover "Cutover complete (dry_run=$DryRun)."
