#!/usr/bin/env bash
# Downloads static Linux x86_64/arm64 ffmpeg & ffprobe binaries for bundling inside Briefcast's
# Linux installers (.AppImage / .deb / .rpm), removing the need for users to install system ffmpeg.
#
# Primary mirror: ffmpeg.martin-riedl.de (same proven mirror as scripts/bundle-macos-ffmpeg.sh).
# Fallback mirror (x86_64): BtbN/FFmpeg-Builds static GPL release archive.
#
# Usage: scripts/bundle-linux-ffmpeg.sh <output-dir> [work-dir] [arch: amd64|arm64]
set -euo pipefail

OUT="${1:?Usage: scripts/bundle-linux-ffmpeg.sh <output-dir> [work-dir] [arch]}"
mkdir -p "$OUT"
OUT="$(cd "$OUT" && pwd)"
WORK="${2:-$(mktemp -d)}"
mkdir -p "$WORK"
WORK="$(cd "$WORK" && pwd)"
ARCH="${3:-$(uname -m)}"

if [ "$(uname -s)" != "Linux" ]; then
  echo "scripts/bundle-linux-ffmpeg.sh must be run on Linux." >&2
  exit 1
fi

case "$ARCH" in
  amd64|x86_64|x64) ARCH="amd64" ;;
  arm64|aarch64) ARCH="arm64" ;;
  *) echo "Unsupported arch '$ARCH' (expected amd64 or arm64)" >&2; exit 1 ;;
esac

fetch_from_martin_riedl() {
  local base_url="https://ffmpeg.martin-riedl.de/redirect/latest/linux/${ARCH}/release"
  for tool in ffmpeg ffprobe; do
    local zip="$WORK/${tool}-${ARCH}.zip"
    local dest="$WORK/${tool}-${ARCH}"
    mkdir -p "$dest"
    curl --location --fail --silent --show-error --retry 3 --retry-delay 2 \
      -o "$zip" "${base_url}/${tool}.zip"
    unzip -qo "$zip" -d "$dest"
    if [ ! -f "$dest/$tool" ]; then
      echo "Expected $dest/$tool after unzipping ${zip}" >&2
      return 1
    fi
    cp "$dest/$tool" "$OUT/$tool"
    chmod +x "$OUT/$tool"
  done
}

fetch_from_btbn_fallback() {
  local btbn_arch="linux64"
  if [ "$ARCH" = "arm64" ]; then
    btbn_arch="linuxarm64"
  fi
  local tarball="$WORK/ffmpeg-btbn-${btbn_arch}.tar.xz"
  local dest="$WORK/btbn-${btbn_arch}"
  mkdir -p "$dest"
  curl --location --fail --silent --show-error --retry 3 --retry-delay 2 \
    -o "$tarball" \
    "https://github.com/BtbN/FFmpeg-Builds/releases/download/latest/ffmpeg-master-latest-${btbn_arch}-gpl.tar.xz"
  tar -xJf "$tarball" -C "$dest"
  local bin_dir
  bin_dir="$(find "$dest" -maxdepth 2 -type d -name bin | head -n 1)"
  if [ -z "$bin_dir" ] || [ ! -f "$bin_dir/ffmpeg" ] || [ ! -f "$bin_dir/ffprobe" ]; then
    echo "BtbN archive did not contain bin/ffmpeg and bin/ffprobe" >&2
    return 1
  fi
  cp "$bin_dir/ffmpeg" "$OUT/ffmpeg"
  cp "$bin_dir/ffprobe" "$OUT/ffprobe"
  chmod +x "$OUT/ffmpeg" "$OUT/ffprobe"
}

if ! fetch_from_martin_riedl; then
  echo "Primary Linux ffmpeg mirror failed; trying BtbN fallback..." >&2
  fetch_from_btbn_fallback
fi

# Verify executables and required encoders on native runners.
"$OUT/ffmpeg" -hide_banner -version | head -n 2
"$OUT/ffprobe" -hide_banner -version | head -n 1
encoders="$("$OUT/ffmpeg" -hide_banner -encoders)"
for enc in libx264 aac; do
  if ! grep -qw "$enc" <<<"$encoders"; then
    echo "Bundled Linux ffmpeg is missing required encoder: $enc" >&2
    exit 1
  fi
done

du -sh "$OUT" | awk '{print "bundled Linux ffmpeg size: " $1}'
