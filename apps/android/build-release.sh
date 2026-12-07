#!/usr/bin/env bash
# Build, sign, verify and publish the release APK to <repo>/dist/medtablo-player.apk.
# Usage: ./build-release.sh https://your-domain.example/    (or PLAYER_URL=... ./build-release.sh)
# Signing comes from keystore.properties or MEDTABLO_* env vars (see README.md). Nothing secret is printed.
set -euo pipefail

cd "$(dirname "$0")"
URL="${1:-${PLAYER_URL:-}}"
case "$URL" in
  https://?*) ;;
  *) echo "Usage: $0 https://<player-domain>/  (https URL required)" >&2; exit 2 ;;
esac

export ANDROID_HOME="${ANDROID_HOME:-$HOME/Android}"
export ANDROID_SDK_ROOT="$ANDROID_HOME"
APKSIGNER="$(ls -d "$ANDROID_HOME"/build-tools/*/apksigner 2>/dev/null | sort -V | tail -1 || true)"
[ -x "$APKSIGNER" ] || { echo "apksigner not found under $ANDROID_HOME/build-tools" >&2; exit 1; }

# ALLOW_URL_EDIT=1 lets the TV settings screen change the URL (off by default: URL is baked in).
EXTRA=()
[ "${ALLOW_URL_EDIT:-0}" = "1" ] && EXTRA+=(-PallowUrlEdit=true)

./gradlew --console=plain test assembleRelease -PplayerUrl="$URL" "${EXTRA[@]}"

SRC=app/build/outputs/apk/release/app-release.apk
[ -f "$SRC" ] || { echo "Release APK not produced (is signing configured?)" >&2; exit 1; }

echo "--- apksigner verify"
"$APKSIGNER" verify --verbose --print-certs "$SRC" | grep -E "^(Verifies|Verified using|WARNING)|SHA-256 digest"

DIST=../../dist
mkdir -p "$DIST"
cp "$SRC" "$DIST/medtablo-player.apk"
echo "--- $DIST/medtablo-player.apk ($(stat -c %s "$DIST/medtablo-player.apk") bytes)"
echo "APK SHA-256: $(sha256sum "$DIST/medtablo-player.apk" | cut -d' ' -f1)"
