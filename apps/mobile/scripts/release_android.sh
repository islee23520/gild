#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
REPO_ROOT="$(cd "$ROOT_DIR/../.." && pwd)"
VERSION_FILE="$REPO_ROOT/VERSION"
[ -f "$VERSION_FILE" ] || VERSION_FILE="$ROOT_DIR/VERSION"
VERSION="$(tr -d '[:space:]' < "$VERSION_FILE")"
OUT_DIR="$REPO_ROOT/dist/v${VERSION}"
mkdir -p "$OUT_DIR"

if [ ! -f "$ROOT_DIR/android/key.properties" ] && [ "${ALLOW_DEBUG_SIGNING:-0}" != "1" ]; then
  echo "Missing android/key.properties. Set up release keystore or pass ALLOW_DEBUG_SIGNING=1 for local dev." >&2
  exit 1
fi

cd "$ROOT_DIR"
flutter pub get
flutter analyze
flutter test
flutter build apk --release --split-per-abi
flutter build apk --release

cp build/app/outputs/flutter-apk/app-arm64-v8a-release.apk "$OUT_DIR/herdr-chat-mobile-v${VERSION}-arm64-v8a.apk"
cp build/app/outputs/flutter-apk/app-armeabi-v7a-release.apk "$OUT_DIR/herdr-chat-mobile-v${VERSION}-armeabi-v7a.apk"
cp build/app/outputs/flutter-apk/app-x86_64-release.apk "$OUT_DIR/herdr-chat-mobile-v${VERSION}-x86_64.apk"
cp build/app/outputs/flutter-apk/app-release.apk "$OUT_DIR/herdr-chat-mobile-v${VERSION}-universal.apk"

(cd "$OUT_DIR" && (sha256sum *.apk 2>/dev/null || shasum -a 256 *.apk) > "herdr-chat-mobile-v${VERSION}-SHA256SUMS.txt")
ls -lh "$OUT_DIR"
cat "$OUT_DIR/herdr-chat-mobile-v${VERSION}-SHA256SUMS.txt"
