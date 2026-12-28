#!/usr/bin/env bash
set -euo pipefail

RELAY_URL="${GILD_RELAY_URL:-{{RELAY_URL}}}"
INSTALL_DIR="${GILD_HOME:-$HOME/.local/share/gild-host}"
BIN_DIR="${GILD_BIN_DIR:-$HOME/.local/bin}"
PAIR_CODE=""
SKIP_DESKTOP=0
SKIP_LOGIN=0
INSTALL_SERVICE=0

while [ "$#" -gt 0 ]; do
  case "$1" in
    --relay) RELAY_URL="$2"; shift 2 ;;
    --pair) PAIR_CODE="$2"; shift 2 ;;
    --skip-desktop) SKIP_DESKTOP=1; shift ;;
    --no-login) SKIP_LOGIN=1; shift ;;
    --service) INSTALL_SERVICE=1; shift ;;
    -h|--help)
      cat <<EOF
Gild One-Shot Installer
Usage: curl -fsSL ${RELAY_URL}/install.sh | bash [-s -- OPTIONS]
  --relay <url>     Relay URL (default: ${RELAY_URL})
  --pair <code>     Pair immediately with a 6-digit code from Gild Mobile
  --service         Install launchd (macOS) or systemd --user (Linux) auto-start service
  --skip-desktop    Skip herdr-chat-layout desktop mod update
  --no-login        Install binaries only without starting interactive login
EOF
      exit 0
      ;;
    *) echo "[gild] Unknown option: $1" >&2; exit 1 ;;
  esac
done

log() { printf '\033[1;32m[gild]\033[0m %s\n' "$*"; }
warn() { printf '\033[1;33m[gild]\033[0m %s\n' "$*" >&2; }
die() { printf '\033[1;31m[gild]\033[0m %s\n' "$*" >&2; exit 1; }

command -v curl >/dev/null 2>&1 || die "curl is required."
command -v tar >/dev/null 2>&1 || die "tar is required."
command -v node >/dev/null 2>&1 || die "Node.js 20+ is required (https://nodejs.org)."

NODE_MAJOR="$(node -p 'process.versions.node.split(".")[0]' 2>/dev/null || echo 0)"
if [ "$NODE_MAJOR" -lt 20 ]; then
  die "Node.js 20+ required (found $(node -v))."
fi

OS_NAME="$(uname -s | tr '[:upper:]' '[:lower:]')"
log "Installing Gild host connector from ${RELAY_URL} (${OS_NAME}, Node $(node -v))..."

mkdir -p "$INSTALL_DIR" "$BIN_DIR"
TMP_TGZ="$(mktemp "${TMPDIR:-/tmp}/gild-host.XXXXXX.tgz")"
trap 'rm -f "$TMP_TGZ"' EXIT

curl -fsSL "${RELAY_URL%/}/download/gild-host.tgz" -o "$TMP_TGZ"
rm -rf "${INSTALL_DIR:?}/host" "${INSTALL_DIR:?}/server" "${INSTALL_DIR:?}/package.json"
tar -xzf "$TMP_TGZ" -C "$INSTALL_DIR"

cat > "${BIN_DIR}/gild-host" <<EOF
#!/usr/bin/env bash
export GILD_RELAY_URL="\${GILD_RELAY_URL:-${RELAY_URL}}"
exec node "${INSTALL_DIR}/host/gild-host.mjs" "\$@"
EOF
chmod +x "${BIN_DIR}/gild-host"

if ! command -v gild-host >/dev/null 2>&1; then
  case ":${PATH}:" in
    *":${BIN_DIR}:"*) ;;
    *) warn "Add ${BIN_DIR} to your PATH: export PATH=\"${BIN_DIR}:\$PATH\"" ;;
  esac
fi

