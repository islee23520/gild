#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
RELAY_DIR="$(cd "$SCRIPT_DIR/../../.." && pwd)"
APP_DIR="${GILD_MACOS_APP_DIR:-$HOME/Applications/GildHost.app}"
PROBE_DIR="$HOME/.local/share/gild-remote"
BUNDLE_ID="dev.gild.remote-host"

if [[ "$(uname -s)" != "Darwin" ]]; then
  echo "error: build-gild-host-app.sh must run on macOS" >&2
  exit 1
fi
if ! command -v swiftc >/dev/null 2>&1; then
  echo "error: swiftc not found (install Xcode Command Line Tools: xcode-select --install)" >&2
  exit 1
fi

mkdir -p "$APP_DIR/Contents/MacOS" "$APP_DIR/Contents/Resources" "$PROBE_DIR"
cp "$RELAY_DIR/probes/remote_view_displays.py" "$RELAY_DIR/probes/remote_view_input.py" "$RELAY_DIR/probes/remote_view_probe.py" "$PROBE_DIR/"

cat >"$APP_DIR/Contents/Info.plist" <<EOF
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>CFBundleExecutable</key><string>GildHost</string>
  <key>CFBundleIdentifier</key><string>${BUNDLE_ID}</string>
  <key>CFBundleName</key><string>GildHost</string>
  <key>CFBundlePackageType</key><string>APPL</string>
  <key>CFBundleShortVersionString</key><string>0.2.57</string>
  <key>CFBundleVersion</key><string>1</string>
  <key>LSUIElement</key><true/>
  <key>NSScreenCaptureUsageDescription</key><string>Gild Remote View가 인증된 본인 기기에 이 Mac 화면을 공유하기 위해 화면 기록 권한이 필요합니다.</string>
</dict>
</plist>
EOF

swiftc -O -framework AppKit -framework CoreGraphics -framework ApplicationServices \
  "$SCRIPT_DIR/GildRemoteHost.swift" \
  -o "$APP_DIR/Contents/MacOS/GildHost"

SIGN_ID="${GILD_CODESIGN_IDENTITY:--}"
codesign --force --deep --sign "$SIGN_ID" "$APP_DIR"

echo "Installed $APP_DIR (Bundle ID: $BUNDLE_ID)"
echo "Launch with: open \"$APP_DIR\""
echo "Grant Screen Recording & Accessibility from the menu bar icon."
