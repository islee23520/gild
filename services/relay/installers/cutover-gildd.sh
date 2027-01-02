#!/usr/bin/env bash
set -euo pipefail

STATE_DIR="${GILD_STATE_DIR:-$HOME/.config/gild-host}"
DB_PATH="${GILD_DB_PATH:-}"
BIN_DIR="${GILD_BIN_DIR:-$HOME/.local/bin}"
GILD_BIN="${GILD_BIN:-}"
DRY_RUN=0
STOP_LEGACY=0
ROLLBACK=0
NO_START=0
SCHEDULER_ENABLED="${GILD_SCHEDULER_ENABLED:-0}"
SCHEDULER_INTERVAL_SEC="${GILD_SCHEDULER_INTERVAL_SEC:-}"
SCHEDULER_WORKSPACES=()
if [ -n "${GILD_SCHEDULER_WORKSPACES:-}" ]; then
  IFS=':' read -r -a _env_ws <<< "$GILD_SCHEDULER_WORKSPACES"
  for _w in "${_env_ws[@]}"; do [ -n "$_w" ] && SCHEDULER_WORKSPACES+=("$_w"); done
fi
SKIP_SERVICE_MGR="${GILD_SKIP_SERVICE_MGR:-0}"
SHIM_MARKER="# gildd-deprecated-shim"

usage() {
  cat <<'EOF'
Usage: cutover-gildd.sh [--dry-run] [--stop-legacy] [--rollback] [--no-start]
  [--scheduler] [--scheduler-interval-sec SEC] [--scheduler-workspace DIR]...
  [--state-dir DIR] [--db PATH] [--bin-dir DIR] [--bin PATH]
EOF
}

log() { printf '[gildd-cutover] %s\n' "$*"; }
warn() { printf '[gildd-cutover] WARN: %s\n' "$*" >&2; }
die() { printf '[gildd-cutover] ERROR: %s\n' "$*" >&2; exit "${2:-1}"; }

while [ "$#" -gt 0 ]; do
  case "$1" in
    --dry-run) DRY_RUN=1; shift ;;
    --stop-legacy) STOP_LEGACY=1; shift ;;
    --rollback) ROLLBACK=1; shift ;;
    --no-start) NO_START=1; shift ;;
    --scheduler) SCHEDULER_ENABLED=1; shift ;;
    --scheduler-interval-sec) SCHEDULER_INTERVAL_SEC="$2"; shift 2 ;;
    --scheduler-workspace) SCHEDULER_WORKSPACES+=("$2"); shift 2 ;;
    --state-dir) STATE_DIR="$2"; shift 2 ;;
    --db) DB_PATH="$2"; shift 2 ;;
    --bin-dir) BIN_DIR="$2"; shift 2 ;;
    --bin) GILD_BIN="$2"; shift 2 ;;
    -h|--help) usage; exit 0 ;;
    *) die "Unknown option: $1" 1 ;;
  esac
done

OS_NAME="$(uname -s | tr '[:upper:]' '[:lower:]')"
BACKUP_ROOT="${GILD_BACKUP_ROOT:-$STATE_DIR/.cutover-backups}"
LOCK_FILE="$STATE_DIR/gild-host.lock"
SHIM_PATH="$BIN_DIR/gild-host"
[ -z "$DB_PATH" ] && [ -f "$STATE_DIR/gild-saas.sqlite" ] && DB_PATH="$STATE_DIR/gild-saas.sqlite"
if [ -z "$GILD_BIN" ]; then
  if [ -x "$BIN_DIR/gildd" ]; then GILD_BIN="$BIN_DIR/gildd"
  else GILD_BIN="$(command -v gildd 2>/dev/null || echo "$BIN_DIR/gildd")"; fi
fi

validate_scheduler_opts() {
  if [ -n "$SCHEDULER_INTERVAL_SEC" ]; then
    [[ "$SCHEDULER_INTERVAL_SEC" =~ ^[0-9]+$ ]] && [ "$SCHEDULER_INTERVAL_SEC" -ge 10 ] || die "Invalid --scheduler-interval-sec (must be integer >= 10): $SCHEDULER_INTERVAL_SEC" 1
  fi
  local ws
  for ws in "${SCHEDULER_WORKSPACES[@]:-}"; do
    [ -z "$ws" ] && continue
    case "$ws" in
      -*|*$'\n'*|*$'\r'*|*'<'*|*'>'*|*'&'*|*'"'*|*"'"*) die "Unsafe characters in --scheduler-workspace: $ws" 1 ;;
    esac
  done
}

validate_scheduler_opts

