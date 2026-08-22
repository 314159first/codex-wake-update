#!/usr/bin/env bash
set -euo pipefail

source_bin="${1:-}"
version="${2:-}"
if [ -z "$source_bin" ] || [ ! -x "$source_bin" ] || [[ ! "$version" =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]]; then
  printf 'usage: %s /path/to/native/codex VERSION\n' "$0" >&2
  exit 64
fi

source_bin="$(readlink -f -- "$source_bin")"
source_bin_dir="$(dirname -- "$source_bin")"
bundle_root="$(dirname -- "$source_bin_dir")"
if [ "$(basename -- "$source_bin_dir")" != "bin" ] || [ "$source_bin" != "$bundle_root/bin/codex" ]; then
  printf 'native Codex must be the platform bundle binary at .../vendor/<target>/bin/codex\n' >&2
  exit 66
fi

reported="$($source_bin --version)"
if [ "$reported" != "codex-cli $version" ]; then
  printf 'version mismatch: expected codex-cli %s, got %s\n' "$version" "$reported" >&2
  exit 65
fi

cli_root="${CODEX_WAKE_CLI_ROOT:-/opt/codex-wake/cli}"
if [[ "$cli_root" != /* ]] || [ "$cli_root" = "/" ]; then
  printf 'CODEX_WAKE_CLI_ROOT must be an absolute directory other than /\n' >&2
  exit 64
fi

target="$cli_root/$version"
if [ -e "$target" ]; then
  printf 'refusing to overwrite existing pinned Codex directory: %s\n' "$target" >&2
  exit 73
fi

install -d -m 0755 "$cli_root"
stage="$(mktemp -d "$cli_root/.${version}.XXXXXX")"
chmod 0755 "$stage"
cleanup() {
  rm -rf -- "$stage"
}
trap cleanup EXIT
trap 'exit 1' HUP INT TERM

install -d -m 0755 "$stage/runtime"
cp -a "$bundle_root/." "$stage/runtime/"
install -m 0755 "$(dirname "$0")/codex_pinned_wrapper.sh" "$stage/codex"
printf '%s\n' "$reported" > "$stage/VERSION"
(
  cd -- "$stage"
  find runtime -type f -print0 | sort -z | xargs -0 sha256sum
  sha256sum codex
) > "$stage/SHA256SUMS"
chmod 0644 "$stage/VERSION" "$stage/SHA256SUMS"

mv -- "$stage" "$target"
trap - EXIT HUP INT TERM
"$target/codex" --version
(
  cd -- "$target"
  sha256sum -c SHA256SUMS
)
