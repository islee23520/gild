#!/usr/bin/env bash
set -euo pipefail

# Build and install Gild Native Desktop (Rust + GPUI + ghostty-sys),
# forked from Apache-2.0 herdrdev/herdr-app with Gild branding, official
# Emerald icon, and dynamically synced chat-layout + themes.

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
NATIVE_DIR="$ROOT/apps/desktop-native"
PATCH_FILE="$ROOT/apps/desktop/native/gild-branding.patch"
UPSTREAM_REPO="https://github.com/herdrdev/herdr-app.git"
UPSTREAM_COMMIT="68941536faeefc22b26934bff9849deb4339e6ae"
GHOSTTY_COMMIT="291fd050b9e9c293c8adb6a140742649b7e42d3a"
ICON_PNG="$ROOT/apps/mobile/ios/Runner/Assets.xcassets/AppIcon.appiconset/Icon-App-1024x1024@1x.png"
if [[ ! -f "$ICON_PNG" ]]; then
  ICON_PNG="$ROOT/apps/mobile/assets/branding/gonow-icon-1024.png"
fi
ICON_SVG="$ROOT/apps/mobile/assets/branding/gonow-icon.svg"

if [[ -x "/opt/homebrew/bin/cargo" ]]; then
  export PATH="/opt/homebrew/bin:$HOME/.cargo/bin:$PATH"
else
  export PATH="$HOME/.cargo/bin:/opt/homebrew/bin:$PATH"
fi

bootstrap_upstream() {
  if [[ ! -f "$PATCH_FILE" ]]; then
    echo "[gild-desktop] ERROR: missing branding patch at $PATCH_FILE" >&2
    exit 1
  fi
  if [[ ! -d "$NATIVE_DIR/.git" ]]; then
    echo "[gild-desktop] Cloning herdr-app ($UPSTREAM_COMMIT)..."
    git clone --depth 1 "$UPSTREAM_REPO" "$NATIVE_DIR"
    git -C "$NATIVE_DIR" fetch --depth 1 origin "$UPSTREAM_COMMIT"
    git -C "$NATIVE_DIR" checkout --detach "$UPSTREAM_COMMIT"
  fi
  local actual_head
  actual_head="$(git -C "$NATIVE_DIR" rev-parse HEAD)"
  if [[ "$actual_head" != "$UPSTREAM_COMMIT" ]]; then
    echo "[gild-desktop] ERROR: upstream HEAD mismatch (got $actual_head, expected $UPSTREAM_COMMIT)" >&2
    exit 1
  fi
  if [[ ! -f "$NATIVE_DIR/vendor/ghostty/build.zig" ]]; then
    echo "[gild-desktop] Initializing vendor/ghostty submodule..."
    git -C "$NATIVE_DIR" submodule update --init --depth 1 vendor/ghostty
  fi
  local actual_ghostty
  actual_ghostty="$(git -C "$NATIVE_DIR/vendor/ghostty" rev-parse HEAD)"
  if [[ "$actual_ghostty" != "$GHOSTTY_COMMIT" ]]; then
    echo "[gild-desktop] ERROR: vendor/ghostty HEAD mismatch (got $actual_ghostty, expected $GHOSTTY_COMMIT)" >&2
    exit 1
  fi
  if git -C "$NATIVE_DIR" apply --check "$PATCH_FILE" 2>/dev/null; then
    echo "[gild-desktop] Applying Gild branding patch..."
    git -C "$NATIVE_DIR" apply "$PATCH_FILE"
  elif git -C "$NATIVE_DIR" apply --reverse --check "$PATCH_FILE" 2>/dev/null; then
    echo "[gild-desktop] Verified Gild branding patch already applied."
  else
    echo "[gild-desktop] ERROR: branding patch neither applies cleanly nor matches applied state." >&2
    exit 1
  fi
}

sync_gild_defaults() {
  echo "[gild-desktop] Syncing chat-layout, layouts, and themes..."
  mkdir -p "$NATIVE_DIR/defaults/mods/chat-layout" \
           "$NATIVE_DIR/defaults/layouts" \
           "$NATIVE_DIR/defaults/themes"
  rsync -a --delete --exclude '__pycache__' --exclude '*.pyc' \
    "$ROOT/apps/desktop/mods/chat-layout/" \
    "$NATIVE_DIR/defaults/mods/chat-layout/"
  cp -f "$ROOT/apps/desktop/layouts/chat.json" "$NATIVE_DIR/defaults/layouts/chat.json"
  cp -f "$ROOT/apps/desktop/themes/"*.json "$NATIVE_DIR/defaults/themes/"
}

generate_icons() {
  mkdir -p "$NATIVE_DIR/assets/icons"
  if [[ -f "$ICON_SVG" ]]; then
    cp -f "$ICON_SVG" "$NATIVE_DIR/assets/icons/gild-desktop.svg"
  fi
  if [[ -f "$ICON_PNG" ]]; then
    cp -f "$ICON_PNG" "$NATIVE_DIR/assets/icons/gild-desktop.png"
  fi
  if [[ "$(uname -s)" == "Darwin" && -f "$ICON_PNG" ]]; then
    local iconset
    iconset="$(mktemp -d)/Gild.iconset"
    mkdir -p "$iconset"
    for sz in 16 32 128 256 512; do
      sips -z "$sz" "$sz" "$ICON_PNG" --out "$iconset/icon_${sz}x${sz}.png" >/dev/null
      local sz2=$((sz * 2))
      sips -z "$sz2" "$sz2" "$ICON_PNG" --out "$iconset/icon_${sz}x${sz}@2x.png" >/dev/null
    done
    iconutil -c icns "$iconset" -o "$NATIVE_DIR/assets/icons/Gild.icns"
    rm -rf "$(dirname "$iconset")"
  fi
}

