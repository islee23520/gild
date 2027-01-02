#!/usr/bin/env bash
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"

export PYTHONDONTWRITEBYTECODE=1

RUN_CORE=1
RUN_MOBILE=0
RUN_NATIVE=0
for arg in "$@"; do
  case "$arg" in
    --quick|--no-core) RUN_CORE=0 ;;
    --native) RUN_NATIVE=1 ;;
    --mobile|--all) RUN_MOBILE=1; RUN_NATIVE=1 ;;
    -h|--help)
      echo "Usage: bash scripts/verify-local.sh [--quick|--no-core] [--native] [--mobile|--all]"
      exit 0
      ;;
  esac
done

echo "==> [1/4] Desktop unit tests"
(cd "$ROOT/apps/desktop" && node --test tests/*.test.mjs)

echo "==> [2/4] Monorepo deterministic guardrails (<=250 pure LOC, probe parity, secrets, bytecode)"
python3 -B "$ROOT/scripts/enforce-guardrails.py"

if [ "$RUN_CORE" = "1" ]; then
  echo "==> [3/4] Rust core clippy, tests & release build"
  cargo clippy --manifest-path core/Cargo.toml --workspace --tests -- -D warnings
  cargo test --manifest-path core/Cargo.toml -p gild-crypto -p gild-client-core -p gild-dori -p gild-omarchy -p gild-probes -p gildd
  cargo build --release --manifest-path core/Cargo.toml --bin gildd
else
  echo "==> [3/4] Rust core skipped (--quick)"
fi

echo "==> [4/4] Relay + web + live gildd E2E tests"
node --test services/relay/tests/*.test.mjs

if [ "$RUN_MOBILE" = "1" ]; then
  if command -v flutter >/dev/null 2>&1; then
    echo "==> [Mobile] Flutter analyze & test"
    (cd "$ROOT/apps/mobile" && flutter analyze --no-pub && flutter test)
  else
    echo "==> [Mobile] flutter CLI not found on this machine; run on a Flutter host"
    exit 1
  fi
fi

if [ "$RUN_NATIVE" = "1" ]; then
  if [ ! -d "$ROOT/apps/ios/Frameworks/GildClientCoreFFI.xcframework" ] \
     || [ ! -f "$ROOT/apps/ios/Gild/Generated/gild_client_core.swift" ] \
     || [ ! -f "$ROOT/apps/android/app/src/main/java/uniffi/gild_client_core/gild_client_core.kt" ] \
     || [ ! -f "$ROOT/apps/android/app/src/main/jniLibs/arm64-v8a/libgild_client_core.so" ] \
     || [ ! -f "$ROOT/apps/android/app/src/main/jniLibs/x86_64/libgild_client_core.so" ]; then
    echo "==> [Native Core] Building UniFFI mobile core bindings"
    bash "$ROOT/scripts/build-mobile-core.sh"
  fi
  if [ "$(uname -s)" = "Darwin" ]; then
    if ! command -v xcodebuild >/dev/null 2>&1 || [ ! -d "$ROOT/apps/ios/Gild.xcodeproj" ]; then
      echo "==> [Native iOS] ERROR: xcodebuild or apps/ios/Gild.xcodeproj missing" >&2
      exit 1
    fi
    SIM_ID="$(xcrun simctl list devices available | sed -n 's/.*iPhone[^()]* (\([0-9A-F-]*\)) (.*/\1/p' | head -n 1)"
    if [ -z "$SIM_ID" ]; then
      echo "==> [Native iOS] ERROR: no available iPhone Simulator found" >&2
      exit 1
    fi
    echo "==> [Native iOS] xcodebuild test (simulator $SIM_ID)"
    xcodebuild -project "$ROOT/apps/ios/Gild.xcodeproj" -scheme Gild \
      -destination "platform=iOS Simulator,id=$SIM_ID" CODE_SIGNING_ALLOWED=NO test
  else
    echo "==> [Native iOS] ERROR: --native requires macOS (Darwin) to run iOS Simulator XCTest" >&2
    exit 1
  fi
  if [ ! -x "$ROOT/apps/android/gradlew" ]; then
    echo "==> [Native Android] ERROR: apps/android/gradlew missing" >&2
    exit 1
  fi
  if [ -z "${JAVA_HOME:-}" ] && [ -d "/opt/homebrew/opt/openjdk@21" ]; then
    export JAVA_HOME="/opt/homebrew/opt/openjdk@21"
  fi
  if [ -z "${ANDROID_HOME:-}" ] && [ -d "$HOME/Library/Android/sdk" ]; then
    export ANDROID_HOME="$HOME/Library/Android/sdk"
  fi
  if [ -z "${ANDROID_HOME:-}" ] || [ ! -d "$ANDROID_HOME" ]; then
    echo "==> [Native Android] ERROR: ANDROID_HOME not found" >&2
    exit 1
  fi
  echo "==> [Native Android] Gradle unit tests & debug APK"
  (cd "$ROOT/apps/android" && ./gradlew :app:testDebugUnitTest :app:assembleDebug --no-daemon)
  if [ ! -f "$ROOT/apps/android/app/build/outputs/apk/debug/app-debug.apk" ]; then
    echo "==> [Native Android] ERROR: app-debug.apk not produced" >&2
    exit 1
  fi
fi

echo "ALL LOCAL CHECKS PASSED"
