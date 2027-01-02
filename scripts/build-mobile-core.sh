#!/usr/bin/env bash
set -euo pipefail

export PATH="$HOME/.cargo/bin:$PATH"
if [[ -z "${RUSTUP_TOOLCHAIN:-}" ]]; then
  # Override core/rust-toolchain.toml when running inside core/ so installed mobile targets are used.
  DEFAULT_TC="$(rustup default 2>/dev/null | awk '{print $1}' || true)"
  if [[ -n "$DEFAULT_TC" ]]; then
    export RUSTUP_TOOLCHAIN="$DEFAULT_TC"
  fi
fi

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
MANIFEST="$REPO_ROOT/core/Cargo.toml"
TARGET_DIR="${CARGO_TARGET_DIR:-$REPO_ROOT/core/target}"
PROFILE="release"
CARGO_PROFILE_FLAG=(--release)
BUILD_IOS=1
BUILD_ANDROID=1
ANDROID_API_LEVEL="${ANDROID_API_LEVEL:-24}"
IOS_DEPLOYMENT_TARGET="${IPHONEOS_DEPLOYMENT_TARGET:-16.0}"

for arg in "$@"; do
  case "$arg" in
    --debug)
      PROFILE="debug"
      CARGO_PROFILE_FLAG=()
      ;;
    --skip-ios) BUILD_IOS=0 ;;
    --skip-android) BUILD_ANDROID=0 ;;
    *)
      echo "Usage: $0 [--debug] [--skip-ios] [--skip-android]" >&2
      exit 2
      ;;
  esac
done

case "$(uname -s)" in
  Darwin)
    HOST_LIB_EXT="dylib"
    # Emit LC_DYLD_CHAINED_FIXUPS so macOS 27 dyld accepts host dylib __LINKEDIT alignment.
    export MACOSX_DEPLOYMENT_TARGET="${MACOSX_DEPLOYMENT_TARGET:-14.0}"
    ;;
  Linux) HOST_LIB_EXT="so" ;;
  *)
    echo "Unsupported host OS for mobile core build: $(uname -s)" >&2
    exit 1
    ;;
esac

IOS_GEN_DIR="$REPO_ROOT/apps/ios/Gild/Generated"
IOS_XCFRAMEWORK="$REPO_ROOT/apps/ios/Frameworks/GildClientCoreFFI.xcframework"
ANDROID_JAVA_DIR="$REPO_ROOT/apps/android/app/src/main/java"
ANDROID_JNILIBS_DIR="$REPO_ROOT/apps/android/app/src/main/jniLibs"

STAGING_DIR="$(mktemp -d)"
trap 'rm -rf "$STAGING_DIR"' EXIT
SWIFT_STAGE="$STAGING_DIR/swift"
HEADERS_STAGE="$STAGING_DIR/headers"
mkdir -p "$SWIFT_STAGE" "$HEADERS_STAGE"

echo "[1/4] Building host gild-client-core library ($PROFILE)..."
cargo build --manifest-path "$MANIFEST" -p gild-client-core --lib "${CARGO_PROFILE_FLAG[@]}"
HOST_LIB="$TARGET_DIR/$PROFILE/libgild_client_core.$HOST_LIB_EXT"
if [[ ! -f "$HOST_LIB" ]]; then
  echo "Expected host library not found: $HOST_LIB" >&2
  exit 1
fi

echo "[2/4] Generating Swift and Kotlin UniFFI bindings..."
if [[ "$BUILD_IOS" -eq 1 ]]; then
  mkdir -p "$IOS_GEN_DIR"
  (
    cd "$REPO_ROOT/core"
    cargo run -p gild-client-core --bin uniffi-bindgen -- \
      generate --library "$HOST_LIB" --language swift --out-dir "$SWIFT_STAGE"
  )
  cp "$SWIFT_STAGE/gild_client_core.swift" "$IOS_GEN_DIR/gild_client_core.swift"
  cp "$SWIFT_STAGE/gild_client_coreFFI.h" "$IOS_GEN_DIR/gild_client_coreFFI.h"
  cp "$SWIFT_STAGE/gild_client_coreFFI.modulemap" "$IOS_GEN_DIR/gild_client_coreFFI.modulemap"
  cp "$SWIFT_STAGE/gild_client_coreFFI.h" "$HEADERS_STAGE/gild_client_coreFFI.h"
  cp "$SWIFT_STAGE/gild_client_coreFFI.modulemap" "$HEADERS_STAGE/module.modulemap"
fi

if [[ "$BUILD_ANDROID" -eq 1 ]]; then
  mkdir -p "$ANDROID_JAVA_DIR"
  (
    cd "$REPO_ROOT/core"
    cargo run -p gild-client-core --bin uniffi-bindgen -- \
      generate --library "$HOST_LIB" --language kotlin --out-dir "$ANDROID_JAVA_DIR"
  )
fi