install_macos() {
  local app="/Applications/Gild.app"
  local bin="$NATIVE_DIR/target/release/herdr-app"
  mkdir -p "$app/Contents/MacOS" "$app/Contents/Resources" "$HOME/.local/bin"
  cp -f "$bin" "$app/Contents/MacOS/Gild.new"
  mv -f "$app/Contents/MacOS/Gild.new" "$app/Contents/MacOS/Gild"
  chmod +x "$app/Contents/MacOS/Gild"
  cp -f "$NATIVE_DIR/assets/icons/Gild.icns" "$app/Contents/Resources/Gild.icns"
  cp -f "$NATIVE_DIR/LICENSE" "$app/Contents/Resources/LICENSE-APACHE-2.0"
  cp -f "$NATIVE_DIR/THIRD-PARTY-NOTICES" "$app/Contents/Resources/THIRD-PARTY-NOTICES"
  cp -f "$ROOT/THIRD-PARTY-NOTICES" "$app/Contents/Resources/GILD-THIRD-PARTY-NOTICES"
  cat > "$app/Contents/Info.plist" <<'PLIST'
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
    <key>CFBundleExecutable</key><string>Gild</string>
    <key>CFBundleIdentifier</key><string>dev.gild.desktop</string>
    <key>CFBundleName</key><string>Gild</string>
    <key>CFBundleDisplayName</key><string>Gild</string>
    <key>CFBundleIconFile</key><string>Gild</string>
    <key>CFBundlePackageType</key><string>APPL</string>
    <key>CFBundleShortVersionString</key><string>0.3.0</string>
    <key>CFBundleVersion</key><string>1</string>
    <key>NSMicrophoneUsageDescription</key><string>Terminal programs running in Gild can use the microphone for voice input.</string>
    <key>NSCameraUsageDescription</key><string>Terminal programs running in Gild can use the camera.</string>
    <key>NSAppleEventsUsageDescription</key><string>Terminal programs running in Gild can use AppleScript to control other apps.</string>
    <key>NSPrincipalClass</key><string>NSApplication</string>
    <key>NSHighResolutionCapable</key><true/>
    <key>LSEnvironment</key><dict/></dict></plist>
PLIST
  /usr/libexec/PlistBuddy -c "Add :LSEnvironment:PATH string $HOME/.local/bin:/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin" "$app/Contents/Info.plist"
  codesign --force --sign - "$app" >/dev/null
  ln -sfn "$app/Contents/MacOS/Gild" "$HOME/.local/bin/gild-desktop"
  /System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support/lsregister -f "$app" || true
  echo "[gild-desktop] Installed $app -> $HOME/.local/bin/gild-desktop"
}

install_linux() {
  local data="${XDG_DATA_HOME:-$HOME/.local/share}"
  local dst="$data/gild/desktop-app"
  local bin="$NATIVE_DIR/target/release/herdr-app"
  mkdir -p "$dst" "$HOME/.local/bin" "$data/applications" \
           "$data/icons/hicolor/scalable/apps" "$data/icons/hicolor/512x512/apps"
  cp -f "$bin" "$dst/gild.new"
  mv -f "$dst/gild.new" "$dst/gild"
  chmod +x "$dst/gild"
  cp -f "$NATIVE_DIR/LICENSE" "$dst/LICENSE-APACHE-2.0"
  cp -f "$NATIVE_DIR/THIRD-PARTY-NOTICES" "$dst/THIRD-PARTY-NOTICES"
  cp -f "$ROOT/THIRD-PARTY-NOTICES" "$dst/GILD-THIRD-PARTY-NOTICES"
  ln -sfn "$dst/gild" "$HOME/.local/bin/gild-desktop"
  [[ -f "$NATIVE_DIR/assets/icons/gild-desktop.svg" ]] && cp -f "$NATIVE_DIR/assets/icons/gild-desktop.svg" "$data/icons/hicolor/scalable/apps/dev.gild.desktop.svg"
  [[ -f "$NATIVE_DIR/assets/icons/gild-desktop.png" ]] && cp -f "$NATIVE_DIR/assets/icons/gild-desktop.png" "$data/icons/hicolor/512x512/apps/dev.gild.desktop.png"
  cat > "$data/applications/gild-desktop.desktop" <<EOF
[Desktop Entry]
Type=Application
Name=Gild
Comment=Native GPU-accelerated agent cockpit and terminal
Exec=$dst/gild
Icon=dev.gild.desktop
Terminal=false
Categories=Development;
StartupWMClass=dev.gild.desktop
EOF
  update-desktop-database "$data/applications" 2>/dev/null || true
  echo "[gild-desktop] Installed $dst/gild -> $HOME/.local/bin/gild-desktop"
}

bootstrap_upstream
sync_gild_defaults
generate_icons

echo "[gild-desktop] Building release binary..."
(cd "$NATIVE_DIR" && cargo build --release --locked)

if [[ "${1:-}" != "--no-install" ]]; then
  case "$(uname -s)" in
    Darwin) install_macos ;;
    Linux)  install_linux ;;
    *)      echo "[gild-desktop] Built release binary at $NATIVE_DIR/target/release/herdr-app" ;;
  esac
fi