detect_legacy_lock() {
  [ -f "$LOCK_FILE" ] || return 1
  local raw
  raw="$(tr -d ' \t\r\n' < "$LOCK_FILE" 2>/dev/null || true)"
  [ -z "$raw" ] && { printf 'empty lock file %s' "$LOCK_FILE"; return 0; }
  if [[ "$raw" =~ ^[0-9]+$ ]]; then
    kill -0 "$raw" 2>/dev/null && { printf 'active lock %s (pid %s)' "$LOCK_FILE" "$raw"; return 0; }
    return 1
  fi
  printf 'held lock file %s' "$LOCK_FILE"
}

detect_legacy_service() {
  [ "$SKIP_SERVICE_MGR" = "1" ] && return 1
  if [ "$OS_NAME" = "linux" ] && command -v systemctl >/dev/null 2>&1; then
    systemctl --user is-active --quiet gild-host.service 2>/dev/null && { printf 'systemd user unit gild-host.service'; return 0; }
  elif [ "$OS_NAME" = "darwin" ] && command -v launchctl >/dev/null 2>&1; then
    for label in dev.gild.legacy-host dev.gild.host; do
      launchctl list "$label" >/dev/null 2>&1 && { printf 'launchd agent %s' "$label"; return 0; }
    done
  fi
  return 1
}

backup_sqlite_file() {
  local src="$1" dst="$2"
  if [ "$DRY_RUN" -eq 1 ]; then
    command -v sqlite3 >/dev/null 2>&1 && log "[dry-run] sqlite3 \"$src\" \".backup '$dst'\"" || log "[dry-run] cp -p \"$src\" \"$dst\""
    return 0
  fi
  mkdir -p "$(dirname "$dst")"
  if command -v sqlite3 >/dev/null 2>&1; then sqlite3 "$src" ".backup '$dst'"
  else cp -p "$src" "$dst"; fi
}

snapshot_state() {
  local stamp snap_dir base db_dst
  stamp="$(date -u +%Y%m%dT%H%M%SZ)"
  snap_dir="$BACKUP_ROOT/$stamp"
  log "Snapshot target: $snap_dir"
  if [ "$DRY_RUN" -eq 1 ]; then
    log "[dry-run] snapshot state dir $STATE_DIR -> $snap_dir/state"
    [ -n "$DB_PATH" ] && [ -f "$DB_PATH" ] && backup_sqlite_file "$DB_PATH" "$snap_dir/db/$(basename "$DB_PATH")"
    [ -f "$SHIM_PATH" ] && ! grep -qF "$SHIM_MARKER" "$SHIM_PATH" 2>/dev/null && log "[dry-run] backup legacy launcher $SHIM_PATH"
    log "[dry-run] update pointer $BACKUP_ROOT/latest -> $snap_dir"
    return 0
  fi
  mkdir -p "$snap_dir/state"
  if [ -d "$STATE_DIR" ]; then
    while IFS= read -r -d '' entry; do
      base="$(basename "$entry")"
      [ "$base" = ".cutover-backups" ] && continue
      cp -a "$entry" "$snap_dir/state/"
    done < <(find "$STATE_DIR" -mindepth 1 -maxdepth 1 -print0)
  fi
  if [ -n "$DB_PATH" ] && [ -f "$DB_PATH" ]; then
    db_dst="$snap_dir/db/$(basename "$DB_PATH")"
    backup_sqlite_file "$DB_PATH" "$db_dst"
    printf '%s\n' "$DB_PATH" > "$snap_dir/db.path"
  fi
  if [ -f "$SHIM_PATH" ] && ! grep -qF "$SHIM_MARKER" "$SHIM_PATH" 2>/dev/null; then
    mkdir -p "$snap_dir/bin"
    cp -p "$SHIM_PATH" "$snap_dir/bin/gild-host"
  fi
  printf 'STAMP=%s\nSTATE_DIR=%s\nBIN_DIR=%s\nOS=%s\n' "$stamp" "$STATE_DIR" "$BIN_DIR" "$OS_NAME" > "$snap_dir/metadata.env"
  printf '%s\n' "$snap_dir" > "$BACKUP_ROOT/latest"
  log "Snapshot saved: $snap_dir"
}

