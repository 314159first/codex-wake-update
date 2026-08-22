#!/bin/sh
set -eu

proxy_env="${CODEX_WAKE_PROXY_ENV:-/root/.config/codex-proxy.env}"
if [ -r "$proxy_env" ]; then
  set -a
  . "$proxy_env"
  set +a
fi

script_dir=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
native="$script_dir/runtime/bin/codex"
if [ ! -x "$native" ]; then
  native="$script_dir/codex.bin"
fi
if [ ! -x "$native" ]; then
  printf 'pinned Codex native runtime is missing under %s\n' "$script_dir" >&2
  exit 127
fi
exec "$native" "$@"
