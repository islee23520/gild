#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
RELAY_DIR="$(cd "$SCRIPT_DIR/../../.." && pwd)"
APP_DIR="${GILD_MACOS_APP_DIR:-$HOME/Applications/GildHost.app}"
PROBE_DIR="$HOME/.local/share/gild-remote"
BUNDLE_ID="dev.gild.remote-host"
ICON_SRC="$SCRIPT_DIR/../assets/gild-remote-host-1024.png"

if [[ "$(uname -s)" != "Darwin" ]]; then
  echo "error: build-gild-host-app.sh must run on macOS" >&2
  exit 1
fi
if ! command -v swiftc >/dev/null 2>&1; then
  echo "error: swiftc not found (install Xcode Command Line Tools: xcode-select --install)" >&2
  exit 1
fi

mkdir -p "$APP_DIR/Contents/MacOS" "$APP_DIR/Contents/Resources" "$PROBE_DIR"
cp \
  "$RELAY_DIR/probes/remote_view_consent.py" \
  "$RELAY_DIR/probes/remote_view_displays.py" \
  "$RELAY_DIR/probes/remote_view_input.py" \
  "$RELAY_DIR/probes/remote_view_probe.py" \
  "$RELAY_DIR/probes/rv_ime.py" \
  "$RELAY_DIR/probes/rv_input.py" \
  "$RELAY_DIR/probes/rv_display_fit.py" \
  "$PROBE_DIR/"

if [[ -f "$ICON_SRC" ]]; then
  cp "$ICON_SRC" "$APP_DIR/Contents/Resources/GildHost.png"
  if command -v sips >/dev/null 2>&1 && command -v iconutil >/dev/null 2>&1; then
    TMP_ICONSET="$(mktemp -d)/GildHost.iconset"
    mkdir -p "$TMP_ICONSET"
    for sz in 16 32 128 256 512; do
      sips -z "$sz" "$sz" "$ICON_SRC" --out "$TMP_ICONSET/icon_${sz}x${sz}.png" >/dev/null 2>&1
      sz2=$((sz * 2))
      sips -z "$sz2" "$sz2" "$ICON_SRC" --out "$TMP_ICONSET/icon_${sz}x${sz}@2x.png" >/dev/null 2>&1
    done
    iconutil -c icns "$TMP_ICONSET" -o "$APP_DIR/Contents/Resources/GildHost.icns"
    rm -rf "$(dirname "$TMP_ICONSET")"
  fi
fi

cat >"$APP_DIR/Contents/Info.plist" <<EOF
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>CFBundleDisplayName</key><string>Gild Remote Host</string>
  <key>CFBundleExecutable</key><string>GildHost</string>
  <key>CFBundleIconFile</key><string>GildHost</string>
  <key>CFBundleIdentifier</key><string>${BUNDLE_ID}</string>
  <key>CFBundleName</key><string>Gild Remote Host</string>
  <key>CFBundlePackageType</key><string>APPL</string>
  <key>CFBundleShortVersionString</key><string>0.2.82</string>
  <key>CFBundleVersion</key><string>3</string>
  <key>LSUIElement</key><true/>
  <key>NSScreenCaptureUsageDescription</key><string>Gild Remote Host가 인증된 본인 기기에 이 Mac 화면을 공유하기 위해 화면 및 시스템 오디오 기록 권한이 필요합니다.</string>
  <key>NSLocalNetworkUsageDescription</key><string>Gild Remote Host가 같은 로컬 네트워크의 본인 기기와 고속 원격 화면 스트림을 연결하기 위해 로컬 네트워크 권한이 필요합니다.</string>
  <key>NSAppleEventsUsageDescription</key><string>Gild Remote Host가 원격 세션 알림 및 입력 소스 전환을 처리하기 위해 자동화 권한이 필요합니다.</string>
</dict>
</plist>
EOF

TOUCHID_SRC="$SCRIPT_DIR/GildTouchIdSign.swift"
TOUCHID_OUT="$APP_DIR/Contents/MacOS/GildTouchIdSign"
NEEDS_SIGN=0
if [[ "${GILD_FORCE_REBUILD:-0}" == "1" || ! -x "$APP_DIR/Contents/MacOS/GildHost" || "$SCRIPT_DIR/GildRemoteHost.swift" -nt "$APP_DIR/Contents/MacOS/GildHost" ]]; then
  BIN_OUT="$APP_DIR/Contents/MacOS/GildHost"
  if [[ "${GILD_UNIVERSAL:-0}" == "1" ]] && command -v lipo >/dev/null 2>&1; then
    TMP_B="$(mktemp -d)"
    swiftc -O -target arm64-apple-macos13.0 -framework AppKit -framework CoreGraphics -framework ApplicationServices -framework Carbon -framework ScreenCaptureKit -framework CoreMedia -framework AVFoundation \
      "$SCRIPT_DIR/GildRemoteHost.swift" -o "$TMP_B/GildHost-arm64"
    swiftc -O -target x86_64-apple-macos13.0 -framework AppKit -framework CoreGraphics -framework ApplicationServices -framework Carbon -framework ScreenCaptureKit -framework CoreMedia -framework AVFoundation \
      "$SCRIPT_DIR/GildRemoteHost.swift" -o "$TMP_B/GildHost-x86_64"
    lipo -create -output "$BIN_OUT" "$TMP_B/GildHost-arm64" "$TMP_B/GildHost-x86_64"
    rm -rf "$TMP_B"
  else
    swiftc -O -framework AppKit -framework CoreGraphics -framework ApplicationServices -framework Carbon -framework ScreenCaptureKit -framework CoreMedia -framework AVFoundation \
      "$SCRIPT_DIR/GildRemoteHost.swift" -o "$BIN_OUT"
  fi
  NEEDS_SIGN=1