stop_legacy_gild_host() {
  if [ "$DRY_RUN" -eq 1 ]; then
    log "[dry-run] stop and disable legacy gild-host service/lock (doriface-host untouched)"
    return 0
  fi
  if [ "$SKIP_SERVICE_MGR" != "1" ]; then
    if [ "$OS_NAME" = "linux" ] && command -v systemctl >/dev/null 2>&1; then
      systemctl --user disable --now gild-host.service >/dev/null 2>&1 || true
    elif [ "$OS_NAME" = "darwin" ] && command -v launchctl >/dev/null 2>&1; then
      for label in dev.gild.legacy-host dev.gild.host; do
        [ -f "$HOME/Library/LaunchAgents/${label}.plist" ] && launchctl unload -w "$HOME/Library/LaunchAgents/${label}.plist" >/dev/null 2>&1 || true
      done
    fi
  fi
  if [ -f "$LOCK_FILE" ]; then
    local raw cmd
    raw="$(tr -d ' \t\r\n' < "$LOCK_FILE" 2>/dev/null || true)"
    if [[ "$raw" =~ ^[0-9]+$ ]] && [ "$raw" != "$$" ] && [ "$raw" != "$PPID" ]; then
      cmd="$(ps -p "$raw" -o args= 2>/dev/null || true)"
      printf '%s' "$cmd" | grep -qiE 'gild-host|gild-host' && kill -TERM "$raw" 2>/dev/null || true
    fi
    rm -f "$LOCK_FILE"
  fi
  log "Legacy gild-host stopped/disabled (doriface-host untouched)."
}

install_deprecated_shim() {
  [ "$DRY_RUN" -eq 1 ] && { log "[dry-run] install deprecated shim $SHIM_PATH -> $GILD_BIN"; return 0; }
  mkdir -p "$BIN_DIR"
  cat > "$SHIM_PATH" <<EOF
#!/usr/bin/env bash
${SHIM_MARKER}
echo "[gild-host] DEPRECATED: gild-host has been replaced by gildd; forwarding to gildd." >&2
exec "\${GILD_BIN:-${GILD_BIN}}" "\$@"
EOF
  chmod +x "$SHIM_PATH"
  log "Installed deprecated gild-host shim -> $SHIM_PATH"
}

start_gildd_service() {
  if [ "$NO_START" -eq 1 ] || [ "$SKIP_SERVICE_MGR" = "1" ]; then
    log "Skipping gildd OS service registration (--no-start or GILD_SKIP_SERVICE_MGR=1)."
    return 0
  fi
  local extra_cli="" extra_plist="" ws
  if [ "$SCHEDULER_ENABLED" = "1" ]; then
    extra_cli=" --scheduler"
    extra_plist="<string>--scheduler</string>"
    if [ -n "$SCHEDULER_INTERVAL_SEC" ]; then
      extra_cli="${extra_cli} --scheduler-interval-sec ${SCHEDULER_INTERVAL_SEC}"
      extra_plist="${extra_plist}<string>--scheduler-interval-sec</string><string>${SCHEDULER_INTERVAL_SEC}</string>"
    fi
    for ws in "${SCHEDULER_WORKSPACES[@]:-}"; do
      [ -z "$ws" ] && continue
      extra_cli="${extra_cli} --scheduler-workspace \"${ws}\""
      extra_plist="${extra_plist}<string>--scheduler-workspace</string><string>${ws}</string>"
    done
  fi
  [ "$DRY_RUN" -eq 1 ] && { log "[dry-run] install and start gildd user service using $GILD_BIN (scheduler=${SCHEDULER_ENABLED}${extra_cli}, doriface-host untouched)"; return 0; }
  if [ "$OS_NAME" = "linux" ] && command -v systemctl >/dev/null 2>&1; then
    local unit_dir="$HOME/.config/systemd/user"
    mkdir -p "$unit_dir"
    printf '[Unit]\nDescription=Gild Rust E2EE Host Daemon\nAfter=network-online.target\n\n[Service]\nExecStart=%s start --config-dir %s%s\nRestart=always\nRestartSec=3\n\n[Install]\nWantedBy=default.target\n' "$GILD_BIN" "$STATE_DIR" "$extra_cli" > "$unit_dir/gildd.service"
    systemctl --user daemon-reload >/dev/null 2>&1 || true
    systemctl --user enable --now gildd.service >/dev/null 2>&1 || warn "Could not start gildd.service automatically."
  elif [ "$OS_NAME" = "darwin" ] && command -v launchctl >/dev/null 2>&1; then
    local plist="$HOME/Library/LaunchAgents/dev.gild.gildd.plist"
    mkdir -p "$(dirname "$plist")" "$HOME/Library/Logs"
    printf '<?xml version="1.0" encoding="UTF-8"?>\n<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">\n<plist version="1.0"><dict><key>Label</key><string>dev.gild.gildd</string><key>ProgramArguments</key><array><string>%s</string><string>start</string><string>--config-dir</string><string>%s</string>%s</array><key>RunAtLoad</key><true/><key>KeepAlive</key><true/></dict></plist>\n' "$GILD_BIN" "$STATE_DIR" "$extra_plist" > "$plist"
    launchctl unload "$plist" >/dev/null 2>&1 || true
    launchctl load "$plist" >/dev/null 2>&1 || warn "Could not load dev.gild.gildd automatically."
  fi
}