if [[ "$BUILD_IOS" -eq 1 ]]; then
  echo "[3/4] Building iOS static libraries and XCFramework..."
  if [[ "$(uname -s)" != "Darwin" ]]; then
    echo "iOS XCFramework build requires macOS/Xcode (pass --skip-ios on Linux)." >&2
    exit 1
  fi
  export IPHONEOS_DEPLOYMENT_TARGET="$IOS_DEPLOYMENT_TARGET"
  cargo build --manifest-path "$MANIFEST" -p gild-client-core --lib "${CARGO_PROFILE_FLAG[@]}" \
    --target aarch64-apple-ios
  cargo build --manifest-path "$MANIFEST" -p gild-client-core --lib "${CARGO_PROFILE_FLAG[@]}" \
    --target aarch64-apple-ios-sim

  IOS_DEVICE_LIB="$TARGET_DIR/aarch64-apple-ios/$PROFILE/libgild_client_core.a"
  IOS_SIM_LIB="$TARGET_DIR/aarch64-apple-ios-sim/$PROFILE/libgild_client_core.a"
  mkdir -p "$(dirname "$IOS_XCFRAMEWORK")"
  rm -rf "$IOS_XCFRAMEWORK"
  xcodebuild -create-xcframework \
    -library "$IOS_DEVICE_LIB" -headers "$HEADERS_STAGE" \
    -library "$IOS_SIM_LIB" -headers "$HEADERS_STAGE" \
    -output "$IOS_XCFRAMEWORK"
else
  echo "[3/4] Skipping iOS build (--skip-ios)."
fi

resolve_ndk_home() {
  if [[ -n "${ANDROID_NDK_HOME:-}" && -d "$ANDROID_NDK_HOME" ]]; then
    printf '%s\n' "$ANDROID_NDK_HOME"
    return 0
  fi
  for candidate in \
    "$HOME/Library/Android/sdk/ndk/28.2.13676358" \
    "${ANDROID_HOME:-}/ndk/28.2.13676358" \
    "${ANDROID_SDK_ROOT:-}/ndk/28.2.13676358"; do
    if [[ -n "$candidate" && -d "$candidate" ]]; then
      printf '%s\n' "$candidate"
      return 0
    fi
  done
  for base in \
    "$HOME/Library/Android/sdk/ndk" \
    "$HOME/Android/Sdk/ndk" \
    "${ANDROID_HOME:-}/ndk"; do
    if [[ -n "$base" && -d "$base" ]]; then
      local latest
      latest="$(find "$base" -mindepth 1 -maxdepth 1 -type d | sort -V | tail -n 1)"
      if [[ -n "$latest" ]]; then
        printf '%s\n' "$latest"
        return 0
      fi
    fi
  done
  return 1
}

if [[ "$BUILD_ANDROID" -eq 1 ]]; then
  echo "[4/4] Building Android JNI libraries (arm64-v8a, x86_64)..."
  NDK_DIR="$(resolve_ndk_home || true)"
  if [[ -z "$NDK_DIR" ]]; then
    echo "ANDROID_NDK_HOME not found. Set ANDROID_NDK_HOME or install Android NDK." >&2
    exit 1
  fi
  LLVM_BIN=""
  for prebuilt in darwin-arm64 darwin-x86_64 linux-x86_64; do
    if [[ -d "$NDK_DIR/toolchains/llvm/prebuilt/$prebuilt/bin" ]]; then
      LLVM_BIN="$NDK_DIR/toolchains/llvm/prebuilt/$prebuilt/bin"
      break
    fi
  done
  if [[ -z "$LLVM_BIN" ]]; then
    echo "Could not find LLVM prebuilt toolchain under $NDK_DIR" >&2
    exit 1
  fi

  AARCH64_CC="$LLVM_BIN/aarch64-linux-android${ANDROID_API_LEVEL}-clang"
  X86_64_CC="$LLVM_BIN/x86_64-linux-android${ANDROID_API_LEVEL}-clang"
  LLVM_AR="$LLVM_BIN/llvm-ar"
  LLVM_RANLIB="$LLVM_BIN/llvm-ranlib"

  export CC_aarch64_linux_android="$AARCH64_CC"
  export AR_aarch64_linux_android="$LLVM_AR"
  export RANLIB_aarch64_linux_android="$LLVM_RANLIB"
  export CARGO_TARGET_AARCH64_LINUX_ANDROID_LINKER="$AARCH64_CC"
  export CARGO_TARGET_AARCH64_LINUX_ANDROID_RUSTFLAGS="-C link-arg=-Wl,-z,max-page-size=16384"

  export CC_x86_64_linux_android="$X86_64_CC"
  export AR_x86_64_linux_android="$LLVM_AR"
  export RANLIB_x86_64_linux_android="$LLVM_RANLIB"
  export CARGO_TARGET_X86_64_LINUX_ANDROID_LINKER="$X86_64_CC"
  export CARGO_TARGET_X86_64_LINUX_ANDROID_RUSTFLAGS="-C link-arg=-Wl,-z,max-page-size=16384"

  cargo build --manifest-path "$MANIFEST" -p gild-client-core --lib "${CARGO_PROFILE_FLAG[@]}" \
    --target aarch64-linux-android
  cargo build --manifest-path "$MANIFEST" -p gild-client-core --lib "${CARGO_PROFILE_FLAG[@]}" \
    --target x86_64-linux-android

  mkdir -p "$ANDROID_JNILIBS_DIR/arm64-v8a" "$ANDROID_JNILIBS_DIR/x86_64"
  cp "$TARGET_DIR/aarch64-linux-android/$PROFILE/libgild_client_core.so" \
    "$ANDROID_JNILIBS_DIR/arm64-v8a/libgild_client_core.so"
  cp "$TARGET_DIR/x86_64-linux-android/$PROFILE/libgild_client_core.so" \
    "$ANDROID_JNILIBS_DIR/x86_64/libgild_client_core.so"
else
  echo "[4/4] Skipping Android build (--skip-android)."
fi

echo "Done."
