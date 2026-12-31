#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
RELAY_DIR="$(cd "$SCRIPT_DIR/../../.." && pwd)"
BIN_DIR="$HOME/.local/bin"
PROBE_DIR="$HOME/.local/share/gild-remote"
UNIT_DIR="$HOME/.config/systemd/user"

mkdir -p "$BIN_DIR" "$PROBE_DIR" "$UNIT_DIR"
cp "$RELAY_DIR/probes/remote_view_consent.py" "$RELAY_DIR/probes/remote_view_displays.py" "$RELAY_DIR/probes/remote_view_input.py" "$RELAY_DIR/probes/remote_view_probe.py" "$RELAY_DIR/probes/rv_ime.py" "$RELAY_DIR/probes/rv_input.py" "$RELAY_DIR/probes/rv_display_fit.py" "$PROBE_DIR/"
install -m 0755 "$SCRIPT_DIR/gild-remote-ctl.sh" "$BIN_DIR/gild-remote-ctl"
install -m 0644 "$SCRIPT_DIR/gild-remote-host.service" "$UNIT_DIR/gild-remote-host.service"

if command -v systemctl >/dev/null 2>&1; then
  systemctl --user import-environment WAYLAND_DISPLAY HYPRLAND_INSTANCE_SIGNATURE XDG_RUNTIME_DIR YDOTOOL_SOCKET DISPLAY 2>/dev/null || true
  systemctl --user daemon-reload || true
  if [[ -x "$BIN_DIR/gildd" ]]; then
    systemctl --user enable --now gild-remote-host.service || true
  fi
fi

echo "Installed Omarchy Remote Host helper:"
echo "  Control CLI: $BIN_DIR/gild-remote-ctl <status|enable|enable --control|disable|pause|resume|waybar>"
echo "  Probes dir:  $PROBE_DIR"
echo "  Systemd unit: $UNIT_DIR/gild-remote-host.service"
echo "Screen sharing remains OFF by default until you run: gild-remote-ctl enable"