run_rollback() {
  local snap_dir="" orig_db db_file plist
  [ -f "$BACKUP_ROOT/latest" ] && snap_dir="$(tr -d '\r\n' < "$BACKUP_ROOT/latest")"
  if [ "$DRY_RUN" -eq 1 ]; then
    log "[dry-run] rollback plan for state dir: $STATE_DIR"
    if [ -n "$snap_dir" ] && [ -d "$snap_dir" ]; then
      log "[dry-run] restore state snapshot from $snap_dir/state -> $STATE_DIR"
      [ -f "$snap_dir/db.path" ] && log "[dry-run] restore SQLite backup -> $(cat "$snap_dir/db.path")"
      [ -f "$snap_dir/bin/gild-host" ] && log "[dry-run] restore legacy launcher -> $SHIM_PATH"
    else
      log "[dry-run] no snapshot found at $BACKUP_ROOT/latest (snapshot required for live rollback)"
    fi
    log "[dry-run] stop/disable gildd service, remove shim $SHIM_PATH, re-enable legacy gild-host (doriface-host untouched)"
    return 0
  fi
  [ -n "$snap_dir" ] && [ -d "$snap_dir" ] || die "No cutover backup snapshot found at $BACKUP_ROOT/latest" 1
  if [ "$SKIP_SERVICE_MGR" != "1" ]; then
    [ "$OS_NAME" = "linux" ] && command -v systemctl >/dev/null 2>&1 && { systemctl --user disable --now gildd.service >/dev/null 2>&1 || true; }
    [ "$OS_NAME" = "darwin" ] && command -v launchctl >/dev/null 2>&1 && [ -f "$HOME/Library/LaunchAgents/dev.gild.gildd.plist" ] && { launchctl unload -w "$HOME/Library/LaunchAgents/dev.gild.gildd.plist" >/dev/null 2>&1 || true; }
  fi
  [ -f "$SHIM_PATH" ] && grep -qF "$SHIM_MARKER" "$SHIM_PATH" 2>/dev/null && rm -f "$SHIM_PATH"
  if [ -f "$snap_dir/bin/gild-host" ]; then
    mkdir -p "$BIN_DIR"
    cp -p "$snap_dir/bin/gild-host" "$SHIM_PATH"
    chmod +x "$SHIM_PATH"
  fi
  if [ -d "$snap_dir/state" ]; then
    mkdir -p "$STATE_DIR"
    while IFS= read -r -d '' entry; do cp -a "$entry" "$STATE_DIR/"; done < <(find "$snap_dir/state" -mindepth 1 -maxdepth 1 -print0)
  fi
  if [ -f "$snap_dir/db.path" ]; then
    orig_db="$(tr -d '\r\n' < "$snap_dir/db.path")"
    db_file="$snap_dir/db/$(basename "$orig_db")"
    [ -f "$db_file" ] && backup_sqlite_file "$db_file" "$orig_db"
  fi
  if [ "$SKIP_SERVICE_MGR" != "1" ]; then
    [ "$OS_NAME" = "linux" ] && command -v systemctl >/dev/null 2>&1 && [ -f "$HOME/.config/systemd/user/gild-host.service" ] && { systemctl --user enable --now gild-host.service >/dev/null 2>&1 || true; }
    if [ "$OS_NAME" = "darwin" ] && command -v launchctl >/dev/null 2>&1; then
      for label in dev.gild.legacy-host dev.gild.host; do
        plist="$HOME/Library/LaunchAgents/${label}.plist"
        [ -f "$plist" ] && launchctl load -w "$plist" >/dev/null 2>&1 || true
      done
    fi
  fi
  log "Rollback complete from $snap_dir (doriface-host untouched)."
}

if [ "$ROLLBACK" -eq 1 ]; then run_rollback; exit 0; fi

LOCK_REASON="$(detect_legacy_lock || true)"
SVC_REASON="$(detect_legacy_service || true)"
if { [ -n "$LOCK_REASON" ] || [ -n "$SVC_REASON" ]; } && [ "$STOP_LEGACY" -eq 0 ]; then
  ACTIVE_INFO="${LOCK_REASON}${LOCK_REASON:+${SVC_REASON:+, }}${SVC_REASON}"
  die "Legacy gild-host is still active (${ACTIVE_INFO}). Refusing to start gildd without --stop-legacy to prevent duplicate hostId reconnect thrashing on relay-hub. Re-run with --stop-legacy." 2
fi

snapshot_state
[ "$STOP_LEGACY" -eq 1 ] && stop_legacy_gild_host
install_deprecated_shim
start_gildd_service
log "Cutover complete (dry_run=$DRY_RUN)."