fi

if [[ -f "$TOUCHID_SRC" && ( "${GILD_FORCE_REBUILD:-0}" == "1" || ! -x "$TOUCHID_OUT" || "$TOUCHID_SRC" -nt "$TOUCHID_OUT" ) ]]; then
  if [[ "${GILD_UNIVERSAL:-0}" == "1" ]] && command -v lipo >/dev/null 2>&1; then
    TMP_T="$(mktemp -d)"
    swiftc -O -target arm64-apple-macos13.0 -framework Foundation -framework LocalAuthentication -framework Security \
      "$TOUCHID_SRC" -o "$TMP_T/GildTouchIdSign-arm64"
    swiftc -O -target x86_64-apple-macos13.0 -framework Foundation -framework LocalAuthentication -framework Security \
      "$TOUCHID_SRC" -o "$TMP_T/GildTouchIdSign-x86_64"
    lipo -create -output "$TOUCHID_OUT" "$TMP_T/GildTouchIdSign-arm64" "$TMP_T/GildTouchIdSign-x86_64"
    rm -rf "$TMP_T"
  else
    swiftc -O -framework Foundation -framework LocalAuthentication -framework Security \
      "$TOUCHID_SRC" -o "$TOUCHID_OUT"
  fi
  chmod +x "$TOUCHID_OUT"
  NEEDS_SIGN=1
fi

if [[ "$NEEDS_SIGN" == "1" ]]; then
  SIGN_ID="${GILD_CODESIGN_IDENTITY:-}"
  if [[ -z "$SIGN_ID" ]]; then
    IDS="$(security find-identity -v -p codesigning 2>/dev/null || true)"
    SIGN_ID="$(printf '%s\n' "$IDS" | sed -n 's/.*"\(Developer ID Application:[^"]*\)".*/\1/p' | head -n 1 || true)"
    if [[ -z "$SIGN_ID" ]]; then
      SIGN_ID="$(printf '%s\n' "$IDS" | sed -n 's/.*"\(Apple Development:[^"]*\)".*/\1/p' | head -n 1 || true)"
    fi
  fi
  SIGN_ID="${SIGN_ID:--}"
  if [[ "$SIGN_ID" == "-" ]]; then
    [[ -x "$TOUCHID_OUT" ]] && codesign --force --sign - "$TOUCHID_OUT"
    codesign --force --deep --sign - "$APP_DIR"
  else
    TEAM_OU="$(printf '%s' "$SIGN_ID" | sed -n 's/.*(\([A-Z0-9]\{10\}\))$/\1/p')"
    if [[ "$SIGN_ID" == Developer\ ID\ Application:* && -n "$TEAM_OU" ]]; then
      [[ -x "$TOUCHID_OUT" ]] && codesign --force --options runtime --timestamp --sign "$SIGN_ID" "$TOUCHID_OUT"
      codesign --force --deep --options runtime --timestamp --sign "$SIGN_ID" \
        -r="designated => identifier \"${BUNDLE_ID}\" and anchor apple generic and certificate leaf[subject.OU] = \"${TEAM_OU}\"" \
        "$APP_DIR"
    elif [[ -n "$TEAM_OU" ]]; then
      [[ -x "$TOUCHID_OUT" ]] && codesign --force --sign "$SIGN_ID" "$TOUCHID_OUT"
      codesign --force --deep --sign "$SIGN_ID" \
        -r="designated => identifier \"${BUNDLE_ID}\" and anchor apple generic and certificate leaf[subject.OU] = \"${TEAM_OU}\"" \
        "$APP_DIR"
    else
      [[ -x "$TOUCHID_OUT" ]] && codesign --force --sign "$SIGN_ID" "$TOUCHID_OUT"
      codesign --force --deep --sign "$SIGN_ID" "$APP_DIR"
    fi
  fi
fi

LSREG="/System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support/lsregister"
if [[ -x "$LSREG" ]]; then
  "$LSREG" -f "$APP_DIR" >/dev/null 2>&1 || true
fi

if [[ "${GILD_SKIP_LAUNCHAGENT:-0}" != "1" ]]; then
  LA_DIR="$HOME/Library/LaunchAgents"
  LA_PLIST="$LA_DIR/${BUNDLE_ID}.plist"
  mkdir -p "$LA_DIR"
  cat > "$LA_PLIST" <<EOF
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>Label</key><string>${BUNDLE_ID}</string>
  <key>ProgramArguments</key><array><string>${APP_DIR}/Contents/MacOS/GildHost</string></array>
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key><true/>
  <key>LimitLoadToSessionType</key><string>Aqua</string>
</dict></plist>
EOF
  UID_NUM="$(id -u)"
  if launchctl print "gui/${UID_NUM}/${BUNDLE_ID}" >/dev/null 2>&1; then
    launchctl kickstart -k "gui/${UID_NUM}/${BUNDLE_ID}" >/dev/null 2>&1 || true
  else
    launchctl bootstrap "gui/${UID_NUM}" "$LA_PLIST" >/dev/null 2>&1 || true
  fi
  open -g -a "$APP_DIR" >/dev/null 2>&1 || true
fi

echo "Installed $APP_DIR (Display Name: Gild Remote Host, Bundle ID: $BUNDLE_ID)"
echo "Launch with: open \"$APP_DIR\""
echo "Grant Screen Recording & Accessibility to 'Gild Remote Host' from the menu bar icon."
