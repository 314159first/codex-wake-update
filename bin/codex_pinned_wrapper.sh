#!/bin/sh
set -eu

proxy_env="${CODEX_WAKE_PROXY_ENV:-/root/.config/codex-proxy.env}"
if [ -r "$proxy_env" ]; then
  set -a
  . "$proxy_env"
  set +a
fi

script_dir=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
exec "$script_dir/codex.bin" "$@"