if [ "$SKIP_DESKTOP" -eq 0 ] && [ -d "$HOME/.config/herdr-app" ] && command -v git >/dev/null 2>&1 && command -v python3 >/dev/null 2>&1; then
  LAYOUT_DIR="${GILD_LAYOUT_DIR:-$HOME/.local/share/gild}"
  LAYOUT_REPO="${GILD_LAYOUT_REPO:-{{LAYOUT_REPO}}}"
  log "Syncing Gild desktop mod..."
  if [ -d "${LAYOUT_DIR}/.git" ]; then
    git -C "$LAYOUT_DIR" pull --ff-only >/dev/null 2>&1 || warn "Could not fast-forward ${LAYOUT_DIR}; keeping existing copy."
  else
    git clone --depth 1 "$LAYOUT_REPO" "$LAYOUT_DIR" >/dev/null 2>&1 || warn "Could not clone ${LAYOUT_REPO}; skipping desktop mod."
  fi
  DESKTOP_DIR="$LAYOUT_DIR"
  [ -f "${LAYOUT_DIR}/apps/desktop/install.py" ] && DESKTOP_DIR="${LAYOUT_DIR}/apps/desktop"
  if [ -f "${DESKTOP_DIR}/install.py" ]; then
    python3 -B "${DESKTOP_DIR}/install.py" >/dev/null 2>&1 && log "Gild desktop chat-layout installed." || warn "Gild desktop install skipped."
    printf '{"relayUrl":"%s","repoDir":"%s","autoApply":true}\n' "$RELAY_URL" "$DESKTOP_DIR" > "$HOME/.config/herdr-app/chat-layout-update.json"
  fi
fi

if [ "$INSTALL_SERVICE" -eq 1 ]; then
  if [ "$OS_NAME" = "darwin" ]; then
    PLIST="$HOME/Library/LaunchAgents/dev.gild.host.plist"
    mkdir -p "$(dirname "$PLIST")" "$HOME/Library/Logs"
    cat > "$PLIST" <<PLISTEOF
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>Label</key><string>dev.gild.host</string>
  <key>ProgramArguments</key><array>
    <string>$(command -v node)</string>
    <string>${INSTALL_DIR}/host/gild-host.mjs</string>
    <string>start</string>
    <string>--relay</string>
    <string>${RELAY_URL}</string>
  </array>
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key><true/>
  <key>StandardOutPath</key><string>${HOME}/Library/Logs/gild-host.out.log</string>
  <key>StandardErrorPath</key><string>${HOME}/Library/Logs/gild-host.err.log</string>
</dict></plist>
PLISTEOF
    launchctl unload "$PLIST" >/dev/null 2>&1 || true
    launchctl load "$PLIST" >/dev/null 2>&1 || true
    log "Installed macOS LaunchAgent: dev.gild.host"
  elif [ "$OS_NAME" = "linux" ] && command -v systemctl >/dev/null 2>&1; then
    UNIT_DIR="$HOME/.config/systemd/user"
    mkdir -p "$UNIT_DIR"
    cat > "${UNIT_DIR}/gild-host.service" <<UNITEOF
[Unit]
Description=Gild E2EE Host Relay Connector
After=network-online.target

[Service]
ExecStart=$(command -v node) ${INSTALL_DIR}/host/gild-host.mjs start --relay ${RELAY_URL}
Restart=always
RestartSec=3

[Install]
WantedBy=default.target
UNITEOF
    systemctl --user daemon-reload >/dev/null 2>&1 || true
    systemctl --user enable --now gild-host.service >/dev/null 2>&1 || true
    log "Installed Linux systemd user service: gild-host.service"
  fi
fi

log "Installed gild-host -> ${BIN_DIR}/gild-host"
"${BIN_DIR}/gild-host" doctor --relay "$RELAY_URL" || true

if [ "$SKIP_LOGIN" -eq 0 ]; then
  if [ -n "$PAIR_CODE" ]; then
    log "Pairing with code ${PAIR_CODE}..."
    "${BIN_DIR}/gild-host" start --relay "$RELAY_URL" --pair "$PAIR_CODE"
  elif [ -t 0 ]; then
    log "Starting GitHub Device Login for ${RELAY_URL}..."
    "${BIN_DIR}/gild-host" login --relay "$RELAY_URL"
    log "Done! Run 'gild-host start --relay ${RELAY_URL}' (or re-run with --service for background mode)."
  else
    log "Next step: run 'gild-host login --relay ${RELAY_URL}' then 'gild-host start --relay ${RELAY_URL}'"
  fi
fi
