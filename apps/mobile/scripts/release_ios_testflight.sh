#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
ENV_FILE="${HERDR_IOS_RELEASE_ENV:-$HOME/.omo/herdr-chat-mobile-ios.env}"
if [ -f "$ENV_FILE" ]; then
  source "$ENV_FILE"
fi

: "${APPLE_TEAM_ID:?Set APPLE_TEAM_ID in $ENV_FILE or environment}"
: "${IOS_BUNDLE_ID:?Set IOS_BUNDLE_ID in $ENV_FILE or environment}"
: "${ASC_KEY_ID:?Set ASC_KEY_ID in $ENV_FILE or environment}"
: "${ASC_ISSUER_ID:?Set ASC_ISSUER_ID in $ENV_FILE or environment}"
ASC_KEY_PATH="${ASC_KEY_PATH:-$HOME/.appstoreconnect/private_keys/AuthKey_${ASC_KEY_ID}.p8}"
[ -f "$ASC_KEY_PATH" ] || { echo "Missing ASC API key at $ASC_KEY_PATH" >&2; exit 1; }

if [ -n "${FORBIDDEN_APPLE_TEAM_ID:-}" ] && [ "$APPLE_TEAM_ID" = "$FORBIDDEN_APPLE_TEAM_ID" ]; then
  echo "Refusing upload: APPLE_TEAM_ID matches FORBIDDEN_APPLE_TEAM_ID" >&2
  exit 2
fi

SIGNING_CFG="$ROOT_DIR/ios/Flutter/Signing.local.xcconfig"
EXPORT_PLIST="$ROOT_DIR/ios/ExportOptions.local.plist"
ARCHIVE_PATH="$ROOT_DIR/build/ios/archive/Runner.xcarchive"
IPA_DIR="$ROOT_DIR/build/ios/ipa"
cleanup() { rm -f "$SIGNING_CFG" "$EXPORT_PLIST"; }
trap cleanup EXIT

cat > "$SIGNING_CFG" <<EOF
DEVELOPMENT_TEAM = $APPLE_TEAM_ID
HERDR_BUNDLE_ID = $IOS_BUNDLE_ID
EOF

cat > "$EXPORT_PLIST" <<EOF
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>destination</key><string>export</string>
  <key>method</key><string>app-store-connect</string>
  <key>signingStyle</key><string>automatic</string>
  <key>stripSwiftSymbols</key><true/>
  <key>teamID</key><string>$APPLE_TEAM_ID</string>
  <key>uploadSymbols</key><true/>
</dict>
</plist>
EOF

cd "$ROOT_DIR"
rm -rf "$ARCHIVE_PATH" "$IPA_DIR"
RELAY_URL="${GILD_DEFAULT_RELAY_URL:-https://gild.islee.dev/gonow-relay}"
flutter pub get
flutter build ios --release --config-only --dart-define="GILD_DEFAULT_RELAY_URL=$RELAY_URL"

XCODE_AUTH_ARGS=(
  -allowProvisioningUpdates
  -authenticationKeyPath "$ASC_KEY_PATH"
  -authenticationKeyID "$ASC_KEY_ID"
  -authenticationKeyIssuerID "$ASC_ISSUER_ID"
)

xcodebuild \
  -workspace "$ROOT_DIR/ios/Runner.xcworkspace" \
  -scheme Runner \
  -configuration Release \
  -destination 'generic/platform=iOS' \
  -archivePath "$ARCHIVE_PATH" \
  "${XCODE_AUTH_ARGS[@]}" \
  archive

xcodebuild \
  -exportArchive \
  -archivePath "$ARCHIVE_PATH" \
  -exportOptionsPlist "$EXPORT_PLIST" \
  -exportPath "$IPA_DIR" \
  "${XCODE_AUTH_ARGS[@]}"

IPA_PATH="$(ls -1 "$IPA_DIR"/*.ipa | head -n 1)"
[ -f "$IPA_PATH" ] || { echo "IPA not found after xcodebuild -exportArchive" >&2; exit 1; }
echo "BUILT_IPA=$IPA_PATH ($(stat -f '%z' "$IPA_PATH" 2>/dev/null || stat -c '%s' "$IPA_PATH") bytes)"

if [ "${SKIP_UPLOAD:-0}" = "1" ]; then
  echo "SKIP_UPLOAD=1 set; skipping altool upload."
  exit 0
fi

xcrun altool --upload-app \
  --type ios \
  --file "$IPA_PATH" \
  --apiKey "$ASC_KEY_ID" \
  --apiIssuer "$ASC_ISSUER_ID"
