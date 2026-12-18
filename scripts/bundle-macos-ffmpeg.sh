#!/usr/bin/env bash
# Downloads static macOS ffmpeg & ffprobe binaries for Apple Silicon (arm64), Intel (amd64), or
# both combined via `lipo` (universal). Single-architecture builds cut the bundled macOS FFmpeg
# payload roughly in half compared to fat universal binaries.
#
# Usage: scripts/bundle-macos-ffmpeg.sh <output-dir> [work-dir] [arch: arm64|amd64|universal]
set -euo pipefail

OUT="${1:?Usage: scripts/bundle-macos-ffmpeg.sh <output-dir> [work-dir] [arch]}"
mkdir -p "$OUT"
OUT="$(cd "$OUT" && pwd)"
WORK="${2:-$(mktemp -d)}"
mkdir -p "$WORK"
WORK="$(cd "$WORK" && pwd)"
ARCH="${3:-universal}"

if [ "$(uname -s)" != "Darwin" ]; then
  echo "scripts/bundle-macos-ffmpeg.sh must be run on macOS." >&2
  exit 1
fi

case "$ARCH" in
  arm64|aarch64) ARCH="arm64" ;;
  amd64|x86_64|x64) ARCH="amd64" ;;
  universal) ;;
  *) echo "Unsupported arch '$ARCH' (expected arm64, amd64, or universal)" >&2; exit 1 ;;
esac

BASE_URL="https://ffmpeg.martin-riedl.de/redirect/latest/macos"

fetch_tool() { # <arch: arm64|amd64> <tool: ffmpeg|ffprobe>
  local a="$1"
  local tool="$2"
  local zip="$WORK/${tool}-${a}.zip"
  local dest="$WORK/${tool}-${a}"
  mkdir -p "$dest"
  curl --location --fail --silent --show-error --retry 3 --retry-delay 2 \
    -o "$zip" "${BASE_URL}/${a}/release/${tool}.zip"
  unzip -qo "$zip" -d "$dest"
  if [ ! -f "$dest/$tool" ]; then
    echo "Expected $dest/$tool after unzipping ${zip}" >&2
    exit 1
  fi
}

for tool in ffmpeg ffprobe; do
  if [ "$ARCH" = "universal" ]; then
    fetch_tool arm64 "$tool"
    fetch_tool amd64 "$tool"
    lipo -create "$WORK/${tool}-arm64/${tool}" "$WORK/${tool}-amd64/${tool}" -output "$OUT/${tool}"
  else
    fetch_tool "$ARCH" "$tool"
    cp "$WORK/${tool}-${ARCH}/${tool}" "$OUT/${tool}"
  fi
  chmod +x "$OUT/${tool}"
  lipo -info "$OUT/${tool}"
done

# Sanity check: execute when native to this runner (or universal); cross-arch builds still verify
# valid Mach-O architecture headers above via `lipo -info`.
HOST_ARCH="$(uname -m)"
if [ "$ARCH" = "universal" ] || { [ "$ARCH" = "arm64" ] && [ "$HOST_ARCH" = "arm64" ]; } || { [ "$ARCH" = "amd64" ] && [ "$HOST_ARCH" = "x86_64" ]; }; then
  "$OUT/ffmpeg" -hide_banner -version | head -2
  encoders="$("$OUT/ffmpeg" -hide_banner -encoders)"
  for enc in libx264 aac; do
    if ! grep -qw "$enc" <<<"$encoders"; then
      echo "Bundled macOS ffmpeg is missing required encoder: $enc" >&2
      exit 1
    fi
  done
else
  echo "Cross-built macOS ffmpeg ($ARCH on $HOST_ARCH host); verified Mach-O slice via lipo."
fi

du -sh "$OUT" | awk '{print "bundled macOS ffmpeg size: " $1}'
