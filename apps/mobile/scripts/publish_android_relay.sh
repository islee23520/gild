#!/usr/bin/env bash
set -euo pipefail

# Publishes a signed Android APK + gild-android.json metadata to a Gild Relay data directory
# (local or remote over hc) so every mobile client detects and installs the latest version in-app.
ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
APK_PATH="${1:-$ROOT_DIR/build/app/outputs/flutter-apk/app-release.apk}"
PUBSPEC="$ROOT_DIR/pubspec.yaml"

if [ ! -f "$APK_PATH" ]; then
  echo "APK not found: $APK_PATH" >&2
  exit 1
fi

RAW_VER="$(awk '/^version:[[:space:]]*/ { print $2; exit }' "$PUBSPEC" | tr -d '[:space:]')"
CTRL="$ROOT_DIR/lib/src/app_controller.dart"
APP_VER="$(awk -F"'" '/^const String kAppVersion[[:space:]]*=/ { print $2; exit }' "$CTRL" | tr -d '[:space:]')"
APP_BUILD="$(awk -F'[=;[:space:]]+' '/^const int kAppBuildNumber[[:space:]]*=/ { print $4; exit }' "$CTRL" | tr -d '[:space:]')"
if [ "${APP_VER}+${APP_BUILD}" != "$RAW_VER" ]; then
  echo "Version drift: pubspec.yaml has ${RAW_VER} but app_controller.dart has ${APP_VER}+${APP_BUILD}" >&2
  exit 1
fi
VER_TAG="v${RAW_VER}"
SHA="$(shasum -a 256 "$APK_PATH" | awk '{print $1}')"
SIZE="$(wc -c < "$APK_PATH" | tr -d '[:space:]')"
META_JSON="{\"version\":\"${VER_TAG}\",\"sha256\":\"${SHA}\",\"size\":${SIZE},\"updatedAt\":$(date +%s)000}"

echo "Version : $VER_TAG"
echo "Size    : $SIZE bytes"
echo "SHA-256 : $SHA"

if [ -n "${GILD_RELAY_DOWNLOADS_DIR:-}" ]; then
  mkdir -p "$GILD_RELAY_DOWNLOADS_DIR"
  cp "$APK_PATH" "$GILD_RELAY_DOWNLOADS_DIR/gild-android.apk.tmp"
  mv "$GILD_RELAY_DOWNLOADS_DIR/gild-android.apk.tmp" "$GILD_RELAY_DOWNLOADS_DIR/gild-android.apk"
  printf '%s\n' "$META_JSON" > "$GILD_RELAY_DOWNLOADS_DIR/gild-android.json"
  echo "Published locally to $GILD_RELAY_DOWNLOADS_DIR"
else
  echo "Set GILD_RELAY_DOWNLOADS_DIR=/path/to/relay/downloads to copy directly."
  echo "Metadata JSON: $META_JSON"
fi
