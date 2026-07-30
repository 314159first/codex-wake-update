#!/usr/bin/env bash
set -euo pipefail

source_bin="${1:-}"
version="${2:-}"
if [ -z "$source_bin" ] || [ ! -x "$source_bin" ] || [[ ! "$version" =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]]; then
  printf 'usage: %s /path/to/native/codex VERSION\n' "$0" >&2
  exit 64
fi

reported="$($source_bin --version)"
if [ "$reported" != "codex-cli $version" ]; then
  printf 'version mismatch: expected codex-cli %s, got %s\n' "$version" "$reported" >&2
  exit 65
fi

target="/opt/codex-wake/cli/$version"
install -d -m 0755 "$target"
install -m 0755 "$source_bin" "$target/codex.bin"
install -m 0755 "$(dirname "$0")/codex_pinned_wrapper.sh" "$target/codex"
printf '%s\n' "$reported" > "$target/VERSION"
sha256sum "$target/codex.bin" > "$target/SHA256SUMS"
chmod 0644 "$target/VERSION" "$target/SHA256SUMS"
"$target/codex" --version
