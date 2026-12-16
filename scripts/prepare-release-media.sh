#!/usr/bin/env bash
# Actions only: isolate CI tools from the FFmpeg binaries actually installed.
set -euo pipefail
arch="$1"
temp="$(cd "$RUNNER_TEMP" && pwd -P)"
output="$temp/locked-media"
target="$(mktemp -d "$temp/release-cargo.XXXXXX")"
python3 -B scripts/prepare-pinned-media.py "$arch" "$output"
mkdir -p "$target/debug/deps"
ln -s "$output/ci-test" "$target/debug/PodcastMedia"
ln -s "$output/ci-test" "$target/debug/deps/PodcastMedia"
printf 'TMPDIR=%s\nCARGO_TARGET_DIR=%s\nHATECUT_PINNED_MEDIA_BASE=%s/base\n' "$temp" "$target" "$output" >> "$GITHUB_ENV"
printf 'PODCAST_TEST_FFMPEG=%s/ci-test/ffmpeg\nPODCAST_TEST_FFPROBE=%s/ci-test/ffprobe\n' "$output" "$output" >> "$GITHUB_ENV"
printf '%s/ci-test\n' "$output" >> "$GITHUB_PATH"
