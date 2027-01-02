#!/usr/bin/env bash
# Compiles Briefcast's lightweight native macOS ScreenCaptureKit system-audio capture helper
# (`briefcast-sck-audio`) for Apple Silicon (arm64), Intel (x86_64), or universal.
#
# Uses Xcode's built-in `swiftc` with weak-linked ScreenCaptureKit so the binary runs cleanly on
# macOS 13+ (full native system audio without BlackHole/Loopback) and exits gracefully on macOS 12.
#
# Usage: scripts/build-macos-audio-helper.sh <output-dir> [arch: arm64|x86_64|universal]
set -euo pipefail

OUT="${1:?Usage: scripts/build-macos-audio-helper.sh <output-dir> [arch]}"
ARCH="${2:-$(uname -m)}"

if [ "$(uname -s)" != "Darwin" ]; then
  echo "scripts/build-macos-audio-helper.sh must be run on macOS." >&2
  exit 1
fi

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
SRC="$SCRIPT_DIR/../src-tauri/helpers/macos-sck-audio/main.swift"
if [ ! -f "$SRC" ]; then
  echo "Missing helper source: $SRC" >&2
  exit 1
fi

mkdir -p "$OUT"
OUT="$(cd "$OUT" && pwd)"

compile_slice() { # <arch: arm64|x86_64> <out-bin>
  local a="$1"
  local dest="$2"
  swiftc -O \
    -target "${a}-apple-macos12.0" \
    -framework Foundation \
    -framework CoreMedia \
    -framework AVFoundation \
    -Xlinker -weak_framework -Xlinker ScreenCaptureKit \
    "$SRC" \
    -o "$dest"
  chmod +x "$dest"
}

case "$ARCH" in
  arm64|aarch64)
    compile_slice arm64 "$OUT/briefcast-sck-audio"
    ;;
  x86_64|amd64|x64)
    compile_slice x86_64 "$OUT/briefcast-sck-audio"
    ;;
  universal)
    TMP_DIR="$(mktemp -d)"
    trap 'rm -rf "$TMP_DIR"' EXIT
    compile_slice arm64 "$TMP_DIR/sck-arm64"
    compile_slice x86_64 "$TMP_DIR/sck-x86_64"
    lipo -create "$TMP_DIR/sck-arm64" "$TMP_DIR/sck-x86_64" -output "$OUT/briefcast-sck-audio"
    chmod +x "$OUT/briefcast-sck-audio"
    ;;
  *)
    echo "Unsupported arch '$ARCH' (expected arm64, x86_64, or universal)" >&2
    exit 1
    ;;
esac

lipo -info "$OUT/briefcast-sck-audio"
du -sh "$OUT/briefcast-sck-audio" | awk '{print "bundled macOS SCK audio helper size: " $1}'
